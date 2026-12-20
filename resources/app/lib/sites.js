'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function slug(name) {
  return String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'site';
}

function dbName(name) {
  return String(name).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'site';
}

function detectFramework(folder) {
  try {
    const composer = JSON.parse(fs.readFileSync(path.join(folder, 'composer.json'), 'utf8'));
    const req = Object.assign({}, composer.require || {});
    if (req['laravel/framework']) {
      const v = String(req['laravel/framework']).replace(/[^0-9.]/g, '');
      const major = v.split('.')[0];
      return major ? 'Laravel ' + major : 'Laravel';
    }
    if (req['symfony/framework-bundle']) return 'Symfony';
    if (req['slim/slim']) return 'Slim';
  } catch (e) {}
  try {
    if (fs.existsSync(path.join(folder, 'wp-config.php'))) return 'WordPress';
    if (fs.existsSync(path.join(folder, 'artisan'))) return 'Laravel';
    if (fs.existsSync(path.join(folder, 'index.php'))) return 'Plain PHP';
  } catch (e) {}
  return 'Plain PHP';
}

function detectDocroot(folder) {
  try {
    if (fs.existsSync(path.join(folder, 'public', 'index.php'))) return 'public';
    if (fs.existsSync(path.join(folder, 'public'))) return 'public';
    if (fs.existsSync(path.join(folder, 'web'))) return 'web';
  } catch (e) {}
  return '.';
}

function makeSite({ name, folder, domain, php, docroot, framework, database }) {
  const clean = slug(name || path.basename(folder || 'site'));
  return {
    id: 'site-' + crypto.randomBytes(4).toString('hex'),
    name: clean,
    domain: domain || clean + '.test',
    folder: folder || '',
    docroot: docroot || detectDocroot(folder || ''),
    php: php || '8.3',
    framework: framework || detectFramework(folder || ''),
    database: database || dbName(clean),
    ssl: false,
    createdAt: new Date().toISOString(),
  };
}

const SUPPORTED_PHP = ['8.1', '8.2', '8.3', '8.4'];

function extractPhpMinor(raw) {
  const m = String(raw || '').match(/(\d+)\.(\d+)/);
  if (!m) return null;
  const minor = m[1] + '.' + m[2];
  return SUPPORTED_PHP.includes(minor) ? minor : null;
}

function detectPinnedPhp(folder) {
  if (!folder) return null;
  // 1. .php-version (committable standard file, e.g. "8.3" or "8.3.14")
  try {
    const pvFile = path.join(folder, '.php-version');
    if (fs.existsSync(pvFile)) {
      const lines = fs.readFileSync(pvFile, 'utf8').split(/\r?\n/);
      const first = lines.map((l) => l.trim()).find((l) => l && !l.startsWith('#'));
      const minor = extractPhpMinor(first);
      if (minor) return { minor, source: '.php-version', raw: first, pinned: true };
    }
  } catch (e) {}

  // 2. .larasam.json (optional project config: { "php": "8.2" })
  try {
    const lsFile = path.join(folder, '.larasam.json');
    if (fs.existsSync(lsFile)) {
      const parsed = JSON.parse(fs.readFileSync(lsFile, 'utf8'));
      const minor = extractPhpMinor(parsed && parsed.php);
      if (minor) return { minor, source: '.larasam.json', raw: String(parsed.php), pinned: true };
    }
  } catch (e) {}

  // 3. composer.json (config.platform.php first, then require.php)
  try {
    const composer = JSON.parse(fs.readFileSync(path.join(folder, 'composer.json'), 'utf8'));
    const platformPhp = composer && composer.config && composer.config.platform && composer.config.platform.php;
    if (platformPhp) {
      const minor = extractPhpMinor(platformPhp);
      if (minor) return { minor, source: 'composer.json', raw: String(platformPhp), pinned: false };
    }
    const reqPhp = composer && composer.require && composer.require.php;
    if (reqPhp) {
      const minor = extractPhpMinor(reqPhp);
      if (minor) return { minor, source: 'composer.json', raw: String(reqPhp), pinned: false };
    }
  } catch (e) {}

  return null;
}

function writePhpVersionFile(folder, minor) {
  if (!folder || !fs.existsSync(folder)) return { ok: false, message: 'Folder does not exist: ' + folder };
  const clean = extractPhpMinor(minor);
  if (!clean) return { ok: false, message: 'Unsupported PHP version: ' + minor };
  const file = path.join(folder, '.php-version');
  fs.writeFileSync(file, clean + '\n', 'utf8');
  return { ok: true, file, minor: clean };
}

function docrootPath(site) {
  const rel = site.docroot && site.docroot !== '.' ? site.docroot : '';
  return rel ? path.join(site.folder, rel) : site.folder;
}

module.exports = {
  slug,
  dbName,
  detectFramework,
  detectDocroot,
  detectPinnedPhp,
  writePhpVersionFile,
  makeSite,
  docrootPath,
};
