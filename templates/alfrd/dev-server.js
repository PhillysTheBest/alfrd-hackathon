// Mock-mode preview for templates/alfrd/ until app/server.ts serves /template/alfrd/.
// Serves templates/ read-only at http://localhost:8788/template/alfrd/?mock=1 with the kit's CSP.
// It has no /api routes: use ?mock=1. Run: node templates/alfrd/dev-server.js
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const port = Number(process.env.PORT ?? 8788);
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};
const HEADERS = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
};

createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (!path.startsWith('/template/')) {
    res.writeHead(302, { Location: '/template/alfrd/?mock=1' }).end();
    return;
  }
  let rel = normalize(path.slice('/template/'.length));
  if (rel.startsWith('..') || !/^(alfrd|shared)\//.test(rel)) return res.writeHead(404).end();
  if (rel.endsWith('/')) rel += 'index.html';
  const type = TYPES[extname(rel)];
  try {
    if (!type) throw new Error('type');
    const body = await readFile(root + rel);
    res.writeHead(200, { 'Content-Type': type, ...HEADERS }).end(body);
  } catch {
    res.writeHead(404).end();
  }
}).listen(port, '127.0.0.1', () =>
  console.log(`alfrd screens (mock): http://localhost:${port}/template/alfrd/?mock=1#manager`),
);
