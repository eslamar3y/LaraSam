'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { isWin, paths } = require('./config');

function log(line) {
  try {
    fs.mkdirSync(paths.logs, { recursive: true });
    fs.appendFileSync(path.join(paths.logs, 'app.log'), new Date().toISOString() + ' [elevate] ' + line + '\n');
  } catch (e) {}
}

function isElevated() {
  if (!isWin) return process.getuid ? process.getuid() === 0 : false;
  try {
    const r = spawnSync('net', ['session'], { windowsHide: true, timeout: 5000 });
    return r.status === 0;
  } catch (e) {
    return false;
  }
}

const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";
const dq = (s) => "'\"' + " + q(s) + " + '\"'"; // PowerShell expression yielding "path"

/**
 * Runs PowerShell commands with administrator rights and returns
 * { ok, message, elevated }.
 *
 * Two paths, because they fail differently:
 *  - already administrator: the work runs directly in this process, no UAC hop.
 *    Start-Process -Verb RunAs from an elevated parent is what produced the
 *    useless "Elevation was cancelled or failed" before.
 *  - not administrator: one UAC prompt, and the launcher records the real
 *    reason (UAC declined, policy, missing powershell) instead of a guess.
 */
function runElevated(lines, tag) {
  if (!isWin) return { ok: false, message: 'Elevation is only needed on Windows', elevated: false };
  const name = tag || 'task';
  const statusFile = path.join(paths.data, 'elevate-' + name + '.status');
  const scriptFile = path.join(paths.data, 'elevate-' + name + '.ps1');
  const launcherFile = path.join(paths.data, 'elevate-' + name + '-launch.ps1');
  const errorFile = path.join(paths.data, 'elevate-' + name + '.error');
  for (const f of [statusFile, errorFile]) {
    try { fs.unlinkSync(f); } catch (e) {}
  }

  const script = [
    "$ErrorActionPreference = 'Stop'",
    '$status = ' + q(statusFile),
    'try {',
    ...lines,
    "  Set-Content -LiteralPath $status -Value 'ok' -Encoding ASCII",
    '} catch {',
    "  Set-Content -LiteralPath $status -Value ('error: ' + $_.Exception.Message) -Encoding ASCII",
    '}',
  ].join('\r\n');
  fs.writeFileSync(scriptFile, script);

  const alreadyAdmin = isElevated();

  if (alreadyAdmin) {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptFile], {
      windowsHide: true, timeout: 120000, encoding: 'utf8',
    });
    let status = '';
    try { status = fs.readFileSync(statusFile, 'utf8').trim(); } catch (e) {}
    if (status === 'ok') {
      log(name + ': ran directly (already administrator)');
      return { ok: true, message: 'done', elevated: true };
    }
    const detail = status || (r.stderr || '').trim() || ('powershell exited with code ' + r.status);
    log(name + ': direct run failed: ' + detail);
    return { ok: false, message: detail, elevated: true };
  }

  const launcher = [
    "$ErrorActionPreference = 'Stop'",
    '$err = ' + q(errorFile),
    'try {',
    '  Start-Process -FilePath "powershell.exe" -ArgumentList @("-NoProfile","-ExecutionPolicy","Bypass","-File",' +
      dq(scriptFile) + ') -Verb RunAs -WindowStyle Hidden -Wait -ErrorAction Stop',
    '} catch {',
    '  Set-Content -LiteralPath $err -Value $_.Exception.Message -Encoding ASCII',
    '  exit 1',
    '}',
  ].join('\r\n');
  fs.writeFileSync(launcherFile, launcher);

  const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', launcherFile], {
    windowsHide: true, timeout: 120000, encoding: 'utf8',
  });
  let status = '';
  try { status = fs.readFileSync(statusFile, 'utf8').trim(); } catch (e) {}
  if (status === 'ok') {
    log(name + ': ran through UAC');
    return { ok: true, message: 'done', elevated: false };
  }
  let why = '';
  try { why = fs.readFileSync(errorFile, 'utf8').trim(); } catch (e) {}
  const detail = status || why || (r.stderr || '').trim() || ('elevation failed, powershell exited with code ' + r.status);
  log(name + ': elevation failed: ' + detail);
  return { ok: false, message: detail, elevated: false };
}

module.exports = { runElevated, isElevated };
