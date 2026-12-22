'use strict';
const { app, BrowserWindow, ipcMain, shell, dialog, nativeImage, Tray, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const { paths, ensureDirs, isWin, RUNTIME } = require('./lib/config');
const store = require('./lib/store');
const { RuntimeManager, CATALOG, PHP_BUILDS } = require('./lib/runtimes');
const { Supervisor } = require('./lib/services');
const { LogWatcher } = require('./lib/logs');
const vhosts = require('./lib/vhosts');
const hosts = require('./lib/hosts');
const ssl = require('./lib/ssl');
const db = require('./lib/db');
const projects = require('./lib/projects');
const pma = require('./lib/phpmyadmin');
const migrate = require('./lib/migrate');
const envpath = require('./lib/envpath');
const { WorkerManager } = require('./lib/workers');
const { TunnelManager } = require('./lib/tunnel');
const laravel = require('./lib/laravel');
const snapshots = require('./lib/snapshots');
const { DumpServer } = require('./lib/dumps');
const updater = require('./lib/updater');
const { makeSite, detectDocroot, detectFramework, detectPinnedPhp, writePhpVersionFile, slug, dbName, docrootPath } = require('./lib/sites');

let win = null;
let tray = null;
let isQuitting = false;
let runtimes = null;
let supervisor = null;
let watcher = null;
let workers = null;
let tunnels = null;
let dumpServer = null;
let busy = {};

function settings() { return store.get(); }

function syncPinnedPhpForSite(site, installed) {
  if (!site || !site.folder) return false;
  const pin = detectPinnedPhp(site.folder);
  if (!pin || !pin.pinned) return false;
  if (installed.length && !installed.includes(pin.minor)) return false;
  if (site.php !== pin.minor) {
    site.php = pin.minor;
    return true;
  }
  return false;
}

function syncAllPinnedPhp() {
  const s = settings();
  const installed = runtimes ? runtimes.installedPhp() : [];
  let changed = false;
  for (const site of s.sites || []) {
    if (syncPinnedPhpForSite(site, installed)) changed = true;
  }
  if (changed) {
    store.save();
    try { vhosts.writeAll(s, installed); } catch (e) {}
  }
  return changed;
}

function bootstrap() {
  ensureDirs();
  runtimes = new RuntimeManager();
  try { runtimes.ensureLayout(); } catch (e) {}
  try { syncAllPinnedPhp(); } catch (e) {}
  // Always have a configuration on disk before anything can press Start.
  try { vhosts.writeAll(store.get(), runtimes.installedPhp()); } catch (e) {}
  supervisor = new Supervisor(runtimes, settings);
  watcher = new LogWatcher(settings, () => store.get().sites);
  workers = new WorkerManager(runtimes);
  tunnels = new TunnelManager();
  dumpServer = new DumpServer();
  dumpServer.start();
  runtimes.on('progress', (p) => send('runtime:progress', p));
  supervisor.on('service-error', (e) => send('service:error', e));
  watcher.on('entry', (entry) => send('log:entry', entry));
  dumpServer.on('dump', (entry) => send('dump:entry', entry));
  workers.on('log', (entry) => {
    try { watcher.entries.push(entry); if (watcher.entries.length > 900) watcher.entries.shift(); } catch (e) {}
    send('log:entry', entry);
  });
  workers.on('changed', () => pushState().catch(() => {}));
  tunnels.on('changed', () => pushState().catch(() => {}));
}

function findPreviousInstall() {
  try {
    const parent = path.dirname(paths.root);
    for (const name of fs.readdirSync(parent)) {
      const dir = path.join(parent, name);
      if (path.resolve(dir) === path.resolve(paths.root)) continue;
      if (!fs.existsSync(path.join(dir, 'runtime'))) continue;
      const stateFile = path.join(dir, 'data', 'larasam.json');
      if (!fs.existsSync(stateFile)) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        const sites = (parsed.sites || []).length;
        if (sites > 0 || fs.existsSync(path.join(dir, 'runtime', 'electron'))) return { path: dir, sites };
      } catch (e) {}
    }
  } catch (e) {}
  return null;
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function brandIcon() {
  const brand = path.join(__dirname, 'brand', 'icon.png');
  if (fs.existsSync(brand)) return brand;
  return path.join(__dirname, '..', 'assets', 'icon.png');
}

function trayIcon() {
  const candidates = [
    path.join(__dirname, 'brand', 'icon.ico'),
    path.join(__dirname, 'brand', 'tray-32.png'),
    path.join(__dirname, 'brand', 'tray-16.png'),
    brandIcon(),
  ];
  const found = candidates.find((p) => fs.existsSync(p));
  return found ? nativeImage.createFromPath(found) : nativeImage.createEmpty();
}

function showMainWindow() {
  if (!win || win.isDestroyed()) {
    createWindow();
    return;
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  if (isWin) {
    try { win.setAlwaysOnTop(true); win.setAlwaysOnTop(false); win.moveTop(); } catch (e) {}
  }
}

function createTray() {
  if (tray || process.env.LARASAM_SHOT) return;
  try {
    tray = new Tray(trayIcon());
    tray.setToolTip('LaraSam');
    const menu = Menu.buildFromTemplate([
      { label: 'Open LaraSam', click: () => showMainWindow() },
      { type: 'separator' },
      {
        label: 'Start all services',
        click: async () => {
          try {
            await supervisor.startAll();
            await createDatabasesForAllSites();
            await pushState();
          } catch (e) {}
        },
      },
      {
        label: 'Stop all services',
        click: async () => {
          try {
            await supervisor.stopAll();
            await pushState();
          } catch (e) {}
        },
      },
      { type: 'separator' },
      {
        label: 'Quit LaraSam',
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]);
    tray.setContextMenu(menu);
    tray.on('click', () => {
      if (win && win.isVisible() && !win.isMinimized()) win.hide();
      else showMainWindow();
    });
    tray.on('double-click', () => showMainWindow());
  } catch (e) {}
}

function createWindow() {
  win = new BrowserWindow({
    width: 1320,
    height: 820,
    minWidth: 1120,
    minHeight: 700,
    backgroundColor: '#0b0d10',
    show: false,
    frame: false,
    titleBarStyle: 'hidden',
    icon: brandIcon(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => {
    win.show();
    win.focus();
    if (isWin) {
      // Bring the window to the foreground, otherwise Windows swallows the
      // first click on any control while it activates the window.
      try { win.setAlwaysOnTop(true); win.setAlwaysOnTop(false); win.moveTop(); } catch (e) {}
    }
  });

  if (process.env.LARASAM_SHOT) {
    win.webContents.on('did-finish-load', () => {
      if (process.env.LARASAM_SHOW_NEWSITE) {
        setTimeout(async () => {
          try {
            await win.webContents.executeJavaScript('newSiteModal()');
            if (process.env.LARASAM_SHOW_NEWSITE === 'new') {
              setTimeout(() => {
                try { win.webContents.executeJavaScript('(document.getElementById("modeNew")||{click(){}}).click()'); } catch (e) {}
              }, 500);
            }
          } catch (e) {}
        }, 900);
      }
      if (process.env.LARASAM_SHOW_DB) {
        setTimeout(async () => {
          try {
            await win.webContents.executeJavaScript('openDatabase("dawaya")');
            if (process.env.LARASAM_SHOW_DB_TABLE) {
              setTimeout(() => {
                try { win.webContents.executeJavaScript('(document.querySelector("[data-table]")||{click(){}}).click()'); } catch (e) {}
              }, 800);
            }
          } catch (e) {}
        }, 900);
      }
      if (process.env.LARASAM_SHOW_SETUP) {
        setTimeout(() => { try { win.webContents.executeJavaScript('setupModal()'); } catch (e) {} }, 900);
      }
      setTimeout(async () => {
        try {
          const img = await win.webContents.capturePage();
          fs.writeFileSync(process.env.LARASAM_SHOT, img.toPNG());
          console.log('screenshot written to ' + process.env.LARASAM_SHOT);
        } catch (e) { console.error('screenshot failed', e); }
        app.exit(0);
      }, parseInt(process.env.LARASAM_SHOT_DELAY || '2500', 10));
    });
  }
  win.on('close', (event) => {
    if (!isQuitting && !process.env.LARASAM_SHOT && tray) {
      event.preventDefault();
      win.hide();
    }
  });
  win.on('closed', () => { win = null; });
}

function serviceView(list) {
  return list.map((s) => Object.assign({}, s));
}

async function fullState() {
  const s = settings();
  const services = await supervisor.snapshot();
  const activeSite = s.sites.find((x) => x.id === s.activeSiteId) || s.sites[0] || null;
  return {
    settings: {
      tld: s.tld,
      httpPort: s.httpPort,
      mysqlPort: s.mysqlPort,
      redisPort: s.redisPort,
      projectsRoot: s.projectsRoot || '',
      setupDone: s.setupDone,
      webServer: s.webServer || 'nginx',
    },
    sites: s.sites,
    activeSiteId: activeSite ? activeSite.id : null,
    activeSite: activeSite,
    activeSitePin: activeSite ? detectPinnedPhp(activeSite.folder) : null,
    vhost: activeSite ? vhosts.preview(activeSite, s, runtimes.installedPhp()) : '',
    hostsApplied: activeSite ? hosts.currentEntries().join('\n').includes(activeSite.domain) : false,
    services,
    workers: workers ? workers.snapshot() : {},
    tunnels: tunnels ? tunnels.snapshot() : {},
    mailpit: { smtpPort: s.mailpitSmtpPort || 1025, uiPort: s.mailpitUiPort || 8025 },
    php: { installed: runtimes.installedPhp(), available: Object.keys(PHP_BUILDS).map((k) => ({ minor: k, version: PHP_BUILDS[k].version })) },
    catalog: Object.keys(CATALOG).map((k) => ({ id: k, label: CATALOG[k].label, version: CATALOG[k].version, sizeMB: CATALOG[k].sizeMB, installed: runtimes.stateOf(k) === 'ready', state: runtimes.stateOf(k) })),
    elevation: hosts.isElevated(),
    ssl: ssl.status(),
    paths: { data: paths.data, runtime: paths.runtime, root: paths.root },
    hostsFile: hosts.hostsFile(),
    previousInstall: findPreviousInstall(),
  };
}

async function pushState() { send('state:changed', await fullState()); }

/* ------------------------------------------------------------------ */

ipcMain.handle('state:get', async () => fullState());

ipcMain.handle('service:start', async (e, id) => {
  try {
    const r = await supervisor.start(id);
    if (id === 'mysql') await createDatabasesForAllSites();
    await pushState();
    return { ok: true, result: r };
  } catch (err) {
    await pushState();
    return { ok: false, message: err.message, portOwner: err.portOwner || null };
  }
});

ipcMain.handle('pma:refresh', async () => {
  if (!pma.installed()) return { ok: false, message: 'phpMyAdmin is not installed' };
  pma.writeConfig(settings());
  return { ok: true };
});

ipcMain.handle('web:set', async (e, server) => {
  const next = server === 'apache' ? 'apache' : 'nginx';
  const current = settings();
  if ((current.webServer || 'nginx') === next) return { ok: true, server: next };
  const wasRunning = await supervisor.isRunning('nginx');
  if (wasRunning) {
    try { await supervisor.stopWebServer(); } catch (err) {}
  }
  store.patch({ webServer: next });
  try { vhosts.writeAll(settings(), runtimes.installedPhp()); } catch (err) {}
  let started = false;
  if (wasRunning) {
    try {
      const r = await supervisor.start('nginx');
      started = !!(r && r.ok);
    } catch (err) {
      await pushState();
      return { ok: false, message: err.message, server: next };
    }
  }
  await pushState();
  return { ok: true, server: next, restarted: started };
});

ipcMain.handle('service:stopPort', async (e, id) => {
  const r = await supervisor.stopPort(id);
  await pushState();
  return r;
});

ipcMain.handle('service:stop', async (e, id) => {
  try {
    const r = await supervisor.stop(id);
    await pushState();
    return { ok: true, result: r };
  } catch (err) {
    await pushState();
    return { ok: false, message: err.message };
  }
});

async function createDatabasesForAllSites() {
  if (!(await supervisor.isRunning('mysql'))) return 0;
  let made = 0;
  for (const site of settings().sites) {
    if (await createDatabaseIfPossible(site)) made++;
  }
  return made;
}

ipcMain.handle('services:startAll', async () => {
  const r = await supervisor.startAll();
  await createDatabasesForAllSites();
  await pushState();
  return r;
});

ipcMain.handle('services:stopAll', async () => {
  const r = await supervisor.stopAll();
  await pushState();
  return r;
});

ipcMain.handle('site:select', async (e, id) => {
  store.patch({ activeSiteId: id });
  const s = settings();
  const site = s.sites.find((x) => x.id === id);
  if (site && syncPinnedPhpForSite(site, runtimes.installedPhp())) {
    store.save();
    vhosts.writeAll(s, runtimes.installedPhp());
    if (await supervisor.isRunning('nginx')) await supervisor.reloadNginx();
  }
  await pushState();
  return true;
});

ipcMain.handle('site:inspectFolder', async (e, folder) => {
  if (!folder || !fs.existsSync(folder)) return { ok: false };
  return {
    ok: true,
    docroot: detectDocroot(folder),
    framework: detectFramework(folder),
    phpPin: detectPinnedPhp(folder),
  };
});

ipcMain.handle('site:pinPhp', async (e, id) => {
  const s = settings();
  const site = s.sites.find((x) => x.id === id);
  if (!site) return { ok: false, message: 'Site not found' };
  const r = writePhpVersionFile(site.folder, site.php || '8.3');
  if (r.ok) await pushState();
  return r;
});

async function addSite(payload) {
  const s = settings();
  const folder = payload.folder;
  if (!folder || !fs.existsSync(folder)) return { ok: false, message: 'Folder does not exist: ' + folder };
  const base = slug(payload.name || path.basename(folder));
  if (s.sites.some((x) => x.name === base)) return { ok: false, message: 'A site named ' + base + ' already exists' };
  const installed = runtimes.installedPhp();
  const detected = detectPinnedPhp(folder);
  const autoPhp = detected && (!installed.length || installed.includes(detected.minor)) ? detected.minor : null;
  const site = makeSite({
    name: base,
    folder,
    domain: (payload.name ? slug(payload.name) : base) + '.' + (s.tld || 'test'),
    php: payload.php || autoPhp || (installed[0] || '8.3'),
    docroot: payload.docroot || detectDocroot(folder),
    framework: detectFramework(folder),
    database: payload.database || dbName(base),
  });
  s.sites.push(site);
  s.activeSiteId = site.id;
  store.save();
  vhosts.writeAll(s, runtimes.installedPhp());
  const hostResult = hosts.applyHosts(s.sites);
  if (s.sites.length && await supervisor.isRunning('nginx')) await supervisor.reloadNginx();
  await createDatabaseIfPossible(site);
  await pushState();
  return { ok: true, site, hosts: hostResult };
}

ipcMain.handle('site:create', async (e, payload) => addSite(payload));

ipcMain.handle('site:update', async (e, payload) => {
  const s = settings();
  const site = s.sites.find((x) => x.id === payload.id);
  if (!site) return { ok: false, message: 'Site not found' };
  Object.assign(site, payload.changes || {});
  store.save();
  vhosts.writeAll(s, runtimes.installedPhp());
  hosts.applyHosts(s.sites);
  if (await supervisor.isRunning('nginx')) await supervisor.reloadNginx();
  await pushState();
  return { ok: true, site };
});

ipcMain.handle('site:delete', async (e, id) => {
  const s = settings();
  const site = s.sites.find((x) => x.id === id);
  if (!site) return { ok: false, message: 'Site not found' };
  s.sites = s.sites.filter((x) => x.id !== id);
  if (s.activeSiteId === id) s.activeSiteId = s.sites[0] ? s.sites[0].id : null;
  store.save();
  vhosts.writeAll(s, runtimes.installedPhp());
  hosts.applyHosts(s.sites);
  if (await supervisor.isRunning('nginx')) await supervisor.reloadNginx();
  await pushState();
  return { ok: true, removed: site.domain };
});

ipcMain.handle('site:openSite', async (e, id) => {
  const s = settings();
  const site = s.sites.find((x) => x.id === id);
  if (!site) return { ok: false, message: 'Site not found' };
  const running = await supervisor.isRunning('nginx');
  if (!running) return { ok: false, message: 'The web server is stopped. Start it first.' };
  const url = (site.ssl ? 'https://' : 'http://') + site.domain;
  await shell.openExternal(url);
  return { ok: true, url };
});

ipcMain.handle('pma:open', async () => {
  const s = settings();
  const installed = runtimes.installedPhp();
  const php = installed[0];
  if (!php) return { ok: false, message: 'Install a PHP version first: phpMyAdmin is a PHP application.' };
  try {
    await pma.ensure(s);
  } catch (err) {
    return { ok: false, message: 'Could not install phpMyAdmin: ' + err.message };
  }
  const fresh = pma.siteFor(s, php);
  const sites = s.sites.slice();
  const existing = sites.find((x) => x.domain === pma.DOMAIN);
  if (existing) {
    Object.assign(existing, { folder: fresh.folder, docroot: '.', php, framework: fresh.framework, system: true });
  } else {
    sites.push(fresh);
  }
  store.patch({ sites });
  try { vhosts.writeAll(settings(), runtimes.installedPhp()); } catch (err) {}

  // The name has to resolve before a browser is opened at it, so the hosts
  // entry is written and then read back on every press, not only on creation.
  let hostResult = { ok: true, message: '' };
  try {
    hostResult = hosts.applyHosts(settings().sites) || { ok: true };
  } catch (err) {
    hostResult = { ok: false, message: err.message };
  }
  const hostLine = '127.0.0.1 ' + pma.DOMAIN;
  const resolved = hosts.currentEntries().some((line) => line.includes(pma.DOMAIN));
  if (!resolved) {
    await pushState();
    return {
      ok: false,
      needsHosts: true,
      domain: pma.DOMAIN,
      hostsFile: hosts.hostsFile(),
      hostLine,
      message: 'phpMyAdmin is installed and its site is set up, but Windows hosts could not be updated' +
        (hostResult.message ? ': ' + hostResult.message : '') +
        '. Add this line to ' + hosts.hostsFile() + ' by hand, then press phpMyAdmin again: ' + hostLine,
    };
  }

  const running = await supervisor.isRunning('nginx');
  if (running) { try { await supervisor.reloadNginx(); } catch (err) {} }
  await pushState();
  if (!running) return { ok: false, message: 'phpMyAdmin is set up. Start the web server, then press it again.', domain: pma.DOMAIN };
  const url = 'http://' + pma.DOMAIN + '/';
  await shell.openExternal(url);
  return { ok: true, url, domain: pma.DOMAIN, php };
});

ipcMain.handle('site:openFolder', async (e, id) => {
  const s = settings();
  const site = s.sites.find((x) => x.id === id);
  if (!site) return { ok: false, message: 'Site not found' };
  const target = docrootPath(site);
  if (!fs.existsSync(target)) return { ok: false, message: 'Folder does not exist: ' + target };
  await shell.openPath(target);
  return { ok: true, path: target };
});

ipcMain.handle('site:openVscode', async (e, id) => {
  const s = settings();
  const site = s.sites.find((x) => x.id === id);
  if (!site) return { ok: false, message: 'Site not found' };
  const target = site.folder && fs.existsSync(site.folder) ? site.folder : docrootPath(site);
  if (!target || !fs.existsSync(target)) return { ok: false, message: 'Folder does not exist: ' + target };
  try {
    if (isWin) {
      const candidates = [
        process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code', 'Code.exe') : '',
        path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft VS Code', 'Code.exe'),
        process.env['ProgramFiles(x86)'] ? path.join(process.env['ProgramFiles(x86)'], 'Microsoft VS Code', 'Code.exe') : '',
      ].filter(Boolean);
      const exe = candidates.find((p) => fs.existsSync(p));
      if (exe) {
        const child = spawn(exe, [target], { detached: true, stdio: 'ignore', windowsHide: false });
        child.on('error', () => {});
        child.unref();
        return { ok: true, path: target };
      }
      const comspec = process.env.ComSpec || path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
      const child = spawn(comspec, ['/c', 'code', target], { detached: true, stdio: 'ignore', windowsHide: true });
      child.on('error', () => {});
      child.unref();
      return { ok: true, path: target };
    }
    const child = spawn('code', [target], { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
    return { ok: true, path: target };
  } catch (err) {
    return { ok: false, message: 'Could not open VS Code: ' + err.message };
  }
});

ipcMain.handle('site:openConfig', async (e, id) => {
  const s = settings();
  const site = s.sites.find((x) => x.id === id);
  if (!site) return { ok: false, message: 'Site not found' };
  const dir = s.webServer === 'apache' ? paths.apache.sites : paths.nginx.sites;
  const file = path.join(dir, site.domain + '.conf');
  if (!fs.existsSync(file)) return { ok: false, message: 'Config not written yet: ' + file };
  const err = await shell.openPath(file);
  if (err) return { ok: false, message: err };
  return { ok: true, path: file };
});

ipcMain.handle('site:openTerminal', async (e, id) => {
  const s = settings();
  const site = s.sites.find((x) => x.id === id);
  if (!site) return { ok: false, message: 'Site not found' };
  const cwd = site.folder && fs.existsSync(site.folder) ? site.folder : docrootPath(site);
  if (!cwd || !fs.existsSync(cwd)) return { ok: false, message: 'Folder does not exist: ' + cwd };
  const installed = runtimes.installedPhp();
  const minor = (site.php && installed.includes(site.php)) ? site.php : (installed[0] || '');
  const extraPaths = [];
  if (minor) {
    const phpDir = runtimes.phpDir(minor);
    if (fs.existsSync(phpDir)) extraPaths.push(phpDir);
  }
  const mysqlBinDir = path.join(RUNTIME, 'mysql', 'bin');
  if (fs.existsSync(mysqlBinDir)) extraPaths.push(mysqlBinDir);
  const env = Object.assign({}, process.env);
  if (extraPaths.length) {
    const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') || (isWin ? 'Path' : 'PATH');
    env[pathKey] = extraPaths.join(path.delimiter) + path.delimiter + (env[pathKey] || '');
  }
  try {
    if (isWin) {
      const comspec = process.env.ComSpec || path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
      const title = 'LaraSam - ' + site.domain + (minor ? ' (PHP ' + minor + ')' : '');
      const child = spawn(comspec, ['/c', 'start', title, 'powershell.exe', '-NoExit'], {
        cwd,
        env,
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.on('error', () => {});
      child.unref();
    } else {
      const child = spawn(process.env.SHELL || 'bash', [], { cwd, env, detached: true, stdio: 'ignore' });
      child.on('error', () => {});
      child.unref();
    }
    return { ok: true, cwd, php: minor };
  } catch (err) {
    return { ok: false, message: err.message };
  }
});

ipcMain.handle('dialog:pickFolder', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
  if (r.canceled || !r.filePaths.length) return null;
  return r.filePaths[0];
});

ipcMain.handle('projects:scan', async () => {
  const s = settings();
  const root = s.projectsRoot;
  if (!root || !fs.existsSync(root)) return { ok: false, message: 'Projects folder is not set or does not exist' };
  const found = [];
  for (const name of fs.readdirSync(root)) {
    const full = path.join(root, name);
    let stat;
    try { stat = fs.statSync(full); } catch (e) { continue; }
    if (!stat.isDirectory()) continue;
    if (name.startsWith('.') || name === 'vendor' || name === 'node_modules') continue;
    const isProject = ['composer.json', 'artisan', 'index.php', 'wp-config.php'].some((f) => fs.existsSync(path.join(full, f)));
    if (!isProject) continue;
    found.push({
      name,
      folder: full,
      framework: detectFramework(full),
      docroot: detectDocroot(full),
      php: guessPhp(full),
      database: dbName(name),
    });
  }
  return { ok: true, found };
});

function guessPhp(folder) {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(folder, 'composer.json'), 'utf8'));
    const req = String((c.require || {}).php || '');
    const m = req.match(/8\.([1-4])/);
    if (m) return '8.' + m[1];
  } catch (e) {}
  return '8.3';
}

ipcMain.handle('projects:addAll', async (e, projects) => {
  const s = settings();
  let added = 0;
  for (const p of projects || []) {
    if (s.sites.some((x) => path.resolve(x.folder) === path.resolve(p.folder))) continue;
    const site = makeSite({
      name: p.name, folder: p.folder, php: p.php, docroot: p.docroot,
      framework: p.framework, database: p.database, domain: slug(p.name) + '.' + (s.tld || 'test'),
    });
    s.sites.push(site);
    added++;
  }
  if (added) {
    store.save();
    vhosts.writeAll(s, runtimes.installedPhp());
    hosts.applyHosts(s.sites);
    if (await supervisor.isRunning('nginx')) await supervisor.reloadNginx();
    for (const site of s.sites) await createDatabaseIfPossible(site);
  }
  await pushState();
  return { ok: true, added };
});

ipcMain.handle('settings:set', async (e, patch) => {
  const s = settings();
  Object.assign(s, patch);
  store.save();
  vhosts.writeAll(s, runtimes.installedPhp());
  await pushState();
  return true;
});

ipcMain.handle('ssl:status', async () => ssl.status());

ipcMain.handle('ssl:trust', async () => {
  const r = ssl.trustCA();
  await pushState();
  return r;
});

ipcMain.handle('ssl:untrust', async () => {
  const r = ssl.untrustCA();
  await pushState();
  return r;
});

ipcMain.handle('ssl:enable', async (e, id) => {
  const s = settings();
  const site = s.sites.find((x) => x.id === id);
  if (!site) return { ok: false, message: 'Site not found' };
  try {
    ssl.issue(site.domain);
  } catch (err) {
    return { ok: false, message: 'Could not create the certificate: ' + err.message };
  }
  site.ssl = true;
  store.save();
  vhosts.writeAll(s, runtimes.installedPhp());
  if (await supervisor.isRunning('nginx')) await supervisor.reloadNginx();
  await pushState();
  const st = ssl.status();
  return { ok: true, trusted: st.trusted, needsTrust: !st.trusted };
});

ipcMain.handle('ssl:disable', async (e, id) => {
  const s = settings();
  const site = s.sites.find((x) => x.id === id);
  if (!site) return { ok: false, message: 'Site not found' };
  site.ssl = false;
  store.save();
  ssl.remove(site.domain);
  vhosts.writeAll(s, runtimes.installedPhp());
  if (await supervisor.isRunning('nginx')) await supervisor.reloadNginx();
  await pushState();
  return { ok: true };
});

ipcMain.handle('hosts:apply', async () => {
  const s = settings();
  const r = hosts.applyHosts(s.sites);
  await pushState();
  return r;
});

ipcMain.handle('runtime:install', async (e, id) => {
  try {
    await runtimes.install(id);
    await pushState();
    return { ok: true };
  } catch (err) {
    return { ok: false, message: err.message };
  }
});

ipcMain.handle('php:diagnostics', async (e, minor) => supervisor.phpDiagnostics(minor));

ipcMain.handle('php:install', async (e, minor) => {
  try {
    await runtimes.install('php', minor);
    const s = settings();
    vhosts.writeAll(s, runtimes.installedPhp());
    if (await supervisor.isRunning('php')) {
      await supervisor.stop('php');
      await supervisor.start('php');
      if (await supervisor.isRunning('nginx')) await supervisor.reloadNginx();
    }
    await pushState();
    return { ok: true };
  } catch (err) {
    return { ok: false, message: err.message };
  }
});

ipcMain.handle('php:remove', async (e, minor) => {
  const s = settings();
  const used = s.sites.filter((x) => x.php === minor).length;
  if (used > 0) return { ok: false, message: 'PHP ' + minor + ' is used by ' + used + ' site(s). Change them first.' };
  await supervisor.stop('php');
  await runtimes.remove('php', minor);
  await pushState();
  return { ok: true };
});

ipcMain.handle('logs:get', async () => watcher.entries.slice(-1200));
ipcMain.handle('logs:clear', async () => { watcher.clear(); return true; });

ipcMain.handle('db:credentials', async (e, siteId) => {
  const s = settings();
  const site = s.sites.find((x) => x.id === siteId);
  const port = s.mysqlPort || 3306;
  return {
    host: '127.0.0.1',
    port,
    user: 'root',
    password: '',
    database: site ? site.database : '',
    env: [
      'DB_CONNECTION=mysql',
      'DB_HOST=127.0.0.1',
      'DB_PORT=' + port,
      'DB_DATABASE=' + (site ? site.database : 'your_database'),
      'DB_USERNAME=root',
      'DB_PASSWORD=',
    ].join('\n'),
  };
});

ipcMain.handle('clipboard:write', async (e, text) => {
  require('electron').clipboard.writeText(String(text || ''));
  return true;
});

ipcMain.handle('shell:openExternal', async (e, url) => {
  const s = String(url || '').trim();
  if (!/^https?:\/\//i.test(s)) return { ok: false, message: 'Invalid URL' };
  await shell.openExternal(s);
  return { ok: true };
});

ipcMain.handle('db:databases', async () => db.databases(settings()));
ipcMain.handle('db:tables', async (e, database) => db.tables(settings(), database));
ipcMain.handle('db:rows', async (e, payload) => db.rows(settings(), payload.database, payload.table, payload.limit, payload.offset));
ipcMain.handle('db:query', async (e, payload) => db.query(settings(), payload.database, payload.sql));
ipcMain.handle('dialog:pickSql', async () => {
  const r = await dialog.showOpenDialog(win, {
    properties: ['openFile'],
    filters: [{ name: 'SQL files', extensions: ['sql'] }, { name: 'All files', extensions: ['*'] }],
  });
  if (r.canceled || !r.filePaths.length) return null;
  return r.filePaths[0];
});
ipcMain.handle('dialog:saveSql', async (e, defaultName) => {
  const r = await dialog.showSaveDialog(win, {
    defaultPath: (defaultName || 'database') + '.sql',
    filters: [{ name: 'SQL files', extensions: ['sql'] }],
  });
  if (r.canceled || !r.filePath) return null;
  return r.filePath;
});
ipcMain.handle('db:importSql', async (e, payload) => db.importSql(settings(), payload.database, payload.filePath));
ipcMain.handle('db:exportSql', async (e, payload) => db.exportSql(settings(), payload.database, payload.outFilePath));

ipcMain.handle('migrate:detect', async () => migrate.detectSources());
ipcMain.handle('migrate:detectDb', async () => migrate.detectMysqlSources());
ipcMain.handle('migrate:startTempDb', async (e, payload) => migrate.startTempMysql(payload && payload.sourceId, payload && payload.password));
ipcMain.handle('migrate:stopTempDb', async () => migrate.stopTempMysql());
ipcMain.handle('migrate:scan', async (e, folder) => migrate.scanFolder(folder, settings().sites));
ipcMain.handle('migrate:probeDb', async (e, conn) => migrate.probeRemoteMysql(conn));
ipcMain.handle('migrate:transferDb', async (e, payload) => {
  if (!(await supervisor.isRunning('mysql'))) {
    return { ok: false, message: 'Start LaraSam MySQL first so databases can be imported into it.' };
  }
  return migrate.transferDatabases(payload, settings(), (p) => send('migrate:progress', p));
});

ipcMain.handle('env:pathStatus', async () => envpath.status(runtimes));
ipcMain.handle('env:pathEnable', async (e, minor) => envpath.enable(runtimes, minor));
ipcMain.handle('env:pathDisable', async () => envpath.disable());

ipcMain.handle('mailpit:open', async () => {
  const s = settings();
  const running = await supervisor.isRunning('mailpit');
  if (!running) return { ok: false, message: 'Mailpit is stopped. Start it from the Services sidebar first.' };
  const url = 'http://127.0.0.1:' + (s.mailpitUiPort || 8025);
  await shell.openExternal(url);
  return { ok: true, url };
});

ipcMain.handle('mailpit:env', async () => {
  const s = settings();
  const text = [
    'MAIL_MAILER=smtp',
    'MAIL_HOST=127.0.0.1',
    'MAIL_PORT=' + (s.mailpitSmtpPort || 1025),
    'MAIL_USERNAME=null',
    'MAIL_PASSWORD=null',
    'MAIL_ENCRYPTION=null',
  ].join('\n');
  require('electron').clipboard.writeText(text);
  return { ok: true, text };
});

ipcMain.handle('worker:start', async (e, payload) => {
  const s = settings();
  const site = s.sites.find((x) => x.id === payload.siteId);
  if (!site) return { ok: false, message: 'Site not found' };
  const r = workers.start(site, payload.kind);
  await pushState();
  return r;
});
ipcMain.handle('worker:stop', async (e, payload) => {
  const r = workers.stop(payload.siteId, payload.kind);
  await pushState();
  return r;
});
ipcMain.handle('worker:stopSite', async (e, siteId) => {
  const r = workers.stopSite(siteId);
  await pushState();
  return r;
});

ipcMain.handle('tunnel:start', async (e, siteId) => {
  const s = settings();
  const site = s.sites.find((x) => x.id === siteId);
  if (!site) return { ok: false, message: 'Site not found' };
  if (!(await supervisor.isRunning('nginx'))) {
    return { ok: false, message: 'Start the web server (Nginx or Apache) first before sharing a site.' };
  }
  const r = await tunnels.start(site, s);
  await pushState();
  return r;
});
ipcMain.handle('tunnel:stop', async (e, siteId) => {
  const r = tunnels.stop(siteId);
  await pushState();
  return r;
});

ipcMain.handle('php:configGet', async (e, minor) => supervisor.getPhpConfig(minor));
ipcMain.handle('php:configSave', async (e, payload) => {
  const minor = payload && payload.minor;
  if (!minor) return { ok: false, message: 'Missing PHP version' };
  const s = settings();
  const all = Object.assign({}, s.phpSettings || {});
  all[minor] = {
    memory_limit: String(payload.memory_limit || '512M').trim(),
    upload_max_filesize: String(payload.upload_max_filesize || '128M').trim(),
    post_max_size: String(payload.post_max_size || '128M').trim(),
    max_execution_time: String(payload.max_execution_time || '300').trim(),
    extensions: Array.isArray(payload.extensions) ? payload.extensions : [],
    xdebug: !!payload.xdebug,
  };
  store.patch({ phpSettings: all });
  supervisor.ensurePhpIni(minor);
  let restarted = false;
  if (await supervisor.isRunning('php')) {
    try {
      await supervisor.stop('php');
      await supervisor.start('php');
      restarted = true;
    } catch (err) {
      return { ok: false, message: 'Saved php.ini but PHP restart failed: ' + err.message };
    }
  }
  await pushState();
  return { ok: true, restarted };
});

ipcMain.handle('laravel:readEnv', async (e, siteId) => {
  const site = settings().sites.find((x) => x.id === siteId);
  if (!site) return { ok: false, message: 'Site not found' };
  return laravel.readEnv(site.folder);
});
ipcMain.handle('laravel:writeEnv', async (e, payload) => {
  const site = settings().sites.find((x) => x.id === payload.siteId);
  if (!site) return { ok: false, message: 'Site not found' };
  return laravel.writeEnv(site.folder, payload.content);
});
ipcMain.handle('laravel:syncEnv', async (e, siteId) => {
  const s = settings();
  const site = s.sites.find((x) => x.id === siteId);
  if (!site) return { ok: false, message: 'Site not found' };
  return laravel.syncEnv(site, s);
});
ipcMain.handle('laravel:action', async (e, payload) => {
  const site = settings().sites.find((x) => x.id === payload.siteId);
  if (!site) return { ok: false, message: 'Site not found' };
  return laravel.runAction(site, runtimes, payload.actionId, (entry) => {
    try { watcher.entries.push(entry); if (watcher.entries.length > 1200) watcher.entries.shift(); } catch (err) {}
    send('log:entry', entry);
  });
});

ipcMain.handle('snap:list', async (e, database) => snapshots.list(database));
ipcMain.handle('snap:create', async (e, payload) => snapshots.create(settings(), payload.database, payload.label));
ipcMain.handle('snap:restore', async (e, payload) => snapshots.restore(settings(), payload.database, payload.file));
ipcMain.handle('snap:remove', async (e, payload) => snapshots.remove(payload.database, payload.file));

ipcMain.handle('dumps:get', async () => (dumpServer ? dumpServer.dumps : []));
ipcMain.handle('dumps:clear', async () => { if (dumpServer) dumpServer.clear(); return true; });
ipcMain.handle('dumps:helper', async () => ({
  port: dumpServer ? dumpServer.port : 23517,
  snippet: dumpServer ? dumpServer.phpHelperSnippet() : '',
}));

ipcMain.handle('mcp:config', async () => {
  const scriptPath = path.join(__dirname, 'mcp-server.js');
  const snippet = JSON.stringify({
    mcpServers: {
      larasam: {
        command: 'node',
        args: [scriptPath],
        env: { LARASAM_ROOT: paths.root },
      },
    },
  }, null, 2);
  return { ok: true, scriptPath, root: paths.root, snippet };
});

ipcMain.handle('app:checkUpdate', async () => updater.checkForUpdates());

ipcMain.handle('project:create', async (e, payload) => {
  const name = slug(payload.name || '');
  if (!name) return { ok: false, message: 'Give the project a name' };
  const parent = payload.parent;
  if (!parent || !fs.existsSync(parent)) return { ok: false, message: 'Parent folder does not exist: ' + parent };
  const folder = path.join(parent, name);
  const minor = payload.php || runtimes.installedPhp()[0] || '8.3';
  const versionDir = runtimes.phpDir(minor);
  const log = (line) => send('project:log', { line });
  try {
    await projects.createLaravel({ folder, versionDir, onLine: log });
  } catch (err) {
    return { ok: false, message: err.message };
  }
  return addSite({ name, folder, php: minor, docroot: 'public' });
});

ipcMain.handle('db:info', async () => {
  const s = settings();
  const running = await supervisor.isRunning('mysql');
  return { running, port: s.mysqlPort, host: '127.0.0.1' };
});

ipcMain.handle('window:minimize', async () => { if (win) win.minimize(); });
ipcMain.handle('window:maximize', async () => { if (win) { win.isMaximized() ? win.unmaximize() : win.maximize(); } });
ipcMain.handle('window:close', async () => { if (win) win.close(); });

/* ------------------------------------------------------------------ */

function mysqlExe() {
  return process.env.LARASAM_MYSQL_BIN_DIR
    ? path.join(process.env.LARASAM_MYSQL_BIN_DIR, isWin ? 'mysql.exe' : 'mysql')
    : path.join(RUNTIME, 'mysql', 'bin', isWin ? 'mysql.exe' : 'mysql');
}

async function createDatabaseIfPossible(site) {
  if (!(await supervisor.isRunning('mysql'))) return false;
  const exe = mysqlExe();
  if (!fs.existsSync(exe)) return false;
  const s = settings();
  const sql = 'CREATE DATABASE IF NOT EXISTS `' + site.database + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;';
  return new Promise((resolve) => {
    const p = spawn(exe, ['--protocol=tcp', '-h', '127.0.0.1', '-P', String(s.mysqlPort || 3306), '-u', 'root', '-e', sql], { windowsHide: true });
    p.on('close', (code) => resolve(code === 0));
    p.on('error', () => resolve(false));
  });
}

ipcMain.handle('db:createForSite', async (e, id) => {
  const s = settings();
  const site = s.sites.find((x) => x.id === id);
  if (!site) return { ok: false, message: 'Site not found' };
  const ok = await createDatabaseIfPossible(site);
  return ok ? { ok: true, database: site.database } : { ok: false, message: 'MySQL is not running or not installed' };
});

/* ------------------------------------------------------------------ */

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.exit(0);
} else {
  app.on('second-instance', () => {
    showMainWindow();
  });

  app.whenReady().then(async () => {
    bootstrap();
    createTray();
    createWindow();
    watcher.start();
    try { await supervisor.cleanupStale(); } catch (e) {}
    setTimeout(() => pushState().catch(() => {}), 1200);
  });

  app.on('window-all-closed', async () => {
    if (!isQuitting && tray) return;
    try { await supervisor.stopAll(); } catch (e) {}
    app.quit();
  });

  let quitting = false;
  app.on('before-quit', async (event) => {
    isQuitting = true;
    if (quitting) return;
    event.preventDefault();
    quitting = true;
    try { if (tray) { tray.destroy(); tray = null; } } catch (e) {}
    try { if (workers) workers.stopAll(); } catch (e) {}
    try { if (tunnels) tunnels.stopAll(); } catch (e) {}
    try { if (dumpServer) dumpServer.stop(); } catch (e) {}
    try { await migrate.stopTempMysql(); } catch (e) {}
    try { watcher.stop(); } catch (e) {}
    try { await supervisor.stopAll(); } catch (e) {}
    app.exit(0);
  });
}
