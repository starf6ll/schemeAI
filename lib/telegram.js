import { MAX_KEY_MILLIONS, MIN_KEY_MILLIONS, blockApiKey, createApiKeys, creditApiKeyTokens, getAccount, getCacheMultiplier, getChargeRate, normalizeMillions, setCacheMultiplier, setChargeRate, topUpApiKey, unblockApiKey } from './auth.js';
import { funpayOrderUrl, listNoticeOrders, normalizeOrderId, removeNoticesByOrder, setNotice } from './notices.js';
import { redisDelete, redisGet, redisSet } from './redis.js';
import { getStats, saveKeyMeta } from './stats.js';
import { checkUpstream } from './upstream-health.js';
import { formatHealthHtml, formatHealthText, formatStatsHtml, formatStatsText } from './telegram-format.js';

const ADMIN_ID = '1420898868';
const KEY_PATTERN = /^sk-[A-Za-z0-9]{1,125}$/;

const maskKey = (key) => key.length <= 12 ? key : `${key.slice(0, 6)}…${key.slice(-4)}`;

function parseKeys(text) {
  const keys = String(text || '').split(/[\s,;]+/).map((value) => value.trim()).filter((value) => KEY_PATTERN.test(value));
  return [...new Set(keys)].slice(0, 500);
}

function orderIdFrom(text) {
  const match = String(text || '').match(/funpay\.com\/orders\/([A-Za-z0-9]{1,40})/i);
  return normalizeOrderId(match?.[1] || text);
}

function keysWord(count) {
  const last = count % 10;
  const two = count % 100;
  if (last === 1 && two !== 11) return 'ключ';
  if (last >= 2 && last <= 4 && (two < 12 || two > 14)) return 'ключа';
  return 'ключей';
}

function telegramUrl(method) {
  return `https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/${method}`;
}

async function telegram(method, payload) {
  if (!process.env.TELEGRAM_BOT_TOKEN) throw new Error('TELEGRAM_BOT_TOKEN is not configured');
  const response = await fetch(telegramUrl(method), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return response.json();
}

async function send(chatId, text, extra = {}) {
  return telegram('sendMessage', { chat_id: chatId, text, disable_web_page_preview: true, ...extra });
}

// Long admin reports are sent in safe chunks: Telegram rejects text over 4096
// characters and the plain fallback should never fail just because of size.
function chunks(text, limit = 3800) {
  const parts = [];
  for (let offset = 0; offset < text.length; offset += limit) parts.push(text.slice(offset, offset + limit));
  return parts.length ? parts : [''];
}

async function sendPlain(chatId, text, extra = {}) {
  let last;
  for (const part of chunks(text)) last = await send(chatId, part, extra);
  return last;
}

// Rich messages are the primary path; if the Bot API server predates them or the
// markup is rejected, the same report goes out as compact plain text.
async function sendRich(chatId, html, plain, replyMarkup) {
  try {
    const result = await telegram('sendRichMessage', {
      chat_id: chatId,
      rich_message: { html },
      reply_markup: replyMarkup,
    });
    if (result?.ok) return result;
  } catch {
    // Fall through to sendMessage.
  }
  return sendPlain(chatId, plain, replyMarkup ? { reply_markup: replyMarkup } : {});
}

async function sendStats(chatId) {
  const stats = await getStats();
  if (!stats) return send(chatId, 'Статистика недоступна: Redis не настроен.');
  return sendRich(chatId, formatStatsHtml(stats), formatStatsText(stats));
}

async function sendStatus(chatId, { force = false } = {}) {
  const health = await checkUpstream({ force });
  if (!health) return send(chatId, 'Проверка недоступна: Redis не настроен.');
  return sendRich(chatId, formatHealthHtml(health, { checked: true }), formatHealthText(health), await menu());
}

async function menu() {
  const rate = await getChargeRate();
  const cache = await getCacheMultiplier();
  return {
    inline_keyboard: [
      [{ text: 'Создать ключи', callback_data: 'create:start' }],
      [{ text: 'Проверить ключ', callback_data: 'balance:start' }, { text: 'Пополнить (млн)', callback_data: 'topup:start' }],
      [{ text: 'Начислить токены', callback_data: 'credit:start' }],
      [{ text: 'Напоминание FunPay', callback_data: 'notice:start' }],
      [{ text: 'Заблокировать ключ', callback_data: 'block:start' }, { text: 'Разблокировать ключ', callback_data: 'unblock:start' }],
      [{ text: '📊 Статистика', callback_data: 'stats:refresh' }, { text: '🩺 API-статус', callback_data: 'health:check' }],
      [{ text: `Множитель ×${rate}`, callback_data: 'rate:set' }, { text: `Кэш ×${cache}`, callback_data: 'cache:set' }],
      [{ text: 'Установить webhook', callback_data: 'webhook:set' }],
    ],
  };
}

async function startCreate(chatId) {
  await redisSet(`tg:state:${chatId}`, { action: 'create_limit' }, { ex: 900 });
  return send(chatId, 'Выбери лимит одного ключа в миллионах наших токенов. Минимум: 200 000 (0,2).', {
    reply_markup: {
      inline_keyboard: [
        [0.2, 0.5, 1].map((value) => ({ text: `${value}M`, callback_data: `create:limit:${value}` })),
        [5, 10, 25, 100].map((value) => ({ text: `${value}M`, callback_data: `create:limit:${value}` })),
      ],
    },
  });
}

async function startBalance(chatId, action = 'balance_key') {
  await redisSet(`tg:state:${chatId}`, { action }, { ex: 900 });
  return send(chatId, action === 'topup_key' ? 'Отправь: ключ и количество миллионов для пополнения через пробел' : 'Отправь API ключ одной строкой');
}

async function startCredit(chatId) {
  await redisSet(`tg:state:${chatId}`, { action: 'credit_key' }, { ex: 900 });
  return send(chatId, 'Отправь API ключ и количество токенов для начисления через пробел.\nНапример: sk-… 250000');
}

async function startKeyAction(chatId, action) {
  await redisSet(`tg:state:${chatId}`, { action }, { ex: 900 });
  const verb = action === 'block_key' ? 'заблокировать' : 'разблокировать';
  return send(chatId, `Отправь API ключ, который нужно ${verb}.\nЭто тот же ключ, которым входят в кабинет.`);
}

async function startRate(chatId) {
  const rate = await getChargeRate();
  await redisSet(`tg:state:${chatId}`, { action: 'charge_rate' }, { ex: 900 });
  return send(chatId, `Текущий общий множитель: ×${rate}\nОтправь новое число, например 50.`);
}

async function startCache(chatId) {
  const cache = await getCacheMultiplier();
  await redisSet(`tg:state:${chatId}`, { action: 'cache_rate' }, { ex: 900 });
  return send(chatId, `Кэш сейчас стоит ×${cache} от обычной цены.\nОтправь долю от 0 до 1, например 0.2.`);
}

async function startNotice(chatId) {
  await redisSet(`tg:state:${chatId}`, { action: 'notice_order' }, { ex: 900 });
  return send(chatId, 'Пришли номер заказа FunPay или ссылку на него.\nНапример: A1B2C3D4');
}

async function attachNotices(chatId, orderId, text) {
  if (!orderId) return startNotice(chatId);
  const keys = parseKeys(text);
  if (!keys.length) return send(chatId, 'Не вижу ключей. Пришли ключи sk-… по одному в строке.');
  const checks = await Promise.all(keys.map(async (apiKey) => ({ apiKey, account: await getAccount(apiKey) })));
  const missing = [];
  let attached = 0;
  for (const { apiKey, account } of checks) {
    if (!account) { missing.push(apiKey); continue; }
    await setNotice(apiKey, { orderId, createdBy: 'admin' });
    attached += 1;
  }
  await redisDelete(`tg:state:${chatId}`);
  const lines = [`Заказ #${orderId}: напоминание прикреплено к ${attached} ключ${attached === 1 ? 'у' : 'ам'}.`];
  if (missing.length) lines.push(`Не найдены (${missing.length}): ${missing.map(maskKey).join(', ')}`);
  lines.push('', `Заказ: ${funpayOrderUrl(orderId)}`);
  return send(chatId, lines.join('\n'));
}

async function listNotices(chatId) {
  const orders = await listNoticeOrders();
  if (!orders.length) return send(chatId, 'Активных напоминаний нет.');
  const lines = orders.map(({ orderId, count }) => `#${orderId} — ${count} ${keysWord(count)}`);
  return send(chatId, `Активные напоминания:\n${lines.join('\n')}\n\nСнять: /notice_off НОМЕР`);
}

async function createKeys(chatId, millions, count) {
  const keys = await createApiKeys({ millions, count });
  const tokens = Math.round(normalizeMillions(millions) * 1_000_000);
  const header = `Создано ключей: ${keys.length}\nЛимит каждого: ${tokens.toLocaleString('ru-RU')} наших токенов\n\n`;
  const text = `${header}${keys.join('\n')}`;
  for (let offset = 0; offset < text.length; offset += 3800) {
    await send(chatId, text.slice(offset, offset + 3800));
  }
  await redisDelete(`tg:state:${chatId}`);
}

async function handleText(chatId, text) {
  const state = await redisGet(`tg:state:${chatId}`);
  if (!state) return send(chatId, 'Используй меню администратора.', { reply_markup: await menu() });
  const values = text.trim().split(/\s+/);
  if (state.action === 'create_limit') {
    const raw = Number(String(values[0] || '').replace(',', '.'));
    if (!Number.isFinite(raw) || raw < MIN_KEY_MILLIONS || raw > MAX_KEY_MILLIONS) {
      return send(chatId, 'Лимит должен быть числом от 0,2 (200 000 токенов) до 1000.');
    }
    const millions = normalizeMillions(raw);
    await redisSet(`tg:state:${chatId}`, { action: 'create_count', millions }, { ex: 900 });
    return send(chatId, 'Сколько одинаковых ключей выпустить?', {
      reply_markup: { inline_keyboard: [[1, 5, 10, 25, 50].map((value) => ({ text: String(value), callback_data: `create:count:${value}` }))] },
    });
  }
  if (state.action === 'create_count') {
    const count = Math.min(100, Math.max(1, Math.floor(Number(values[0]) || 0)));
    if (!count) return send(chatId, 'Количество должно быть целым числом от 1.');
    return createKeys(chatId, state.millions, count);
  }
  if (state.action === 'balance_key') {
    const account = await getAccount(values[0]);
    await redisDelete(`tg:state:${chatId}`);
    if (!account) return send(chatId, 'Ключ не найден.');
    const status = account.status === 'active' ? 'активен' : 'заблокирован';
    return send(chatId, `Баланс: ${account.balance.toLocaleString('ru-RU')} наших токенов\nСтатус: ${status}`);
  }
  if (state.action === 'topup_key') {
    const account = await topUpApiKey(values[0], values[1]);
    await redisDelete(`tg:state:${chatId}`);
    return send(chatId, account ? `Готово. Новый баланс: ${account.balance.toLocaleString('ru-RU')} наших токенов` : 'Ключ не найден.');
  }
  if (state.action === 'credit_key') {
    const apiKey = values[0];
    const tokens = Math.floor(Number(values[1]));
    if (!apiKey || !Number.isFinite(tokens) || tokens <= 0) {
      return send(chatId, 'Формат: API ключ и целое число токенов через пробел.');
    }
    try {
      const account = await creditApiKeyTokens(apiKey, tokens);
      await redisDelete(`tg:state:${chatId}`);
      return send(chatId, account
        ? `Начислено ${tokens.toLocaleString('ru-RU')} токенов.\nНовый баланс: ${account.balance.toLocaleString('ru-RU')}`
        : 'Ключ не найден.');
    } catch (error) {
      return send(chatId, error.message);
    }
  }
  if (state.action === 'block_key' || state.action === 'unblock_key') {
    const block = state.action === 'block_key';
    const key = values[0];
    const account = block ? await blockApiKey(key) : await unblockApiKey(key);
    await redisDelete(`tg:state:${chatId}`);
    if (!account) return send(chatId, 'Ключ не найден.');
    return send(chatId, block
      ? `Ключ ${maskKey(key)} заблокирован. Кабинет и API для него недоступны.`
      : `Ключ ${maskKey(key)} разблокирован.`);
  }
  if (state.action === 'charge_rate') {
    try {
      const rate = await setChargeRate(values[0]);
      await redisDelete(`tg:state:${chatId}`);
      return send(chatId, `Готово. Общий множитель: ×${rate}`);
    } catch (error) {
      return send(chatId, error.message);
    }
  }
  if (state.action === 'cache_rate') {
    try {
      const cache = await setCacheMultiplier(values[0]);
      await redisDelete(`tg:state:${chatId}`);
      return send(chatId, `Готово. Кэш: ×${cache} от обычной цены.`);
    } catch (error) {
      return send(chatId, error.message);
    }
  }
  if (state.action === 'notice_order') {
    const orderId = orderIdFrom(text);
    if (!orderId) return send(chatId, 'Не похоже на номер заказа. Пришли номер или ссылку FunPay.');
    await redisSet(`tg:state:${chatId}`, { action: 'notice_keys', orderId }, { ex: 900 });
    return send(chatId, `Заказ #${orderId}. Теперь пришли ключи — по одному в строке, можно до 500.`);
  }
  if (state.action === 'notice_keys') {
    return attachNotices(chatId, state.orderId, text);
  }
  return send(chatId, 'Неизвестное действие. Открой меню заново.', { reply_markup: await menu() });
}

async function handleCallback(callback) {
  const chatId = callback.message?.chat?.id;
  const data = callback.data || '';
  await telegram('answerCallbackQuery', { callback_query_id: callback.id });
  if (!chatId) return;
  if (data === 'create:start') return startCreate(chatId);
  if (data === 'balance:start') return startBalance(chatId);
  if (data === 'topup:start') return startBalance(chatId, 'topup_key');
  if (data === 'credit:start') return startCredit(chatId);
  if (data === 'notice:start') return startNotice(chatId);
  if (data === 'block:start') return startKeyAction(chatId, 'block_key');
  if (data === 'unblock:start') return startKeyAction(chatId, 'unblock_key');
  if (data === 'rate:set') return startRate(chatId);
  if (data === 'cache:set') return startCache(chatId);
  if (data === 'webhook:set') return setWebhook(chatId);
  if (data === 'stats:show' || data === 'stats:refresh') return sendStats(chatId);
  if (data === 'health:check') return sendStatus(chatId, { force: true });
  if (data === 'menu:show') return send(chatId, 'FreezerAI admin', { reply_markup: await menu() });
  if (data.startsWith('create:limit:')) {
    const millions = Number(data.split(':').pop());
    await redisSet(`tg:state:${chatId}`, { action: 'create_count', millions }, { ex: 900 });
    return send(chatId, 'Сколько ключей выпустить?', { reply_markup: { inline_keyboard: [[1, 5, 10, 25, 50].map((value) => ({ text: String(value), callback_data: `create:count:${value}` }))] } });
  }
  if (data.startsWith('create:count:')) {
    const state = await redisGet(`tg:state:${chatId}`);
    return createKeys(chatId, state?.millions || 1, Number(data.split(':').pop()));
  }
}

async function setWebhook(chatId) {
  const base = process.env.PUBLIC_APP_URL || `https://${process.env.VERCEL_URL || 'freezerai.vercel.app'}`;
  const result = await telegram('setWebhook', {
    url: `${base}/api/telegram/webhook`,
    secret_token: process.env.TELEGRAM_WEBHOOK_SECRET || undefined,
    allowed_updates: ['message', 'callback_query'],
  });
  // Command hints are cosmetic: a failure must not hide the webhook result.
  try {
    await telegram('setMyCommands', {
      commands: [
        { command: 'stats', description: '📊 Статистика токенов и запросов' },
        { command: 'status', description: '🩺 Проверить доступность API' },
        { command: 'menu', description: '🏠 Меню администратора' },
        { command: 'notices', description: 'Активные напоминания FunPay' },
      ],
    });
  } catch { /* older Bot API servers may not support it */ }
  return send(chatId, result.ok ? 'Webhook установлен.' : `Telegram не принял webhook: ${result.description || 'неизвестная ошибка'}`);
}

export async function handleTelegramWebhook(req, res) {
  const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!expectedSecret || req.headers['x-telegram-bot-api-secret-token'] !== expectedSecret) {
    return res.status(403).json({ ok: false });
  }
  const update = req.body && typeof req.body === 'object'
    ? req.body
    : JSON.parse(typeof req.body === 'string' ? req.body : (req.rawBody || '{}'));
  const from = update.message?.from || update.callback_query?.from;
  if (!from || String(from.id) !== ADMIN_ID) return res.status(200).json({ ok: true });
  try {
    if (update.callback_query) await handleCallback(update.callback_query);
    else if (update.message?.text === '/start' || update.message?.text === '/menu') await send(from.id, 'FreezerAI admin', { reply_markup: await menu() });
    else if (update.message?.text?.startsWith('/create ')) {
      const [, millions, count] = update.message.text.trim().split(/\s+/);
      await createKeys(from.id, normalizeMillions(millions), Math.min(100, Math.max(1, Number(count) || 1)));
    } else if (update.message?.text?.startsWith('/topup ')) {
      const [, apiKey, millions] = update.message.text.trim().split(/\s+/);
      const account = await topUpApiKey(apiKey, millions);
      await send(from.id, account ? `Готово. Баланс: ${account.balance.toLocaleString('ru-RU')}` : 'Ключ не найден.');
    } else if (update.message?.text?.startsWith('/credit ')) {
      const [, apiKey, tokens] = update.message.text.trim().split(/\s+/);
      const amount = Math.floor(Number(tokens));
      if (!apiKey || !Number.isFinite(amount) || amount <= 0) {
        await send(from.id, 'Формат: /credit sk-… 250000');
      } else {
        const account = await creditApiKeyTokens(apiKey, amount);
        await send(from.id, account
          ? `Начислено ${amount.toLocaleString('ru-RU')} токенов. Баланс: ${account.balance.toLocaleString('ru-RU')}`
          : 'Ключ не найден.');
      }
    } else if (update.message?.text?.startsWith('/block ')) {
      const [, apiKey] = update.message.text.trim().split(/\s+/);
      const account = await blockApiKey(apiKey);
      await send(from.id, account ? `Ключ ${maskKey(apiKey)} заблокирован.` : 'Ключ не найден.');
    } else if (update.message?.text?.startsWith('/unblock ')) {
      const [, apiKey] = update.message.text.trim().split(/\s+/);
      const account = await unblockApiKey(apiKey);
      await send(from.id, account ? `Ключ ${maskKey(apiKey)} разблокирован.` : 'Ключ не найден.');
    } else if (update.message?.text?.startsWith('/notices')) {
      await listNotices(from.id);
    } else if (update.message?.text?.startsWith('/notice_off')) {
      const orderId = orderIdFrom(update.message.text.trim().split(/\s+/)[1] || '');
      if (!orderId) await send(from.id, 'Формат: /notice_off A1B2C3D4');
      else {
        const removed = await removeNoticesByOrder(orderId);
        await send(from.id, removed ? `Заказ #${orderId}: снято напоминаний — ${removed}.` : `По заказу #${orderId} активных напоминаний нет.`);
      }
    } else if (/^\/notice(@\w+)?(\s|$)/.test(update.message?.text || '')) {
      const rest = update.message.text.replace(/^\/notice(@\w+)?\s*/, '');
      const lines = rest.split(/\r?\n/);
      const orderId = orderIdFrom(lines[0] || '');
      const keyText = lines.slice(1).join('\n');
      if (!orderId) {
        if (rest.trim()) await send(from.id, 'Не понял номер заказа. Нужен номер или ссылка FunPay.');
        else await startNotice(from.id);
      } else if (parseKeys(keyText).length) {
        await attachNotices(from.id, orderId, keyText);
      } else {
        await redisSet(`tg:state:${from.id}`, { action: 'notice_keys', orderId }, { ex: 900 });
        await send(from.id, `Заказ #${orderId}. Пришли ключи — по одному в строке.`);
      }
    } else if (update.message?.text?.startsWith('/rate')) {
      const [, value] = update.message.text.trim().split(/\s+/);
      if (value === undefined) await startRate(from.id);
      else {
        const rate = await setChargeRate(value);
        await send(from.id, `Готово. Общий множитель: ×${rate}`);
      }
    } else if (update.message?.text?.startsWith('/cache')) {
      const [, value] = update.message.text.trim().split(/\s+/);
      if (value === undefined) await startCache(from.id);
      else {
        const cache = await setCacheMultiplier(value);
        await send(from.id, `Готово. Кэш: ×${cache} от обычной цены.`);
      }
    } else if (/^\/(stats|statistics)(@\w+)?(\s|$)/i.test(update.message?.text || '')) {
      await sendStats(from.id);
    } else if (/^\/(status|health)(@\w+)?(\s|$)/i.test(update.message?.text || '')) {
      await sendStatus(from.id, { force: true });
    } else if (update.message?.text) await handleText(from.id, update.message.text);
  } catch (error) {
    await send(from.id, `Ошибка: ${error.message}`);
  }
  return res.status(200).json({ ok: true });
}
