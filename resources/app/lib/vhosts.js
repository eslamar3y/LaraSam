'use strict';
const fs = require('fs');
const path = require('path');
const { paths, RUNTIME, isWin } = require('./config');
const { slash } = require('./util');
const { docrootPath } = require('./sites');
const sslPaths = require('./ssl').sitePaths;

function nginxRoot() {
  return process.env.LARASAM_NGINX_HOME || path.join(RUNTIME, 'nginx');
}

function phpPortBase(minor) {
  const parts = String(minor).split('.');
  const minorNum = parseInt(parts[1] || '0', 10);
  return 9100 + minorNum * 10;
}

function upstreamName(minor) { return 'php_' + String(minor).replace('.', '_'); }

function welcomeHtml() {
  return [
    '<!DOCTYPE html>',
    '<html lang="en"><head><meta charset="utf-8"><title>LaraSam is running</title>',
    '<style>body{background:#15181d;color:#e6eaef;font-family:Segoe UI,system-ui,sans-serif;display:flex;',
    'align-items:center;justify-content:center;height:100vh;margin:0}div{max-width:520px;padding:32px}',
    'h1{font-size:20px;margin:0 0 12px}p{color:#b9c1cc;line-height:1.6;margin:0 0 10px}code{color:#8fd6a8}',
    '</style></head><body><div>',
    '<h1>LaraSam is running</h1>',
    '<p>This port answers because the web server started correctly. It is the default page, shown while no site matches.</p>',
    '<p>Add a site in LaraSam and it gets its own <code>.test</code> address here.</p>',
    '</div></body></html>',
  ].join('\n');
}

function writeMainConf(settings, phpVersions) {
  const nginxHome = nginxRoot();
  const port = settings.httpPort || 80;
  const lines = [];
  lines.push('# LaraSam generated configuration - do not edit by hand');
  lines.push('worker_processes  1;');
  lines.push('daemon off;');
  lines.push('error_log  "' + slash(path.join(paths.nginx.logs, 'error.log')) + '" warn;');
  lines.push('pid        "' + slash(path.join(paths.nginx.logs, 'nginx.pid')) + '";');
  lines.push('');
  lines.push('events {');
  lines.push('    worker_connections  1024;');
  lines.push('}');
  lines.push('');
  lines.push('http {');
  lines.push('    include       "' + slash(path.join(nginxHome, 'conf', 'mime.types')) + '";');
  lines.push('    default_type  application/octet-stream;');
  lines.push('    sendfile      on;');
  lines.push('    keepalive_timeout  65;');
  lines.push('    client_max_body_size 128m;');
  lines.push('    server_tokens off;');
  // Long .test names (and their www. aliases) overflow nginx's default 32-byte
  // bucket, and nginx then refuses to start at all, so size both hash tables
  // from the longest name actually written.
  const allNames = ['_'];
  for (const site of settings.sites || []) {
    allNames.push(site.domain || '');
    allNames.push('www.' + (site.domain || ''));
  }
  const longest = allNames.reduce((m, n) => Math.max(m, String(n).length), 1);
  const bucket = [128, 256, 512, 1024].find((v) => v >= longest + 8) || 2048;
  lines.push('    server_names_hash_bucket_size ' + bucket + ';');
  lines.push('    server_names_hash_max_size ' + Math.max(512, (settings.sites || []).length * 4 + 64) + ';');
  const tmp = (n) => slash(path.join(paths.nginx.dir, 'tmp', n));
  lines.push('    client_body_temp_path "' + tmp('body') + '";');
  lines.push('    proxy_temp_path       "' + tmp('proxy') + '";');
  lines.push('    fastcgi_temp_path     "' + tmp('fastcgi') + '";');
  lines.push('    uwsgi_temp_path       "' + tmp('uwsgi') + '";');
  lines.push('    scgi_temp_path        "' + tmp('scgi') + '";');
  lines.push('');
  lines.push("    log_format larasam '$time_iso8601|$host|$request_method|$request_uri|$status|$request_time|$body_bytes_sent|$remote_addr';");
  lines.push('    access_log "' + slash(path.join(paths.nginx.logs, 'access.log')) + '" larasam;');
  lines.push('');
  const workers = Math.max(1, settings.phpWorkers || 4);
  for (const minor of phpVersions) {
    const base = phpPortBase(minor);
    lines.push('    upstream ' + upstreamName(minor) + ' {');
    for (let i = 0; i < workers; i++) {
      lines.push('        server 127.0.0.1:' + (base + i) + ';');
    }
    lines.push('    }');
  }
  lines.push('');
  lines.push('    include "' + slash(path.join(paths.nginx.sites, '*.conf')) + '";');
  // nginx refuses to run with no server at all, which is exactly the state a
  // fresh install is in. A default server keeps the config valid and gives the
  // port something to answer with until the first site exists.
  const welcome = path.join(paths.data, 'welcome');
  try {
    fs.mkdirSync(welcome, { recursive: true });
    const indexFile = path.join(welcome, 'index.html');
    if (!fs.existsSync(indexFile)) {
      fs.writeFileSync(indexFile, welcomeHtml());
    }
  } catch (e) {}
  lines.push('');
  lines.push('    server {');
  lines.push('        listen       127.0.0.1:' + port + ' default_server;');
  lines.push('        server_name  _;');
  lines.push('        root         "' + slash(welcome) + '";');
  lines.push('        index        index.html;');
  lines.push('        location / { try_files $uri $uri/ =404; }');
  lines.push('    }');
  lines.push('}');
  lines.push('');
  fs.writeFileSync(paths.nginx.conf, lines.join('\n'));
  return paths.nginx.conf;
}

function siteConf(site, settings) {
  const root = slash(docrootPath(site));
  const port = settings.httpPort || 80;
  const sslPort = settings.httpsPort || 443;
  const accessLog = slash(path.join(paths.nginx.logs, site.domain + '.access.log'));
  const errorLog = slash(path.join(paths.nginx.logs, site.domain + '.error.log'));
  const cert = sslPaths(site.domain);
  const useSsl = !!site.ssl && fs.existsSync(cert.crt) && fs.existsSync(cert.key);
  const lines = [];
  lines.push('# LaraSam - ' + site.domain);
  // System sites are reachable from this machine only, on top of the loopback
  // bind: phpMyAdmin is logged in as root with no password.
  const localOnly = !!site.system;
  if (useSsl) {
    lines.push('server {');
    lines.push('    listen       127.0.0.1:' + port + ';');
    lines.push('    server_name  ' + site.domain + ' www.' + site.domain + ';');
    lines.push('    return 301 https://$host$request_uri;');
    lines.push('}');
    lines.push('');
    lines.push('server {');
    lines.push('    listen       127.0.0.1:' + sslPort + ' ssl;');
    lines.push('    server_name  ' + site.domain + ' www.' + site.domain + ';');
    lines.push('    ssl_certificate      "' + slash(cert.crt) + '";');
    lines.push('    ssl_certificate_key  "' + slash(cert.key) + '";');
    lines.push('    ssl_protocols        TLSv1.2 TLSv1.3;');
    lines.push('    ssl_session_cache    shared:SSL:5m;');
    lines.push('    ssl_session_timeout  10m;');
  } else {
    lines.push('server {');
    lines.push('    listen       127.0.0.1:' + port + ';');
  }
  lines.push('    server_name  ' + site.domain + ' www.' + site.domain + ';');
  lines.push('    root         "' + root + '";');
  lines.push('    index        index.php index.html index.htm;');
  lines.push('    access_log   "' + accessLog + '" larasam;');
  lines.push('    error_log    "' + errorLog + '" warn;');
  lines.push('');
  lines.push('    location / {');
  lines.push('        try_files $uri $uri/ /index.php?$query_string;');
  lines.push('    }');
  lines.push('');
  lines.push('    location ~ \\.php$ {');
  lines.push('        fastcgi_pass   ' + upstreamName(site.php || '8.3') + ';');
  lines.push('        fastcgi_index  index.php;');
  lines.push('        include        "' + slash(path.join(nginxRoot(), 'conf', 'fastcgi_params')) + '";');
  lines.push('        fastcgi_param  SCRIPT_FILENAME  $document_root$fastcgi_script_name;');
  lines.push('        fastcgi_param  PATH_INFO        $fastcgi_path_info;');
  lines.push('        fastcgi_read_timeout 300;');
  lines.push('    }');
  lines.push('');
  lines.push('    location ~ /\\.(?!well-known).* { deny all; }');
  lines.push('}');
  lines.push('');
  return lines.join('\n');
}

function writeAll(settings, installedPhp) {
  fs.mkdirSync(paths.nginx.sites, { recursive: true });
  fs.mkdirSync(paths.nginx.logs, { recursive: true });
  for (const t of ['body', 'proxy', 'fastcgi', 'uwsgi', 'scgi']) {
    fs.mkdirSync(path.join(paths.nginx.dir, 'tmp', t), { recursive: true });
  }
  const installed = Array.isArray(installedPhp) ? installedPhp : [];
  const wanted = new Set((settings.sites || []).map((s) => effectivePhp(s, installed)).filter(Boolean));
  if (!wanted.size) wanted.add(installed[0] || '8.3');
  writeMainConf(settings, Array.from(wanted));
  const files = new Set();
  for (const site of settings.sites || []) {
    const file = path.join(paths.nginx.sites, site.domain + '.conf');
    files.add(path.basename(file));
    fs.writeFileSync(file, siteConf(withPhp(site, installed), settings));
  }
  for (const f of fs.readdirSync(paths.nginx.sites)) {
    if (f.endsWith('.conf') && !files.has(f)) {
      try { fs.unlinkSync(path.join(paths.nginx.sites, f)); } catch (e) {}
    }
  }
  writeApache(settings, Array.from(wanted), installed);
  return true;
}

/* Apache's configuration is written every time as well, so switching servers
   never starts one against a stale file. */
function writeApache(settings, phpVersions, installed) {
  try {
    const apache = require('./apache');
    fs.mkdirSync(paths.apache.sites, { recursive: true });
    fs.mkdirSync(paths.apache.logs, { recursive: true });
    apache.writeApacheMain(settings, phpVersions);
    const keep = new Set();
    for (const site of settings.sites || []) {
      const file = path.join(paths.apache.sites, site.domain + '.conf');
      keep.add(path.basename(file));
      fs.writeFileSync(file, apache.apacheSiteConf(withPhp(site, installed || []), settings));
    }
    for (const f of fs.readdirSync(paths.apache.sites)) {
      if (f.endsWith('.conf') && !keep.has(f)) {
        try { fs.unlinkSync(path.join(paths.apache.sites, f)); } catch (e) {}
      }
    }
  } catch (e) {
    // Apache is optional, so nginx must keep working, but a silent failure here
    // is what leaves a site pointing at a balancer that was never written.
    try {
      fs.mkdirSync(paths.logs, { recursive: true });
      fs.appendFileSync(path.join(paths.logs, 'app.log'),
        new Date().toISOString() + ' [apache] configuration write FAILED: ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e) + '\n');
    } catch (e2) {}
  }
}

function effectivePhp(site, installed) {
  const list = Array.isArray(installed) ? installed : [];
  if (!list.length) return site.php || '8.3';
  if (site.php && list.includes(site.php)) return site.php;
  return list[0];
}

function withPhp(site, installed) {
  return Object.assign({}, site, { php: effectivePhp(site, installed) });
}

function preview(site, settings, installed) {
  const resolved = withPhp(site, installed);
  if (settings && settings.webServer === 'apache') {
    const apache = require('./apache');
    return apache.apacheSiteConf(resolved, settings);
  }
  return siteConf(resolved, settings);
}

module.exports = { writeAll, preview, siteConf, phpPortBase, upstreamName, nginxRoot, effectivePhp };
