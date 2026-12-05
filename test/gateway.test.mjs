import assert from 'node:assert/strict';
import { test } from 'node:test';
import gateway from '../api/gateway.js';
import { snapshotModels } from '../lib/catalog.js';
import { renderPage } from '../web/views.mjs';

async function request(url, method = 'GET') {
  const res = {
    statusCode: 0, headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    writeHead(status, headers) { this.statusCode = status; Object.assign(this.headers, headers); },
    status(code) { this.statusCode = code; return this; },
    end(body) { this.data = body && JSON.parse(body); },
    json(payload) { this.data = payload; },
  };
  await gateway({ url, method, headers: { host: 'freezerai.vercel.app' } }, res);
  return res;
}

test('model discovery stays authenticated on both routes and after rewrite', async () => {
  for (const url of ['/models/', '/v1/models', '/v1/models/', '/api/gateway?route=/v1/models']) {
    const res = await request(url);
    assert.equal(res.statusCode, 401, url);
    assert.equal(res.data.error.code, 'invalid_api_key');
  }
});

test('health and unknown routes respond as JSON', async () => {
  assert.equal((await request('/api/gateway?route=/health')).data.service, 'freezerai');
  assert.equal((await request('/api/gateway?route=/v1/unknown', 'POST')).statusCode, 404);
});

test('Telegram webhook rejects unsigned POST and non-POST', async () => {
  assert.equal((await request('/api/gateway?route=/telegram/webhook', 'POST')).statusCode, 403);
  assert.equal((await request('/api/telegram/webhook')).statusCode, 405);
});

test('snapshot and prerendered pages use the verified catalog without explaining the billing conversion', () => {
  const models = snapshotModels();
  assert.equal(new Set(models.map((model) => model.id)).size, 43);
  assert.equal(models.find((model) => model.id === 'claude-fable-5-2').multiplier, 10);
  for (const lang of ['ru', 'en']) for (const page of ['home', 'models', 'docs', 'dashboard']) {
    const html = renderPage(page, { lang, models, mode: 'openai', base: 'https://api.example.com' });
    assert.match(html, /<h1>/);
    assert.doesNotMatch(html, /наших токен|реальн\w* токен|our tokens|real token|10\s*→\s*1|<img[^>]+\.jpg/i);
  }
});
