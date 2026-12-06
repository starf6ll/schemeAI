import { blockApiKey, createApiKeys, creditApiKeyTokens, getAccount, getChargeRate, setChargeRate, topUpApiKey, unblockApiKey } from './auth.js';
import { redisDelete, redisGet, redisSet } from './redis.js';

const ADMIN_ID = '1420898868';

const maskKey = (key) => key.length <= 12 ? key : `${key.slice(0, 6)}…${key.slice(-4)}`;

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

async function menu() {
  const rate = await getChargeRate();
  return {
    inline_keyboard: [
      [{ text: 'Создать ключи', callback_data: 'create:start' }],
      [{ text: 'Проверить ключ', callback_data: 'balance:start' }, { text: 'Пополнить (млн)', callback_data: 'topup:start' }],
      [{ text: 'Начислить токены', callback_data: 'credit:start' }],
      [{ text: 'Заблокировать ключ', callback_data: 'block:start' }, { text: 'Разблокировать ключ', callback_data: 'unblock:start' }],
      [{ text: `Множитель ×${rate}`, callback_data: 'rate:set' }, { text: 'Установить webhook', callback_data: 'webhook:set' }],
    ],
  };
}

async function startCreate(chatId) {
  await redisSet(`tg:state:${chatId}`, { action: 'create_limit' }, { ex: 900 });
  return send(chatId, 'Выбери лимит одного ключа в миллионах наших токенов. Минимум: 1 000 000.', {
    reply_markup: { inline_keyboard: [[1, 5, 10, 25, 100].map((value) => ({ text: `${value}M`, callback_data: `create:limit:${value}` }))] },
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

async function createKeys(chatId, millions, count) {
  const keys = await createApiKeys({ millions, count });
  const header = `Создано ключей: ${keys.length}\nЛимит каждого: ${millions} 000 000 наших токенов\n\n`;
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
    const millions = Math.max(1, Math.floor(Number(values[0]) || 0));
    if (!millions) return send(chatId, 'Лимит должен быть целым числом от 1.');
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
  if (data === 'block:start') return startKeyAction(chatId, 'block_key');
  if (data === 'unblock:start') return startKeyAction(chatId, 'unblock_key');
  if (data === 'rate:set') return startRate(chatId);
  if (data === 'webhook:set') return setWebhook(chatId);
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
      await createKeys(from.id, Math.max(1, Number(millions) || 1), Math.min(100, Math.max(1, Number(count) || 1)));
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
    } else if (update.message?.text?.startsWith('/rate')) {
      const [, value] = update.message.text.trim().split(/\s+/);
      if (value === undefined) await startRate(from.id);
      else {
        const rate = await setChargeRate(value);
        await send(from.id, `Готово. Общий множитель: ×${rate}`);
      }
    } else if (update.message?.text) await handleText(from.id, update.message.text);
  } catch (error) {
    await send(from.id, `Ошибка: ${error.message}`);
  }
  return res.status(200).json({ ok: true });
}
