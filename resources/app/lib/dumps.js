'use strict';
/**
 * Built-in local Dump Server (port 23517 — Ray-compatible + simple JSON POST).
 * Lets PHP/Laravel developers inspect variables & queries without dd() breaking
 * HTML or JSON API responses.
 */
const http = require('http');
const { EventEmitter } = require('events');

const DEFAULT_PORT = 23517;
const MAX_DUMPS = 200;

class DumpServer extends EventEmitter {
  constructor(port) {
    super();
    this.port = port || DEFAULT_PORT;
    this.server = null;
    this.dumps = [];
    this.seq = 0;
  }

  start() {
    if (this.server) return;
    const srv = http.createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, service: 'larasam-dumps', port: this.port }));
        return;
      }
      if (req.method !== 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      let body = '';
      req.on('data', (chunk) => {
        if (body.length < 2 * 1024 * 1024) body += chunk.toString('utf8');
      });
      req.on('end', () => {
        try {
          const parsed = JSON.parse(body || '{}');
          this.ingest(parsed);
        } catch (e) {
          this.pushEntry({ label: 'raw', site: '', file: '', line: null, payload: body.slice(0, 4000) });
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    srv.on('error', () => {
      // Port already taken (e.g. Ray running) — stay silent and non-fatal.
      this.server = null;
    });
    srv.listen(this.port, '127.0.0.1');
    this.server = srv;
  }

  stop() {
    if (!this.server) return;
    try { this.server.close(); } catch (e) {}
    this.server = null;
  }

  ingest(data) {
    // Support Spatie Ray payload format ({ payloads: [{ type, content, origin }] })
    if (data && Array.isArray(data.payloads)) {
      for (const p of data.payloads) {
        const origin = p.origin || {};
        const content = p.content || {};
        this.pushEntry({
          label: p.type || 'dump',
          site: origin.hostname || data.site || '',
          file: origin.file || '',
          line: origin.line_number || null,
          payload: content.values || content.value || content.content || content,
        });
      }
      return;
    }
    this.pushEntry({
      label: data.label || 'dump',
      site: data.site || '',
      file: data.file || '',
      line: data.line || null,
      payload: Object.prototype.hasOwnProperty.call(data, 'data') ? data.data : data,
    });
  }

  pushEntry(entry) {
    const rec = {
      id: ++this.seq,
      ts: new Date().toISOString(),
      label: String(entry.label || 'dump'),
      site: String(entry.site || ''),
      file: String(entry.file || ''),
      line: entry.line || null,
      payload: entry.payload,
    };
    this.dumps.push(rec);
    if (this.dumps.length > MAX_DUMPS) this.dumps.splice(0, this.dumps.length - MAX_DUMPS);
    this.emit('dump', rec);
  }

  clear() {
    this.dumps = [];
  }

  phpHelperSnippet() {
    return [
      "// Add anywhere in Laravel (or call directly) to send dumps to LaraSam's Dumps tab:",
      "function ldump(mixed $data, string $label = 'dump'): void {",
      "    $bt = debug_backtrace(DEBUG_BACKTRACE_IGNORE_ARGS, 1)[0] ?? [];",
      "    @file_get_contents('http://127.0.0.1:" + this.port + "', false, stream_context_create([",
      "        'http' => [",
      "            'method' => 'POST',",
      "            'header' => \"Content-Type: application/json\\r\\n\",",
      "            'content' => json_encode(['label' => $label, 'site' => parse_url(config('app.url'), PHP_URL_HOST) ?? '', 'file' => basename($bt['file'] ?? ''), 'line' => $bt['line'] ?? null, 'data' => $data]),",
      "            'timeout' => 1,",
      "        ],",
      "    ]));",
      "}",
    ].join('\n');
  }
}

module.exports = { DumpServer, DEFAULT_PORT };
