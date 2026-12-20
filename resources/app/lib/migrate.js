'use strict';
/**
 * Migration helpers for moving projects and MySQL databases from Laragon,
 * XAMPP, WAMP, Herd, or any other local PHP stack into LaraSam.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const { detectDocroot, detectFramework, detectPinnedPhp, slug, dbName } = require('./sites');
const { bin, runMysql, SYSTEM_SCHEMAS } = require('./db');
const { waitForPort, killTree, slash } = require('./util');

const SKIP_DIRS = new Set([
  'dashboard', 'xampp', 'webalizer', 'img', 'restricted', 'phpmyadmin',
  'node_modules', 'vendor', '.git', '.vscode', 'cgi-bin',
]);

const TEMP_PORT = 33071;
let tempServer = null; // { child, port, source }

function detectSources() {
  const home = os.homedir();
  const candidates = [
    { id: 'laragon-c', label: 'Laragon (C:\\laragon\\www)', tool: 'Laragon', path: 'C:\\laragon\\www' },
    { id: 'laragon-d', label: 'Laragon (D:\\laragon\\www)', tool: 'Laragon', path: 'D:\\laragon\\www' },
    { id: 'laragon-e', label: 'Laragon (E:\\laragon\\www)', tool: 'Laragon', path: 'E:\\laragon\\www' },
    { id: 'xampp-c', label: 'XAMPP (C:\\xampp\\htdocs)', tool: 'XAMPP', path: 'C:\\xampp\\htdocs' },
    { id: 'xampp-d', label: 'XAMPP (D:\\xampp\\htdocs)', tool: 'XAMPP', path: 'D:\\xampp\\htdocs' },
    { id: 'wamp-c', label: 'WampServer (C:\\wamp64\\www)', tool: 'WAMP', path: 'C:\\wamp64\\www' },
    { id: 'herd', label: 'Laravel Herd (' + path.join(home, 'Herd') + ')', tool: 'Herd', path: path.join(home, 'Herd') },
  ];
  return candidates.filter((c) => {
    try { return fs.existsSync(c.path) && fs.statSync(c.path).isDirectory(); } catch (e) { return false; }
  });
}

function readDatadirFromIni(iniFile) {
  try {
    if (!fs.existsSync(iniFile)) return null;
    const text = fs.readFileSync(iniFile, 'utf8');
    const m = text.match(/^\s*datadir\s*=\s*"?([^"\r\n#;]+)"?/im);
    if (!m) return null;
    const dir = path.resolve(m[1].trim());
    return fs.existsSync(dir) ? dir : null;
  } catch (e) {
    return null;
  }
}

function detectMysqlSources() {
  const found = [];
  const drives = ['C:', 'D:', 'E:'];

  for (const drive of drives) {
    // Laragon: <drive>\laragon\bin\mysql\<ver>\bin\mysqld.exe
    const laragonBin = path.join(drive + '\\', 'laragon', 'bin', 'mysql');
    if (fs.existsSync(laragonBin)) {
      try {
        for (const entry of fs.readdirSync(laragonBin, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          const baseDir = path.join(laragonBin, entry.name);
          const mysqld = path.join(baseDir, 'bin', 'mysqld.exe');
          if (!fs.existsSync(mysqld)) continue;
          let dataDir = readDatadirFromIni(path.join(baseDir, 'my.ini'));
          if (!dataDir) {
            const dataRoot = path.join(drive + '\\', 'laragon', 'data');
            if (fs.existsSync(dataRoot)) {
              const dirs = fs.readdirSync(dataRoot, { withFileTypes: true })
                .filter((d) => d.isDirectory() && /^mysql/i.test(d.name))
                .map((d) => path.join(dataRoot, d.name));
              dataDir = dirs[0] || null;
            }
          }
          if (!dataDir) continue;
          const dumpBin = path.join(baseDir, 'bin', 'mysqldump.exe');
          const adminBin = path.join(baseDir, 'bin', 'mysqladmin.exe');
          found.push({
            id: 'laragon-' + drive[0].toLowerCase() + '-' + entry.name,
            tool: 'Laragon',
            label: 'Laragon (' + entry.name + ')',
            baseDir,
            mysqld,
            mysqldump: fs.existsSync(dumpBin) ? dumpBin : null,
            mysqladmin: fs.existsSync(adminBin) ? adminBin : null,
            dataDir,
            isMariaDb: /mariadb/i.test(entry.name),
          });
        }
      } catch (e) {}
    }

    // XAMPP: <drive>\xampp\mysql\bin\mysqld.exe
    const xamppBase = path.join(drive + '\\', 'xampp', 'mysql');
    const xamppMysqld = path.join(xamppBase, 'bin', 'mysqld.exe');
    const xamppData = path.join(xamppBase, 'data');
    if (fs.existsSync(xamppMysqld) && fs.existsSync(xamppData)) {
      const dumpBin = path.join(xamppBase, 'bin', 'mysqldump.exe');
      const adminBin = path.join(xamppBase, 'bin', 'mysqladmin.exe');
      found.push({
        id: 'xampp-' + drive[0].toLowerCase(),
        tool: 'XAMPP',
        label: 'XAMPP (' + drive + '\\xampp\\mysql)',
        baseDir: xamppBase,
        mysqld: xamppMysqld,
        mysqldump: fs.existsSync(dumpBin) ? dumpBin : null,
        mysqladmin: fs.existsSync(adminBin) ? adminBin : null,
        dataDir: xamppData,
        isMariaDb: true,
      });
    }
  }
  return found;
}

async function stopTempMysql() {
  if (!tempServer) return { ok: true };
  const cur = tempServer;
  tempServer = null;
  try {
    if (cur.source && cur.source.mysqladmin && fs.existsSync(cur.source.mysqladmin)) {
      const p = spawn(cur.source.mysqladmin, [
        '--no-defaults', '--protocol=tcp', '-h', '127.0.0.1', '-P', String(cur.port), '-u', 'root', 'shutdown',
      ], { windowsHide: true, stdio: 'ignore' });
      await new Promise((r) => { p.on('close', r); setTimeout(r, 4000); });
    }
  } catch (e) {}
  try {
    if (cur.child && cur.child.pid) killTree(cur.child.pid);
  } catch (e) {}
  await waitForPort(cur.port, false, 4000);
  return { ok: true };
}

async function startTempMysql(sourceId, password) {
  await stopTempMysql();
  const sources = detectMysqlSources();
  const src = sources.find((s) => s.id === sourceId);
  if (!src) return { ok: false, message: 'MySQL source not found: ' + sourceId };

  const args = [
    '--no-defaults',
    '--basedir=' + slash(src.baseDir),
    '--datadir=' + slash(src.dataDir),
    '--port=' + TEMP_PORT,
    '--bind-address=127.0.0.1',
    '--console',
  ];
  if (!src.isMariaDb) {
    args.push('--mysqlx=0');
  }

  let stderr = '';
  const child = spawn(src.mysqld, args, { cwd: path.dirname(src.mysqld), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stderr.on('data', (d) => { stderr = (stderr + d.toString()).slice(-1200); });
  child.stdout.on('data', (d) => { stderr = (stderr + d.toString()).slice(-1200); });
  child.on('error', () => {});
  tempServer = { child, port: TEMP_PORT, source: src };

  const ready = await waitForPort(TEMP_PORT, true, 22000);
  if (!ready) {
    await stopTempMysql();
    const lines = stderr.split(/\r?\n/).filter((l) => /error|fail|abort/i.test(l)).slice(-3).join(' | ');
    return {
      ok: false,
      message: 'Could not start temporary ' + src.label + ' server on port ' + TEMP_PORT +
        (lines ? ': ' + lines : '. Make sure ' + src.tool + ' MySQL is stopped first so its data files are not locked.'),
    };
  }

  const probe = await probeRemoteMysql({ host: '127.0.0.1', port: TEMP_PORT, user: 'root', password: password || '' });
  if (!probe.ok) {
    return { ok: false, started: true, port: TEMP_PORT, message: probe.message };
  }
  return {
    ok: true,
    port: TEMP_PORT,
    sourceId: src.id,
    label: src.label,
    databases: probe.databases,
  };
}

function scanFolder(root, existingSites) {
  if (!root || !fs.existsSync(root)) return { ok: false, message: 'Folder does not exist: ' + root, projects: [] };
  const existingFolders = new Set((existingSites || []).map((s) => path.resolve(s.folder || '').toLowerCase()));
  const existingNames = new Set((existingSites || []).map((s) => String(s.name || '').toLowerCase()));
  const projects = [];
  let entries = [];
  try { entries = fs.readdirSync(root); } catch (e) { return { ok: false, message: e.message, projects: [] }; }

  for (const name of entries) {
    if (name.startsWith('.') || SKIP_DIRS.has(name.toLowerCase())) continue;
    const full = path.join(root, name);
    try { if (!fs.statSync(full).isDirectory()) continue; } catch (e) { continue; }
    const hasMarker = ['composer.json', 'artisan', 'index.php', 'wp-config.php', 'index.html', 'public'].some((m) => fs.existsSync(path.join(full, m)));
    if (!hasMarker) continue;
    const s = slug(name);
    const detectedPhp = detectPinnedPhp(full);
    projects.push({
      name: s,
      folder: full,
      docroot: detectDocroot(full),
      framework: detectFramework(full),
      database: dbName(s),
      php: detectedPhp ? detectedPhp.minor : null,
      phpSource: detectedPhp ? detectedPhp.source : null,
      alreadyAdded: existingFolders.has(path.resolve(full).toLowerCase()) || existingNames.has(s),
    });
  }
  projects.sort((a, b) => a.name.localeCompare(b.name));
  return { ok: true, root, projects };
}

function remoteArgs(conn) {
  const args = [
    '--no-defaults',
    '--protocol=tcp',
    '-h', String((conn && conn.host) || '127.0.0.1'),
    '-P', String((conn && conn.port) || 3306),
    '-u', String((conn && conn.user) || 'root'),
    '--default-character-set=utf8mb4',
  ];
  if (conn && conn.password) args.push('-p' + String(conn.password));
  return args;
}

function probeRemoteMysql(conn) {
  return new Promise((resolve) => {
    const exe = bin('mysql');
    if (!fs.existsSync(exe)) return resolve({ ok: false, message: 'LaraSam MySQL client is not installed yet. Install MySQL from Runtimes first.' });
    const args = remoteArgs(conn).concat(['--connect-timeout=6', '--batch', '--raw', '-N', '-e', 'SHOW DATABASES']);
    const p = spawn(exe, args, { windowsHide: true });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => { out += d.toString(); });
    p.stderr.on('data', (d) => { err += d.toString(); });
    p.on('error', (e) => resolve({ ok: false, message: e.message }));
    const timer = setTimeout(() => { try { p.kill(); } catch (e) {} }, 12000);
    p.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return resolve({ ok: false, message: (err || 'Could not connect (exit ' + code + ')').trim() });
      const list = out.split(/\r?\n/).map((d) => d.trim()).filter((d) => d && !SYSTEM_SCHEMAS.includes(d.toLowerCase()));
      resolve({ ok: true, databases: list });
    });
  });
}

function pipeOneDatabase(conn, targetSettings, dbNameStr) {
  return new Promise(async (resolve) => {
    const useTempDump = tempServer && Number(conn.port) === tempServer.port && tempServer.source && tempServer.source.mysqldump;
    const dumpExe = useTempDump ? tempServer.source.mysqldump : bin('mysqldump');
    const isMariaDump = !!(useTempDump && tempServer.source.isMariaDb);
    const mysqlExe = bin('mysql');
    if (!fs.existsSync(dumpExe) || !fs.existsSync(mysqlExe)) {
      return resolve({ ok: false, message: 'MySQL client tools are not installed in LaraSam yet' });
    }
    const safeDb = String(dbNameStr).replace(/`/g, '``');
    const mk = await runMysql(targetSettings, 'CREATE DATABASE IF NOT EXISTS `' + safeDb + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;');
    if (!mk.ok) return resolve({ ok: false, message: 'Could not create target database ' + dbNameStr + ': ' + mk.message });

    const dumpFlags = ['--single-transaction', '--routines', '--triggers', '--hex-blob'];
    if (!isMariaDump) dumpFlags.push('--column-statistics=0', '--set-gtid-purged=OFF');
    const dumpArgs = remoteArgs(conn).concat(dumpFlags, [dbNameStr]);
    const loadArgs = [
      '--no-defaults', '--protocol=tcp', '-h', '127.0.0.1', '-P', String(targetSettings.mysqlPort || 3306), '-u', 'root',
      '--default-character-set=utf8mb4', dbNameStr,
    ];

    const dump = spawn(dumpExe, dumpArgs, { windowsHide: true });
    const load = spawn(mysqlExe, loadArgs, { windowsHide: true });
    let dumpErr = '';
    let loadErr = '';
    dump.stderr.on('data', (d) => { dumpErr += d.toString(); });
    load.stderr.on('data', (d) => { loadErr += d.toString(); });
    dump.stdout.pipe(load.stdin);

    let dumpCode = null;
    let loadCode = null;
    let settled = false;
    const finish = () => {
      if (settled || dumpCode === null || loadCode === null) return;
      settled = true;
      if (dumpCode !== 0) return resolve({ ok: false, message: (dumpErr || 'mysqldump exited ' + dumpCode).trim() });
      if (loadCode !== 0) return resolve({ ok: false, message: (loadErr || 'mysql import exited ' + loadCode).trim() });
      resolve({ ok: true, database: dbNameStr });
    };
    dump.on('error', (e) => { if (!settled) { settled = true; try { load.kill(); } catch (k) {} resolve({ ok: false, message: e.message }); } });
    load.on('error', (e) => { if (!settled) { settled = true; try { dump.kill(); } catch (k) {} resolve({ ok: false, message: e.message }); } });
    dump.on('close', (c) => { dumpCode = c; finish(); });
    load.on('close', (c) => { loadCode = c; finish(); });
  });
}

async function transferDatabases(payload, targetSettings, onProgress) {
  const list = Array.isArray(payload && payload.databases) ? payload.databases : [];
  if (!list.length) return { ok: false, message: 'No databases selected' };
  const results = [];
  for (let i = 0; i < list.length; i++) {
    const db = list[i];
    if (onProgress) onProgress({ index: i, total: list.length, database: db, phase: 'running' });
    const r = await pipeOneDatabase(payload, targetSettings, db);
    results.push(Object.assign({ database: db }, r));
    if (onProgress) onProgress({ index: i + 1, total: list.length, database: db, phase: r.ok ? 'done' : 'error', message: r.message || '' });
  }
  const failed = results.filter((r) => !r.ok);
  return {
    ok: failed.length === 0,
    migrated: results.filter((r) => r.ok).map((r) => r.database),
    failed,
    message: failed.length ? failed.length + ' database(s) failed: ' + failed.map((f) => f.database + ' (' + f.message + ')').join('; ') : 'Migrated ' + results.length + ' database(s)',
  };
}

module.exports = {
  detectSources,
  detectMysqlSources,
  startTempMysql,
  stopTempMysql,
  scanFolder,
  probeRemoteMysql,
  transferDatabases,
};
