'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { paths, RUNTIME, isWin } = require('./config');
const { download } = require('./runtimes');

const COMPOSER_URL = 'https://getcomposer.org/composer-stable.phar';

function phpCli(versionDir) {
  if (process.env.LARASAM_PHP_BIN_DIR) return path.join(process.env.LARASAM_PHP_BIN_DIR, isWin ? 'php.exe' : 'php');
  return path.join(versionDir, isWin ? 'php.exe' : 'php');
}

async function ensureComposer(onLine) {
  const dir = path.join(paths.data, 'tools');
  fs.mkdirSync(dir, { recursive: true });
  const phar = path.join(dir, 'composer.phar');
  if (fs.existsSync(phar) && fs.statSync(phar).size > 100000) return phar;
  if (onLine) onLine('Downloading composer.phar from getcomposer.org');
  await download(COMPOSER_URL, phar);
  return phar;
}

async function createLaravel({ folder, versionDir, onLine, settings }) {
  const phar = await ensureComposer(onLine);
  const php = phpCli(versionDir);
  if (!fs.existsSync(php)) throw new Error('PHP is not installed yet, so composer cannot run');
  fs.mkdirSync(path.dirname(folder), { recursive: true });
  if (fs.existsSync(folder) && fs.readdirSync(folder).length > 0) {
    throw new Error('That folder is not empty: ' + folder);
  }
  return new Promise((resolve, reject) => {
    const args = [phar, 'create-project', 'laravel/laravel', folder, '--no-interaction', '--prefer-dist', '--no-scripts'];
    if (onLine) onLine('composer ' + args.slice(1).join(' '));
    const p = spawn(php, args, { windowsHide: true, env: Object.assign({}, process.env, { COMPOSER_HOME: path.join(paths.data, 'tools', 'composer-home') }) });
    let tail = '';
    const push = (chunk) => {
      const text = chunk.toString();
      tail = (tail + text).slice(-2000);
      if (onLine) text.split(/\r?\n/).filter(Boolean).forEach(onLine);
    };
    p.stdout.on('data', push);
    p.stderr.on('data', push);
    p.on('error', reject);
    p.on('close', (code) => {
      if (code === 0) return resolve({ folder });
      reject(new Error('composer exited with code ' + code + (tail ? ': ' + tail.split('\n').slice(-3).join(' ') : '')));
    });
  });
}

module.exports = { createLaravel, ensureComposer, phpCli };
