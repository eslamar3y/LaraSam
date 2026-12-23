'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');

const isWin = process.platform === 'win32';

function resolveRoot() {
  if (process.env.LARASAM_ROOT) return path.resolve(process.env.LARASAM_ROOT);
  if (process.defaultApp) return path.resolve(__dirname, '..', '..');
  return path.dirname(process.execPath);
}

function writable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, '.write-probe');
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return true;
  } catch (e) {
    return false;
  }
}

const ROOT = resolveRoot();
let DATA = path.join(ROOT, 'data');
let RUNTIME = path.join(ROOT, 'runtime');
if (!writable(DATA)) {
  const base = process.env.APPDATA || path.join(os.homedir(), '.config');
  DATA = path.join(base, 'LaraSam');
  fs.mkdirSync(DATA, { recursive: true });
}
if (!writable(RUNTIME)) {
  RUNTIME = path.join(DATA, 'runtime');
}

const paths = {
  root: ROOT,
  data: DATA,
  runtime: RUNTIME,
  store: path.join(DATA, 'larasam.json'),
  run: path.join(DATA, 'run'),
  logs: path.join(DATA, 'logs'),
  nginx: {
    dir: path.join(DATA, 'nginx'),
    conf: path.join(DATA, 'nginx', 'nginx.conf'),
    sites: path.join(DATA, 'nginx', 'sites'),
    logs: path.join(DATA, 'logs', 'nginx'),
  },
  php: { dir: path.join(DATA, 'php') },
  mysql: {
    dir: path.join(DATA, 'mysql'),
    data: path.join(DATA, 'mysql', 'data'),
    ini: path.join(DATA, 'mysql', 'my.ini'),
    slow: path.join(DATA, 'logs', 'mysql', 'slow.log'),
  },
  redis: { dir: path.join(DATA, 'redis'), conf: path.join(DATA, 'redis', 'redis.conf') },
  mailpit: { dir: path.join(DATA, 'mailpit'), db: path.join(DATA, 'mailpit', 'mailpit.db') },
  apache: {
    dir: path.join(DATA, 'apache'),
    conf: path.join(DATA, 'apache', 'httpd.conf'),
    sites: path.join(DATA, 'apache', 'sites'),
    logs: path.join(DATA, 'logs', 'apache'),
  },
  ssl: {
    dir: path.join(DATA, 'ssl'),
    sites: path.join(DATA, 'ssl', 'sites'),
    cacert: path.join(DATA, 'ssl', 'cacert.pem'),
  },
  hostsPending: path.join(DATA, 'hosts.pending'),
  hostsStatus: path.join(DATA, 'hosts.status'),
  elevationScript: path.join(DATA, 'elevate.ps1'),
};

function ensureDirs() {
  const dirs = [
    paths.data, paths.runtime, paths.run, paths.logs,
    paths.nginx.dir, paths.nginx.sites, paths.nginx.logs,
    paths.php.dir, paths.mysql.dir, paths.mysql.data, path.dirname(paths.mysql.slow),
    paths.redis.dir, paths.mailpit.dir, paths.apache.dir, paths.apache.sites, paths.apache.logs,
    paths.ssl.dir, paths.ssl.sites,
  ];
  for (const d of dirs) {
    try { fs.mkdirSync(d, { recursive: true }); } catch (e) { /* ignore */ }
  }
}

const defaults = {
  tld: 'test',
  httpPort: 80,
  httpsPort: 443,
  mysqlPort: 3306,
  redisPort: 6379,
  mailpitSmtpPort: 1025,
  mailpitUiPort: 8025,
  phpWorkers: 4,
  phpSettings: {},
  webServer: 'nginx',
  autoStart: [],
  sites: [],
  activeSiteId: null,
  setupDone: false,
  lastRunAt: null,
};

module.exports = { isWin, ROOT, DATA, RUNTIME, paths, ensureDirs, defaults };
