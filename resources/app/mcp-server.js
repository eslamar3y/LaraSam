'use strict';
/**
 * LaraSam Local MCP Server (Model Context Protocol over stdio JSON-RPC 2.0).
 * Allows AI coding agents (Cursor, Antigravity, Claude Code, Windsurf) to
 * inspect LaraSam sites, read per-site Laravel/Web logs, and inspect MySQL schemas.
 *
 * Usage:
 *   LARASAM_ROOT="C:\path\to\LaraSam-portable" node resources/app/mcp-server.js
 */
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const { paths } = require('./lib/config');
const db = require('./lib/db');

function readStore() {
  try { return JSON.parse(fs.readFileSync(paths.store, 'utf8')); } catch (e) { return { sites: [] }; }
}

function tailLines(file, count) {
  try {
    if (!fs.existsSync(file)) return [];
    const st = fs.statSync(file);
    const len = Math.min(st.size, 64 * 1024);
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(file, 'r');
    try { fs.readSync(fd, buf, 0, len, st.size - len); } finally { fs.closeSync(fd); }
    return buf.toString('utf8').split(/\r?\n/).filter((l) => l.trim()).slice(-(count || 40));
  } catch (e) {
    return [];
  }
}

const TOOLS = [
  {
    name: 'larasam_list_sites',
    description: 'List all local PHP/Laravel sites configured in LaraSam with domain, folder, PHP version, database, and SSL status.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'larasam_site_logs',
    description: 'Read recent web server (Nginx/Apache) and Laravel storage/logs/laravel.log entries for a specific LaraSam site domain.',
    inputSchema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: 'Site domain, e.g. snip.test' },
        lines: { type: 'number', description: 'Max lines per log file (default 40)' },
      },
      required: ['domain'],
    },
  },
  {
    name: 'larasam_list_databases',
    description: 'List databases in LaraSam local MySQL server.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'larasam_list_tables',
    description: 'List tables in a specific LaraSam MySQL database.',
    inputSchema: {
      type: 'object',
      properties: { database: { type: 'string', description: 'Database name' } },
      required: ['database'],
    },
  },
];

async function callTool(name, args) {
  const s = readStore();
  if (name === 'larasam_list_sites') {
    return {
      webServer: s.webServer || 'nginx',
      sites: (s.sites || []).map((x) => ({
        domain: x.domain,
        folder: x.folder,
        docroot: x.docroot,
        php: x.php,
        framework: x.framework,
        database: x.database,
        ssl: !!x.ssl,
      })),
    };
  }
  if (name === 'larasam_site_logs') {
    const domain = String((args && args.domain) || '');
    const n = Math.min(200, Math.max(5, Number((args && args.lines) || 40)));
    const site = (s.sites || []).find((x) => x.domain === domain || x.name === domain);
    const webDir = (s.webServer === 'apache') ? paths.apache.logs : paths.nginx.logs;
    const result = {
      domain,
      webErrorLog: tailLines(path.join(webDir, domain + '.error.log'), n),
      webAccessLog: tailLines(path.join(webDir, domain + '.access.log'), Math.min(n, 25)),
      laravelLog: [],
    };
    if (site && site.folder) {
      const logDir = path.join(site.folder, 'storage', 'logs');
      if (fs.existsSync(logDir)) {
        const files = fs.readdirSync(logDir).filter((f) => /^laravel.*\.log$/i.test(f));
        if (files.length) {
          files.sort((a, b) => fs.statSync(path.join(logDir, b)).mtimeMs - fs.statSync(path.join(logDir, a)).mtimeMs);
          result.laravelLog = tailLines(path.join(logDir, files[0]), n);
        }
      }
    }
    return result;
  }
  if (name === 'larasam_list_databases') {
    return db.databases(s);
  }
  if (name === 'larasam_list_tables') {
    return db.tables(s, String((args && args.database) || ''));
  }
  throw new Error('Unknown tool: ' + name);
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', async (line) => {
  if (!line.trim()) return;
  let req;
  try { req = JSON.parse(line); } catch (e) { return; }
  const id = req.id;
  try {
    if (req.method === 'initialize') {
      send({
        jsonrpc: '2.0', id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'larasam-mcp', version: '0.8.0' },
        },
      });
    } else if (req.method === 'notifications/initialized') {
      // no response required
    } else if (req.method === 'tools/list') {
      send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    } else if (req.method === 'tools/call') {
      const out = await callTool(req.params && req.params.name, (req.params && req.params.arguments) || {});
      send({
        jsonrpc: '2.0', id,
        result: { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] },
      });
    } else if (id !== undefined) {
      send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found: ' + req.method } });
    }
  } catch (err) {
    if (id !== undefined) {
      send({ jsonrpc: '2.0', id, error: { code: -32000, message: err.message } });
    }
  }
});
