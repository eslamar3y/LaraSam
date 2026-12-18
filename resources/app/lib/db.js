'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { RUNTIME, isWin } = require('./config');

function bin(name) {
  if (process.env.LARASAM_MYSQL_BIN_DIR) return path.join(process.env.LARASAM_MYSQL_BIN_DIR, isWin ? name + '.exe' : name);
  return path.join(RUNTIME, 'mysql', 'bin', isWin ? name + '.exe' : name);
}

function runMysql(settings, sql, database, opts) {
  return new Promise((resolve) => {
    const exe = bin('mysql');
    if (!fs.existsSync(exe)) return resolve({ ok: false, message: 'The MySQL client is not installed yet' });
    const args = ['--protocol=tcp', '-h', '127.0.0.1', '-P', String(settings.mysqlPort || 3306), '-u', 'root', '--batch', '--raw'];
    if (opts && opts.noHeaders) args.push('-N');
    args.push('-e', sql);
    if (database) args.push(database);
    const p = spawn(exe, args, { windowsHide: true });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => { out += d.toString(); });
    p.stderr.on('data', (d) => { err += d.toString(); });
    p.on('error', (e) => resolve({ ok: false, message: e.message }));
    const killTimer = setTimeout(() => { try { p.kill(); } catch (e) {} }, 30000);
    p.on('close', (code) => {
      clearTimeout(killTimer);
      if (code !== 0) return resolve({ ok: false, message: (err || 'mysql exited ' + code).trim() });
      resolve({ ok: true, text: out, stderr: err.trim() });
    });

  });
}

function parseTable(text) {
  const lines = String(text).replace(/\r\n/g, '\n').split('\n').filter((l) => l.length > 0);
  if (!lines.length) return { columns: [], rows: [] };
  const columns = lines[0].split('\t');
  const rows = lines.slice(1).map((l) => l.split('\t'));
  return { columns, rows };
}

const SYSTEM_SCHEMAS = ['information_schema', 'performance_schema', 'mysql', 'sys'];

async function databases(settings) {
  const r = await runMysql(settings, 'SHOW DATABASES', undefined, { noHeaders: true });
  if (!r.ok) return r;
  const all = r.text.split(/\r?\n/).map((d) => d.trim()).filter(Boolean);
  // System schemas are listed too, marked, so an empty list never looks like a
  // broken query: a fresh server really does have only these four.
  const list = all
    .map((name) => ({ name, system: SYSTEM_SCHEMAS.includes(name) }))
    .sort((a, b) => (a.system === b.system ? a.name.localeCompare(b.name) : a.system ? 1 : -1));
  return { ok: true, databases: list.map((d) => d.name), system: list.filter((d) => d.system).map((d) => d.name), total: list.length };
}

async function tables(settings, database) {
  const r = await runMysql(settings, 'SHOW TABLES', database, { noHeaders: true });
  if (!r.ok) return r;
  const list = r.text.split(/\r?\n/).filter(Boolean);
  return { ok: true, tables: list };
}

async function rows(settings, database, table, limit, offset) {
  const safe = String(table).replace(/`/g, '``');
  const db = String(database).replace(/`/g, '``');
  const sql = 'SELECT * FROM `' + db + '`.`' + safe + '` LIMIT ' + (limit || 100) + ' OFFSET ' + (offset || 0);
  const r = await runMysql(settings, sql);
  if (!r.ok) return r;
  const parsed = parseTable(r.text);
  return { ok: true, columns: parsed.columns, rows: parsed.rows, limit: limit || 100, offset: offset || 0 };
}

async function query(settings, database, sql) {
  const started = Date.now();
  const r = await runMysql(settings, sql, database || undefined);
  const ms = Date.now() - started;
  if (!r.ok) return { ok: false, message: r.message, ms };
  const parsed = parseTable(r.text);
  return { ok: true, columns: parsed.columns, rows: parsed.rows, ms, note: r.stderr || '' };
}

async function importSql(settings, database, filePath) {
  if (!database) return { ok: false, message: 'Select a target database first' };
  if (!filePath || !fs.existsSync(filePath)) return { ok: false, message: 'SQL file not found: ' + filePath };
  const exe = bin('mysql');
  if (!fs.existsSync(exe)) return { ok: false, message: 'The MySQL client is not installed yet' };
  const safeDb = String(database).replace(/`/g, '``');
  const mk = await runMysql(settings, 'CREATE DATABASE IF NOT EXISTS `' + safeDb + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;');
  if (!mk.ok) return mk;

  const started = Date.now();
  return new Promise((resolve) => {
    const args = ['--protocol=tcp', '-h', '127.0.0.1', '-P', String(settings.mysqlPort || 3306), '-u', 'root', '--default-character-set=utf8mb4', database];
    const p = spawn(exe, args, { windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => { err += d.toString(); });
    p.on('error', (e) => resolve({ ok: false, message: e.message }));
    const rs = fs.createReadStream(filePath);
    rs.on('error', (e) => {
      try { p.kill(); } catch (k) {}
      resolve({ ok: false, message: e.message });
    });
    rs.pipe(p.stdin);
    p.on('close', (code) => {
      const ms = Date.now() - started;
      if (code !== 0) return resolve({ ok: false, message: (err || 'mysql import exited ' + code).trim(), ms });
      resolve({ ok: true, database, file: filePath, ms });
    });
  });
}

async function exportSql(settings, database, outFilePath) {
  if (!database) return { ok: false, message: 'Select a database to export' };
  if (!outFilePath) return { ok: false, message: 'No output file chosen' };
  const exe = bin('mysqldump');
  if (!fs.existsSync(exe)) return { ok: false, message: 'mysqldump is not installed yet' };

  const started = Date.now();
  return new Promise((resolve) => {
    const args = [
      '--protocol=tcp', '-h', '127.0.0.1', '-P', String(settings.mysqlPort || 3306), '-u', 'root',
      '--single-transaction', '--routines', '--triggers', '--hex-blob', '--default-character-set=utf8mb4',
      '--set-gtid-purged=OFF', database,
    ];
    const p = spawn(exe, args, { windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => { err += d.toString(); });
    p.on('error', (e) => resolve({ ok: false, message: e.message }));
    const ws = fs.createWriteStream(outFilePath);
    ws.on('error', (e) => {
      try { p.kill(); } catch (k) {}
      resolve({ ok: false, message: e.message });
    });
    p.stdout.pipe(ws);
    p.on('close', (code) => {
      ws.end(() => {
        const ms = Date.now() - started;
        if (code !== 0) {
          try { fs.unlinkSync(outFilePath); } catch (e) {}
          return resolve({ ok: false, message: (err || 'mysqldump exited ' + code).trim(), ms });
        }
        let bytes = 0;
        try { bytes = fs.statSync(outFilePath).size; } catch (e) {}
        resolve({ ok: true, database, file: outFilePath, bytes, ms });
      });
    });
  });
}

module.exports = { databases, tables, rows, query, runMysql, parseTable, importSql, exportSql, bin, SYSTEM_SCHEMAS };
