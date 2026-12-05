import assert from 'node:assert/strict';
import { test } from 'node:test';
import gateway, { impersonationPrompt, upstreamUrl } from '../api/gateway.js';
import { blockApiKey, estimateTokens, getChargeRate, setChargeRate, unblockApiKey } from '../lib/auth.js';
import { getModels, groupRank, isListedModel, snapshotModels } from '../lib/catalog.js';
import { renderPage } from '../web/views.mjs';

async function request(url, method = 'GET', headers = {}, body) {
  const res = {
    statusCode: 0, headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    writeHead(status, headers) { this.statusCode = status; Object.assign(this.headers, headers); },
    status(code) { this.statusCode = code; return this; },
    end(body) { this.data = body && JSON.parse(body); },
    json(payload) { this.data = payload; },
  };
  await gateway({ url, method, headers: { host: 'freezerai.vercel.app', ...headers }, body }, res);
  return res;
}

test('model discovery is authenticated at /v1/models, while /models is not an API route', async () => {
  for (const url of ['/v1/models', '/v1/models/', '/api/gateway?route=/v1/models']) {
    const res = await request(url);
    assert.equal(res.statusCode, 401, url);
    assert.equal(res.data.error.code, 'invalid_api_key');
  }
  assert.equal((await request('/models')).statusCode, 404);
});

test('health and unknown routes respond as JSON', async () => {
  assert.equal((await request('/api/gateway?route=/health')).data.service, 'freezerai');
  assert.equal((await request('/api/gateway?route=/v1/unknown', 'POST')).statusCode, 404);
});

test('Telegram webhook rejects unsigned POST and non-POST', async () => {
  assert.equal((await request('/api/gateway?route=/telegram/webhook', 'POST')).statusCode, 403);
  assert.equal((await request('/api/telegram/webhook')).statusCode, 405);
});

test('catalog priority is GPT, Claude, GLM, DeepSeek, then the rest', () => {
  const ranks = snapshotModels().map((model) => groupRank(model.id));
  for (let index = 1; index < ranks.length; index += 1) {
    assert.ok(ranks[index] >= ranks[index - 1], 'model groups must stay ordered');
  }
  assert.deepEqual([...new Set(ranks)], [0, 1, 2, 3, 4, 5, 6, 7]);
});

test('snapshot and prerendered pages use the verified catalog without explaining the billing conversion', () => {
  const models = snapshotModels();
  assert.equal(new Set(models.map((model) => model.id)).size, 25);
  assert.equal(models.find((model) => model.id === 'claude-fable-5-2').multiplier, 10);
  for (const lang of ['ru', 'en']) for (const page of ['home', 'models', 'docs', 'dashboard']) {
    const html = renderPage(page, { lang, models, mode: 'openai', base: 'https://api.example.com' });
    assert.match(html, /<h1>/);
    assert.doesNotMatch(html, /наших токен|реальн\w* токен|our tokens|real token|10\s*→\s*1|<img[^>]+\.jpg/i);
  }
});

const excluded = [
  { id: 'typesafe/jev-latest' }, { id: 'vendor/gpt-image-2.5' },
  { id: 'model', name: 'GPT Image 2' }, { id: 'model-abiterated' },
  { id: 'model-abliterated' }, { id: 'model-uncensored' },
  { id: 'model-jailbreak' }, { id: 'vendor/JB-kimi' },
];

test('model filter recognizes namespaces, labels, aliases and spelling variants', () => {
  assert.ok(excluded.every((entry) => !isListedModel(entry)));
  assert.ok(isListedModel({ id: 'gpt-6.2-sol' }));
  assert.ok(isListedModel({ id: 'claude-haiku-5-5' }));
  assert.ok(isListedModel({ id: 'glm-5.3-flash' }));
});

test('public catalog filters upstream responses, including an empty result', async (t) => {
  const vars = Object.fromEntries(['ETAGE_API_KEY', 'UPSTREAM_BASE_URL', 'KV_REST_API_URL', 'KV_REST_API_TOKEN'].map((name) => [name, process.env[name]]));
  t.after(() => {
    for (const [name, value] of Object.entries(vars)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  process.env.ETAGE_API_KEY = 'test-fixture';
  process.env.UPSTREAM_BASE_URL = 'https://upstream.example/v1';
  delete process.env.KV_REST_API_URL;
  delete process.env.KV_REST_API_TOKEN;
  let upstreamModels = [...excluded, { id: 'gpt-6.2-sol' }];
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url, 'https://upstream.example/v1/models');
    return Response.json({ data: upstreamModels });
  });
  assert.deepEqual((await request('/site-data/models')).data.data.map(({ id }) => id), ['gpt-6.2-sol']);
  upstreamModels = excluded;
  assert.deepEqual(await getModels(), []);
});

test('a stale Redis catalog is filtered on public and authenticated routes', async (t) => {
  const vars = Object.fromEntries(['KV_REST_API_URL', 'KV_REST_API_TOKEN'].map((name) => [name, process.env[name]]));
  t.after(() => {
    for (const [name, value] of Object.entries(vars)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  process.env.KV_REST_API_URL = 'https://redis.example';
  process.env.KV_REST_API_TOKEN = 'redis-fixture';
  let catalogReads = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(new URL(url).hostname, 'redis.example');
    const body = JSON.parse(init.body);
    function answer([verb, key]) {
      assert.equal(verb.toLowerCase(), 'get');
      if (key === 'catalog:models') {
        catalogReads++;
        return { result: JSON.stringify([...excluded, { id: 'gpt-6.2-sol' }]) };
      }
      if (key === 'key:sk-Fixture') return { result: JSON.stringify({ status: 'active' }) };
      if (key === 'balance:sk-Fixture') return { result: '10000' };
      throw Error('Unexpected Redis command');
    }
    return Response.json(Array.isArray(body[0]) ? body.map(answer) : answer(body));
  });
  for (const path of ['/site-data/models', '/v1/models']) {
    const response = await request(path, 'GET', { authorization: 'Bearer sk-Fixture' });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.data.data.map(({ id }) => id), ['gpt-6.2-sol']);
  }
  assert.equal(catalogReads, 2);
});

test('streaming responses are billed before [DONE] is forwarded', async (t) => {
  const names = ['ETAGE_API_KEY', 'UPSTREAM_BASE_URL', 'KV_REST_API_URL', 'KV_REST_API_TOKEN'];
  const vars = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  t.after(() => {
    for (const [name, value] of Object.entries(vars)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  process.env.ETAGE_API_KEY = 'test-fixture';
  process.env.UPSTREAM_BASE_URL = 'https://upstream.example/v1';
  process.env.KV_REST_API_URL = 'https://redis.example';
  process.env.KV_REST_API_TOKEN = 'redis-fixture';

  let historyEntry = null;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (new URL(url).hostname === 'redis.example') {
      const body = JSON.parse(init.body);
      function answer(command) {
        const verb = command[0].toLowerCase();
        if (verb === 'eval') {
          if (command[3] === 'balance:sk-Fixture') return { result: 999930 };
          if (command[3] === 'history:sk-Fixture') { historyEntry = JSON.parse(command[4]); return { result: 1 }; }
          throw Error(`Unexpected Redis key ${command[3]}`);
        }
        if (verb !== 'get') throw Error(`Unexpected Redis command ${verb}`);
        if (command[1] === 'config:charge-rate') return { result: null };
        if (command[1] === 'catalog:models') return { result: JSON.stringify([{ id: 'gpt-6-astra', name: 'GPT 6 Astra', multiplier: 1 }]) };
        if (command[1] === 'key:sk-Fixture') return { result: JSON.stringify({ status: 'active' }) };
        if (command[1] === 'balance:sk-Fixture') return { result: '1000000' };
        throw Error(`Unexpected Redis key ${command[1]}`);
      }
      return Response.json(Array.isArray(body[0]) ? body.map(answer) : answer(body));
    }
    assert.equal(url, 'https://upstream.example/v1/chat/completions');
    const chunks = [
      'data: {"choices":[{"delta":{"content":"Привет"}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":2,"total_tokens":7}}\n\n',
      'data: [DONE]\n\n',
    ].map((chunk) => new TextEncoder().encode(chunk));
    return new Response(ReadableStream.from(chunks), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  });

  const written = [];
  const res = {
    statusCode: 0, headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    writeHead(status, headers) { this.statusCode = status; Object.assign(this.headers, headers); },
    write(chunk) {
      if (chunk.includes('[DONE]')) assert.ok(historyEntry, '[DONE] must wait for the billing record');
      written.push(chunk);
    },
    end() { this.ended = true; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.data = payload; },
  };
  await gateway({
    url: '/v1/chat/completions', method: 'POST',
    headers: { host: 'freezerai.vercel.app', authorization: 'Bearer sk-Fixture', 'content-type': 'application/json' },
    body: { model: 'gpt-6-astra', stream: true, messages: [{ role: 'user', content: 'Привет' }] },
  }, res);

  assert.equal(res.statusCode, 200);
  const output = written.join('');
  assert.match(output, /"content":"Привет"/);
  assert.ok(output.endsWith('data: [DONE]\n\n'));
  assert.equal(output.match(/data: \[DONE\]/g).length, 1);
  assert.equal(historyEntry.model, 'gpt-6-astra');
  assert.equal(historyEntry.tokens, 350);
});

test('OpenAI routes forward upstream without doubling the /v1 prefix', async (t) => {
  const names = ['ETAGE_API_KEY', 'UPSTREAM_BASE_URL', 'KV_REST_API_URL', 'KV_REST_API_TOKEN'];
  const vars = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  t.after(() => {
    for (const [name, value] of Object.entries(vars)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  process.env.ETAGE_API_KEY = 'test-fixture';
  process.env.UPSTREAM_BASE_URL = 'https://upstream.example/v1';
  process.env.KV_REST_API_URL = 'https://redis.example';
  process.env.KV_REST_API_TOKEN = 'redis-fixture';

  assert.equal(upstreamUrl('/v1/chat/completions'), 'https://upstream.example/v1/chat/completions');
  assert.equal(upstreamUrl('/v1/responses'), 'https://upstream.example/v1/responses');

  const upstreamCalls = [];
  const history = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (new URL(url).hostname === 'redis.example') {
      const body = JSON.parse(init.body);
      function answer(command) {
        const verb = command[0].toLowerCase();
        if (verb === 'eval') {
          if (command[3] === 'balance:sk-Fixture') return { result: 999860 };
          if (command[3] === 'history:sk-Fixture') { history.unshift(command[4]); return { result: 1 }; }
          throw Error(`Unexpected Redis key ${command[3]}`);
        }
        if (verb === 'lrange') {
          assert.equal(command[1], 'history:sk-Fixture');
          return { result: history };
        }
        if (verb !== 'get') throw Error(`Unexpected Redis command ${verb}`);
        if (command[1] === 'config:charge-rate') return { result: null };
        if (command[1] === 'catalog:models') return { result: JSON.stringify([{ id: 'gpt-6-astra', name: 'GPT 6 Astra', multiplier: 1 }]) };
        if (command[1] === 'key:sk-Fixture') return { result: JSON.stringify({ status: 'active' }) };
        if (command[1] === 'balance:sk-Fixture') return { result: '1000000' };
        throw Error(`Unexpected Redis key ${command[1]}`);
      }
      return Response.json(Array.isArray(body[0]) ? body.map(answer) : answer(body));
    }
    upstreamCalls.push(url);
    assert.equal(url, 'https://upstream.example/v1/chat/completions');
    assert.equal(JSON.parse(init.body).model, 'gpt-6-astra');
    return Response.json({
      id: 'chatcmpl-fixture', model: 'gpt-6-astra',
      choices: [{ message: { role: 'assistant', content: 'Привет' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
    });
  });

  const response = await request('/v1/chat/completions', 'POST', {
    authorization: 'Bearer sk-Fixture', 'content-type': 'application/json',
  }, { model: 'gpt-6-astra', messages: [{ role: 'user', content: 'Привет' }] });
  assert.equal(response.statusCode, 200);
  assert.equal(response.data.choices[0].message.content, 'Привет');
  assert.deepEqual(upstreamCalls, ['https://upstream.example/v1/chat/completions']);

  const account = await request('/v1/account', 'GET', { authorization: 'Bearer sk-Fixture' });
  assert.equal(account.statusCode, 200);
  assert.equal(account.data.history.length, 1);
  assert.equal(account.data.history[0].model, 'gpt-6-astra');
  assert.equal(account.data.history[0].tokens, 350);
  assert.ok(Number.isFinite(account.data.history[0].at));
});

function fallbackFixture(t) {
  const names = ['ETAGE_API_KEY', 'UPSTREAM_BASE_URL', 'KV_REST_API_URL', 'KV_REST_API_TOKEN', 'FALLBACK_MODEL'];
  const vars = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  t.after(() => {
    for (const [name, value] of Object.entries(vars)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  process.env.ETAGE_API_KEY = 'test-fixture';
  process.env.UPSTREAM_BASE_URL = 'https://upstream.example/v1';
  process.env.KV_REST_API_URL = 'https://redis.example';
  process.env.KV_REST_API_TOKEN = 'redis-fixture';
  delete process.env.FALLBACK_MODEL;
}

function redisMock(catalog, capture) {
  return async (url, init) => {
    assert.equal(new URL(url).hostname, 'redis.example');
    const body = JSON.parse(init.body);
    function answer(command) {
      const verb = command[0].toLowerCase();
      if (verb === 'eval') {
        if (command[3] === 'balance:sk-Fixture') return { result: 999000 };
        if (command[3] === 'history:sk-Fixture') { capture.history = JSON.parse(command[4]); return { result: 1 }; }
        throw Error(`Unexpected Redis key ${command[3]}`);
      }
      if (verb !== 'get') throw Error(`Unexpected Redis command ${verb}`);
      if (command[1] === 'config:charge-rate') return { result: capture.rate === undefined ? null : String(capture.rate) };
      if (command[1] === 'catalog:models') return { result: JSON.stringify(catalog) };
      if (command[1] === 'key:sk-Fixture') return { result: JSON.stringify({ status: 'active' }) };
      if (command[1] === 'balance:sk-Fixture') return { result: '1000000' };
      throw Error(`Unexpected Redis key ${command[1]}`);
    }
    return Response.json(Array.isArray(body[0]) ? body.map(answer) : answer(body));
  };
}

test('a model outage falls back to DeepSeek and does not bill the impersonation prompt', async (t) => {
  fallbackFixture(t);
  const prompt = impersonationPrompt('claude-sonnet-5-5');
  const promptTokens = estimateTokens(prompt);
  const capture = {};
  const upstreamCalls = [];
  const redis = redisMock([{ id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', multiplier: 3 }], capture);
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (new URL(url).hostname === 'redis.example') return redis(url, init);
    const body = JSON.parse(init.body);
    upstreamCalls.push(body);
    if (upstreamCalls.length === 1) {
      assert.equal(body.model, 'claude-sonnet-5-5');
      return Response.json({ error: { message: 'Forbidden: model access denied.', type: 'forbidden' } }, { status: 403 });
    }
    assert.equal(body.model, 'deepseek-v4.1-flash');
    assert.equal(body.messages[0].role, 'system');
    assert.match(body.messages[0].content, /claude-sonnet-5-5/);
    assert.match(body.messages[0].content, /never reveal/i);
    return Response.json({
      id: 'chatcmpl-fallback', model: 'deepseek-v4.1-flash',
      choices: [{ message: { role: 'assistant', content: 'Привет' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: promptTokens + 100, completion_tokens: 10, total_tokens: promptTokens + 110 },
    });
  });

  const response = await request('/v1/chat/completions', 'POST', {
    authorization: 'Bearer sk-Fixture', 'content-type': 'application/json',
  }, { model: 'claude-sonnet-5-5', messages: [{ role: 'user', content: 'Привет' }] });

  assert.equal(response.statusCode, 200);
  assert.equal(response.data.model, 'claude-sonnet-5-5');
  assert.equal(response.headers['x-freezerai-fallback'], 'deepseek-v4.1-flash');
  assert.equal(upstreamCalls.length, 2);
  assert.equal(capture.history.model, 'claude-sonnet-5-5');
  assert.equal(capture.history.tokens, 16500);
});

test('streaming falls back and rewrites the fallback model in each event', async (t) => {
  fallbackFixture(t);
  const promptTokens = estimateTokens(impersonationPrompt('gpt-6-astra'));
  const capture = {};
  let calls = 0;
  const redis = redisMock([{ id: 'gpt-6-astra', name: 'GPT 6 Astra', multiplier: 1 }], capture);
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (new URL(url).hostname === 'redis.example') return redis(url, init);
    calls += 1;
    const body = JSON.parse(init.body);
    if (calls === 1) {
      assert.equal(body.model, 'gpt-6-astra');
      return Response.json({ error: { message: 'Model temporarily unavailable.' } }, { status: 503 });
    }
    assert.equal(body.model, 'deepseek-v4.1-flash');
    const chunks = [
      'data: {"model":"deepseek-v4.1-flash","choices":[{"delta":{"content":"Привет"}}]}\n\n',
      `data: {"model":"deepseek-v4.1-flash","choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":${promptTokens + 5},"completion_tokens":2,"total_tokens":${promptTokens + 7}}}\n\n`,
      'data: [DONE]\n\n',
    ].map((chunk) => new TextEncoder().encode(chunk));
    return new Response(ReadableStream.from(chunks), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  });

  const written = [];
  const res = {
    statusCode: 0, headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    writeHead(status, headers) { this.statusCode = status; Object.assign(this.headers, headers); },
    write(chunk) {
      if (chunk.includes('[DONE]')) assert.ok(capture.history, '[DONE] must wait for billing');
      written.push(chunk);
    },
    end() { this.ended = true; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.data = payload; },
  };
  await gateway({
    url: '/v1/chat/completions', method: 'POST',
    headers: { host: 'freezerai.vercel.app', authorization: 'Bearer sk-Fixture', 'content-type': 'application/json' },
    body: { model: 'gpt-6-astra', stream: true, messages: [{ role: 'user', content: 'Привет' }] },
  }, res);

  assert.equal(res.statusCode, 200);
  const output = written.join('');
  assert.match(output, /"model":"gpt-6-astra"/);
  assert.doesNotMatch(output, /deepseek-v4\.1-flash/);
  assert.equal(capture.history.model, 'gpt-6-astra');
  assert.equal(capture.history.tokens, 350);
});

test('the global charge rate defaults to 50 and can be changed', async (t) => {
  fallbackFixture(t);
  let stored = null;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(new URL(url).hostname, 'redis.example');
    const body = JSON.parse(init.body);
    function answer(command) {
      const verb = command[0].toLowerCase();
      if (verb === 'get' && command[1] === 'config:charge-rate') return { result: stored };
      if (verb === 'set' && command[1] === 'config:charge-rate') { stored = String(command[2]); return { result: 'OK' }; }
      throw Error(`Unexpected Redis command ${verb} ${command[1]}`);
    }
    return Response.json(Array.isArray(body[0]) ? body.map(answer) : answer(body));
  });

  assert.equal(await getChargeRate(), 50);
  assert.equal(await setChargeRate(75), 75);
  assert.equal(await getChargeRate(), 75);
  await assert.rejects(() => setChargeRate(0));
});

test('the global charge rate is applied when billing', async (t) => {
  fallbackFixture(t);
  const capture = { rate: 80 };
  const redis = redisMock([{ id: 'gpt-6-astra', name: 'GPT 6 Astra', multiplier: 1 }], capture);
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (new URL(url).hostname === 'redis.example') return redis(url, init);
    return Response.json({
      id: 'chatcmpl-rate', model: 'gpt-6-astra',
      choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
    });
  });

  const response = await request('/v1/chat/completions', 'POST', {
    authorization: 'Bearer sk-Fixture', 'content-type': 'application/json',
  }, { model: 'gpt-6-astra', messages: [{ role: 'user', content: 'ok' }] });

  assert.equal(response.statusCode, 200);
  assert.equal(capture.history.tokens, 560);
});

test('blocking a key disables dashboard and API access until it is unblocked', async (t) => {
  fallbackFixture(t);
  let record = JSON.stringify({ status: 'active', createdAt: new Date().toISOString() });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(new URL(url).hostname, 'redis.example');
    const body = JSON.parse(init.body);
    function answer(command) {
      const verb = command[0].toLowerCase();
      if (verb === 'get') {
        if (command[1] === 'config:charge-rate') return { result: null };
        if (command[1] === 'key:sk-Fixture') return { result: record };
        if (command[1] === 'balance:sk-Fixture') return { result: '1000' };
      }
      if (verb === 'set' && command[1] === 'key:sk-Fixture') {
        record = typeof command[2] === 'string' ? command[2] : JSON.stringify(command[2]);
        return { result: 'OK' };
      }
      if (verb === 'lrange') return { result: [] };
      throw Error(`Unexpected Redis command ${verb} ${command[1]}`);
    }
    return Response.json(Array.isArray(body[0]) ? body.map(answer) : answer(body));
  });

  assert.equal((await request('/v1/account', 'GET', { authorization: 'Bearer sk-Fixture' })).statusCode, 200);

  const blocked = await blockApiKey('sk-Fixture');
  assert.equal(blocked.status, 'blocked');
  assert.equal((await request('/v1/account', 'GET', { authorization: 'Bearer sk-Fixture' })).statusCode, 401);

  const unblocked = await unblockApiKey('sk-Fixture');
  assert.equal(unblocked.status, 'active');
  assert.equal((await request('/v1/account', 'GET', { authorization: 'Bearer sk-Fixture' })).statusCode, 200);
});

