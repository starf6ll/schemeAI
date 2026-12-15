import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// Local runs (and `sudo node server.mjs`) read the same .env file systemd uses.
// On Vercel the file does not exist, so platform variables are left untouched.
const envFile = fileURLToPath(new URL('./.env', import.meta.url));
if (existsSync(envFile)) {
  try { process.loadEnvFile(envFile); } catch (error) { console.warn(`Could not load ${envFile}: ${error.message}`); }
}

const { default: gateway } = await import('./api/gateway.js');

const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '127.0.0.1';
const root = resolve(process.env.STATIC_DIR || 'dist');
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};
const security = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};

function cacheFor(path) {
  return path.endsWith('.html') ? 'no-cache' : 'public, max-age=300';
}

async function serveStatic(req, res, path) {
  const file = resolve(root, `.${path === '/' ? '/index.html' : extname(path) ? path : `${path}.html`}`);
  if (!file.startsWith(`${root}${sep}`) || !Object.hasOwn(mime, extname(file))) throw new Error('Not found');
  const info = await stat(file);
  if (!info.isFile()) throw new Error('Not found');
  const body = await readFile(file);
  res.writeHead(200, {
    ...security,
    'content-type': mime[extname(file)],
    'content-length': body.length,
    'cache-control': cacheFor(file),
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const path = pathname.replace(/\/+$/, '') || '/';

  if (path === '/guide' || path === '/account') {
    res.writeHead(308, { location: path === '/guide' ? '/docs' : '/dashboard', ...security }).end();
    return;
  }

  if (path.startsWith('/v1/') || path.startsWith('/site-data/') || path.startsWith('/api/') || path === '/health') {
    // Adapt the small Express-like surface used by the Vercel handler.
    res.status = (status) => { res.statusCode = status; return res; };
    res.json = (value) => res.writeHead(res.statusCode, { ...security, 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(value));
    for (const [name, value] of Object.entries(security)) res.setHeader(name, value);
    try {
      if (path === '/api/telegram/webhook' && req.method === 'POST') {
        let body = '';
        for await (const chunk of req) body += chunk;
        req.body = JSON.parse(body || '{}');
      }
      await gateway(req, res);
    } catch (error) {
      if (!res.headersSent) {
        res.writeHead(500, { ...security, 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: { message: error.message, type: 'server_error' } }));
      } else {
        res.end();
      }
    }
    return;
  }

  try {
    await serveStatic(req, res, path);
  } catch {
    try {
      const body = await readFile(resolve(root, '404.html'));
      res.writeHead(404, { ...security, 'content-type': mime['.html'], 'content-length': body.length, 'cache-control': 'no-cache' });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch {
      res.writeHead(404, { ...security, 'content-type': 'text/plain; charset=utf-8' }).end('Not found');
    }
  }
});

// Long model answers must not be cut by the HTTP layer. Caddy keeps SSE unbuffered.
server.requestTimeout = 0;
server.headersTimeout = 60_000;
server.keepAliveTimeout = 65_000;

server.listen(port, host, () => {
  console.log(`FreezerAI listening on http://${host}:${port} (static: ${root})`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 10_000).unref();
    import('./lib/redis.js').then(({ closeRedis }) => closeRedis()).catch(() => {});
  });
}
