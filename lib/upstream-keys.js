// Upstream key rotation.
//
// One or many Etage keys can be supplied in ETAGE_API_KEY (or ETAGE_API_KEYS):
//
//   ETAGE_API_KEY=sk-owner,sk-friend-one,sk-friend-two
//
// Keys are split on commas, semicolons or any whitespace, deduplicated, and used
// round-robin. When a key answers with an auth/balance/rate error the gateway
// retries the very same request with the next key, so an exhausted owner key does
// not take the gateway down while a friend's key still has balance.
//
// A key that failed for a key-specific reason is parked in memory for a cooldown:
// balance problems for half an hour, auth problems for an hour, rate limits for a
// couple of minutes. The cooldown is per serverless instance, which is fine: the
// request-level rotation already walks every key, and a cold instance simply tries
// the parked key once more.
//
// A replacement key and/or base URL can also be installed at runtime through
// POST /admin/upstream. It is kept in Redis, so an expired owner key in the
// deployment environment can be replaced without a redeploy. Runtime keys come
// first, and when replaceEnv is set they are used instead of the env keys.

import { redisDelete, redisGet, redisSet } from './redis.js';

const MINUTE = 60_000;
const HOT_KEY = 'upstream:hot-keys';
const HOT_TTL = 30_000;

// { keys, baseUrl, replaceEnv, loaded, at }
let hot = { keys: [], baseUrl: '', replaceEnv: false, loaded: false, at: 0 };

const BALANCE_TEXT = /insufficient|not enough|no ?credit|out of credit|balance|quota|payment|billing|top.?up|exhausted|usage limit|limit (?:reached|exceeded)|недостаточно|баланс|оплат|лимит/i;
const RATE_TEXT = /rate.?limit|too many requests|slow down|превышен/i;
const AUTH_TEXT = /invalid (?:api )?key|unauthori[sz]ed|unauthenticated|authentication (?:failed|error)|api key (?:is )?(?:invalid|expired|revoked|blocked|disabled)|account (?:is )?(?:suspended|disabled|deactivated|blocked)|access denied|forbidden|permission denied|not allowed/i;

// Splits the raw env value into unique keys. Any of comma, semicolon, space, tab
// and newline works, so keys can be pasted one per line.
export function parseUpstreamKeys(raw) {
  const keys = String(raw || '')
    .split(/[\s,;]+/)
    .map((value) => value.trim())
    .filter(Boolean);
  return [...new Set(keys)];
}

export { HOT_KEY };

function parseStored(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(String(raw)); } catch { return null; }
}

// Loads the runtime override from Redis. Callers that must survive an expired env
// key await this once; the result is cached for HOT_TTL per instance.
export async function refreshUpstreamOverride({ force = false } = {}) {
  if (!force && hot.loaded && Date.now() - hot.at < HOT_TTL) return hot;
  try {
    const stored = parseStored(await redisGet(HOT_KEY));
    const keys = parseUpstreamKeys(stored?.keys ?? stored?.apiKey ?? '');
    const baseUrl = /^https?:\/\/\S+$/i.test(String(stored?.baseUrl || ''))
      ? String(stored.baseUrl).replace(/\/+$/, '')
      : '';
    hot = { keys, baseUrl, replaceEnv: Boolean(stored?.replaceEnv), loaded: true, at: Date.now() };
  } catch {
    // Redis is optional here: the env keys still serve traffic.
    hot = { ...hot, loaded: true, at: Date.now() };
  }
  return hot;
}

export function upstreamHotKeys() {
  return hot.keys;
}

export function upstreamBaseUrlOverride() {
  return hot.baseUrl;
}

// Installs (or replaces) the runtime key. replaceEnv hides the env keys entirely so
// a dead owner key is never tried again.
export async function saveUpstreamOverride({ keys = [], baseUrl = '', replaceEnv = true } = {}) {
  const payload = {
    keys: [...new Set(keys)],
    baseUrl: String(baseUrl || '').replace(/\/+$/, ''),
    replaceEnv: Boolean(replaceEnv),
    savedAt: Date.now(),
  };
  if (!payload.keys.length && !payload.baseUrl) return clearUpstreamOverride();
  await redisSet(HOT_KEY, payload);
  hot = { keys: payload.keys, baseUrl: payload.baseUrl, replaceEnv: payload.replaceEnv, loaded: true, at: Date.now() };
  return payload;
}

export async function clearUpstreamOverride() {
  await redisDelete(HOT_KEY);
  hot = { keys: [], baseUrl: '', replaceEnv: false, loaded: true, at: Date.now() };
  return { keys: [], baseUrl: '', replaceEnv: false };
}

// Flips the replaceEnv flag while keeping the stored keys, so control can be
// returned to the env key without destroying a key that exists nowhere else.
export async function setUpstreamMode(replaceEnv) {
  const stored = parseStored(await redisGet(HOT_KEY));
  const keys = parseUpstreamKeys(stored?.keys ?? stored?.apiKey ?? '');
  if (!keys.length) return null;
  return saveUpstreamOverride({
    keys,
    baseUrl: /^https?:\/\/\S+$/i.test(String(stored?.baseUrl || '')) ? String(stored.baseUrl) : '',
    replaceEnv: Boolean(replaceEnv),
  });
}

export function upstreamKeys() {
  const owner = parseUpstreamKeys(process.env.ETAGE_API_KEY);
  const extra = parseUpstreamKeys(process.env.ETAGE_API_KEYS);
  const env = [...new Set([...owner, ...extra])];
  if (hot.replaceEnv && hot.keys.length) return hot.keys;
  return [...new Set([...hot.keys, ...env])];
}

export function hasUpstreamKey() {
  return upstreamKeys().length > 0;
}

const cooldownUntil = new Map();
let cursor = -1;

// Keys that are not parked right now. When every key is parked the full list is
// returned anyway: a cooldown must never be able to lock the gateway out.
export function liveUpstreamKeys() {
  const keys = upstreamKeys();
  const now = Date.now();
  const live = keys.filter((key) => (cooldownUntil.get(key) || 0) <= now);
  return live.length ? live : keys;
}

// Returns every key in the order they should be tried for one request. The first
// key rotates between requests, the rest follow in list order.
export function upstreamKeyPlan() {
  const keys = liveUpstreamKeys();
  if (!keys.length) return [];
  cursor = (cursor + 1) % keys.length;
  return [...keys.slice(cursor), ...keys.slice(0, cursor)];
}

export function nextUpstreamKey() {
  return upstreamKeyPlan()[0] || null;
}

export function parkUpstreamKey(key, milliseconds) {
  if (!key || !Number.isFinite(milliseconds) || milliseconds <= 0) return;
  cooldownUntil.set(key, Date.now() + milliseconds);
}

export function unparkUpstreamKey(key) {
  if (key) cooldownUntil.delete(key);
}

// How long a failed response should park its key, or 0 when the failure is not
// about the key (a broken model, a bad client request, an unsupported route).
export function keyFailureCooldown(status, message = '') {
  const code = Number(status);
  const text = String(message || '');
  if (BALANCE_TEXT.test(text) || code === 402) return 30 * MINUTE;
  if (code === 401 || AUTH_TEXT.test(text)) return 60 * MINUTE;
  if (code === 429 || RATE_TEXT.test(text)) return 2 * MINUTE;
  if (code === 403) return 10 * MINUTE;
  if (code >= 500) return MINUTE;
  return 0;
}

// Test hook: forget every parked key, the rotation position and the runtime key.
export function resetUpstreamKeys() {
  cooldownUntil.clear();
  cursor = -1;
  hot = { keys: [], baseUrl: '', replaceEnv: false, loaded: false, at: 0 };
}
