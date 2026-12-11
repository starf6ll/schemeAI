import { randomBytes } from 'node:crypto';
import { getRedis, redisEval, redisGet, redisLrange, redisSet } from './redis.js';

const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const balanceKey = (apiKey) => `balance:${apiKey}`;
const recordKey = (apiKey) => `key:${apiKey}`;
const historyKey = (apiKey) => `history:${apiKey}`;
const chargeRateKey = 'config:charge-rate';
const historyLimit = 50;

export const DEFAULT_CHARGE_RATE = 50;
// Keys can start at 200 000 tokens now; the old floor was one million.
export const MIN_KEY_MILLIONS = 0.2;
export const MAX_KEY_MILLIONS = 1000;

// Accepts 0.5, "0,5" and 500000-token style values, clamps to the allowed range
// and keeps at most six decimals so the stored balance is an exact integer.
export function normalizeMillions(value) {
  const parsed = Number(String(value ?? '').replace(',', '.'));
  if (!Number.isFinite(parsed) || parsed <= 0) return MIN_KEY_MILLIONS;
  const clamped = Math.min(MAX_KEY_MILLIONS, Math.max(MIN_KEY_MILLIONS, parsed));
  return Math.round(clamped * 1_000_000) / 1_000_000;
}

export function millionsToTokens(millions) {
  return Math.round(normalizeMillions(millions) * 1_000_000);
}

export async function getChargeRate() {
  try {
    const value = Number(await redisGet(chargeRateKey));
    if (Number.isFinite(value) && value > 0) return value;
  } catch {
    // Redis being unavailable must not silently make requests free.
  }
  return DEFAULT_CHARGE_RATE;
}

export async function setChargeRate(rate) {
  const value = Number(rate);
  if (!Number.isFinite(value) || value <= 0 || value > 100_000) {
    throw new Error('Множитель должен быть числом больше 0.');
  }
  await redisSet(chargeRateKey, value);
  return value;
}

// Cached input is billed at a fraction of the model price. Etage charges about a
// tenth of the input price for a cache read and nothing for a cache write, so a
// fifth still covers the cost twice and lets long agent contexts burn slowly.
const cacheMultiplierKey = 'config:cache-multiplier';
export const DEFAULT_CACHE_MULTIPLIER = 0.2;

export async function getCacheMultiplier() {
  try {
    const stored = await redisGet(cacheMultiplierKey);
    const value = stored === null || stored === undefined || stored === '' ? NaN : Number(stored);
    if (Number.isFinite(value) && value >= 0 && value <= 1) return value;
  } catch {
    // A missing cache setting must not turn cached tokens into free ones.
  }
  const rawEnv = String(process.env.CACHE_MULTIPLIER ?? '').trim().replace(',', '.');
  const fromEnv = rawEnv === '' ? NaN : Number(rawEnv);
  if (Number.isFinite(fromEnv) && fromEnv >= 0 && fromEnv <= 1) return fromEnv;
  return DEFAULT_CACHE_MULTIPLIER;
}

export async function setCacheMultiplier(value) {
  const parsed = Number(String(value ?? '').replace(',', '.'));
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    throw new Error('Множитель кэша должен быть числом от 0 до 1.');
  }
  const rounded = Math.round(parsed * 1000) / 1000;
  await redisSet(cacheMultiplierKey, rounded);
  return rounded;
}

export async function setApiKeyStatus(apiKey, status) {
  if (!apiKey || typeof apiKey !== 'string') return null;
  const record = await redisGet(recordKey(apiKey));
  if (!record) return null;
  const now = new Date().toISOString();
  const updated = { ...record, status, statusChangedAt: now };
  if (status === 'active') delete updated.blockedAt;
  else updated.blockedAt = now;
  await redisSet(recordKey(apiKey), updated);
  return updated;
}

export function blockApiKey(apiKey) {
  return setApiKeyStatus(apiKey, 'blocked');
}

export function unblockApiKey(apiKey) {
  return setApiKeyStatus(apiKey, 'active');
}

function randomKey() {
  const bytes = randomBytes(32);
  let value = '';
  for (const byte of bytes) value += alphabet[byte % alphabet.length];
  return `sk-${value}`;
}

export function extractApiKey(req) {
  const authorization = req.headers.authorization || '';
  const bearer = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
  return bearer || req.headers['x-api-key'] || req.headers['api-key'] || null;
}

export async function getAccount(apiKey) {
  if (!apiKey || typeof apiKey !== 'string') return null;
  const record = await redisGet(recordKey(apiKey));
  if (!record) return null;
  const balance = Number(await redisGet(balanceKey(apiKey)) || 0);
  return { ...record, balance, apiKey };
}

export async function createApiKey({ millions, createdBy = 'telegram-admin' }) {
  const normalizedMillions = normalizeMillions(millions);
  let apiKey = randomKey();
  while (await redisGet(recordKey(apiKey))) apiKey = randomKey();
  const now = new Date().toISOString();
  await redisSet(recordKey(apiKey), {
    createdAt: now,
    createdBy,
    initialMillions: normalizedMillions,
    status: 'active',
  });
  await redisSet(balanceKey(apiKey), millionsToTokens(normalizedMillions));
  return apiKey;
}

export async function createApiKeys({ millions, count }) {
  const safeCount = Math.min(100, Math.max(1, Math.floor(Number(count) || 1)));
  const keys = [];
  for (let index = 0; index < safeCount; index += 1) {
    keys.push(await createApiKey({ millions }));
  }
  return keys;
}

// Bulk creation writes both keys in one pipeline per chunk. Skipping the
// per-key existence check is safe here: keys carry 32 random base62 chars.
export async function createApiKeysBulk({ millions, count, createdBy = 'admin-api' }) {
  const safeCount = Math.min(500, Math.max(1, Math.floor(Number(count) || 1)));
  const normalizedMillions = normalizeMillions(millions);
  const now = new Date().toISOString();
  const keys = new Set();
  while (keys.size < safeCount) keys.add(randomKey());
  const list = [...keys];
  const balance = millionsToTokens(normalizedMillions);
  const chunkSize = 200;
  for (let offset = 0; offset < list.length; offset += chunkSize) {
    const pipeline = getRedis().pipeline();
    for (const key of list.slice(offset, offset + chunkSize)) {
      pipeline.set(recordKey(key), {
        createdAt: now,
        createdBy,
        initialMillions: normalizedMillions,
        status: 'active',
      });
      pipeline.set(balanceKey(key), balance);
    }
    await pipeline.exec();
  }
  return list;
}

// Adds an arbitrary number of tokens. The INCRBY is atomic, so two concurrent
// credits (for example a Telegram top-up and a FunPay review bonus) cannot lose
// one of the increments.
export async function creditApiKeyTokens(apiKey, tokens) {
  if (!apiKey || typeof apiKey !== 'string') return null;
  const amount = Math.floor(Number(tokens));
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new Error('Количество токенов должно быть положительным целым числом.');
  }
  const account = await getAccount(apiKey);
  if (!account) return null;
  await redisEval("return redis.call('INCRBY', KEYS[1], ARGV[1])", [balanceKey(apiKey)], [String(amount)]);
  return getAccount(apiKey);
}

export async function topUpApiKey(apiKey, millions) {
  const amount = Math.max(1, Math.floor(Number(millions) || 1)) * 1_000_000;
  return creditApiKeyTokens(apiKey, amount);
}

export async function chargeUsage(apiKey, realTokens, multiplier = 1, modelId = 'unknown', rateOverride = null) {
  const real = Math.max(1, Math.ceil(Number(realTokens) || 1));
  const override = Number(rateOverride);
  const rate = Number.isFinite(override) && override > 0 ? override : await getChargeRate();
  const charged = Math.max(1, Math.ceil(real * rate * Math.max(0.1, Number(multiplier) || 1)));
  // A key whose balance is smaller than the request must not keep answering for
  // free: the whole remaining balance is drained, so the next request is refused.
  // The script stays atomic; a negative reply encodes what happened:
  //   -1        the balance was already empty, nothing to take;
  //   -1 - left the balance was partially drained, `left` tokens taken.
  const script = `
    local current = tonumber(redis.call('GET', KEYS[1]) or '0')
    local cost = tonumber(ARGV[1])
    if current <= 0 then return -1 end
    if current < cost then
      redis.call('SET', KEYS[1], '0')
      return -1 - current
    end
    return redis.call('DECRBY', KEYS[1], cost)
  `;
  const outcome = Number(await redisEval(script, [balanceKey(apiKey)], [String(charged)]));
  if (outcome < 0) {
    const drained = outcome === -1 ? 0 : -(outcome + 1);
    if (drained > 0) await recordUsage(apiKey, { model: modelId, tokens: drained });
    return { ok: false, chargedTokens: drained, remaining: 0, drained };
  }
  await recordUsage(apiKey, { model: modelId, tokens: charged });
  return { ok: true, chargedTokens: charged, remaining: outcome };
}

async function recordUsage(apiKey, { model, tokens }) {
  const entry = JSON.stringify({ at: Date.now(), model: String(model || 'unknown'), tokens: Number(tokens) || 0 });
  const script = `
    redis.call('LPUSH', KEYS[1], ARGV[1])
    redis.call('LTRIM', KEYS[1], 0, ${historyLimit - 1})
    redis.call('EXPIRE', KEYS[1], 7776000)
    return 1
  `;
  try { await redisEval(script, [historyKey(apiKey)], [entry]); } catch { /* history is optional */ }
}

export async function getUsageHistory(apiKey) {
  if (!apiKey) return [];
  try {
    const items = await redisLrange(historyKey(apiKey), 0, historyLimit - 1);
    return (Array.isArray(items) ? items : [])
      .map((item) => {
        try { return typeof item === 'string' ? JSON.parse(item) : item; } catch { return null; }
      })
      .filter((item) => item && Number.isFinite(item.at) && typeof item.model === 'string' && Number.isFinite(item.tokens))
      .map(({ at, model, tokens }) => ({ at, model, tokens: Math.max(0, Math.round(tokens)) }));
  } catch {
    return [];
  }
}

export function estimateTokens(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value || '');
  return Math.max(1, Math.ceil(text.length / 4));
}
