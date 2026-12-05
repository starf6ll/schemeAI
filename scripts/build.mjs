import { cp, mkdir, writeFile } from 'node:fs/promises';
import { snapshotModels } from '../lib/catalog.js';
import { words } from '../web/content.mjs';
import { escape, pages, renderPage } from '../web/views.mjs';

const configured = new URL(process.env.PUBLIC_API_BASE_URL || 'https://api.freezerai.vercel.app');
if (configured.protocol !== 'https:' || configured.username || configured.password) throw Error('PUBLIC_API_BASE_URL must be a public HTTPS origin');
const context = { lang: 'ru', mode: 'openai', base: configured.origin, models: snapshotModels() };

await mkdir('dist', { recursive: true });
await cp('web/assets', 'dist', { recursive: true });
await cp('favicon.svg', 'dist/favicon.svg');
for (const file of ['styles.css', 'ui.mjs', 'views.mjs', 'content.mjs']) await cp(`web/${file}`, `dist/${file}`);
await writeFile('dist/catalog-snapshot.mjs', `export default ${JSON.stringify(context.models.map(({ id, name, multiplier, source }) => ({ id, name, multiplier, source })))};\n`);

for (const page of Object.keys(pages)) {
  const title = page === 'home' ? 'FreezerAI — модели для твоего кода' : `${words.ru[page] || words.ru.notFound} | FreezerAI`;
  // A file named models.html would win Vercel's filesystem match before the host rewrite.
  const filename = page === 'home' ? 'index' : page === 'models' ? 'catalog' : page;
  const noindex = ['dashboard', '404'].includes(page) ? '<meta name="robots" content="noindex">' : '';
  await writeFile(`dist/${filename}.html`, `<!doctype html>
<html lang="ru" data-theme="dark" data-page="${page}" data-api-base="${escape(context.base)}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="description" content="FreezerAI: каталог моделей, кабинет и инструкции по подключению клиентов через API.">${noindex}
<title>${escape(title)}</title><link rel="icon" href="/favicon.svg" type="image/svg+xml">
<script src="/preferences.js"></script><link rel="stylesheet" href="/styles.css"><script type="module" src="/ui.mjs"></script></head>
<body><div id="site">${renderPage(page, context)}</div></body></html>\n`);
}
console.log(`Built ${Object.keys(pages).length} documents and a ${context.models.length}-model catalog in dist/`);
