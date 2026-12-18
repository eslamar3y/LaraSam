'use strict';
/**
 * Optional Windows User PATH integration so `php` and `mysql` work inside
 * VS Code, PowerShell, and CMD. Only touches HKCU\Environment\Path (no admin
 * rights needed) and can be toggled off cleanly to keep LaraSam portable.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { RUNTIME, isWin } = require('./config');

function norm(p) {
  return path.resolve(String(p || '')).replace(/[\\/]+$/, '').toLowerCase();
}

function isUnderRuntime(entry) {
  if (!entry) return false;
  const n = norm(entry);
  const r = norm(RUNTIME);
  return n === r || n.startsWith(r + '\\') || n.startsWith(r + '/');
}

function readUserPath() {
  if (!isWin) return [];
  const r = spawnSync('powershell.exe', [
    '-NoProfile', '-Command',
    "[Environment]::GetEnvironmentVariable('Path', 'User')",
  ], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  if (r.status !== 0) return [];
  return String(r.stdout || '').trim().split(';').map((s) => s.trim()).filter(Boolean);
}

function writeUserPath(entries) {
  if (!isWin) return { ok: false, message: 'User PATH toggle is for Windows' };
  const joined = entries.join(';');
  const script = [
    "$val = $env:LARASAM_NEW_USER_PATH",
    "[Environment]::SetEnvironmentVariable('Path', $val, 'User')",
    "try {",
    "  $sig = '[DllImport(\"user32.dll\", SetLastError=true, CharSet=CharSet.Auto)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);'",
    "  $t = Add-Type -MemberDefinition $sig -Name 'Win32EnvBroadcast' -Namespace 'LaraSam' -PassThru -ErrorAction SilentlyContinue",
    "  $res = [UIntPtr]::Zero",
    "  if ($t) { [void]$t::SendMessageTimeout([IntPtr]0xffff, 0x1A, [UIntPtr]::Zero, 'Environment', 2, 2000, [ref]$res) }",
    "} catch {}",
  ].join('\n');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15000,
    env: Object.assign({}, process.env, { LARASAM_NEW_USER_PATH: joined }),
  });
  if (r.status !== 0) {
    return { ok: false, message: ((r.stderr || r.stdout || '') + '').trim() || 'Could not update User PATH' };
  }
  return { ok: true };
}

function status(runtimes) {
  if (!isWin) return { supported: false, enabled: false, phpMinor: null, entries: [] };
  const entries = readUserPath();
  const mine = entries.filter(isUnderRuntime);
  let phpMinor = null;
  if (runtimes) {
    for (const minor of runtimes.installedPhp()) {
      const dir = norm(runtimes.phpDir(minor));
      if (mine.some((e) => norm(e) === dir)) {
        phpMinor = minor;
        break;
      }
    }
  }
  return { supported: true, enabled: mine.length > 0, phpMinor, entries: mine };
}

function enable(runtimes, phpMinor) {
  if (!isWin) return { ok: false, message: 'User PATH toggle is for Windows' };
  const installed = runtimes.installedPhp();
  const minor = (phpMinor && installed.includes(phpMinor)) ? phpMinor : installed[0];
  const toAdd = [];
  if (minor) {
    const phpDir = runtimes.phpDir(minor);
    if (fs.existsSync(phpDir)) toAdd.push(phpDir);
  }
  const mysqlBin = path.join(RUNTIME, 'mysql', 'bin');
  if (fs.existsSync(mysqlBin)) toAdd.push(mysqlBin);
  if (!toAdd.length) return { ok: false, message: 'Install PHP or MySQL first before adding to PATH' };

  const current = readUserPath().filter((e) => !isUnderRuntime(e));
  const next = toAdd.concat(current);
  const w = writeUserPath(next);
  if (!w.ok) return w;
  return { ok: true, enabled: true, phpMinor: minor || null, entries: toAdd };
}

function disable() {
  if (!isWin) return { ok: false, message: 'User PATH toggle is for Windows' };
  const current = readUserPath();
  const next = current.filter((e) => !isUnderRuntime(e));
  const w = writeUserPath(next);
  if (!w.ok) return w;
  return { ok: true, enabled: false, phpMinor: null, entries: [] };
}

module.exports = { status, enable, disable };
