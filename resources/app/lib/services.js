'use strict';
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { EventEmitter } = require('events');
const { paths, RUNTIME, isWin } = require('./config');
const { probePort, waitForPort, killTree, readPid, writePid, sleep, slash } = require('./util');
const { phpPortBase, writeAll } = require('./vhosts');
const apacheConf = require('./apache');

function apacheHomeDir() {
  return process.env.LARASAM_APACHE_HOME || path.join(RUNTIME, 'apache');
}
function apacheBin() {
  return process.env.LARASAM_APACHE_BIN || path.join(apacheHomeDir(), 'bin', isWin ? 'httpd.exe' : 'httpd');
}
function webServer(settings) {
  return settings && settings.webServer === 'apache' ? 'apache' : 'nginx';
}

function nginxHome() { return process.env.LARASAM_NGINX_HOME || path.join(RUNTIME, 'nginx'); }
function nginxBin() { return process.env.LARASAM_NGINX_BIN || path.join(nginxHome(), isWin ? 'nginx.exe' : 'sbin/nginx'); }
function mysqlBin(name) {
  if (process.env.LARASAM_MYSQL_BIN_DIR) return path.join(process.env.LARASAM_MYSQL_BIN_DIR, isWin ? name + '.exe' : name);
  return path.join(RUNTIME, 'mysql', 'bin', isWin ? name + '.exe' : name);
}
function redisBin(name) {
  if (process.env.LARASAM_REDIS_BIN_DIR) return path.join(process.env.LARASAM_REDIS_BIN_DIR, isWin ? name + '.exe' : name);
  return path.join(RUNTIME, 'redis', isWin ? name + '.exe' : name);
}
function mailpitBin() {
  if (process.env.LARASAM_MAILPIT_BIN) return process.env.LARASAM_MAILPIT_BIN;
  return path.join(RUNTIME, 'mailpit', isWin ? 'mailpit.exe' : 'mailpit');
}
function phpBin(versionDir, name) {
  if (process.env.LARASAM_PHP_BIN_DIR) return path.join(process.env.LARASAM_PHP_BIN_DIR, name);
  return path.join(versionDir, isWin ? name + '.exe' : name);
}

function pidsOnPort(port) {
  const pids = new Set();
  try {
    if (isWin) {
      const r = spawnSync('netstat', ['-ano'], { encoding: 'utf8', windowsHide: true, timeout: 8000 });
      for (const line of String(r.stdout || '').split(/\r?\n/)) {
        const parts = line.trim().split(/\s+/);
        if (parts.length >= 5 && /LISTENING/i.test(parts[3]) && parts[1].endsWith(':' + port)) {
          const pid = parseInt(parts[parts.length - 1], 10);
          if (pid && pid !== process.pid) pids.add(pid);
        }
      }
    } else {
      const r = spawnSync('bash', ['-lc', "ss -ltnp 2>/dev/null | grep ':" + port + " '"], { encoding: 'utf8', timeout: 6000 });
      for (const m of String(r.stdout || '').matchAll(/pid=(\d+)/g)) pids.add(parseInt(m[1], 10));
    }
  } catch (e) {}
  return Array.from(pids);
}

function processInfo(pid) {
  if (!pid) return null;
  try {
    if (isWin) {
      const t = spawnSync('tasklist', ['/FI', 'PID eq ' + pid, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true, timeout: 8000 });
      const name = (String(t.stdout || '').match(/"([^"]+)"/) || [])[1] || '';
      let exe = '';
      try {
        const p = spawnSync('powershell.exe', ['-NoProfile', '-Command', '(Get-Process -Id ' + pid + ' -ErrorAction SilentlyContinue).Path'], { encoding: 'utf8', windowsHide: true, timeout: 8000 });
        exe = String(p.stdout || '').trim();
      } catch (e) {}
      return { pid, name, exe };
    }
    // The real binary path, not the command line: needed to tell our own
    // runtime's processes apart from anything else on the port.
    const r = spawnSync('bash', ['-lc', 'readlink -f /proc/' + pid + '/exe 2>/dev/null'], { encoding: 'utf8', timeout: 5000 });
    const exe = String(r.stdout || '').trim();
    const a = spawnSync('bash', ['-lc', 'tr "\\0" " " < /proc/' + pid + '/cmdline 2>/dev/null'], { encoding: 'utf8', timeout: 5000 });
    return { pid, name: exe ? path.basename(exe) : '', exe: exe || String(a.stdout || '').trim() };
  } catch (e) {
    return { pid, name: '', exe: '' };
  }
}

function portOwner(port) {
  const pids = pidsOnPort(port);
  if (!pids.length) return null;
  return processInfo(pids[0]) || { pid: pids[0], name: '', exe: '' };
}

function isOurBinary(exe) {
  if (!exe) return false;
  const norm = String(exe).replace(/\\/g, '/').toLowerCase();
  const root = String(RUNTIME).replace(/\\/g, '/').toLowerCase();
  return norm.indexOf(root) === 0;
}

function killByPort(port) {
  const pids = pidsOnPort(port);
  for (const pid of pids) killTree(pid);
  return pids.length;
}

function pkillPattern(pattern) {
  if (!pattern || isWin) return;
  try { spawnSync('pkill', ['-f', pattern], { timeout: 4000 }); } catch (e) {}
}

function errorLogFromConf(confFile) {
  try {
    const text = fs.readFileSync(confFile, 'utf8');
    const m = text.match(/^\s*error_log\s+"?([^";\r\n]+)"?/m);
    return m ? m[1].trim() : null;
  } catch (e) {
    return null;
  }
}

function fileSize(file) {
  try { return fs.statSync(file).size; } catch (e) { return 0; }
}

/* Only the lines written after the attempt started, so an old alert can never
   be reported as the result of this attempt. */
function newLogLines(file, fromOffset) {
  try {
    const size = fs.statSync(file).size;
    if (size <= fromOffset) return '';
    const len = Math.min(size - fromOffset, 8000);
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(file, 'r');
    try { fs.readSync(fd, buf, 0, len, size - len); } finally { fs.closeSync(fd); }
    return buf.toString('utf8').split(/\r?\n/).filter((l) => l.trim()).slice(-3).join(' | ').slice(0, 400);
  } catch (e) {
    return '';
  }
}

function stamp() {
  const d = new Date();
  return d.toTimeString().slice(0, 8);
}

function mysqlSupportsNativePasswordFlag() {
  const { CATALOG } = require('./runtimes');
  const v = String((CATALOG.mysql && CATALOG.mysql.version) || '8.4').split('.');
  const major = parseInt(v[0], 10) || 8;
  const minor = parseInt(v[1], 10) || 0;
  return major > 8 || (major === 8 && minor >= 4);
}

class Supervisor extends EventEmitter {
  constructor(runtimes, getSettings) {
    super();
    this.runtimes = runtimes;
    this.getSettings = getSettings;
    this.children = new Map(); // key -> [child]
    this.logStreams = new Map();
  }

  settings() { return this.getSettings(); }

  phpVersions() { return this.runtimes.installedPhp(); }

  phpVersionDir(minor) { return this.runtimes.phpDir(minor); }

  installed(id) {
    if (id === 'php') return this.phpVersions().length > 0;
    return fs.existsSync(
      id === 'nginx' ? (webServer(this.settings()) === 'apache' ? apacheBin() : nginxBin())
        : id === 'mysql' ? mysqlBin('mysqld')
        : id === 'redis' ? redisBin('redis-server')
        : id === 'mailpit' ? mailpitBin()
        : ''
    );
  }

  /* ---------------- configuration generation ---------------- */

  ensureCacert() {
    const dest = paths.ssl.cacert;
    try {
      if (fs.existsSync(dest) && fs.statSync(dest).size > 10000) return dest;
    } catch (e) {}
    const bundled = path.join(__dirname, '..', 'vendor', 'cacert.pem');
    try {
      if (fs.existsSync(bundled) && fs.statSync(bundled).size > 10000) {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(bundled, dest);
        return dest;
      }
    } catch (e) {}
    return fs.existsSync(dest) ? dest : null;
  }

  ensureCacertAsync() {
    const existing = this.ensureCacert();
    if (existing) return Promise.resolve(existing);
    const https = require('https');
    const dest = paths.ssl.cacert;
    return new Promise((resolve) => {
      try { fs.mkdirSync(path.dirname(dest), { recursive: true }); } catch (e) {}
      const req = https.get('https://curl.se/ca/cacert.pem', { headers: { 'User-Agent': 'LaraSam' }, timeout: 15000 }, (res) => {
        if (res.statusCode !== 200) { res.resume(); return resolve(null); }
        const tmp = dest + '.part';
        const out = fs.createWriteStream(tmp);
        res.pipe(out);
        out.on('finish', () => out.close(() => {
          try { fs.renameSync(tmp, dest); resolve(dest); } catch (e) { resolve(null); }
        }));
        out.on('error', () => resolve(null));
      });
      req.on('error', () => resolve(null));
      req.on('timeout', () => { req.destroy(); resolve(null); });
    });
  }

  getPhpConfig(minor) {
    const dir = this.phpVersionDir(minor);
    const extDir = path.join(dir, 'ext');
    const defaultsExt = ['openssl', 'pdo_mysql', 'mysqli', 'mbstring', 'fileinfo', 'curl', 'zip', 'gd', 'exif', 'intl', 'sodium'];
    const allSaved = (this.settings().phpSettings || {})[minor] || {};
    const available = [];
    let hasXdebug = false;
    try {
      if (fs.existsSync(extDir)) {
        for (const f of fs.readdirSync(extDir)) {
          const m = f.match(/^php_(.+)\.dll$/i);
          if (!m) continue;
          const name = m[1].toLowerCase();
          if (name === 'xdebug') { hasXdebug = true; continue; }
          if (name === 'opcache') continue;
          available.push(name);
        }
      }
    } catch (e) {}
    available.sort();
    const enabledList = Array.isArray(allSaved.extensions)
      ? allSaved.extensions
      : defaultsExt.filter((e) => available.includes(e));
    return {
      minor,
      memory_limit: allSaved.memory_limit || '512M',
      upload_max_filesize: allSaved.upload_max_filesize || '128M',
      post_max_size: allSaved.post_max_size || '128M',
      max_execution_time: String(allSaved.max_execution_time || '300'),
      xdebug: !!allSaved.xdebug,
      hasXdebug,
      extDir,
      availableExtensions: available,
      enabledExtensions: enabledList,
    };
  }

  ensurePhpIni(minor) {
    const dir = this.phpVersionDir(minor);
    const ini = path.join(dir, 'php.ini');
    const logFile = path.join(paths.logs, 'php', minor + '.error.log');
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    const cfg = this.getPhpConfig(minor);
    const ext = (name) => (isWin ? ['extension=' + name] : []);
    const lines = [
      '[PHP]',
      'date.timezone = Africa/Cairo',
      'memory_limit = ' + cfg.memory_limit,
      'upload_max_filesize = ' + cfg.upload_max_filesize,
      'post_max_size = ' + cfg.post_max_size,
      'max_execution_time = ' + cfg.max_execution_time,
      'display_errors = Off',
      'log_errors = On',
      'error_reporting = E_ALL',
      'error_log = "' + slash(logFile) + '"',
      'cgi.force_redirect = 0',
      'cgi.fix_pathinfo = 1',
      'fastcgi.impersonate = 1',
      'opcache.enable = 1',
      'session.save_path = "' + slash(path.join(paths.logs, 'php', 'sessions')) + '"',
    ];
    const cacert = this.ensureCacert();
    if (cacert && fs.existsSync(cacert)) {
      const caPath = slash(cacert);
      lines.push('curl.cainfo = "' + caPath + '"');
      lines.push('openssl.cafile = "' + caPath + '"');
    }
    if (isWin) {
      const extDir = path.join(dir, 'ext');
      lines.push('extension_dir = "' + slash(extDir) + '"');
      for (const e of cfg.enabledExtensions) {
        if (fs.existsSync(path.join(extDir, 'php_' + e + '.dll'))) lines.push(...ext(e));
      }
      if (cfg.xdebug && fs.existsSync(path.join(extDir, 'php_xdebug.dll'))) {
        lines.push('');
        lines.push('[xdebug]');
        lines.push('zend_extension=xdebug');
        lines.push('xdebug.mode=debug,develop');
        lines.push('xdebug.start_with_request=yes');
        lines.push('xdebug.client_host=127.0.0.1');
        lines.push('xdebug.client_port=9003');
      }
    }
    if (!isWin) {
      // POSIX builds keep extensions in a separate directory; enable the ones
      // that are installed so the same ini works for a Linux run of the app.
      try {
        const extRoot = process.env.LARASAM_PHP_EXT_DIR || '/usr/lib/php';
        const roots = fs.readdirSync(extRoot);
        const api = roots.find((d) => fs.existsSync(path.join(extRoot, d, 'mysqli.so')));
        if (api) {
          const extDir = path.join(extRoot, api);
          lines.push('extension_dir = "' + extDir + '"');
          for (const e of ['mysqlnd', 'mysqli', 'pdo_mysql', 'curl', 'mbstring', 'fileinfo', 'zip', 'gd', 'intl', 'sodium']) {
            if (fs.existsSync(path.join(extDir, e + '.so'))) lines.push('extension=' + e);
          }
        }
      } catch (e) {}
    }
    fs.mkdirSync(path.join(paths.logs, 'php', 'sessions'), { recursive: true });
    fs.writeFileSync(ini, lines.join('\n') + '\n');
    return ini;
  }

  phpDiagnostics(minor) {
    const dir = this.phpVersionDir(minor);
    const ini = this.ensurePhpIni(minor);
    const bin = phpBin(dir, 'php-cgi');
    const extDir = path.join(dir, 'ext');
    const required = ['zip', 'openssl', 'pdo_mysql', 'mbstring', 'fileinfo'];
    const result = { minor, bin: fs.existsSync(bin), extDir, extDirExists: fs.existsSync(extDir), missingDlls: [], failures: [], modules: [], required };
    for (const e of required) {
      if (!fs.existsSync(path.join(extDir, 'php_' + e + '.dll'))) result.missingDlls.push(e);
    }
    if (!fs.existsSync(bin)) return result;
    try {
      const r = spawnSync(bin, ['-c', ini, '-m'], { windowsHide: true, timeout: 20000, encoding: 'utf8', cwd: dir });
      const out = (r.stdout || '') + '\n' + (r.stderr || '');
      result.modules = (r.stdout || '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('[') && !l.startsWith('PHP'));
      const re = /Unable to load dynamic library '([^']+)'(?:\s*\(tried:\s*([^(]+)(?:\(([^)]*)\))?)?/g;
      let m;
      while ((m = re.exec(out)) !== null) {
        result.failures.push({ name: m[1], tried: (m[2] || '').trim(), reason: (m[3] || '').trim() });
      }
    } catch (e) {
      result.failures.push({ name: 'php-cgi', reason: e.message });
    }
    return result;
  }

  ensureMysqlIni() {
    const s = this.settings();
    const port = s.mysqlPort || 3306;
    fs.mkdirSync(paths.mysql.data, { recursive: true });
    fs.mkdirSync(path.dirname(paths.mysql.slow), { recursive: true });
    const lines = [
      '[mysqld]',
      'basedir="' + slash(path.dirname(path.dirname(mysqlBin('mysqld')))) + '"',
      'datadir="' + slash(paths.mysql.data) + '"',
      'port=' + port,
      'bind-address=127.0.0.1',
      'mysqlx=0',
      'character-set-server=utf8mb4',
      'collation-server=utf8mb4_unicode_ci',
      ...(mysqlSupportsNativePasswordFlag() ? ['mysql-native-password=ON'] : []),
      'max_connections=100',
      'secure-file-priv=""',
      ...(isWin ? [] : ['socket="' + slash(path.join(paths.mysql.dir, 'mysql.sock')) + '"']),
      'tmpdir="' + slash(path.join(paths.mysql.dir, 'tmp')) + '"',
      'slow_query_log=1',
      'slow_query_log_file="' + slash(paths.mysql.slow) + '"',
      'long_query_time=0.5',
      'log_error="' + slash(path.join(paths.logs, 'mysql', 'error.log')) + '"',
      '[client]',
      'port=' + port,
      'host=127.0.0.1',
      'user=root',
    ];
    fs.mkdirSync(path.join(paths.logs, 'mysql'), { recursive: true });
    fs.mkdirSync(path.join(paths.mysql.dir, 'tmp'), { recursive: true });
    fs.writeFileSync(paths.mysql.ini, lines.join('\n') + '\n');
    return paths.mysql.ini;
  }

  ensureRedisConf() {
    const s = this.settings();
    fs.mkdirSync(paths.redis.dir, { recursive: true });
    const lines = [
      'port ' + (s.redisPort || 6379),
      'bind 127.0.0.1',
      'daemonize no',
      'dir "' + slash(paths.redis.dir) + '"',
      'save ""',
      'appendonly no',
      'loglevel notice',
    ];
    fs.writeFileSync(paths.redis.conf, lines.join('\n') + '\n');
    return paths.redis.conf;
  }

  /* ---------------- process helpers ---------------- */

  pipeLog(child, file) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      let stream = this.logStreams.get(file);
      if (!stream) {
        stream = fs.createWriteStream(file, { flags: 'a' });
        this.logStreams.set(file, stream);
      }
      if (child.stdout) child.stdout.pipe(stream, { end: false });
      if (child.stderr) child.stderr.pipe(stream, { end: false });
    } catch (e) {}
  }

  spawnTracked(key, bin, args, opts) {
    const child = spawn(bin, args, Object.assign({
      windowsHide: true,
      detached: !isWin,
      stdio: ['ignore', 'pipe', 'pipe'],
    }, opts || {}));
    child.on('error', (err) => this.emit('service-error', { key, message: err.message }));
    const list = this.children.get(key) || [];
    list.push(child);
    this.children.set(key, list);
    return child;
  }

  childPids(key) {
    const list = this.children.get(key) || [];
    return list.filter((c) => c.exitCode === null && !c.killed).map((c) => c.pid);
  }

  /* ---------------- nginx ---------------- */

  async startNginx() {
    const s = this.settings();
    const port = s.httpPort || 80;
    const tracked = (this.children.get('nginx') || []).filter((c) => c && c.pid);
    if (tracked.length && (await probePort(port))) return { ok: true, already: true };
    const bin = nginxBin();
    if (!fs.existsSync(bin)) throw new Error('Nginx is not installed yet');
    const home = nginxHome();
    if (!fs.existsSync(paths.nginx.conf)) {
      throw new Error('The nginx configuration is missing (' + paths.nginx.conf + '). Open a site or press Start again after the app has written it.');
    }
    const errorLog = errorLogFromConf(paths.nginx.conf) || path.join(paths.nginx.logs, 'error.log');
    const logMark = fileSize(errorLog);
    const consoleLog = path.join(paths.logs, 'nginx', 'console.log');
    const consoleMark = fileSize(consoleLog);

    // Ask nginx itself to validate the generated configuration first: its own
    // message is far more useful than "did not start".
    const test = spawnSync(bin, ['-p', slash(home) + '/', '-c', slash(paths.nginx.conf), '-t'], {
      cwd: home, windowsHide: true, timeout: 20000, encoding: 'utf8',
    });
    const testOut = ((test.stdout || '') + (test.stderr || '')).trim();
    if (test.status !== 0) {
      throw new Error('nginx rejected the generated configuration (attempt at ' + stamp() + '): ' +
        (testOut.slice(-500) || 'nginx -t printed nothing'));
    }

    const child = this.spawnTracked('nginx', bin, ['-p', slash(home) + '/', '-c', slash(paths.nginx.conf)], { cwd: home });
    let output = '';
    const collect = (d) => { output += d.toString(); };
    if (child.stdout) child.stdout.on('data', collect);
    if (child.stderr) child.stderr.on('data', collect);
    this.pipeLog(child, consoleLog);

    const ok = await waitForPort(port, true, 15000);
    if (!ok) {
      await sleep(300);
      const exited = child.exitCode;
      const fresh = newLogLines(errorLog, logMark);
      const said = output.trim().slice(-500) || newLogLines(consoleLog, consoleMark);
      killTree(child.pid);
      const bits = [];
      if (exited !== null && exited !== undefined) bits.push('nginx exited with code ' + exited);
      if (said) bits.push(said);
      else if (fresh) bits.push(fresh);
      else bits.push('nginx printed nothing and wrote nothing to ' + errorLog);
      throw new Error('Nginx did not start on port ' + port + ' (attempt at ' + stamp() + '): ' + bits.join(' | '));
    }
    const pid = readPid(path.join(paths.nginx.logs, 'nginx.pid')) || child.pid;
    writePid(path.join(paths.run, 'nginx.pid'), pid);
    return { ok: true, pid };
  }

  async stopNginx() {
    const s = this.settings();
    const port = s.httpPort || 80;
    const bin = nginxBin();
    const home = nginxHome();
    const pidFile = path.join(paths.nginx.logs, 'nginx.pid');
    // nginx deletes its own pid file on shutdown and logs an alert if it is
    // already gone, so only signal it when the file is really there.
    if (fs.existsSync(bin) && fs.existsSync(pidFile)) {
      try {
        spawn(bin, ['-p', slash(home) + '/', '-c', slash(paths.nginx.conf), '-s', 'stop'], { windowsHide: true, stdio: 'ignore' });
      } catch (e) {}
      if (await waitForPort(port, false, 5000)) {
        this.children.set('nginx', []);
        return { ok: true, graceful: true };
      }
    }
    const pid = readPid(pidFile);
    if (pid) killTree(pid);
    for (const p of this.childPids('nginx')) killTree(p);
    killByPort(port);
    pkillPattern(slash(paths.nginx.conf));
    pkillPattern(slash(home) + '/sbin/nginx');
    this.children.set('nginx', []);
    const closed = await waitForPort(port, false, 6000);
    if (fs.existsSync(pidFile)) { try { fs.unlinkSync(pidFile); } catch (e) {} }
    if (!closed) throw new Error('Nginx is still listening on port ' + port);
    return { ok: true, graceful: false };
  }

  async startApache() {
    const s = this.settings();
    const port = s.httpPort || 80;
    const bin = apacheBin();
    if (!fs.existsSync(bin)) throw new Error('Apache is not installed. Install it from the PHP and web server panel.');
    const tracked = (this.children.get('nginx') || []).filter((c) => c && c.pid);
    if (tracked.length && (await probePort(port))) return { ok: true, already: true };

    // the configuration for both servers is written together, so a switch
    // never starts a server against a stale file
    try { writeAll(s, this.runtimes.installedPhp()); } catch (e) {}

    // Every site's SetHandler names a balancer, so the main config must define
    // one per PHP version a site uses. Check that before Apache can answer a
    // request with "no protocol handler for scheme balancer".
    const siteFiles = [];
    try {
      for (const f of fs.readdirSync(paths.apache.sites)) if (f.endsWith('.conf')) siteFiles.push(f);
    } catch (e) {}
    const wanted = new Set();
    for (const f of siteFiles) {
      try {
        const text = fs.readFileSync(path.join(paths.apache.sites, f), 'utf8');
        const m = text.match(/balancer:\/\/(php_[0-9_]+)/);
        if (m) wanted.add(m[1]);
      } catch (e) {}
    }
    let mainConf = '';
    try { mainConf = fs.readFileSync(paths.apache.conf, 'utf8'); } catch (e) {}
    const missingBalancers = Array.from(wanted).filter((name) => mainConf.indexOf('balancer://' + name) === -1);
    if (missingBalancers.length) {
      // rewrite the main configuration from scratch, then look again
      try { apacheConf.writeApacheMain(s, this.runtimes.installedPhp()); } catch (e) {}
      try { mainConf = fs.readFileSync(paths.apache.conf, 'utf8'); } catch (e) {}
    }
    const stillMissing = Array.from(wanted).filter((name) => mainConf.indexOf('balancer://' + name) === -1);
    if (stillMissing.length) {
      throw new Error('The Apache configuration does not define the FastCGI pool ' + stillMissing.join(', ') +
        ' that the sites point at, so PHP could not run. The configuration file is ' + paths.apache.conf + '.');
    }
    this.note('apache balancers: ' + Array.from(wanted).map((n) => n + ' defined').join(', '));
    try {
      const blocks = mainConf.split(/\r?\n/).filter((l) => /BalancerMember|balancer:\/\//.test(l));
      this.note('apache balancer lines: ' + blocks.map((l) => l.trim()).join(' | ').slice(0, 600));
    } catch (e) {}

    const test = spawnSync(bin, ['-f', slash(paths.apache.conf), '-t'], { windowsHide: true, timeout: 20000, encoding: 'utf8' });
    const testOut = ((test.stdout || '') + (test.stderr || '')).trim();
    if (test.status !== 0) {
      throw new Error('Apache rejected the generated configuration (attempt at ' + stamp() + '): ' + (testOut.slice(-500) || 'httpd -t printed nothing'));
    }

    // A config that starts but has no proxy modules gives every PHP request a
    // 500 with "no protocol handler was valid for scheme balancer", so check
    // what Apache actually loaded before starting it.
    const needed = ['proxy_module', 'proxy_fcgi_module', 'proxy_balancer_module', 'lbmethod_byrequests_module', 'slotmem_shm_module', 'rewrite_module', 'authz_core_module'];
    const mods = spawnSync(bin, ['-f', slash(paths.apache.conf), '-M'], { windowsHide: true, timeout: 20000, encoding: 'utf8' });
    const modText = ((mods.stdout || '') + (mods.stderr || ''));
    this.note('apache modules loaded: ' + modText.split(/\r?\n/).filter((l) => /_module/.test(l)).map((l) => l.trim()).join(' ').slice(0, 1200));
    const missing = needed.filter((m) => modText.indexOf(m) === -1);
    if (missing.length) {
      throw new Error('Apache is missing modules it needs for PHP: ' + missing.join(', ') +
        '. The modules were looked for in ' + apacheConf.modulesDir() +
        '; if that folder is empty the Apache download did not unpack properly, so install Apache again.');
    }

    const errorLog = path.join(paths.apache.logs, 'error.log');
    const logMark = fileSize(errorLog);
    const child = this.spawnTracked('nginx', bin, ['-f', slash(paths.apache.conf)], { cwd: apacheHomeDir() });
    let output = '';
    const collect = (d) => { output += d.toString(); };
    if (child.stdout) child.stdout.on('data', collect);
    if (child.stderr) child.stderr.on('data', collect);
    this.pipeLog(child, path.join(paths.logs, 'apache', 'console.log'));

    const ok = await waitForPort(port, true, 15000);
    if (!ok) {
      await sleep(300);
      const said = output.trim().slice(-500) || newLogLines(errorLog, logMark);
      killTree(child.pid);
      throw new Error('Apache did not start on port ' + port + ' (attempt at ' + stamp() + '): ' + (said || 'no output'));
    }
    writePid(path.join(paths.run, 'nginx.pid'), child.pid);
    return { ok: true, pid: child.pid, server: 'apache' };
  }

  async stopApache() {
    const s = this.settings();
    const port = s.httpPort || 80;
    const bin = apacheBin();
    if (fs.existsSync(bin)) {
      try {
        spawnSync(bin, ['-f', slash(paths.apache.conf), '-k', 'stop'], { windowsHide: true, timeout: 15000, encoding: 'utf8' });
      } catch (e) {}
      if (await waitForPort(port, false, 6000)) {
        this.children.set('nginx', []);
        return { ok: true, graceful: true, server: 'apache' };
      }
    }
    for (const p of this.childPids('nginx')) killTree(p);
    const pid = readPid(path.join(paths.apache.dir, 'httpd.pid'));
    if (pid) killTree(pid);
    killByPort(port);
    this.children.set('nginx', []);
    const closed = await waitForPort(port, false, 6000);
    if (!closed) throw new Error('Apache is still listening on port ' + port);
    return { ok: true, graceful: false, server: 'apache' };
  }

  /* Stop whichever web server is running, whichever one is selected. */
  async stopWebServer() {
    const running = webServer(this.settings());
    try {
      if (running === 'apache') return await this.stopApache();
      return await this.stopNginx();
    } catch (e) {
      // the other one may still be the one holding the port
      try {
        if (running === 'apache') return await this.stopNginx();
        return await this.stopApache();
      } catch (e2) {
        throw e;
      }
    }
  }

  async reloadNginx() {
    const s = this.settings();
    if (!(await probePort(s.httpPort || 80))) return false;
    if (webServer(s) === 'apache') {
      const bin = apacheBin();
      if (!fs.existsSync(bin)) return false;
      try {
        spawnSync(bin, ['-f', slash(paths.apache.conf), '-k', 'graceful'], { windowsHide: true, timeout: 15000 });
      } catch (e) {}
      return true;
    }
    const bin = nginxBin();
    spawn(bin, ['-p', slash(nginxHome()) + '/', '-c', slash(paths.nginx.conf), '-s', 'reload'], { windowsHide: true, stdio: 'ignore' });
    return true;
  }

  /* ---------------- mysql ---------------- */

  async ensureMysqlInitialized() {
    const ini = this.ensureMysqlIni();
    const entries = fs.existsSync(paths.mysql.data) ? fs.readdirSync(paths.mysql.data) : [];
    if (entries.length > 0) return false;
    const bin = mysqlBin('mysqld');
    if (!fs.existsSync(bin)) throw new Error('MySQL is not installed yet');
    const child = this.spawnTracked('mysql-init', bin, ['--defaults-file=' + ini, '--initialize-insecure', '--console'], {});
    this.pipeLog(child, path.join(paths.logs, 'mysql', 'init.log'));
    await new Promise((resolve, reject) => {
      child.on('close', (code) => (code === 0 ? resolve() : reject(new Error('MySQL initialization failed with code ' + code))));
      setTimeout(() => reject(new Error('MySQL initialization timed out')), 180000);
    });
    return true;
  }

  async startMysql() {
    const s = this.settings();
    const port = s.mysqlPort || 3306;
    if (await probePort(port)) return { ok: true, already: true };
    await this.ensureMysqlInitialized();
    const ini = this.ensureMysqlIni();

    // MySQL initialises with root@localhost only. Every client here connects
    // over TCP from 127.0.0.1, which is a different account host, so provision
    // root for 127.0.0.1 (and ::1) once, and again if a login check fails.
    const marker = path.join(paths.mysql.dir, '.provisioned');
    const boot = path.join(paths.mysql.dir, 'bootstrap.sql');
    let provision = !fs.existsSync(marker);
    let result = await this.startMysqlProcess(ini, provision ? boot : null, port);

    if (!provision || result.loginOk !== true) {
      if (!(await this.mysqlLoginWorks(port))) {
        // Self-heal: stop, run the bootstrap file through the server, start again.
        await this.stopMysql();
        provision = true;
        result = await this.startMysqlProcess(ini, boot, port);
      }
    }

    if (provision) {
      if (await this.mysqlLoginWorks(port)) {
        fs.writeFileSync(marker, new Date().toISOString());
        try { fs.unlinkSync(boot); } catch (e) {}
      } else {
        throw new Error('MySQL started but root cannot log in from 127.0.0.1. See data/logs/mysql/error.log');
      }
    }
    return { ok: true, pid: result.pid };
  }

  mysqlBootstrapSql() {
    const sql = [
      "CREATE USER IF NOT EXISTS 'root'@'127.0.0.1' IDENTIFIED WITH mysql_native_password BY '';",
      "ALTER USER 'root'@'127.0.0.1' IDENTIFIED WITH mysql_native_password BY '';",
      "GRANT ALL PRIVILEGES ON *.* TO 'root'@'127.0.0.1' WITH GRANT OPTION;",
      "CREATE USER IF NOT EXISTS 'root'@'::1' IDENTIFIED WITH mysql_native_password BY '';",
      "ALTER USER 'root'@'::1' IDENTIFIED WITH mysql_native_password BY '';",
      "GRANT ALL PRIVILEGES ON *.* TO 'root'@'::1' WITH GRANT OPTION;",
      "ALTER USER 'root'@'localhost' IDENTIFIED WITH mysql_native_password BY '';",
      'FLUSH PRIVILEGES;',
      '',
    ].join('\n');
    const file = path.join(paths.mysql.dir, 'bootstrap.sql');
    fs.writeFileSync(file, sql);
    return file;
  }

  async startMysqlProcess(ini, initFile, port) {
    const bin = mysqlBin('mysqld');
    const args = ['--defaults-file=' + ini, '--console'];
    if (initFile) {
      const file = fs.existsSync(initFile) ? initFile : this.mysqlBootstrapSql();
      args.push('--init-file=' + file);
    }
    const errorLog = path.join(paths.logs, 'mysql', 'error.log');
    const logMark = fileSize(errorLog);
    const child = this.spawnTracked('mysql', bin, args, { cwd: path.dirname(bin) });
    this.pipeLog(child, path.join(paths.logs, 'mysql', 'console.log'));
    const ok = await waitForPort(port, true, 45000);
    if (!ok) {
      const fresh = newLogLines(errorLog, logMark);
      killTree(child.pid);
      throw new Error('MySQL did not start on port ' + port + ' (attempt at ' + stamp() + ')' +
        (fresh ? ': ' + fresh : '. See data/logs/mysql/error.log'));
    }
    writePid(path.join(paths.run, 'mysql.pid'), child.pid);
    const loginOk = await this.mysqlLoginWorks(port);
    return { ok: true, pid: child.pid, loginOk };
  }

  mysqlLoginWorks(port) {
    const exe = mysqlBin('mysql');
    if (!fs.existsSync(exe)) return Promise.resolve(false);
    return new Promise((resolve) => {
      const p = spawn(exe, ['--protocol=tcp', '-h', '127.0.0.1', '-P', String(port), '-u', 'root', '-e', 'SELECT 1'], { windowsHide: true });
      let done = false;
      const finish = (v) => { if (!done) { done = true; resolve(v); } };
      p.on('close', (code) => finish(code === 0));
      p.on('error', () => finish(false));
      setTimeout(() => { try { p.kill(); } catch (e) {} finish(false); }, 15000);
    });
  }

  async stopMysql() {
    const s = this.settings();
    const port = s.mysqlPort || 3306;
    const admin = mysqlBin('mysqladmin');
    if (fs.existsSync(admin)) {
      try {
        const p = spawn(admin, ['--protocol=tcp', '-h', '127.0.0.1', '-P', String(port), '-u', 'root', 'shutdown'], { windowsHide: true, stdio: 'ignore' });
        await new Promise((r) => { p.on('close', r); setTimeout(r, 8000); });
      } catch (e) {}
    }
    for (const pid of this.childPids('mysql')) killTree(pid);
    const pidFile = path.join(paths.run, 'mysql.pid');
    const pid = readPid(pidFile);
    if (pid) killTree(pid);
    if (await probePort(port)) killByPort(port);
    pkillPattern(slash(paths.mysql.ini));
    this.children.set('mysql', []);
    await waitForPort(port, false, 15000);
    try { fs.unlinkSync(pidFile); } catch (e) {}
    return { ok: true };
  }

  /* ---------------- redis ---------------- */

  async startRedis() {
    const s = this.settings();
    const port = s.redisPort || 6379;
    if (await probePort(port)) return { ok: true, already: true };
    const bin = redisBin('redis-server');
    if (!fs.existsSync(bin)) throw new Error('Redis is not installed yet');
    const conf = this.ensureRedisConf();
    const redisLog = path.join(paths.logs, 'redis', 'redis.log');
    const logMark = fileSize(redisLog);
    const child = this.spawnTracked('redis', bin, [conf], { cwd: path.dirname(bin) });
    this.pipeLog(child, redisLog);
    const ok = await waitForPort(port, true, 8000);
    if (!ok) {
      const fresh = newLogLines(redisLog, logMark);
      killTree(child.pid);
      throw new Error('Redis did not start on port ' + port + ' (attempt at ' + stamp() + ')' + (fresh ? ': ' + fresh : ''));
    }
    writePid(path.join(paths.run, 'redis.pid'), child.pid);
    return { ok: true, pid: child.pid };
  }

  async stopRedis() {
    const s = this.settings();
    const port = s.redisPort || 6379;
    const cli = redisBin('redis-cli');
    if (fs.existsSync(cli)) {
      try {
        const p = spawn(cli, ['-h', '127.0.0.1', '-p', String(port), 'shutdown', 'nosave'], { windowsHide: true, stdio: 'ignore' });
        await new Promise((r) => { p.on('close', r); setTimeout(r, 4000); });
      } catch (e) {}
    }
    for (const pid of this.childPids('redis')) killTree(pid);
    const pid = readPid(path.join(paths.run, 'redis.pid'));
    if (pid) killTree(pid);
    if (await probePort(port)) killByPort(port);
    this.children.set('redis', []);
    await waitForPort(port, false, 6000);
    return { ok: true };
  }

  /* ---------------- mailpit ---------------- */

  async startMailpit() {
    const s = this.settings();
    const smtpPort = s.mailpitSmtpPort || 1025;
    const uiPort = s.mailpitUiPort || 8025;
    if (await probePort(smtpPort)) return { ok: true, already: true };
    const bin = mailpitBin();
    if (!fs.existsSync(bin)) throw new Error('Mailpit is not installed yet');
    fs.mkdirSync(paths.mailpit.dir, { recursive: true });
    const logFile = path.join(paths.logs, 'mailpit.log');
    const logMark = fileSize(logFile);
    const child = this.spawnTracked('mailpit', bin, [
      '--smtp', '127.0.0.1:' + smtpPort,
      '--listen', '127.0.0.1:' + uiPort,
      '--database', paths.mailpit.db,
    ], { cwd: path.dirname(bin) });
    this.pipeLog(child, logFile);
    const ok = await waitForPort(smtpPort, true, 8000);
    if (!ok) {
      const fresh = newLogLines(logFile, logMark);
      killTree(child.pid);
      throw new Error('Mailpit did not start on port ' + smtpPort + (fresh ? ': ' + fresh : ''));
    }
    writePid(path.join(paths.run, 'mailpit.pid'), child.pid);
    return { ok: true, pid: child.pid, smtpPort, uiPort };
  }

  async stopMailpit() {
    const s = this.settings();
    const smtpPort = s.mailpitSmtpPort || 1025;
    for (const pid of this.childPids('mailpit')) killTree(pid);
    const pid = readPid(path.join(paths.run, 'mailpit.pid'));
    if (pid) killTree(pid);
    if (await probePort(smtpPort)) killByPort(smtpPort);
    this.children.set('mailpit', []);
    await waitForPort(smtpPort, false, 6000);
    try { fs.unlinkSync(path.join(paths.run, 'mailpit.pid')); } catch (e) {}
    return { ok: true };
  }

  /* ---------------- php workers ---------------- */

  async startPhp() {
    const versions = this.phpVersions();
    if (!versions.length) throw new Error('No PHP version is installed yet');
    await this.ensureCacertAsync();
    const workers = Math.max(1, this.settings().phpWorkers || 4);
    const started = [];
    for (const minor of versions) {
      const base = phpPortBase(minor);
      const dir = this.phpVersionDir(minor);
      const ini = this.ensurePhpIni(minor);
      const bin = phpBin(dir, 'php-cgi');
      if (!fs.existsSync(bin)) continue;
      for (let i = 0; i < workers; i++) {
        const port = base + i;
        if (await probePort(port)) { started.push(port); continue; }
        const child = this.spawnTracked('php:' + minor, bin, ['-c', ini, '-b', '127.0.0.1:' + port], {
          cwd: dir,
          env: Object.assign({}, process.env, { PHPRC: ini, PHP_FCGI_MAX_REQUESTS: '500' }),
        });
        this.pipeLog(child, path.join(paths.logs, 'php', minor + '.worker.log'));
      }
      await waitForPort(base, true, 6000);
      started.push(base);
    }
    if (!started.length) throw new Error('PHP workers could not be started');
    return { ok: true, ports: started };
  }

  async stopPhp() {
    const keys = Array.from(this.children.keys()).filter((k) => k.startsWith('php:'));
    for (const key of keys) {
      for (const pid of this.childPids(key)) killTree(pid);
      this.children.set(key, []);
    }
    const versions = this.runtimes.installedPhp();
    const workers = Math.max(1, this.settings().phpWorkers || 4);
    for (const minor of versions) {
      const base = phpPortBase(minor);
      for (let i = 0; i < workers; i++) {
        if (await probePort(base + i)) killByPort(base + i);
      }
      pkillPattern(slash(path.join(this.phpVersionDir(minor), 'php.ini')));
      await waitForPort(base, false, 5000);
    }
    return { ok: true };
  }

  /* ---------------- generic ---------------- */

  async isRunning(id) {
    const s = this.settings();
    if (id === 'nginx') return probePort(s.httpPort || 80);
    if (id === 'mysql') return probePort(s.mysqlPort || 3306);
    if (id === 'redis') return probePort(s.redisPort || 6379);
    if (id === 'mailpit') return probePort(s.mailpitSmtpPort || 1025);
    if (id === 'php') {
      for (const minor of this.runtimes.installedPhp()) {
        if (await probePort(phpPortBase(minor))) return true;
      }
      return false;
    }
    return false;
  }

  note(message) {
    try { this.emit('note', message); } catch (e) {}
    try {
      fs.mkdirSync(paths.logs, { recursive: true });
      fs.appendFileSync(path.join(paths.logs, 'app.log'), new Date().toISOString() + ' [service] ' + message + '\n');
    } catch (e) {}
  }

  servicePort(id) {
    const s = this.settings();
    if (id === 'nginx') return s.httpPort || 80;
    if (id === 'mysql') return s.mysqlPort || 3306;
    if (id === 'redis') return s.redisPort || 6379;
    if (id === 'mailpit') return s.mailpitSmtpPort || 1025;
    return 0;
  }

  /* A port held by a process we did not spawn must never be a dead end:
     adopt our own leftovers, take the web server back over, and name anything
     else with a PID so it can be dealt with in one action. */
  async clearPort(id) {
    const port = this.servicePort(id);
    if (!port) return null;
    const owner = portOwner(port);
    if (!owner) return null;
    const label = (owner.name || 'A process') + ' (PID ' + owner.pid + ')';
    const ours = isOurBinary(owner.exe);
    if (ours && id !== 'nginx') {
      this.children.set(id, [{ pid: owner.pid, adopted: true }]);
      this.note(id + ': adopted the copy already running on port ' + port + ' (PID ' + owner.pid + ')');
      return { adopted: true, pid: owner.pid, port };
    }
    if (ours) {
      this.note('Stopped the ' + owner.name + ' that was already on port ' + port + ' (PID ' + owner.pid + ') so it can start with LaraSam\'s configuration');
      let current = owner;
      for (let attempt = 0; attempt < 4; attempt++) {
        try { killTree(current.pid); } catch (e) {}
        if (await waitForPort(port, false, 4000)) return null;
        const again = portOwner(port);
        if (!again) return null;
        if (!isOurBinary(again.exe)) {
          const err = new Error((again.name || 'A process') + ' (PID ' + again.pid + ') is still using port ' + port + '.');
          err.portOwner = { pid: again.pid, name: again.name, exe: again.exe, port };
          throw err;
        }
        current = again;
      }
      return null;
    }
    const err = new Error(label + ' is using port ' + port + ' and LaraSam did not start it.');
    err.portOwner = { pid: owner.pid, name: owner.name, exe: owner.exe, port };
    throw err;
  }

  async start(id) {
    if (id === 'php') return this.startPhp();
    if (['nginx', 'mysql', 'redis', 'mailpit'].indexOf(id) === -1) throw new Error('Unknown service ' + id);
    const claimed = await this.clearPort(id);
    if (claimed && claimed.adopted) {
      return { ok: true, adopted: true, pid: claimed.pid, port: claimed.port };
    }
    if (id === 'nginx') {
      if (webServer(this.settings()) === 'apache') return this.startApache();
      return this.startNginx();
    }
    if (id === 'mysql') return this.startMysql();
    if (id === 'mailpit') return this.startMailpit();
    return this.startRedis();
  }

  /* Explicit action from the UI: kill whatever holds this service's port. */
  async stopPort(id) {
    const port = this.servicePort(id);
    const owner = portOwner(port);
    if (!owner) return { ok: true, message: 'Nothing is using port ' + port };
    try { killTree(owner.pid); } catch (e) {}
    const gone = await waitForPort(port, false, 8000);
    return {
      ok: gone,
      message: gone
        ? 'Stopped ' + (owner.name || 'the process') + ' (PID ' + owner.pid + ') and freed port ' + port
        : 'Port ' + port + ' is still held by ' + (owner.name || 'a process') + ' (PID ' + owner.pid + ')',
    };
  }

  async stop(id) {
    let result;
    if (id === 'nginx') result = await this.stopWebServer();
    else if (id === 'mysql') result = await this.stopMysql();
    else if (id === 'redis') result = await this.stopRedis();
    else if (id === 'mailpit') result = await this.stopMailpit();
    else if (id === 'php') result = await this.stopPhp();
    else throw new Error('Unknown service ' + id);
    const port = this.servicePort(id);
    if (port && result && result.ok !== false) {
      const owner = portOwner(port);
      if (owner) {
        result.ok = false;
        result.portOwner = { pid: owner.pid, name: owner.name, exe: owner.exe, port };
        result.message = 'Port ' + port + ' is still held by ' + (owner.name || 'a process') + ' (PID ' + owner.pid + '), which LaraSam did not start.';
      }
    }
    return result;
  }

  async stopAll() {
    const results = {};
    for (const id of ['php', 'nginx', 'mailpit', 'redis', 'mysql']) {
      try { results[id] = await this.stop(id); } catch (e) { results[id] = { ok: false, message: e.message }; }
    }
    return results;
  }

  async startAll() {
    const order = ['mysql', 'redis', 'mailpit', 'php', 'nginx'];
    const results = {};
    for (const id of order) {
      if (!this.installed(id)) { results[id] = { ok: false, skipped: true, message: 'not installed' }; continue; }
      try { results[id] = await this.start(id); } catch (e) { results[id] = { ok: false, message: e.message }; }
    }
    return results;
  }

  /* Kill anything this app left behind in an earlier run. */
  async cleanupStale() {
    const targets = ['nginx', 'mysql', 'redis', 'mailpit'];
    for (const id of targets) {
      const pid = readPid(path.join(paths.run, id + '.pid'));
      if (pid) {
        try { killTree(pid); } catch (e) {}
        try { fs.unlinkSync(path.join(paths.run, id + '.pid')); } catch (e) {}
      }
    }
    const s = this.settings();
    for (const port of [s.httpPort || 80, s.mysqlPort || 3306, s.redisPort || 6379]) {
      try {
        if (!(await probePort(port))) continue;
        const owner = portOwner(port);
        // Only our own binaries, and only when they are left over from a
        // previous run of this app. Anything else is reported, not killed.
        if (owner && isOurBinary(owner.exe)) killTree(owner.pid);
      } catch (e) {}
    }
    // A stale nginx master keeps its own pid file too.
    const nginxPid = readPid(path.join(paths.nginx.logs, 'nginx.pid'));
    if (nginxPid) {
      try { killTree(nginxPid); } catch (e) {}
      try { fs.unlinkSync(path.join(paths.nginx.logs, 'nginx.pid')); } catch (e) {}
    }
  }

  async snapshot() {
    const s = this.settings();
    const phpVersions = this.runtimes.installedPhp();
    const [nginxRunning, mysqlRunning, redisRunning, mailpitRunning, phpRunning] = await Promise.all([
      this.isRunning('nginx'), this.isRunning('mysql'), this.isRunning('redis'), this.isRunning('mailpit'), this.isRunning('php'),
    ]);
    const { CATALOG } = require('./runtimes');
    const st = (id) => this.runtimes.stateOf(id);
    return [
      {
        id: 'nginx',
        name: webServer(s) === 'apache' ? 'Apache' : 'Nginx',
        server: webServer(s),
        port: s.httpPort || 80,
        version: st(webServer(s)) === 'ready' ? CATALOG[webServer(s)].version : null,
        installed: st(webServer(s)) === 'ready', state: st(webServer(s)), running: nginxRunning,
        otherInstalled: st(webServer(s) === 'apache' ? 'nginx' : 'apache') === 'ready',
      },
      {
        id: 'mysql', name: 'MySQL', port: s.mysqlPort || 3306,
        version: st('mysql') === 'ready' ? CATALOG.mysql.version : null,
        installed: st('mysql') === 'ready', state: st('mysql'), running: mysqlRunning,
      },
      {
        id: 'php', name: 'PHP', port: null,
        version: phpVersions.length ? phpVersions.map((v) => v + '.x').join(' · ') : null,
        installed: phpVersions.length > 0, state: st('php'), running: phpRunning,
        versions: phpVersions,
      },
      {
        id: 'redis', name: 'Redis', port: s.redisPort || 6379,
        version: st('redis') === 'ready' ? CATALOG.redis.version : null,
        installed: st('redis') === 'ready', state: st('redis'), running: redisRunning,
      },
      {
        id: 'mailpit', name: 'Mailpit', port: s.mailpitSmtpPort || 1025, uiPort: s.mailpitUiPort || 8025,
        version: st('mailpit') === 'ready' ? 'SMTP' : null,
        installed: st('mailpit') === 'ready', state: st('mailpit'), running: mailpitRunning,
      },
    ];
  }
}

module.exports = { Supervisor, nginxHome, nginxBin, mysqlBin, redisBin, newLogLines, fileSize, errorLogFromConf };
