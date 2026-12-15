import { existsSync } from 'node:fs';
import { cp, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { snapshotModels } from '../lib/catalog.js';
import { words } from '../web/content.mjs';
import { escape, pages, renderPage } from '../web/views.mjs';

// deploy.sh and a manual `npm run build` on the VPS rely on .env for SITE_BASE_URL.
// Existing process variables still win, and on Vercel there is no .env file.
const envFile = resolve('.env');
if (existsSync(envFile)) {
  try { process.loadEnvFile(envFile); } catch { /* build with the current environment */ }
}

const base = (process.env.SITE_BASE_URL || 'https://freezerai.vercel.app').replace(/\/+$/, '');
const context = { lang: 'ru', mode: 'openai', base, models: snapshotModels() };

await mkdir('dist', { recursive: true });
await cp('web/assets', 'dist', { recursive: true });
await cp('favicon.svg', 'dist/favicon.svg');
for (const file of ['styles.css', 'ui.mjs', 'views.mjs', 'content.mjs']) await cp(`web/${file}`, `dist/${file}`);
await writeFile('dist/catalog-snapshot.mjs', `export default ${JSON.stringify(context.models.map(({ id, name, multiplier, source }) => ({ id, name, multiplier, source })))};\n`);

for (const page of Object.keys(pages)) {
  const title = page === 'home' ? 'FreezerAI — все модели, один ключ' : `${words.ru[page] || words.ru.notFound} | FreezerAI`;
  const filename = page === 'home' ? 'index' : page;
  const noindex = ['dashboard', '404'].includes(page) ? '<meta name="robots" content="noindex">' : '';
  await writeFile(`dist/${filename}.html`, `<!doctype html>
<html lang="ru" data-theme="dark" data-page="${page}" data-api-base="${escape(context.base)}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#0f0f0e"><meta name="color-scheme" content="dark light">
<meta name="description" content="FreezerAI — один API-ключ для Claude, GPT, Gemini и других моделей. Каталог, баланс и история запросов в кабинете.">${noindex}
<title>${escape(title)}</title><link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="preload" href="/fonts/manrope-cyrillic.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/fonts/manrope-latin.woff2" as="font" type="font/woff2" crossorigin>
<script src="/preferences.js"></script><link rel="stylesheet" href="/styles.css"><script type="module" src="/ui.mjs"></script></head>
<body><div id="site">${renderPage(page, context)}</div></body></html>\n`);
}
console.log(`Built ${Object.keys(pages).length} documents and a ${context.models.length}-model catalog in dist/`);
