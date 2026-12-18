'use strict';
/**
 * Apache configuration generation. Kept beside the Nginx generator so a
 * switch between the two only rewrites files and restarts the web server.
 */
const fs = require('fs');
const path = require('path');
const { paths, RUNTIME, isWin } = require('./config');
const { slash } = require('./util');
const { docrootPath } = require('./sites');
const sslPaths = require('./ssl').sitePaths;
const { phpPortBase } = require('./vhosts');

function apacheHome() {
  return process.env.LARASAM_APACHE_HOME || path.join(RUNTIME, 'apache');
}

const BASE_MODULES = [
  'authz_core', 'authz_host', 'authn_core', 'authn_file', 'auth_basic',
  'access_compat', 'dir', 'mime', 'log_config', 'env', 'headers', 'alias',
  'rewrite', 'filter', 'deflate', 'expires', 'setenvif', 'proxy',
  'slotmem_shm',
  'proxy_balancer',
  'lbmethod_byrequests',
  'proxy_fcgi', 'unixd',
];

/* The modules folder is not always directly under the home we expect: an
   archive can leave it one level down. Find it once and remember it. */
let modulesDirCache = null;
function modulesDir() {
  if (modulesDirCache && fs.existsSync(modulesDirCache)) return modulesDirCache;
  const candidates = [path.join(apacheHome(), 'modules')];
  try {
    for (const entry of fs.readdirSync(apacheHome(), { withFileTypes: true })) {
      if (entry.isDirectory()) candidates.push(path.join(apacheHome(), entry.name, 'modules'));
    }
  } catch (e) {}
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'mod_proxy.so'))) {
      modulesDirCache = dir;
      return dir;
    }
  }
  return candidates[0];
}

function moduleLine(name) {
  // Only load a module when the build ships it as a file: Debian/Ubuntu builds
  // several of these in, and LoadModule on a built-in one is a fatal error.
  const dir = modulesDir();
  const file = path.join(dir, 'mod_' + name + '.so');
  if (!fs.existsSync(file)) return null;
  return 'LoadModule ' + name + '_module "' + slash(file) + '"';
}

function writeApacheMain(settings, phpVersions) {
  fs.mkdirSync(paths.apache.dir, { recursive: true });
  fs.mkdirSync(paths.apache.sites, { recursive: true });
  fs.mkdirSync(paths.apache.logs, { recursive: true });
  const port = settings.httpPort || 80;
  const sslPort = settings.httpsPort || 443;
  const workers = Math.max(1, settings.phpWorkers || 4);
  const home = apacheHome();
  const lines = [];
  lines.push('# LaraSam generated Apache configuration - do not edit by hand');
  lines.push('ServerRoot "' + slash(home) + '"');
  lines.push('ServerName localhost');
  lines.push('Listen 127.0.0.1:' + port);
  lines.push('Listen 127.0.0.1:' + sslPort);
  fs.mkdirSync(path.join(paths.apache.dir, 'run'), { recursive: true });
  lines.push('DefaultRuntimeDir "' + slash(path.join(paths.apache.dir, 'run')) + '"');
  lines.push('PidFile "' + slash(path.join(paths.apache.dir, 'httpd.pid')) + '"');
  lines.push('ErrorLog "' + slash(path.join(paths.apache.logs, 'error.log')) + '"');
  lines.push('LogLevel warn');
  lines.push('ServerTokens Prod');
  lines.push('ServerSignature Off');
  lines.push('');
  const mpm = moduleLine(isWin ? 'mpm_winnt' : 'mpm_event');
  if (mpm) lines.push(mpm);
  for (const m of BASE_MODULES) { const line = moduleLine(m); if (line) lines.push(line); }
  for (const m of ['ssl', 'socache_shmcb']) { const line = moduleLine(m); if (line) lines.push(line); }
  lines.push('');
  lines.push('<IfModule ssl_module>');
  lines.push('    SSLSessionCache "shmcb:' + slash(path.join(paths.apache.dir, 'run', 'ssl_scache')) + '(512000)"');
  lines.push('</IfModule>');
  lines.push('');
  if (isWin) {
    lines.push('<IfModule mpm_winnt_module>');
    lines.push('    ThreadsPerChild 64');
    lines.push('    MaxConnectionsPerChild 0');
    lines.push('</IfModule>');
  } else {
    lines.push('<IfModule mpm_event_module>');
    lines.push('    StartServers 2');
    lines.push('    MinSpareThreads 8');
    lines.push('    MaxSpareThreads 32');
    lines.push('    ThreadsPerChild 16');
    lines.push('</IfModule>');
  }
  lines.push('');
  if (!isWin) {
    lines.push('User ' + (process.env.USER || 'nobody'));
    lines.push('Group ' + (process.env.USER || 'nogroup'));
  }
  const typesCandidates = [
    path.join(apacheHome(), 'conf', 'mime.types'),
    '/etc/apache2/mime.types',
    '/etc/mime.types',
  ];
  const typesConfig = typesCandidates.find((f) => fs.existsSync(f));
  if (typesConfig) lines.push('TypesConfig "' + slash(typesConfig) + '"');
  lines.push('DirectoryIndex index.php index.html index.htm');
  lines.push('AddDefaultCharset UTF-8');
  lines.push('EnableSendfile Off');
  lines.push('');
  lines.push('LogFormat "%{%Y-%m-%dT%H:%M:%S}t|%V|%m|%U|%>s|%D|%B|%a" larasam');
  lines.push('CustomLog "' + slash(path.join(paths.apache.logs, 'access.log')) + '" larasam');
  lines.push('');
  // One FastCGI balancer per installed PHP version. The balancer form is the
  // one that passes SCRIPT_FILENAME correctly to php-cgi; a direct fcgi://
  // address does not, so the extra modules are a cost worth paying.
  for (const minor of phpVersions) {
    const base = phpPortBase(minor);
    lines.push('<Proxy "balancer://' + upstreamName(minor) + '">');
    for (let i = 0; i < workers; i++) {
      lines.push('    BalancerMember "fcgi://127.0.0.1:' + (base + i) + '" retry=0');
    }
    lines.push('</Proxy>');
  }
  lines.push('');
  lines.push('IncludeOptional "' + slash(path.join(paths.apache.sites, '*.conf')) + '"');
  lines.push('');
  fs.writeFileSync(paths.apache.conf, lines.join('\n'));
  return paths.apache.conf;
}

function upstreamName(minor) {
  return 'php_' + String(minor).replace('.', '_');
}

function apacheSiteConf(site, settings) {
  const root = slash(docrootPath(site));
  const port = settings.httpPort || 80;
  const sslPort = settings.httpsPort || 443;
  const domain = site.domain;
  const minor = site.php || '8.3';
  const accessLog = slash(path.join(paths.apache.logs, domain + '.access.log'));
  const errorLog = slash(path.join(paths.apache.logs, domain + '.error.log'));
  const cert = sslPaths(domain);
  const useSsl = !!site.ssl && fs.existsSync(cert.crt) && fs.existsSync(cert.key);

  const body = (listenLine, sslLines) => {
    const out = [];
    out.push('<VirtualHost ' + listenLine + '>');
    out.push('    ServerName ' + domain);
    out.push('    ServerAlias www.' + domain);
    out.push('    DocumentRoot "' + root + '"');
    if (sslLines && sslLines.length) sslLines.forEach((l) => out.push('    ' + l));
    // Anything above the document root must not be read as configuration: a
    // project .htaccess in the folder above public/ is not ours to honour and
    // its <IfModule> blocks fail in that context.
    const siteRoot = slash(site.folder || '');
    if (siteRoot && siteRoot !== root) {
      out.push('    <Directory "' + siteRoot + '">');
      out.push('        AllowOverride None');
      if (site.system) {
      out.push('        Require ip 127.0.0.1 ::1');
    } else {
      out.push('        Require ip 127.0.0.1 ::1');
    }
      out.push('    </Directory>');
    }
    out.push('    <Directory "' + root + '">');
    out.push('        Options Indexes FollowSymLinks');
    out.push('        AllowOverride All');
    // PHP needs PATH_INFO to survive an .htaccess rewrite; without this Apache
    // answers 404 for /route -> index.php, which is every Laravel request.
    out.push('        AcceptPathInfo On');
    out.push('        Require all granted');
    out.push('    </Directory>');
    out.push('    # PHP through the FastCGI pool for this site\'s version');
    out.push('    <FilesMatch "\\.php$">');
    out.push('        SetHandler "proxy:balancer://' + upstreamName(minor) + '/"');
    out.push('    </FilesMatch>');
    out.push('    ProxyFCGIBackendType GENERIC');
    if (isWin) {
      out.push('    ProxyFCGISetEnvIf "reqenv(\'SCRIPT_FILENAME\') =~ m#^(?:proxy:fcgi://[^/]+)?/([A-Za-z]:/.*)#" SCRIPT_FILENAME "$1"');
      out.push('    ProxyFCGISetEnvIf "reqenv(\'SCRIPT_FILENAME\') =~ m#^([A-Za-z]:/.*)#" PATH_TRANSLATED "$1"');
    } else {
      out.push('    ProxyFCGISetEnvIf "true" PATH_TRANSLATED "%{REQUEST_FILENAME}"');
    }
    out.push('    ErrorLog "' + errorLog + '"');
    out.push('    CustomLog "' + accessLog + '" larasam');
    out.push('</VirtualHost>');
    return out;
  };

  const lines = ['# LaraSam - ' + domain + ' (Apache)'];
  if (useSsl) {
    lines.push('# redirect http to https for ' + domain);
    lines.push('<VirtualHost 127.0.0.1:' + port + '>');
    lines.push('    ServerName ' + domain);
    lines.push('    ServerAlias www.' + domain);
    lines.push('    Redirect permanent / https://' + domain + '/');
    lines.push('</VirtualHost>');
    lines.push('');
    lines.push(...body('127.0.0.1:' + sslPort, [
      'SSLEngine on',
      'SSLCertificateFile "' + slash(cert.crt) + '"',
      'SSLCertificateKeyFile "' + slash(cert.key) + '"',
      'SSLProtocol all -SSLv3 -TLSv1 -TLSv1.1',
    ]));
  } else {
    lines.push(...body('127.0.0.1:' + port, null));
  }
  lines.push('');
  return lines.join('\n');
}

module.exports = { writeApacheMain, apacheSiteConf, apacheHome, upstreamName, modulesDir };
