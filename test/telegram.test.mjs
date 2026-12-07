import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleTelegramWebhook } from '../lib/telegram.js';

const ADMIN_ID = 1420898868;

function responseStub() {
  return {
    statusCode: 0,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.data = payload; return this; },
  };
}

function redisStub(t, store, sets) {
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const target = String(url);
    if (target.startsWith('https://api.telegram.org/')) {
      store.telegram = store.telegram || [];
      store.telegram.push(JSON.parse(init.body));
      return Response.json({ ok: true, result: { message_id: 1 } });
    }
    assert.equal(new URL(target).hostname, 'redis.example');
    const body = JSON.parse(init.body);
    function answer(command) {
      const verb = String(command[0]).toLowerCase();
      const key = command[1];
      if (verb === 'get') return { result: store.has(key) ? store.get(key) : null };
      if (verb === 'set') { store.set(key, command[2]); return { result: 'OK' }; }
      if (verb === 'del') { store.delete(key); return { result: 1 }; }
      if (verb === 'sadd') {
        if (!sets.has(key)) sets.set(key, new Set());
        for (const member of command.slice(2)) sets.get(key).add(member);
        return { result: 1 };
      }
      if (verb === 'srem') {
        for (const member of command.slice(2)) sets.get(key)?.delete(member);
        return { result: 1 };
      }
      if (verb === 'smembers') return { result: [...(sets.get(key) || [])] };
      if (verb === 'lrange') return { result: [] };
      throw Error(`Unexpected Redis command ${verb} ${key}`);
    }
    return Response.json(Array.isArray(body[0]) ? body.map(answer) : answer(body));
  });
}

function telegramUpdate(text) {
  return {
    headers: { 'x-telegram-bot-api-secret-token': 'webhook-secret' },
    body: { message: { from: { id: ADMIN_ID }, text } },
  };
}

test('admin attaches and removes FunPay notices from the bot', async (t) => {
  process.env.TELEGRAM_BOT_TOKEN = 'telegram-token';
  process.env.TELEGRAM_WEBHOOK_SECRET = 'webhook-secret';
  process.env.KV_REST_API_URL = 'https://redis.example';
  process.env.KV_REST_API_TOKEN = 'redis-token';
  t.after(() => {
    delete process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.TELEGRAM_WEBHOOK_SECRET;
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
  });

  const store = new Map();
  const sets = new Map();
  redisStub(t, store, sets);
  store.set('key:sk-BotKeyOne', JSON.stringify({ status: 'active', createdAt: new Date().toISOString() }));
  store.set('balance:sk-BotKeyOne', '1000000');

  const attached = await handleTelegramWebhook(telegramUpdate('/notice A1B2C3D4\nsk-BotKeyOne\nsk-MissingKey'), responseStub());
  assert.equal(attached.statusCode, 200);
  const notice = JSON.parse(store.get('notice:sk-BotKeyOne'));
  assert.equal(notice.orderId, 'A1B2C3D4');
  assert.equal(notice.orderUrl, 'https://funpay.com/orders/A1B2C3D4/');
  assert.ok(sets.get('notices:order:A1B2C3D4').has('sk-BotKeyOne'));
  const lastMessage = store.telegram.at(-1);
  assert.match(lastMessage.text, /Заказ #A1B2C3D4/);
  assert.match(lastMessage.text, /прикреплено к 1 ключу/);
  assert.match(lastMessage.text, /Не найдены \(1\): sk-Mis…gKey/);

  await handleTelegramWebhook(telegramUpdate('/notices'), responseStub());
  assert.match(store.telegram.at(-1).text, /#A1B2C3D4 — 1 ключ/);

  await handleTelegramWebhook(telegramUpdate('/notice_off A1B2C3D4'), responseStub());
  assert.equal(store.has('notice:sk-BotKeyOne'), false);
  assert.match(store.telegram.at(-1).text, /снято напоминаний — 1/);
});

test('bot asks for keys in a second message after the order id', async (t) => {
  process.env.TELEGRAM_BOT_TOKEN = 'telegram-token';
  process.env.TELEGRAM_WEBHOOK_SECRET = 'webhook-secret';
  process.env.KV_REST_API_URL = 'https://redis.example';
  process.env.KV_REST_API_TOKEN = 'redis-token';
  t.after(() => {
    delete process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.TELEGRAM_WEBHOOK_SECRET;
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
  });

  const store = new Map();
  const sets = new Map();
  redisStub(t, store, sets);
  store.set('key:sk-BotKeyTwo', JSON.stringify({ status: 'active', createdAt: new Date().toISOString() }));
  store.set('balance:sk-BotKeyTwo', '500000');

  await handleTelegramWebhook(telegramUpdate('/notice https://funpay.com/orders/B2C3D4E5/'), responseStub());
  assert.match(store.telegram.at(-1).text, /Заказ #B2C3D4E5/);
  assert.match(store.telegram.at(-1).text, /ключи/);

  await handleTelegramWebhook(telegramUpdate('sk-BotKeyTwo'), responseStub());
  const notice = JSON.parse(store.get('notice:sk-BotKeyTwo'));
  assert.equal(notice.orderId, 'B2C3D4E5');
  assert.match(store.telegram.at(-1).text, /прикреплено к 1 ключу/);
});

test('bot ignores notice commands from anyone but the admin', async (t) => {
  process.env.TELEGRAM_BOT_TOKEN = 'telegram-token';
  process.env.TELEGRAM_WEBHOOK_SECRET = 'webhook-secret';
  process.env.KV_REST_API_URL = 'https://redis.example';
  process.env.KV_REST_API_TOKEN = 'redis-token';
  t.after(() => {
    delete process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.TELEGRAM_WEBHOOK_SECRET;
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
  });

  const store = new Map();
  const sets = new Map();
  redisStub(t, store, sets);
  store.set('key:sk-BotKeyOne', JSON.stringify({ status: 'active' }));
  store.set('balance:sk-BotKeyOne', '1000');

  const update = { message: { from: { id: 42 }, text: '/notice A1B2C3D4\nsk-BotKeyOne' } };
  const res = await handleTelegramWebhook({
    headers: { 'x-telegram-bot-api-secret-token': 'webhook-secret' },
    body: update,
  }, responseStub());
  assert.equal(res.statusCode, 200);
  assert.equal(store.has('notice:sk-BotKeyOne'), false);
  assert.equal(store.telegram, undefined);
});
