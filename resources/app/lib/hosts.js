'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');
const { isWin, paths } = require('./config');
const { runElevated, isElevated: elevatedNow } = require('./elevate');

const BEGIN = '# >>> LaraSam managed entries >>>';
const END = '# <<< LaraSam managed entries <<<';

function hostsFile() {
  if (process.env.LARASAM_HOSTS_FILE) return process.env.LARASAM_HOSTS_FILE;
  if (isWin) {
    const root = process.env.SystemRoot || 'C:\\Windows';
    return path.join(root, 'System32', 'drivers', 'etc', 'hosts');
  }
  return '/etc/hosts';
}

function readHosts() {
  try { return fs.readFileSync(hostsFile(), 'utf8'); } catch (e) { return ''; }
}

function stripBlock(text) {
  const lines = String(text).split(/\r?\n/);
  const out = [];
  let inBlock = false;
  for (const line of lines) {
    if (line.trim() === BEGIN) { inBlock = true; continue; }
    if (line.trim() === END) { inBlock = false; continue; }
    if (!inBlock) out.push(line);
  }
  return out.join('\n').replace(/\n+$/, '\n');
}

function renderBlock(sites) {
  const lines = [BEGIN];
  const seen = new Set();
  for (const s of sites || []) {
    if (!s.domain || seen.has(s.domain)) continue;
    seen.add(s.domain);
    lines.push('127.0.0.1 ' + s.domain);
    lines.push('127.0.0.1 www.' + s.domain);
  }
  lines.push(END);
  return lines.join('\r\n');
}

function isElevated() {
  return elevatedNow();
}

function applyHosts(sites) {
  const current = readHosts();
  const base = stripBlock(current);
  const next = base.replace(/\s*$/, '') + '\r\n\r\n' + renderBlock(sites) + '\r\n';
  const file = hostsFile();

  // Nothing to do when the block is already identical.
  if (current === next) return { ok: true, needsElevation: false, message: 'Hosts file already up to date' };

  try {
    fs.writeFileSync(file, next);
    return { ok: true, needsElevation: false, message: 'Hosts file updated' };
  } catch (e) {
    if (!isWin) return { ok: false, needsElevation: true, message: 'Cannot write ' + file + ': ' + e.code };
  }

  // Windows: stage the file and let the elevation helper copy it into place.
  try {
    fs.writeFileSync(paths.hostsPending, next);
  } catch (e) {
    return { ok: false, needsElevation: false, message: 'Cannot stage hosts file: ' + e.message };
  }
  const r = runElevated([
    "  Copy-Item -LiteralPath '" + paths.hostsPending.replace(/'/g, "''") + "' -Destination '" + file.replace(/'/g, "''") + "' -Force",
  ], 'hosts');
  if (r.ok) return { ok: true, needsElevation: !r.elevated, message: 'Hosts file updated' };
  return { ok: false, needsElevation: true, message: r.message };
}

function currentEntries() {
  const text = readHosts();
  const lines = String(text).split(/\r?\n/);
  const out = [];
  let inBlock = false;
  for (const line of lines) {
    if (line.trim() === BEGIN) { inBlock = true; continue; }
    if (line.trim() === END) { inBlock = false; continue; }
    if (inBlock && line.trim()) out.push(line.trim());
  }
  return out;
}

module.exports = { hostsFile, readHosts, applyHosts, currentEntries, isElevated, renderBlock, BEGIN, END };
