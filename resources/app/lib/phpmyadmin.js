'use strict';
/**
 * phpMyAdmin, shipped the way Laragon does it: a local copy served as its own
 * site, preconfigured against the local MySQL root account so it opens already
 * logged in.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { paths, RUNTIME } = require('./config');
const { download, extract } = require('./runtimes');
const { slash } = require('./util');

const PMA_VERSION = '5.2.3';
const PMA_URL = 'https://files.phpmyadmin.net/phpMyAdmin/' + PMA_VERSION + '/phpMyAdmin-' + PMA_VERSION + '-all-languages.zip';
const DOMAIN = 'phpmyadmin.test';

function pmaHome() {
  return process.env.LARASAM_PMA_HOME || path.join(RUNTIME, 'phpmyadmin');
}

function installed() {
  return fs.existsSync(path.join(pmaHome(), 'index.php'));
}

function configPath() {
  return path.join(pmaHome(), 'config.inc.php');
}

function writeConfig(settings) {
  const port = settings.mysqlPort || 3306;
  const tmp = path.join(paths.data, 'phpmyadmin-tmp');
  fs.mkdirSync(tmp, { recursive: true });
  let secret = '';
  try {
    const meta = path.join(paths.data, 'phpmyadmin.json');
    if (fs.existsSync(meta)) secret = JSON.parse(fs.readFileSync(meta, 'utf8')).blowfish || '';
    if (!secret) {
      secret = crypto.randomBytes(24).toString('hex');
      fs.writeFileSync(meta, JSON.stringify({ blowfish: secret, created: new Date().toISOString() }, null, 2));
    }
  } catch (e) {
    secret = crypto.randomBytes(24).toString('hex');
  }
  const lines = [
    '<?php',
    '// LaraSam generated - rewritten whenever the MySQL settings change',
    "$cfg['blowfish_secret'] = '" + secret + "';",
    '$i = 0;',
    '$i++;',
    "$cfg['Servers'][$i]['auth_type'] = 'config';",
    "$cfg['Servers'][$i]['host'] = '127.0.0.1';",
    "$cfg['Servers'][$i]['port'] = '" + port + "';",
    "$cfg['Servers'][$i]['user'] = 'root';",
    "$cfg['Servers'][$i]['password'] = '';",
    "$cfg['Servers'][$i]['AllowNoPassword'] = true;",
    "$cfg['Servers'][$i]['compress'] = false;",
    "$cfg['Servers'][$i]['AllowRoot'] = true;",
    "$cfg['Servers'][$i]['verbose'] = 'LaraSam MySQL';",
    "$cfg['UploadDir'] = '';",
    "$cfg['SaveDir'] = '';",
    "$cfg['TempDir'] = '" + slash(tmp) + "';",
    "$cfg['CheckConfigurationPermissions'] = false;",
    '',
  ];
  fs.writeFileSync(configPath(), lines.join('\n'));
  return configPath();
}

async function ensure(settings, onProgress) {
  const home = pmaHome();
  if (!installed()) {
    const zip = path.join(RUNTIME, '_downloads', 'phpmyadmin-' + PMA_VERSION + '.zip');
    fs.mkdirSync(path.dirname(zip), { recursive: true });
    if (onProgress) onProgress({ phase: 'download', percent: 0 });
    await download(PMA_URL, zip, (pct) => onProgress && onProgress({ phase: 'download', percent: pct }));
    if (onProgress) onProgress({ phase: 'extract', percent: 0 });
    fs.mkdirSync(home, { recursive: true });
    await extract(zip, home);
    try { fs.unlinkSync(zip); } catch (e) {}
    if (onProgress) onProgress({ phase: 'done', percent: 100 });
  }
  writeConfig(settings);
  return home;
}

function siteFor(settings, phpMinor) {
  return {
    id: 'site-phpmyadmin',
    name: 'phpmyadmin',
    domain: DOMAIN,
    folder: pmaHome(),
    docroot: '.',
    php: phpMinor,
    framework: 'phpMyAdmin ' + PMA_VERSION,
    database: '',
    ssl: false,
    system: true,
    createdAt: new Date().toISOString(),
  };
}

module.exports = { ensure, installed, writeConfig, siteFor, pmaHome, DOMAIN, PMA_VERSION, PMA_URL };
