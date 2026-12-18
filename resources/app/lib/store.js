'use strict';
const fs = require('fs');
const path = require('path');
const { paths, defaults } = require('./config');

let state = null;

function load() {
  if (state) return state;
  let raw = null;
  try { raw = JSON.parse(fs.readFileSync(paths.store, 'utf8')); } catch (e) { raw = null; }
  state = Object.assign({}, defaults, raw || {});
  if (!Array.isArray(state.sites)) state.sites = [];
  return state;
}

function save() {
  const dir = path.dirname(paths.store);
  fs.mkdirSync(dir, { recursive: true });
  try {
    if (fs.existsSync(paths.store)) fs.copyFileSync(paths.store, paths.store + '.bak');
  } catch (e) {}
  const tmp = paths.store + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, paths.store);
  return state;
}

function get() { return load(); }

function patch(obj) {
  const s = load();
  Object.assign(s, obj);
  return save();
}

module.exports = { get, patch, save };
