'use strict';
/**
 * Database Snapshots (Time Machine for local MySQL databases).
 * Saves named .sql snapshots under data/snapshots/<db>/ so developers can
 * snapshot before risky migrations and restore in one click.
 */
const fs = require('fs');
const path = require('path');
const { paths } = require('./config');
const db = require('./db');

function snapRoot(database) {
  const safe = String(database || '').replace(/[^a-zA-Z0-9_.-]/g, '_');
  return path.join(paths.data, 'snapshots', safe);
}

function list(database) {
  if (!database) return { ok: true, snapshots: [] };
  const dir = snapRoot(database);
  if (!fs.existsSync(dir)) return { ok: true, snapshots: [] };
  try {
    const items = fs.readdirSync(dir)
      .filter((f) => f.endsWith('.sql'))
      .map((file) => {
        const full = path.join(dir, file);
        const st = fs.statSync(full);
        const m = file.match(/^(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2})__(.+)\.sql$/);
        const label = m ? m[2].replace(/_/g, ' ') : file.replace(/\.sql$/, '');
        return {
          file,
          label,
          bytes: st.size,
          createdAt: st.mtime.toISOString(),
        };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { ok: true, snapshots: items };
  } catch (e) {
    return { ok: false, message: e.message, snapshots: [] };
  }
}

async function create(settings, database, label) {
  if (!database) return { ok: false, message: 'Select a database first' };
  const dir = snapRoot(database);
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 19).replace(/:/g, '-');
  const cleanLabel = String(label || 'snapshot').trim().replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 48) || 'snapshot';
  const file = stamp + '__' + cleanLabel + '.sql';
  const full = path.join(dir, file);
  const r = await db.exportSql(settings, database, full);
  if (!r.ok) return r;
  return { ok: true, database, file, label: cleanLabel.replace(/_/g, ' '), bytes: r.bytes, ms: r.ms };
}

async function restore(settings, database, file) {
  if (!database || !file) return { ok: false, message: 'Database and snapshot file are required' };
  const full = path.join(snapRoot(database), path.basename(file));
  if (!fs.existsSync(full)) return { ok: false, message: 'Snapshot file not found' };
  return db.importSql(settings, database, full);
}

function remove(database, file) {
  if (!database || !file) return { ok: false, message: 'Database and snapshot file are required' };
  const full = path.join(snapRoot(database), path.basename(file));
  if (!fs.existsSync(full)) return { ok: true };
  try {
    fs.unlinkSync(full);
    return { ok: true };
  } catch (e) {
    return { ok: false, message: e.message };
  }
}

module.exports = { list, create, restore, remove };
