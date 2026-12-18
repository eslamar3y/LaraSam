'use strict';
const net = require('net');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { isWin } = require('./config');

function slash(p) { return String(p).replace(/\\/g, '/'); }

function probePort(port, host, timeout) {
  return new Promise((resolve) => {
    const sock = net.connect({ port, host: host || '127.0.0.1' });
    let done = false;
    const finish = (ok) => { if (done) return; done = true; sock.destroy(); resolve(ok); };
    sock.setTimeout(timeout || 400);
    sock.on('connect', () => finish(true));
    sock.on('timeout', () => finish(false));
    sock.on('error', () => finish(false));
  });
}

async function waitForPort(port, wantOpen, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 8000);
  while (Date.now() < deadline) {
    const open = await probePort(port);
    if (open === wantOpen) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

function killTree(pid) {
  if (!pid) return;
  try {
    if (isWin) {
      spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
    } else {
      try { process.kill(-pid, 'SIGKILL'); } catch (e) { try { process.kill(pid, 'SIGKILL'); } catch (e2) {} }
    }
  } catch (e) {}
}

function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return false; }
}

function readPid(file) {
  try { return parseInt(fs.readFileSync(file, 'utf8').trim(), 10) || null; } catch (e) { return null; }
}

function writePid(file, pid) {
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, String(pid)); } catch (e) {}
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

module.exports = { slash, probePort, waitForPort, killTree, pidAlive, readPid, writePid, sleep };
