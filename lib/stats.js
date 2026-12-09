// Request logging and aggregate statistics.
//
// Every billed request is appended to a capped Redis list and folded into a
// handful of counters by one Lua script, so a single round trip keeps the list,
// the totals, the per-model/per-key/per-day distributions and the hour histogram
// consistent. Redis being unavailable never breaks a request: logging is best
// effort and every failure is swallowed.
//
// Order metadata (FunPay order ID and buyer nickname) is stored separately:
// `meta:key:<apiKey>` for administration and `meta:id:<hash>` so the recent
// request log can show it without keeping full keys in the log.

import { createHash } from 'node:crypto';
import { getRedis, redisConfigured, redisEval, redisGet, redisSet } from './redis.js';

export const RECENT_LIMIT = 1000;
export const DAY_TTL = 60 * 60 * 24 * 180;
const RECENT_TTL = 60 * 60 * 24 * 90;
export const MOSCOW_OFFSET = 3 * 60 * 60 * 1000;

const RECENT_KEY = 'stats:requests';
const TOTAL_KEY = 'stats:total';
const MODELS_KEY = 'stats:models';
const ENDPOINTS_KEY = 'stats:endpoints';
const KEYS_KEY = 'stats:keys';
const KEY_IDS_KEY = 'stats:keyids';
const ERRORS_KEY = 'stats:errors';
const hourKey = (day) => `stats:hours:${day}`;
const dayKey = (day) => `stats:day:${day}`;

const script = `
local now = ARGV[1]
local day = ARGV[2]
local hour = ARGV[3]
local entry = ARGV[4]
local charged = tonumber(ARGV[5]) or 0
local real = tonumber(ARGV[6]) or 0
local prompt = tonumber(ARGV[7]) or 0
local output = tonumber(ARGV[8]) or 0
local model = ARGV[9]
local endpoint = ARGV[10]
local keyMask = ARGV[11]
local errorCode = ARGV[12]
local keyId = ARGV[13]

redis.call('LPUSH', KEYS[1], entry)
redis.call('LTRIM', KEYS[1], 0, ${RECENT_LIMIT - 1})
redis.call('EXPIRE', KEYS[1], ${RECENT_TTL})

if redis.call('HGET', KEYS[2], 'firstAt') == false then
  redis.call('HSET', KEYS[2], 'firstAt', now)
end
redis.call('HINCRBY', KEYS[2], 'requests', 1)
redis.call('HINCRBY', KEYS[2], 'charged', charged)
redis.call('HINCRBY', KEYS[2], 'real', real)
redis.call('HINCRBY', KEYS[2], 'prompt', prompt)
redis.call('HINCRBY', KEYS[2], 'completion', output)
if errorCode ~= '' then
  redis.call('HINCRBY', KEYS[2], 'errors', 1)
end

redis.call('HINCRBY', KEYS[3], 'requests', 1)
redis.call('HINCRBY', KEYS[3], 'charged', charged)
redis.call('HINCRBY', KEYS[3], 'real', real)
redis.call('EXPIRE', KEYS[3], ${DAY_TTL})

redis.call('HINCRBY', KEYS[4], model .. '::req', 1)
redis.call('HINCRBY', KEYS[4], model .. '::charged', charged)
redis.call('HINCRBY', KEYS[4], model .. '::real', real)
redis.call('HINCRBY', KEYS[4], model .. '::prompt', prompt)
redis.call('HINCRBY', KEYS[4], model .. '::completion', output)

redis.call('HINCRBY', KEYS[5], endpoint, 1)
redis.call('HINCRBY', KEYS[6], keyMask, charged)
redis.call('HINCRBY', KEYS[7], hour, 1)
redis.call('EXPIRE', KEYS[7], 172800)
redis.call('SADD', KEYS[8], keyId)
if errorCode ~= '' then
  redis.call('HINCRBY', KEYS[9], errorCode, 1)
end
return 1
`;

const CONTROL = /[\u0000-\u001f\u007f]+/g;

export function clipText(value, limit = 180) {
  const text = String(value ?? '').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
  if (text.length <= limit) return text;
  return `${text.slice(0, Math.max(1, limit - 1)).trimEnd()}…`;
}

export function maskApiKey(apiKey) {
  const text = String(apiKey || '');
  if (text.length <= 12) return text;
  return `${text.slice(0, 6)}…${text.slice(-4)}`;
}

export function statsKeyId(apiKey) {
  return createHash('sha256').update(String(apiKey || '')).digest('hex').slice(0, 12);
}

export function moscowDate(date = new Date()) {
  return new Date(date.getTime() + MOSCOW_OFFSET);
}

export function dayId(date = new Date()) {
  return moscowDate(date).toISOString().slice(0, 10);
}

export function hourId(date = new Date()) {
  return moscowDate(date).toISOString().slice(11, 13);
}

function contentText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((block) => {
        if (typeof block === 'string') return block;
        if (!block || typeof block !== 'object') return '';
        if (typeof block.text === 'string') return block.text;
        if (typeof block.content === 'string') return block.content;
        if (typeof block.input_text === 'string') return block.input_text;
        return '';
      })
      .filter(Boolean)
      .join(' ');
  }
  if (content && typeof content === 'object' && typeof content.text === 'string') return content.text;
  return '';
}

// The last thing the buyer asked for, short enough for one Telegram line.
export function lastUserText(body, limit = 180) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message || message.role !== 'user') continue;
    const text = clipText(contentText(message.content), limit);
    if (text) return text;
  }
  if (typeof body?.input === 'string') return clipText(body.input, limit);
  if (Array.isArray(body?.input)) {
    for (let index = body.input.length - 1; index >= 0; index -= 1) {
      const item = body.input[index];
      const text = clipText(contentText(item?.content ?? item?.text ?? ''), limit);
      if (text) return text;
    }
  }
  if (typeof body?.prompt === 'string') return clipText(body.prompt, limit);
  return '';
}

function number(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function parseHash(raw) {
  if (!raw || typeof raw !== 'object') return {};
  return raw;
}

// One atomic write per request. All arguments are plain scalars so the script
// stays compatible with the Upstash REST eval endpoint.
export async function recordRequest({
  apiKey,
  model,
  endpoint,
  promptTokens = 0,
  outputTokens = 0,
  realTokens = 0,
  chargedTokens = 0,
  status = 'ok',
  userText = '',
  errorCode = '',
}) {
  if (!redisConfigured() || !apiKey) return null;
  const now = new Date();
  const day = dayId(now);
  const hour = hourId(now);
  const keyId = statsKeyId(apiKey);
  const entry = {
    at: now.getTime(),
    model: clipText(model || 'unknown', 64),
    endpoint: clipText(endpoint || '', 64),
    key: maskApiKey(apiKey),
    kid: keyId,
    prompt: Math.max(0, Math.round(number(promptTokens))),
    output: Math.max(0, Math.round(number(outputTokens))),
    real: Math.max(0, Math.round(number(realTokens))),
    charged: Math.max(0, Math.round(number(chargedTokens))),
    status: status === 'ok' ? 'ok' : clipText(status, 24),
    text: clipText(userText, 180),
  };
  try {
    await redisEval(script, [
      RECENT_KEY, TOTAL_KEY, dayKey(day), MODELS_KEY, ENDPOINTS_KEY,
      KEYS_KEY, hourKey(day), KEY_IDS_KEY, ERRORS_KEY,
    ], [
      String(now.getTime()), day, hour, JSON.stringify(entry),
      String(entry.charged), String(entry.real), String(entry.prompt), String(entry.output),
      entry.model, entry.endpoint || 'other', entry.key, clipText(errorCode, 24), keyId,
    ]);
    return entry;
  } catch {
    return null;
  }
}

// Order and buyer metadata for a key. `meta:id:<hash>` is what the request log
// joins on; `meta:key:<apiKey>` keeps the full key for manual lookups.
export async function saveKeyMeta(apiKey, { orderId = '', buyer = '', source = 'admin' } = {}) {
  if (!apiKey) return null;
  const meta = {
    orderId: clipText(orderId, 40),
    buyer: clipText(buyer, 64),
    source: clipText(source, 24) || 'admin',
    at: Date.now(),
  };
  if (!meta.orderId && !meta.buyer) return null;
  try {
    await redisSet(`meta:key:${apiKey}`, meta);
    await redisSet(`meta:id:${statsKeyId(apiKey)}`, meta);
  } catch {
    return null;
  }
  return meta;
}

export async function readKeyMeta(apiKey) {
  try {
    return await redisGet(`meta:key:${apiKey}`);
  } catch {
    return null;
  }
}

function lastDays(count) {
  const days = [];
  const now = Date.now();
  for (let index = count - 1; index >= 0; index -= 1) days.push(dayId(new Date(now - index * 86_400_000)));
  return days;
}

function parseModels(raw) {
  const fields = parseHash(raw);
  const models = new Map();
  for (const [field, value] of Object.entries(fields)) {
    const [id, metric] = field.split('::');
    if (!id || !metric) continue;
    const entry = models.get(id) || { id, requests: 0, charged: 0, real: 0, prompt: 0, completion: 0 };
    entry[metric === 'req' ? 'requests' : metric] = number(value);
    models.set(id, entry);
  }
  return [...models.values()].sort((a, b) => b.requests - a.requests || b.charged - a.charged);
}

function parsePairs(raw) {
  return Object.entries(parseHash(raw))
    .map(([name, value]) => ({ name, value: number(value) }))
    .sort((a, b) => b.value - a.value);
}

function parseRecent(raw, metas) {
  const items = Array.isArray(raw) ? raw : [];
  return items.slice(0, 10).map((item) => {
    let entry;
    try {
      entry = typeof item === 'string' ? JSON.parse(item) : item;
    } catch {
      entry = null;
    }
    if (!entry || typeof entry !== 'object') return null;
    const meta = metas?.[entry.kid];
    return {
      at: number(entry.at),
      model: String(entry.model || 'unknown'),
      endpoint: String(entry.endpoint || ''),
      key: String(entry.key || ''),
      prompt: number(entry.prompt),
      output: number(entry.output),
      real: number(entry.real),
      charged: number(entry.charged),
      status: String(entry.status || 'ok'),
      text: String(entry.text || ''),
      orderId: String(meta?.orderId || entry.orderId || ''),
      buyer: String(meta?.buyer || entry.buyer || ''),
    };
  }).filter(Boolean);
}

export async function getStats() {
  if (!redisConfigured()) return null;
  const redis = getRedis();
  const days = lastDays(14);
  const today = days[days.length - 1];
  const pipeline = redis.pipeline();
  pipeline.hgetall(TOTAL_KEY);
  pipeline.hgetall(MODELS_KEY);
  pipeline.hgetall(ENDPOINTS_KEY);
  pipeline.hgetall(KEYS_KEY);
  pipeline.hgetall(hourKey(today));
  pipeline.hgetall(ERRORS_KEY);
  pipeline.lrange(RECENT_KEY, 0, 49);
  pipeline.scard(KEY_IDS_KEY);
  for (const day of days) pipeline.hgetall(dayKey(day));
  const result = await pipeline.exec();
  const total = parseHash(result[0]);
  const models = parseModels(result[1]);
  const endpoints = parsePairs(result[2]);
  const keys = parsePairs(result[3]);
  const hours = parseHash(result[4]);
  const errors = parsePairs(result[5]);
  const recentRaw = result[6];
  const keyCount = number(result[7]);
  const dayRows = days.map((day, index) => {
    const row = parseHash(result[8 + index]);
    return {
      day,
      requests: number(row.requests),
      charged: number(row.charged),
      real: number(row.real),
    };
  });

  let metas = {};
  const recentEntries = (Array.isArray(recentRaw) ? recentRaw : []).slice(0, 10);
  const ids = recentEntries.map((item) => {
    try { return (typeof item === 'string' ? JSON.parse(item) : item)?.kid; } catch { return null; }
  }).filter(Boolean);
  if (ids.length) {
    const stored = await Promise.all(ids.map((id) => redisGet(`meta:id:${id}`).catch(() => null)));
    metas = Object.fromEntries(ids.map((id, index) => {
      let value = stored[index];
      if (typeof value === 'string') {
        try { value = JSON.parse(value); } catch { value = null; }
      }
      return [id, value || null];
    }));
  }

  const requests = number(total.requests);
  const charged = number(total.charged);
  const real = number(total.real);
  const todayRow = dayRows[dayRows.length - 1];
  const yesterdayRow = dayRows[dayRows.length - 2];
  return {
    generatedAt: Date.now(),
    total: {
      requests,
      charged,
      real,
      prompt: number(total.prompt),
      completion: number(total.completion),
      errors: number(total.errors),
      firstAt: number(total.firstAt),
      avgCharged: requests ? Math.round(charged / requests) : 0,
      avgReal: requests ? Math.round(real / requests) : 0,
    },
    today: todayRow,
    yesterday: yesterdayRow,
    days: dayRows,
    models,
    endpoints,
    keys: keys.slice(0, 12),
    keyCount,
    hours: Array.from({ length: 24 }, (_, hour) => ({
      hour,
      requests: number(hours[String(hour).padStart(2, '0')]),
    })),
    errors,
    recent: parseRecent(recentRaw, metas).map((entry) => ({
      ...entry,
      orderId: entry.orderId || '',
      buyer: entry.buyer || '',
    })),
  };
}
