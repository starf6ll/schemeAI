import assert from 'node:assert/strict';
import { test } from 'node:test';
import gateway from '../api/gateway.js';
import { lastUserText, maskApiKey, statsKeyId } from '../lib/stats.js';
import { formatHealthHtml, formatStatsHtml, formatStatsText, bar, percent, sparkline } from '../lib/telegram-format.js';

async function request(url, method = 'GET', headers = {}, body) {
  const res = {
    statusCode: 0, headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    writeHead(status, values) { this.statusCode = status; Object.assign(this.headers, values); },
    status(code) { this.statusCode = code; return this; },
    end(value) { this.data = value && JSON.parse(value); },
    json(payload) { this.data = payload; },
  };
  await gateway({ url, method, headers: { host: 'freezerai.vercel.app', ...headers }, body }, res);
  return res;
}

function unauth(url, method = 'GET') {
  const names = ['KV_REST_API_URL', 'KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN'];
  const saved = names.map((name) => [name, process.env[name]]);
  for (const name of names) delete process.env[name];
  return request(url, method).finally(() => {
    for (const [name, value] of saved) {
      if (value !== undefined) process.env[name] = value;
      else delete process.env[name];
    }
  });
}

test('the last user message is captured and clipped for the request log', () => {
  const body = {
    messages: [
      { role: 'system', content: 'ignored' },
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'answer' },
      { role: 'user', content: [{ type: 'text', text: '  Привет,\nкак дела?  ' }] },
    ],
  };
  assert.equal(lastUserText(body), 'Привет, как дела?');
  const long = lastUserText({ messages: [{ role: 'user', content: 'x'.repeat(400) }] }, 40);
  assert.ok(long.length <= 40);
  assert.ok(long.endsWith('…'));
  assert.equal(lastUserText({ input: 'responses style' }), 'responses style');
  assert.equal(lastUserText({}), '');
});

test('keys are masked and hashed without storing the full value', () => {
  const key = 'sk-abcdefghijklmnopqrstuvwxyz';
  assert.equal(maskApiKey(key), 'sk-abc…wxyz');
  assert.equal(statsKeyId(key).length, 12);
  assert.notEqual(statsKeyId(key), statsKeyId('sk-other'));
});

test('unicode diagrams scale with the value', () => {
  assert.equal(bar(0, 10, 10), '░'.repeat(10));
  assert.equal(bar(10, 10, 10), '█'.repeat(10));
  assert.equal(bar(5, 10, 10), `${'█'.repeat(5)}${'░'.repeat(5)}`);
  assert.equal(percent(1, 4), '25%');
  assert.equal(percent(1, 0), '0%');
  assert.equal(sparkline([0, 1, 2]).length, 3);
});

function statsFixture() {
  return {
    generatedAt: Date.UTC(2026, 11, 10, 12, 0, 0),
    total: { requests: 10, charged: 1000, real: 200, prompt: 120, completion: 80, errors: 1, firstAt: 0, avgCharged: 100, avgReal: 20 },
    today: { day: '2026-12-10', requests: 4, charged: 400, real: 80 },
    yesterday: { day: '2026-12-09', requests: 2, charged: 200, real: 40 },
    days: [{ day: '2026-12-09', requests: 2, charged: 200, real: 40 }, { day: '2026-12-10', requests: 4, charged: 400, real: 80 }],
    models: [{ id: 'glm-5.3-flash', requests: 7, charged: 700, real: 140, prompt: 90, completion: 50 }],
    endpoints: [{ name: '/v1/chat/completions', value: 9 }],
    keys: [{ name: 'sk-abc…wxyz', value: 900 }],
    keyCount: 3,
    hours: Array.from({ length: 24 }, (_, hour) => ({ hour, requests: hour === 12 ? 4 : 0 })),
    errors: [],
    recent: [{
      at: Date.UTC(2026, 11, 10, 11, 0, 0),
      model: 'glm-5.3-flash', endpoint: '/v1/chat/completions', key: 'sk-abc…wxyz',
      prompt: 10, output: 5, real: 15, charged: 150, status: 'ok',
      text: '<script>alert(1)</script>', orderId: 'A1B2C3', buyer: 'buyer_nick',
    }],
  };
}

test('the rich stats report has headings, tables, details and coloured buttons', () => {
  const html = formatStatsHtml(statsFixture());
  assert.match(html, /<h1>/);
  assert.match(html, /<table bordered striped compact>/);
  assert.match(html, /<details>/);
  assert.match(html, /<tg-button[^>]+style="primary"/);
  assert.match(html, /<tg-button[^>]+style="success"/);
  assert.match(html, /A1B2C3/);
  assert.match(html, /buyer_nick/);
  assert.match(html, /sk-abc…wxyz/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /1[\s\u202f\u00a0]000/);
});

test('the plain fallback repeats the same numbers without rich markup', () => {
  const text = formatStatsText(statsFixture());
  assert.match(text, /Наши токены: 1[\s\u202f\u00a0]000/);
  assert.match(text, /buyer_nick/);
  assert.match(text, /glm-5\.3-flash/);
  assert.doesNotMatch(text, /<table/);
});

test('health renders both a warning and a healthy state', () => {
  const down = formatHealthHtml({ ok: false, checkedAt: Date.now(), latency: 420, status: 401, error: 'Unauthorized', model: 'deepseek-v4.1-flash' });
  assert.match(down, /🔴/);
  assert.match(down, /Unauthorized/);
  const up = formatHealthHtml({ ok: true, checkedAt: Date.now(), latency: 120, status: 200, error: '', model: 'deepseek-v4.1-flash' });
  assert.match(up, /✅/);
  assert.doesNotMatch(up, /🔴/);
});

test('the public dashboard status endpoint never leaks upstream details', async () => {
  const res = await unauth('/site-data/status');
  assert.equal(res.statusCode, 200);
  assert.equal(res.data.service, 'freezerai');
  assert.ok(!('error' in res.data));
  assert.ok(!('baseUrl' in res.data));
});

test('admin stats, health and metadata routes require the admin secret', async () => {
  for (const [url, method] of [['/api/admin/stats', 'GET'], ['/api/admin/health', 'GET'], ['/api/admin/key-meta', 'POST']]) {
    assert.equal((await unauth(url, method)).statusCode, 403, url);
  }
});
