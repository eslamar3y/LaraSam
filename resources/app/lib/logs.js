'use strict';
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { paths } = require('./config');

const MAX_ENTRIES = 1200;

class LogWatcher extends EventEmitter {
  constructor(getSettings, getSites) {
    super();
    this.getSettings = getSettings;
    this.getSites = getSites || (() => []);
    this.entries = [];
    this.files = new Map(); // file -> { offset, partial }
    this.timer = null;
    this.seq = 0;
    this.started = false;
  }

  start() {
    if (this.timer) return;
    this.scan(true);
    this.timer = setInterval(() => this.scan(false), 1200);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  sources() {
    const out = [];
    const push = (file, source, site) => { if (fs.existsSync(file)) out.push({ file, source, site: site || null }); };
    const nginxLogs = paths.nginx.logs;
    try {
      for (const f of fs.readdirSync(nginxLogs)) {
        const full = path.join(nginxLogs, f);
        if (f === 'access.log') push(full, 'nginx', null);
        else if (f === 'error.log') push(full, 'nginx', null);
        else if (f.endsWith('.access.log')) push(full, 'nginx', f.replace(/\.access\.log$/, ''));
        else if (f.endsWith('.error.log')) push(full, 'nginx', f.replace(/\.error\.log$/, ''));
      }
    } catch (e) {}
    try {
      const apacheLogs = paths.apache.logs;
      for (const f of fs.readdirSync(apacheLogs)) {
        const full = path.join(apacheLogs, f);
        if (f === 'access.log') push(full, 'apache', null);
        else if (f === 'error.log') push(full, 'apache', null);
        else if (f.endsWith('.access.log')) push(full, 'apache', f.replace(/\.access\.log$/, ''));
        else if (f.endsWith('.error.log')) push(full, 'apache', f.replace(/\.error\.log$/, ''));
      }
    } catch (e) {}
    try {
      const phpLogs = path.join(paths.logs, 'php');
      for (const f of fs.readdirSync(phpLogs)) {
        const full = path.join(phpLogs, f);
        if (f.endsWith('.error.log')) push(full, 'php', null);
        else if (f.endsWith('.worker.log')) push(full, 'php', null);
      }
    } catch (e) {}
    if (fs.existsSync(paths.mysql.slow)) push(paths.mysql.slow, 'mysql', null);
    const mysqlErr = path.join(paths.logs, 'mysql', 'error.log');
    if (fs.existsSync(mysqlErr)) push(mysqlErr, 'mysql', null);
    const redisLog = path.join(paths.logs, 'redis', 'redis.log');
    if (fs.existsSync(redisLog)) push(redisLog, 'redis', null);

    // Per-site Laravel application logs (storage/logs/laravel.log or latest daily laravel-YYYY-MM-DD.log)
    try {
      const sites = this.getSites() || [];
      for (const site of sites) {
        if (!site || !site.folder || site.system) continue;
        const dir = path.join(site.folder, 'storage', 'logs');
        if (!fs.existsSync(dir)) continue;
        const allLogs = fs.readdirSync(dir).filter((f) => f.endsWith('.log'));
        const preferred = allLogs.filter((f) => /^laravel/i.test(f));
        const pool = preferred.length ? preferred : allLogs;
        const logFiles = pool
          .map((f) => {
            const full = path.join(dir, f);
            let mtime = 0;
            try { mtime = fs.statSync(full).mtimeMs; } catch (e) {}
            return { full, mtime };
          })
          .sort((a, b) => b.mtime - a.mtime);
        if (logFiles.length) push(logFiles[0].full, 'app', site.domain);
      }
    } catch (e) {}
    return out;
  }

  scan(initial) {
    for (const src of this.sources()) {
      try { this.tailFile(src, initial); } catch (e) {}
    }
  }

  tailFile(src, initial) {
    const stat = fs.statSync(src.file);
    let state = this.files.get(src.file);
    if (!state) {
      // Start from the last ~64KB on first sight so the console opens with recent history.
      const start = initial ? Math.max(0, stat.size - 64 * 1024) : stat.size;
      state = { offset: start, partial: '' };
      this.files.set(src.file, state);
    }
    if (stat.size < state.offset) { state.offset = 0; state.partial = ''; }
    if (stat.size === state.offset) return;
    const len = stat.size - state.offset;
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(src.file, 'r');
    try { fs.readSync(fd, buf, 0, len, state.offset); } finally { fs.closeSync(fd); }
    state.offset = stat.size;
    const text = state.partial + buf.toString('utf8');
    const lines = text.split(/\r?\n/);
    state.partial = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      const entry = this.parse(line, src);
      if (entry) {
        if (!entry.site) entry.site = this.siteFor(entry.message || '');
        this.add(entry);
      }
    }
  }

  siteFor(text) {
    if (!text) return null;
    let sites = [];
    try { sites = this.getSites() || []; } catch (e) { return null; }
    const norm = String(text).replace(/\\/g, '/').toLowerCase();
    for (const site of sites) {
      if (!site.folder) continue;
      const folder = String(site.folder).replace(/\\/g, '/').toLowerCase();
      if (norm.includes(folder)) return site.domain;
    }
    return null;
  }

  add(entry) {
    entry.id = ++this.seq;
    this.entries.push(entry);
    if (this.entries.length > MAX_ENTRIES) this.entries.splice(0, this.entries.length - MAX_ENTRIES);
    this.emit('entry', entry);
  }

  parse(line, src) {
    const source = src.source;
    if (source === 'apache' && line.includes('|')) {
      const parts = line.split('|');
      if (parts.length >= 7) {
        const status = parseInt(parts[4], 10);
        return {
          ts: isoOrNow(parts[0]),
          source: 'apache',
          site: parts[1] || src.site || '',
          method: parts[2],
          uri: parts[3],
          status,
          ms: Math.round((parseFloat(parts[5]) || 0) / 1000),
          level: status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info',
          message: parts[2] + ' ' + parts[3],
        };
      }
    }
    if (source === 'apache' && src.site && /AH01144|No protocol handler|proxy_fcgi|No input file/i.test(line)) {
      // Show the configuration that was actually written, not a guess about it.
      try {
        const conf = path.join(paths.apache.sites, src.site + '.conf');
        const text = fs.readFileSync(conf, 'utf8');
        const m = text.match(/ProxyPassMatch[^\r\n]*/);
        if (m) {
          return {
            ts: isoOrNow((line.match(/^\[([^\]]+)\]/) || [])[1]),
            source: 'apache',
            site: src.site,
            level: 'error',
            message: line.replace(/^\[[^\]]*\]\s*/, '').slice(0, 260),
            config: m[0],
          };
        }
      } catch (e) {}
    }
    if (source === 'apache') {
      const m = line.match(/^\[([^\]]+)\] \[([^\]]+)\] (?:\[pid[^\]]*\] )?(?:\[client [^\]]*\] )?(.*)$/);
      if (m) {
        const level = /error|crit|emerg|alert/i.test(m[2]) ? 'error' : /warn/i.test(m[2]) ? 'warn' : 'info';
        return {
          ts: isoOrNow(m[1]),
          source: 'apache',
          site: src.site || null,
          level,
          message: (m[2] + ': ' + m[3]).slice(0, 400),
        };
      }
      return null;
    }
    if (source === 'nginx' && line.includes('|') && src.file.endsWith('.log')) {
      const parts = line.split('|');
      if (parts.length >= 7) {
        const ts = parts[0];
        const host = parts[1] || src.site || '';
        const method = parts[2];
        const uri = parts[3];
        const status = parseInt(parts[4], 10);
        const seconds = parseFloat(parts[5]);
        return {
          ts: isoOrNow(ts),
          source: 'nginx',
          site: host,
          method,
          uri,
          status,
          ms: Math.round((isNaN(seconds) ? 0 : seconds) * 1000),
          level: status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info',
          message: method + ' ' + uri,
        };
      }
    }
    if (source === 'nginx') {
      const m = line.match(/^(\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}) \[(\w+)\] (.*)$/);
      if (m) {
        return {
          ts: isoFromNginx(m[1]),
          source: 'nginx',
          site: src.site || null,
          level: m[2] === 'error' || m[2] === 'crit' ? 'error' : m[2] === 'warn' ? 'warn' : 'info',
          message: m[3].replace(/^(\*?\d+#?\d*:?\s*)/, '').slice(0, 400),
        };
      }
      return null;
    }
    if (source === 'php') {
      const m = line.match(/^\[([^\]]+)\]\s*(.*)$/);
      const body = m ? m[2] : line;
      const level = /Fatal error|Parse error|Uncaught/i.test(body) ? 'error' : /Warning|Deprecated/i.test(body) ? 'warn' : 'info';
      return {
        ts: m ? isoFromPhp(m[1]) : new Date().toISOString(),
        source: 'php',
        level,
        message: body.slice(0, 500),
      };
    }
    if (source === 'mysql') {
      if (line.startsWith('# Time:')) return null;
      const slow = line.match(/^# Query_time:\s*([\d.]+)\s+Lock_time:\s*([\d.]+)\s+Rows_sent:\s*(\d+)\s+Rows_examined:\s*(\d+)/);
      if (slow) {
        this._pendingSlow = { ms: Math.round(parseFloat(slow[1]) * 1000), rows: parseInt(slow[3], 10) };
        return null;
      }
      if (/^SET timestamp=/.test(line) || /^use /i.test(line) || /^#/.test(line)) return null;
      if (this._pendingSlow) {
        const info = this._pendingSlow;
        this._pendingSlow = null;
        return {
          ts: new Date().toISOString(),
          source: 'mysql',
          level: 'slow',
          ms: info.ms,
          message: 'slow query: ' + line.trim().slice(0, 300),
        };
      }
      const err = line.match(/^(\S+)\s+\d+\s+\[(\w+)\]\s*(.*)$/);
      if (err) {
        return {
          ts: isoOrNow(err[1]),
          source: 'mysql',
          level: /error/i.test(err[2]) ? 'error' : 'info',
          message: err[3].slice(0, 400),
        };
      }
      return { ts: new Date().toISOString(), source: 'mysql', level: 'info', message: line.trim().slice(0, 300) };
    }
    if (source === 'app') {
      const m = line.match(/^\[(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}[^\]]*)\]\s+([A-Za-z0-9_-]+)\.([A-Z]+):\s*(.*)$/);
      if (!m) return null; // skip raw stack-trace continuation lines to keep console readable
      const sev = m[3];
      const level = /ERROR|CRITICAL|ALERT|EMERGENCY/i.test(sev) ? 'error' : /WARNING|NOTICE/i.test(sev) ? 'warn' : 'info';
      return {
        ts: isoOrNow(m[1].replace(' ', 'T')),
        source: 'app',
        site: src.site || null,
        level,
        message: sev + ': ' + m[4].slice(0, 600),
      };
    }
    if (source === 'redis') {
      const m = line.match(/^\d+:[A-Z] \d{2} \w{3} \d{4} [\d:.]+ (\S) (.*)$/);
      const body = m ? m[2] : line;
      return {
        ts: new Date().toISOString(),
        source: 'redis',
        level: /refused|error|warning/i.test(body) ? 'warn' : 'info',
        message: body.slice(0, 400),
      };
    }
    return null;
  }

  clear() {
    this.entries = [];
  }
}

function isoOrNow(v) {
  const d = new Date(v);
  return isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

function isoFromNginx(v) {
  const d = new Date(v.replace(/\//g, '-').replace(' ', 'T'));
  return isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

function isoFromPhp(v) {
  const d = new Date(v);
  return isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

module.exports = { LogWatcher };
