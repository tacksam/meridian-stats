#!/usr/bin/env node
'use strict';
// A tiny static server for the repository (the demo is at /demo/). Node
// built-ins only; listens on localhost.
//
//   node scripts/serve.js [port]      default port 8787, or $PORT

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.geojson': 'application/geo+json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon'
};

// Map a URL path to a file inside root, or null when it would leave root.
function resolvePath(root, urlPath) {
  let decoded;
  try { decoded = decodeURIComponent(urlPath.split('?')[0].split('#')[0]); } catch { return null; }
  if (decoded.includes('\0')) return null;
  const file = path.resolve(root, '.' + path.posix.normalize('/' + decoded));
  return file === root || file.startsWith(root + path.sep) ? file : null;
}

function createServer(root = ROOT) {
  return http.createServer((req, res) => {
    const send = (status, body, type = 'text/plain; charset=utf-8', extra = {}) => {
      res.writeHead(status, {'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra});
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'Method not allowed', undefined, {Allow: 'GET, HEAD'});
    if (req.url === '/' || req.url === '') return send(302, '', undefined, {Location: '/demo/'});
    let file = resolvePath(root, req.url);
    if (!file) return send(403, 'Forbidden');
    fs.stat(file, (err, st) => {
      if (!err && st.isDirectory()) {
        if (!req.url.split('?')[0].endsWith('/')) return send(301, '', undefined, {Location: req.url.split('?')[0] + '/'});
        file = path.join(file, 'index.html');
      }
      fs.readFile(file, (err2, data) => {
        if (err2) return send(404, 'Not found');
        send(200, data, TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream');
      });
    });
  });
}

module.exports = {createServer, resolvePath};

if (require.main === module) {
  const port = Number(process.argv[2] || process.env.PORT || 8787);
  createServer().listen(port, '127.0.0.1', () => console.log(`Serving ${ROOT} at http://localhost:${port}/demo/`));
}
