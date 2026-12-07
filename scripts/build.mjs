import { cp, mkdir, writeFile } from 'node:fs/promises';
import { snapshotModels } from '../lib/catalog.js';
import { words } from '../web/content.mjs';
import { escape, pages, renderPage } from '../web/views.mjs';

const base = (process.env.SITE_BASE_URL || 'https://freezerai.vercel.app').replace(/\/+$/, '');
const context = { lang: 'ru', mode: 'openai', base, models: snapshotModels() };

await mkdir('dist', { recursive: true });
await cp('web/assets', 'dist', { recursive: true });
await cp('favicon.svg', 'dist/favicon.svg');
for (const file of ['styles.css', 'ui.mjs', 'views.mjs', 'content.mjs']) await cp(`web/${file}`, `dist/${file}`);
await writeFile('dist/catalog-snapshot.mjs', `export default ${JSON.stringify(context.models.map(({ id, name, multiplier, source }) => ({ id, name, multiplier, source })))};\n`);

for (const page of Object.keys(pages)) {
  const title = page === 'home' ? 'FreezerAI — модели для твоего кода' : `${words.ru[page] || words.ru.notFound} | FreezerAI`;
  const filename = page === 'home' ? 'index' : page;
  const noindex = ['dashboard', 'admin', '404'].includes(page) ? '<meta name="robots" content="noindex">' : '';
  await writeFile(`dist/${filename}.html`, `<!doctype html>
<html lang="ru" data-theme="dark" data-page="${page}" data-api-base="${escape(context.base)}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="description" content="FreezerAI: каталог моделей, кабинет и инструкции по подключению клиентов через API.">${noindex}
<title>${escape(title)}</title><link rel="icon" href="/favicon.svg" type="image/svg+xml">
<script src="/preferences.js"></script><link rel="stylesheet" href="/styles.css"><script type="module" src="/ui.mjs"></script></head>
<body><div id="site">${renderPage(page, context)}</div></body></html>\n`);
}
console.log(`Built ${Object.keys(pages).length} documents and a ${context.models.length}-model catalog in dist/`);
