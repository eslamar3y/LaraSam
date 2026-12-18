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

function docrootPath(site) {
  const rel = site.docroot && site.docroot !== '.' ? site.docroot : '';
  return rel ? path.join(site.folder, rel) : site.folder;
}

module.exports = { slug, dbName, detectFramework, detectDocroot, makeSite, docrootPath };
