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

const MINUTE = 60_000;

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

export function upstreamKeys() {
  const owner = parseUpstreamKeys(process.env.ETAGE_API_KEY);
  const extra = parseUpstreamKeys(process.env.ETAGE_API_KEYS);
  return [...new Set([...owner, ...extra])];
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

// Test hook: forget every parked key and the rotation position.
export function resetUpstreamKeys() {
  cooldownUntil.clear();
  cursor = -1;
}
