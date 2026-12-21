'use strict';
const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const { spawn, spawnSync } = require('child_process');
const { EventEmitter } = require('events');
const { paths, RUNTIME, isWin } = require('./config');

// Runtime catalogue. Every URL below was checked reachable at build time.
const CATALOG = {
  nginx: {
    label: 'Nginx',
    version: '1.28.0',
    url: 'https://nginx.org/download/nginx-1.28.0.zip',
    sizeMB: 2,
    dir: 'nginx',
  },
  mysql: {
    label: 'MySQL',
    version: '8.4.3',
    url: 'https://cdn.mysql.com/archives/mysql-8.4/mysql-8.4.3-winx64.zip',
    sizeMB: 250,
    dir: 'mysql',
  },
  apache: {
    label: 'Apache',
    version: '2.4.72',
    url: 'https://www.apachelounge.com/download/VS18/binaries/httpd-2.4.72-261209-Win64-VS18.zip',
    sizeMB: 15,
    dir: 'apache',
  },
  redis: {
    label: 'Redis',
    version: '5.0.14.1',
    url: 'https://github.com/tporadowski/redis/releases/download/v5.0.14.1/Redis-x64-5.0.14.1.zip',
    sizeMB: 3,
    dir: 'redis',
  },
  mailpit: {
    label: 'Mailpit',
    version: '1.21.8',
    url: 'https://github.com/axllent/mailpit/releases/download/v1.21.8/mailpit-windows-amd64.zip',
    sizeMB: 11,
    dir: 'mailpit',
  },
};

const PHP_BUILDS = {
  '8.1': { version: '8.1.34', url: 'https://downloads.php.net/~windows/releases/php-8.1.34-Win32-vs16-x64.zip' },
  '8.2': { version: '8.2.37', url: 'https://downloads.php.net/~windows/releases/php-8.2.37-Win32-vs16-x64.zip' },
  '8.3': { version: '8.3.38', url: 'https://downloads.php.net/~windows/releases/php-8.3.38-Win32-vs16-x64.zip' },
  '8.4': { version: '8.4.29', url: 'https://downloads.php.net/~windows/releases/php-8.4.29-Win32-vs17-x64.zip' },
};

class RuntimeManager extends EventEmitter {
  constructor() {
    super();
    this.active = new Map();
  }

  /* Some archives unpack into a single wrapper folder (nginx-1.28.0/,
     mysql-8.4.3-winx64/). Flatten anything left over from older builds. */
  ensureLayout() {
    for (const id of Object.keys(CATALOG)) {
      const dir = path.join(RUNTIME, CATALOG[id].dir);
      if (fs.existsSync(dir)) {
        flatten(dir);
        normalizeRuntime(id, dir);
      }
    }
    const phpRoot = path.join(RUNTIME, 'php');
    if (fs.existsSync(phpRoot)) {
      for (const v of fs.readdirSync(phpRoot)) {
        const dir = path.join(phpRoot, v);
        if (fs.statSync(dir).isDirectory()) flatten(dir);
      }
    }
  }

  /* ready | partial | missing */
  stateOf(id) {
    if (id === 'php') {
      const versions = this.installedPhp();
      if (versions.length) return 'ready';
      const root = path.join(RUNTIME, 'php');
      if (fs.existsSync(root) && fs.readdirSync(root).length) return 'partial';
      return 'missing';
    }
    const c = CATALOG[id];
    if (!c) return 'missing';
    const bin = this.binPath(id);
    if (bin && fs.existsSync(bin)) return 'ready';
    const dir = path.join(RUNTIME, c.dir);
    if (fs.existsSync(dir) && fs.readdirSync(dir).length) return 'partial';
    return 'missing';
  }

  /* Runs the binary so a truncated or wrong-architecture download shows up
     instead of looking installed. */
  verify(id) {
    const c = CATALOG[id];
    if (!c) return { ok: false, message: 'unknown runtime' };
    const bin = this.binPath(id);
    if (!bin || !fs.existsSync(bin)) {
      const dir = path.join(RUNTIME, c.dir);
      return { ok: false, message: path.basename(EXPECTED_BIN[id] || 'the program') + ' was not found under ' + dir };
    }
    const args = id === 'nginx' ? ['-v'] : id === 'apache' ? ['-v'] : id === 'mysql' ? ['--version'] : id === 'redis' ? ['--version'] : id === 'mailpit' ? ['version'] : ['--version'];
    try {
      const r = spawnSync(bin, args, { windowsHide: true, timeout: 15000, encoding: 'utf8' });
      const text = ((r.stdout || '') + (r.stderr || '')).trim().split(/\r?\n/)[0] || '';
      if (r.error) return { ok: false, message: r.error.message };
      return { ok: true, version: text };
    } catch (e) {
      return { ok: false, message: e.message };
    }
  }

  phpDir(minor) { return path.join(RUNTIME, 'php', PHP_BUILDS[minor] ? PHP_BUILDS[minor].version : minor); }

  installed(id) {
    if (id === 'php') return false;
    const c = CATALOG[id];
    if (!c) return false;
    const exe = this.binPath(id);
    return !!(exe && fs.existsSync(exe));
  }

  installedPhp() {
    return Object.keys(PHP_BUILDS).filter((m) => fs.existsSync(path.join(this.phpDir(m), isWin ? 'php-cgi.exe' : 'php-cgi')));
  }

  binPath(id) {
    const c = CATALOG[id];
    if (!c) return null;
    const base = path.join(RUNTIME, c.dir);
    const wanted = id === 'nginx' ? path.join(base, 'nginx.exe')
      : id === 'mysql' ? path.join(base, 'bin', 'mysqld.exe')
      : id === 'redis' ? path.join(base, 'redis-server.exe')
      : id === 'mailpit' ? path.join(base, isWin ? 'mailpit.exe' : 'mailpit')
      : id === 'apache' ? path.join(base, 'bin', isWin ? 'httpd.exe' : 'httpd')
      : null;
    if (!wanted) return null;
    if (fs.existsSync(wanted)) return wanted;
    const name = path.basename(wanted);
    const found = findFile(base, name, 4);
    return found || wanted;
  }

  async install(id, minor) {
    if (id === 'php') return this.installPhp(minor);
    const c = CATALOG[id];
    if (!c) throw new Error('Unknown runtime: ' + id);
    const target = path.join(RUNTIME, c.dir);
    if (fs.existsSync(target)) {
      try { fs.rmSync(target, { recursive: true, force: true }); } catch (e) {}
    }
    const zip = path.join(RUNTIME, '_downloads', `${id}-${c.version}.zip`);
    fs.mkdirSync(path.dirname(zip), { recursive: true });
    this.emit('progress', { id, phase: 'download', percent: 0 });
    await download(c.url, zip, (pct) => this.emit('progress', { id, phase: 'download', percent: pct }));
    this.emit('progress', { id, phase: 'extract', percent: 0 });
    await extract(zip, target);
    normalizeRuntime(id, target);
    this.emit('progress', { id, phase: 'extract', percent: 100 });
    try { fs.unlinkSync(zip); } catch (e) {}
    const check = this.verify(id);
    if (!check.ok) {
      this.emit('progress', { id, phase: 'error', percent: 100 });
      const hint = id === 'apache'
        ? ' Apache needs the Microsoft Visual C++ 2015-2022 redistributable (x64); without it httpd.exe cannot load its DLLs.'
        : '';
      throw new Error('The ' + c.label + ' files unpacked but the program does not run: ' + check.message + '.' + hint);
    }
    this.emit('progress', { id, phase: 'done', percent: 100 });
    return this.binPath(id);
  }

  async installPhp(minor) {
    const b = PHP_BUILDS[minor];
    if (!b) throw new Error('Unsupported PHP version: ' + minor);
    const target = path.join(RUNTIME, 'php', b.version);
    const zip = path.join(RUNTIME, '_downloads', `php-${b.version}.zip`);
    fs.mkdirSync(path.dirname(zip), { recursive: true });
    this.emit('progress', { id: 'php:' + minor, phase: 'download', percent: 0 });
    await download(b.url, zip, (pct) => this.emit('progress', { id: 'php:' + minor, phase: 'download', percent: pct }));
    this.emit('progress', { id: 'php:' + minor, phase: 'extract', percent: 0 });
    await extract(zip, target);
    this.emit('progress', { id: 'php:' + minor, phase: 'extract', percent: 100 });
    this.emit('progress', { id: 'php:' + minor, phase: 'done', percent: 100 });
    try { fs.unlinkSync(zip); } catch (e) {}
    return target;
  }

  async remove(id, minor) {
    if (id === 'php') {
      const dir = path.join(RUNTIME, 'php', (PHP_BUILDS[minor] || {}).version || minor);
      fs.rmSync(dir, { recursive: true, force: true });
      return true;
    }
    const c = CATALOG[id];
    if (!c) throw new Error('Unknown runtime: ' + id);
    fs.rmSync(path.join(RUNTIME, c.dir), { recursive: true, force: true });
    return true;
  }
}

function download(url, dest, onProgress, redirects) {
  redirects = redirects || 0;
  return new Promise((resolve, reject) => {
    if (redirects > 6) return reject(new Error('Too many redirects'));
    const lib = url.startsWith('https:') ? https : http;
    const req = lib.get(url, { headers: { 'User-Agent': 'LaraSam/0.1' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        const next = new URL(res.headers.location, url).toString();
        return resolve(download(next, dest, onProgress, redirects + 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error('HTTP ' + res.statusCode + ' for ' + url));
      }
      const total = parseInt(res.headers['content-length'] || '0', 10);
      let got = 0;
      const out = fs.createWriteStream(dest);
      let lastPct = -1;
      res.on('data', (chunk) => {
        got += chunk.length;
        if (total > 0) {
          const pct = Math.min(99, Math.floor((got / total) * 100));
          if (pct !== lastPct && onProgress) { lastPct = pct; onProgress(pct); }
        }
      });
      res.pipe(out);
      out.on('finish', () => out.close(() => resolve(dest)));
      out.on('error', reject);
      res.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(120000, () => { req.destroy(new Error('Download timed out')); });
  });
}

function flatten(dir) {
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const files = entries.filter((e) => !e.isDirectory());
    const dirs = entries.filter((e) => e.isDirectory());
    if (files.length === 0 && dirs.length === 1) {
      const inner = path.join(dir, dirs[0].name);
      for (const name of fs.readdirSync(inner)) {
        fs.renameSync(path.join(inner, name), path.join(dir, name));
      }
      try { fs.rmdirSync(inner); } catch (e) {}
      return dir;
    }
  } catch (e) {}
  return dir;
}

/* Where each runtime's program should end up inside its folder. */
const EXPECTED_BIN = {
  nginx: 'nginx.exe',
  apache: path.join('bin', 'httpd.exe'),
  mysql: path.join('bin', 'mysqld.exe'),
  redis: 'redis-server.exe',
  mailpit: 'mailpit.exe',
};

function findFile(dir, name, depth) {
  if (depth < 0) return null;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return null; }
  for (const e of entries) {
    if (e.isFile() && e.name.toLowerCase() === name.toLowerCase()) return path.join(dir, e.name);
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const found = findFile(path.join(dir, e.name), name, depth - 1);
    if (found) return found;
  }
  return null;
}

/* Move everything inside `from` up into `to`, merging folders. */
function moveUp(from, to) {
  let entries = [];
  try { entries = fs.readdirSync(from); } catch (e) { return; }
  for (const name of entries) {
    const src = path.join(from, name);
    const dst = path.join(to, name);
    let isDir = false;
    try { isDir = fs.statSync(src).isDirectory(); } catch (e) {}
    if (fs.existsSync(dst) && isDir) {
      moveUp(src, dst);
    } else if (fs.existsSync(dst)) {
      try { fs.rmSync(src, { force: true }); } catch (e) {}
    } else {
      try { fs.renameSync(src, dst); } catch (e) {}
    }
  }
  try { fs.rmdirSync(from); } catch (e) {}
}

/**
 * Archives unpack in whatever shape their author chose: nginx and mysql use a
 * wrapper folder, Apache Lounge uses Apache24/, and some builds put bin/ one
 * level deeper. Rather than assume a layout, find the program and lift its
 * folder to where the app expects it. Runs after every extract, and again for
 * every runtime at startup so an old install repairs itself.
 */
function normalizeRuntime(id, dir) {
  const want = EXPECTED_BIN[id];
  if (!want) return dir;
  for (let pass = 0; pass < 4; pass++) {
    if (fs.existsSync(path.join(dir, want))) return dir;
    const base = path.basename(want);
    const found = findFile(dir, base, 4);
    if (!found) return dir;
    const rel = path.relative(dir, found).split(path.sep);
    const wantDepth = want.split(path.sep).length;
    const wrapper = path.join(dir, ...rel.slice(0, rel.length - wantDepth));
    if (!wrapper || wrapper === dir) return dir;
    moveUp(wrapper, dir);
  }
  return dir;
}

function extract(zip, target) {
  fs.mkdirSync(target, { recursive: true });
  if (isWin) {
    // Windows 10+ ships bsdtar, which extracts zip archives quickly.
    return run('tar', ['-xf', zip, '-C', target])
      .catch(() => run('powershell.exe', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${zip}' -DestinationPath '${target}' -Force`]))
      .then(() => flatten(target));
  }
  return run('unzip', ['-q', '-o', zip, '-d', target]).then(() => flatten(target));
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => { err += d.toString(); });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(true) : reject(new Error(cmd + ' exited ' + code + ': ' + err.slice(0, 400)))));
  });
}

module.exports = { RuntimeManager, CATALOG, PHP_BUILDS, download, extract, normalizeRuntime, findFile };
