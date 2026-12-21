'use strict';
/**
 * Per-site Laravel background workers manager:
 *   - queue    : php artisan queue:work --tries=3
 *   - schedule : php artisan schedule:work
 *   - reverb   : php artisan reverb:start
 *   - vite     : npm run dev
 *
 * Streams stdout/stderr directly into LaraSam's live log console.
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const { isWin } = require('./config');
const { killTree } = require('./util');

const KINDS = {
  queue: { label: 'Queue', artisan: true, args: ['artisan', 'queue:work', '--tries=3'] },
  schedule: { label: 'Schedule', artisan: true, args: ['artisan', 'schedule:work'] },
  reverb: { label: 'Reverb', artisan: true, args: ['artisan', 'reverb:start'] },
  vite: { label: 'Vite', npm: true, args: ['run', 'dev'] },
};

class WorkerManager extends EventEmitter {
  constructor(runtimes) {
    super();
    this.runtimes = runtimes;
    this.procs = new Map(); // `${siteId}:${kind}` -> { child, siteId, domain, kind, startedAt }
  }

  key(siteId, kind) {
    return siteId + ':' + kind;
  }

  snapshot() {
    const out = {};
    for (const [, rec] of this.procs.entries()) {
      if (!out[rec.siteId]) out[rec.siteId] = {};
      out[rec.siteId][rec.kind] = { running: true, pid: rec.child.pid, startedAt: rec.startedAt };
    }
    return out;
  }

  start(site, kind) {
    const def = KINDS[kind];
    if (!def) return { ok: false, message: 'Unknown worker kind: ' + kind };
    if (!site || !site.folder || !fs.existsSync(site.folder)) {
      return { ok: false, message: 'Site folder does not exist' };
    }
    const k = this.key(site.id, kind);
    if (this.procs.has(k)) return { ok: true, already: true };

    const installed = this.runtimes.installedPhp();
    const minor = (site.php && installed.includes(site.php)) ? site.php : (installed[0] || '');
    const phpDir = minor ? this.runtimes.phpDir(minor) : '';
    const env = Object.assign({}, process.env);
    if (phpDir && fs.existsSync(phpDir)) {
      const pathKey = Object.keys(env).find((p) => p.toLowerCase() === 'path') || (isWin ? 'Path' : 'PATH');
      env[pathKey] = phpDir + path.delimiter + (env[pathKey] || '');
    }

    let bin;
    let args;
    if (def.artisan) {
      if (!fs.existsSync(path.join(site.folder, 'artisan'))) {
        return { ok: false, message: 'No artisan file found in ' + site.folder };
      }
      bin = phpDir ? path.join(phpDir, isWin ? 'php.exe' : 'php') : (isWin ? 'php.exe' : 'php');
      if (phpDir && !fs.existsSync(bin)) {
        return { ok: false, message: 'PHP ' + minor + ' is not installed yet' };
      }
      const ini = phpDir ? path.join(phpDir, 'php.ini') : '';
      args = (ini && fs.existsSync(ini)) ? ['-c', ini].concat(def.args) : def.args.slice();
    } else {
      if (!fs.existsSync(path.join(site.folder, 'package.json'))) {
        return { ok: false, message: 'No package.json found in ' + site.folder };
      }
      if (isWin) {
        const comspec = process.env.ComSpec || path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
        bin = comspec;
        args = ['/c', 'npm', 'run', 'dev'];
      } else {
        bin = 'npm';
        args = def.args.slice();
      }
    }

    const child = spawn(bin, args, {
      cwd: site.folder,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const emitLines = (chunk, isErr) => {
      const text = chunk.toString('utf8').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
      for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) continue;
        const level = isErr || /error|exception|failed/i.test(line) ? 'error' : /warn/i.test(line) ? 'warn' : 'info';
        this.emit('log', {
          ts: Date.now(),
          source: 'worker',
          site: site.domain,
          level,
          message: '[' + kind + '] ' + line,
        });
      }
    };

    if (child.stdout) child.stdout.on('data', (d) => emitLines(d, false));
    if (child.stderr) child.stderr.on('data', (d) => emitLines(d, true));

    const rec = { child, siteId: site.id, domain: site.domain, kind, startedAt: Date.now() };
    this.procs.set(k, rec);

    child.on('error', (err) => {
      this.procs.delete(k);
      this.emit('log', { ts: Date.now(), source: 'worker', site: site.domain, level: 'error', message: '[' + kind + '] ' + err.message });
      this.emit('changed');
    });
    child.on('close', (code) => {
      if (this.procs.get(k) === rec) this.procs.delete(k);
      this.emit('log', { ts: Date.now(), source: 'worker', site: site.domain, level: code && code !== 0 ? 'warn' : 'info', message: '[' + kind + '] stopped (code ' + (code == null ? 0 : code) + ')' });
      this.emit('changed');
    });

    this.emit('log', { ts: Date.now(), source: 'worker', site: site.domain, level: 'info', message: '[' + kind + '] started (' + (def.artisan ? 'PHP ' + minor : 'npm run dev') + ')' });
    this.emit('changed');
    return { ok: true, pid: child.pid };
  }

  stop(siteId, kind) {
    const k = this.key(siteId, kind);
    const rec = this.procs.get(k);
    if (!rec) return { ok: true };
    this.procs.delete(k);
    try { if (rec.child && rec.child.pid) killTree(rec.child.pid); } catch (e) {}
    this.emit('changed');
    return { ok: true };
  }

  stopSite(siteId) {
    for (const [k, rec] of Array.from(this.procs.entries())) {
      if (rec.siteId === siteId) {
        this.procs.delete(k);
        try { if (rec.child && rec.child.pid) killTree(rec.child.pid); } catch (e) {}
      }
    }
    this.emit('changed');
    return { ok: true };
  }

  stopAll() {
    for (const [k, rec] of Array.from(this.procs.entries())) {
      this.procs.delete(k);
      try { if (rec.child && rec.child.pid) killTree(rec.child.pid); } catch (e) {}
    }
    return { ok: true };
  }
}

module.exports = { WorkerManager, KINDS };
