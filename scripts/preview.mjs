import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { extname, resolve, sep } from 'node:path';
import gateway from '../api/gateway.js';

const port = Number(process.env.PORT || 4174);
const host = process.env.HOST || '0.0.0.0';
const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const root = resolve('dist');
createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  const path = pathname.replace(/\/+$/, '') || '/';
  if (path === '/guide' || path === '/account') { res.writeHead(308, { location: path === '/guide' ? '/docs' : '/dashboard' }).end(); return; }
  if (path.startsWith('/v1/') || path.startsWith('/site-data/') || path.startsWith('/api/') || path === '/health') {
    res.status = (status) => { res.statusCode = status; return res; };
    res.json = (value) => res.writeHead(res.statusCode, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    try {
      if (path === '/api/telegram/webhook' && req.method === 'POST') {
        let body = '';
        for await (const chunk of req) body += chunk;
        req.body = JSON.parse(body || '{}');
      }
      await gateway(req, res);
    } catch { if (!res.headersSent) res.statusCode = 500; res.end(); }
    return;
  }
  try {
    const file = resolve(root, `.${path === '/' ? '/index.html' : extname(path) ? path : `${path}.html`}`);
    if (!file.startsWith(`${root}${sep}`) || !Object.hasOwn(mime, extname(file))) throw Error('Not found');
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': mime[extname(file)], 'cache-control': 'no-cache' }).end(body);
  } catch { res.writeHead(404, { 'content-type': mime['.html'], 'cache-control': 'no-cache' }).end(await readFile(resolve(root, '404.html'))); }
}).listen(port, host, () => {
  console.log(`FreezerAI preview: http://localhost:${port}`);
  if (host === '0.0.0.0' || host === '::') {
    for (const list of Object.values(networkInterfaces())) {
      for (const net of list || []) {
        if ((net.family === 'IPv4' || net.family === 4) && !net.internal) console.log(`  LAN: http://${net.address}:${port}`);
      }
    }
  }
});
