import { randomBytes } from 'node:crypto';
import { redisEval, redisGet, redisSet } from './redis.js';

const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const balanceKey = (apiKey) => `balance:${apiKey}`;
const recordKey = (apiKey) => `key:${apiKey}`;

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
  const normalizedMillions = Math.max(1, Math.floor(Number(millions) || 1));
  let apiKey = randomKey();
  while (await redisGet(recordKey(apiKey))) apiKey = randomKey();
  const now = new Date().toISOString();
  await redisSet(recordKey(apiKey), {
    createdAt: now,
    createdBy,
    initialMillions: normalizedMillions,
    status: 'active',
  });
  await redisSet(balanceKey(apiKey), normalizedMillions * 1_000_000);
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

export async function topUpApiKey(apiKey, millions) {
  const account = await getAccount(apiKey);
  if (!account) return null;
  const amount = Math.max(1, Math.floor(Number(millions) || 1)) * 1_000_000;
  const current = Number(await redisGet(balanceKey(apiKey)) || 0);
  await redisSet(balanceKey(apiKey), current + amount);
  return getAccount(apiKey);
}

export async function chargeUsage(apiKey, realTokens, multiplier = 1) {
  const real = Math.max(1, Math.ceil(Number(realTokens) || 1));
  const charged = Math.max(1, Math.ceil(real * 10 * Math.max(0.1, Number(multiplier) || 1)));
  const script = `
    local current = tonumber(redis.call('GET', KEYS[1]) or '0')
    local cost = tonumber(ARGV[1])
    if current < cost then return -1 end
    return redis.call('DECRBY', KEYS[1], cost)
  `;
  const remaining = Number(await redisEval(script, [balanceKey(apiKey)], [String(charged)]));
  if (remaining < 0) {
    return { ok: false, chargedTokens: 0, remaining: Math.max(0, Number(await redisGet(balanceKey(apiKey)) || 0)) };
  }
  return { ok: true, chargedTokens: charged, remaining };
}

export function estimateTokens(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value || '');
  return Math.max(1, Math.ceil(text.length / 4));
}
