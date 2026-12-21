'use strict';
/**
 * One-click public sharing via Cloudflare Quick Tunnels (cloudflared).
 * Free, no account or API token required. Downloads cloudflared.exe once
 * into runtime/cloudflared/ on first use.
 */
const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const { RUNTIME, isWin } = require('./config');
const { killTree } = require('./util');

const CLOUDFLARED_URL = isWin
  ? 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe'
  : 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64';

function binPath() {
  return path.join(RUNTIME, 'cloudflared', isWin ? 'cloudflared.exe' : 'cloudflared');
}

function downloadFile(url, dest, redirects) {
  redirects = redirects || 0;
  return new Promise((resolve, reject) => {
    if (redirects > 8) return reject(new Error('Too many redirects'));
    const lib = url.startsWith('https:') ? https : http;
    const req = lib.get(url, { headers: { 'User-Agent': 'LaraSam/0.7' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return resolve(downloadFile(new URL(res.headers.location, url).toString(), dest, redirects + 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error('HTTP ' + res.statusCode + ' downloading cloudflared'));
      }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const tmp = dest + '.part';
      const out = fs.createWriteStream(tmp);
      res.pipe(out);
      out.on('finish', () => {
        out.close(() => {
          try { fs.renameSync(tmp, dest); } catch (e) { return reject(e); }
          if (!isWin) { try { fs.chmodSync(dest, 0o755); } catch (e) {} }
          resolve(dest);
        });
      });
      out.on('error', reject);
      res.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(120000, () => req.destroy(new Error('Download timed out')));
  });
}

class TunnelManager extends EventEmitter {
  constructor() {
    super();
    this.tunnels = new Map(); // siteId -> { child, url, domain, startedAt }
  }

  snapshot() {
    const out = {};
    for (const [siteId, rec] of this.tunnels.entries()) {
      out[siteId] = { url: rec.url, domain: rec.domain, startedAt: rec.startedAt };
    }
    return out;
  }

  async ensureBinary() {
    const exe = binPath();
    if (fs.existsSync(exe)) return exe;
    return downloadFile(CLOUDFLARED_URL, exe);
  }

  async start(site, settings) {
    if (!site) return { ok: false, message: 'Site not found' };
    if (this.tunnels.has(site.id)) {
      const cur = this.tunnels.get(site.id);
      return { ok: true, url: cur.url, domain: cur.domain, already: true };
    }
    let exe;
    try {
      exe = await this.ensureBinary();
    } catch (err) {
      return { ok: false, message: 'Could not download cloudflared: ' + err.message };
    }

    const ssl = require('./ssl');
    const cert = ssl.sitePaths(site.domain);
    const useSsl = !!(site.ssl && fs.existsSync(cert.crt) && fs.existsSync(cert.key));
    const port = useSsl ? (settings.httpsPort || 443) : (settings.httpPort || 80);
    const origin = (useSsl ? 'https://' : 'http://') + '127.0.0.1:' + port;
    const args = ['tunnel', '--url', origin, '--http-host-header', site.domain];
    if (useSsl) {
      args.push('--no-tls-verify', '--origin-server-name', site.domain);
    }

    return new Promise((resolve) => {
      const env = Object.assign({}, process.env, { GODEBUG: 'x509negativeserial=1' });
      const child = spawn(exe, args, { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let resolved = false;
      let buf = '';

      const finish = (res) => {
        if (resolved) return;
        resolved = true;
        clearTimeout(timer);
        resolve(res);
      };

      const onData = (d) => {
        const chunk = d.toString('utf8');
        buf = (buf + chunk).slice(-4000);
        const m = buf.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
        if (m && !resolved) {
          const url = m[0];
          this.tunnels.set(site.id, { child, url, domain: site.domain, startedAt: Date.now() });
          this.emit('changed');
          finish({ ok: true, url, domain: site.domain });
        }
      };

      if (child.stdout) child.stdout.on('data', onData);
      if (child.stderr) child.stderr.on('data', onData);

      child.on('error', (err) => {
        this.tunnels.delete(site.id);
        this.emit('changed');
        finish({ ok: false, message: err.message });
      });
      child.on('close', (code) => {
        if (this.tunnels.has(site.id)) {
          this.tunnels.delete(site.id);
          this.emit('changed');
        }
        finish({ ok: false, message: 'cloudflared exited (code ' + code + ')' });
      });

      const timer = setTimeout(() => {
        if (!resolved) {
          try { killTree(child.pid); } catch (e) {}
          finish({ ok: false, message: 'Timed out waiting for Cloudflare tunnel URL. Check your internet connection.' });
        }
      }, 25000);
    });
  }

  stop(siteId) {
    const rec = this.tunnels.get(siteId);
    if (!rec) return { ok: true };
    this.tunnels.delete(siteId);
    try { if (rec.child && rec.child.pid) killTree(rec.child.pid); } catch (e) {}
    this.emit('changed');
    return { ok: true };
  }

  stopAll() {
    for (const [id, rec] of Array.from(this.tunnels.entries())) {
      this.tunnels.delete(id);
      try { if (rec.child && rec.child.pid) killTree(rec.child.pid); } catch (e) {}
    }
    return { ok: true };
  }
}

module.exports = { TunnelManager, binPath };
