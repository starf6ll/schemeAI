import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import gateway from '../api/gateway.js';

const port = Number(process.env.PORT || 4174);
const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const root = resolve('dist');
createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  const path = pathname.replace(/\/+$/, '') || '/';
  const apiHost = /^(api\.|freezerai-api\.vercel\.app)/.test(req.headers.host || '');
  if (path === '/guide' || path === '/account') { res.writeHead(308, { location: path === '/guide' ? '/docs' : '/dashboard' }).end(); return; }
  if (path.startsWith('/v1/') || path.startsWith('/site-data/') || path.startsWith('/api/') || path === '/health' || (apiHost && path === '/models')) {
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
    const file = resolve(root, `.${path === '/' ? '/index.html' : path === '/models' ? '/catalog.html' : extname(path) ? path : `${path}.html`}`);
    if (!file.startsWith(`${root}${sep}`) || !Object.hasOwn(mime, extname(file))) throw Error('Not found');
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': mime[extname(file)] }).end(body);
  } catch { res.writeHead(404, { 'content-type': mime['.html'] }).end(await readFile(resolve(root, '404.html'))); }
}).listen(port, '127.0.0.1', () => console.log(`FreezerAI preview: http://127.0.0.1:${port}`));
