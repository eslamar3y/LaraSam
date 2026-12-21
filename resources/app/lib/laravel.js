'use strict';
/**
 * Laravel project helpers:
 *   - Sync .env with LaraSam (APP_URL, DB_*, MAIL_*, REDIS_*)
 *   - Read / write .env
 *   - Run common artisan commands with the site's exact PHP version
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { isWin } = require('./config');

function envFile(folder) {
  return path.join(folder, '.env');
}

function readEnv(folder) {
  if (!folder || !fs.existsSync(folder)) return { ok: false, message: 'Folder does not exist' };
  const file = envFile(folder);
  if (!fs.existsSync(file)) {
    const example = path.join(folder, '.env.example');
    if (fs.existsSync(example)) {
      return { ok: true, exists: false, file, content: fs.readFileSync(example, 'utf8'), fromExample: true };
    }
    return { ok: true, exists: false, file, content: '' };
  }
  return { ok: true, exists: true, file, content: fs.readFileSync(file, 'utf8') };
}

function writeEnv(folder, content) {
  if (!folder || !fs.existsSync(folder)) return { ok: false, message: 'Folder does not exist' };
  const file = envFile(folder);
  try {
    if (fs.existsSync(file)) {
      fs.copyFileSync(file, file + '.larasam.bak');
    }
    fs.writeFileSync(file, String(content == null ? '' : content), 'utf8');
    return { ok: true, file };
  } catch (e) {
    return { ok: false, message: e.message };
  }
}

function upsertEnvKeys(text, updates) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text ? text.split(/\r?\n/) : [];
  const seen = new Set();
  const out = lines.map((line) => {
    const m = line.match(/^(\s*#?\s*)([A-Z0-9_]+)\s*=/);
    if (!m) return line;
    const key = m[2];
    if (!Object.prototype.hasOwnProperty.call(updates, key)) return line;
    // If the line is commented out and an active key exists later, leave commented lines alone unless we haven't set it
    const isComment = m[1].trim().startsWith('#');
    if (isComment) return line;
    seen.add(key);
    return key + '=' + updates[key];
  });
  const missing = Object.keys(updates).filter((k) => !seen.has(k));
  if (missing.length) {
    if (out.length && out[out.length - 1].trim() !== '') out.push('');
    for (const k of missing) out.push(k + '=' + updates[k]);
  }
  return out.join(eol);
}

function syncEnv(site, settings) {
  if (!site || !site.folder || !fs.existsSync(site.folder)) {
    return { ok: false, message: 'Site folder does not exist' };
  }
  const read = readEnv(site.folder);
  if (!read.ok) return read;
  const s = settings || {};
  const updates = {
    APP_URL: (site.ssl ? 'https://' : 'http://') + site.domain,
    DB_CONNECTION: 'mysql',
    DB_HOST: '127.0.0.1',
    DB_PORT: String(s.mysqlPort || 3306),
    DB_USERNAME: 'root',
    DB_PASSWORD: '',
    MAIL_MAILER: 'smtp',
    MAIL_HOST: '127.0.0.1',
    MAIL_PORT: String(s.mailpitSmtpPort || 1025),
    MAIL_USERNAME: 'null',
    MAIL_PASSWORD: 'null',
    REDIS_HOST: '127.0.0.1',
    REDIS_PORT: String(s.redisPort || 6379),
  };
  if (site.database) updates.DB_DATABASE = site.database;

  const updated = upsertEnvKeys(read.content, updates);
  const w = writeEnv(site.folder, updated);
  if (!w.ok) return w;
  return { ok: true, file: w.file, keys: Object.keys(updates) };
}

const ALLOWED_ACTIONS = {
  'clear-cache': { label: 'Clear Cache', args: ['artisan', 'optimize:clear'] },
  'migrate': { label: 'Migrate', args: ['artisan', 'migrate', '--force'] },
  'storage-link': { label: 'Storage Link', args: ['artisan', 'storage:link'] },
  'key-generate': { label: 'Generate Key', args: ['artisan', 'key:generate', '--force'] },
};

function runAction(site, runtimes, actionId, onLog) {
  return new Promise((resolve) => {
    const def = ALLOWED_ACTIONS[actionId];
    if (!def) return resolve({ ok: false, message: 'Unknown action: ' + actionId });
    if (!site || !site.folder || !fs.existsSync(site.folder)) {
      return resolve({ ok: false, message: 'Site folder does not exist' });
    }
    if (!fs.existsSync(path.join(site.folder, 'artisan'))) {
      return resolve({ ok: false, message: 'No artisan file found in ' + site.folder });
    }
    const installed = runtimes.installedPhp();
    const minor = (site.php && installed.includes(site.php)) ? site.php : (installed[0] || '');
    const phpDir = minor ? runtimes.phpDir(minor) : '';
    const bin = phpDir ? path.join(phpDir, isWin ? 'php.exe' : 'php') : (isWin ? 'php.exe' : 'php');
    if (phpDir && !fs.existsSync(bin)) {
      return resolve({ ok: false, message: 'PHP ' + minor + ' is not installed yet' });
    }
    const ini = phpDir ? path.join(phpDir, 'php.ini') : '';
    const args = (ini && fs.existsSync(ini)) ? ['-c', ini].concat(def.args) : def.args.slice();
    const env = Object.assign({}, process.env);
    if (phpDir && fs.existsSync(phpDir)) {
      const pathKey = Object.keys(env).find((p) => p.toLowerCase() === 'path') || (isWin ? 'Path' : 'PATH');
      env[pathKey] = phpDir + path.delimiter + (env[pathKey] || '');
    }

    const child = spawn(bin, args, { cwd: site.folder, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const handle = (chunk, isErr) => {
      const clean = chunk.toString('utf8').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
      out += clean;
      if (onLog) {
        for (const l of clean.split(/\r?\n/)) {
          if (l.trim()) onLog({ ts: Date.now(), source: 'worker', site: site.domain, level: isErr ? 'error' : 'info', message: '[artisan] ' + l.trim() });
        }
      }
    };
    if (child.stdout) child.stdout.on('data', (d) => handle(d, false));
    if (child.stderr) child.stderr.on('data', (d) => handle(d, true));
    child.on('error', (err) => resolve({ ok: false, message: err.message }));
    const timer = setTimeout(() => { try { child.kill(); } catch (e) {} resolve({ ok: false, message: 'Artisan command timed out' }); }, 60000);
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return resolve({ ok: false, message: (out.trim().split(/\r?\n/).slice(-2).join(' | ') || 'artisan exited ' + code), output: out });
      resolve({ ok: true, label: def.label, output: out.trim() });
    });
  });
}

module.exports = { readEnv, writeEnv, syncEnv, runAction, ALLOWED_ACTIONS };
