// Upstream health probe.
//
// A one-token request to a cheap DeepSeek model answers one question: can the
// gateway actually reach Etage with the current key? The result is cached in
// Redis so the dashboard can show a warning banner without every visit hitting
// the upstream, and a short lock keeps parallel dashboard loads from firing
// several probes at once.
//
// The probe never uses a buyer key and never bills anything: it talks to the
// upstream directly with an owner key from the rotation.

import { redisConfigured, redisDelete, redisGet, redisSet } from './redis.js';
import { refreshUpstreamOverride, upstreamBaseUrlOverride, upstreamKeys } from './upstream-keys.js';

export const HEALTH_MODEL = 'deepseek-v4.1-flash';
export const HEALTH_KEY = 'upstream:health';
const LOCK_KEY = 'upstream:health:lock';
const HEALTHY_TTL = 3 * 60 * 1000;
const UNHEALTHY_TTL = 60 * 1000;
const LOCK_TTL = 45;
const RESULT_TTL = 60 * 60 * 24 * 30;

function baseUrl() {
  return (upstreamBaseUrlOverride() || process.env.UPSTREAM_BASE_URL || 'https://api.etage.one/v1').replace(/\/+$/, '');
}

function normalizeHealth(value) {
  if (!value || typeof value !== 'object') return null;
  return {
    ok: value.ok === true ? true : value.ok === false ? false : null,
    checkedAt: Number(value.checkedAt) || 0,
    latency: Number(value.latency) || 0,
    status: Number(value.status) || 0,
    error: String(value.error || ''),
    model: String(value.model || HEALTH_MODEL),
    baseUrl: String(value.baseUrl || ''),
  };
}

export async function readUpstreamHealth() {
  if (!redisConfigured()) return null;
  try {
    return normalizeHealth(await redisGet(HEALTH_KEY));
  } catch {
    return null;
  }
}

export function healthFreshness(health) {
  if (!health || !health.checkedAt) return Infinity;
  return Date.now() - health.checkedAt;
}

async function probeKey(key, targetModel, started) {
  const target = `${baseUrl()}/chat/completions`;
  let response;
  try {
    response = await fetch(target, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${key}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        model: targetModel,
        messages: [{ role: 'user', content: 'ping' }],
        max_tokens: 1,
        temperature: 0,
        stream: false,
      }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    return {
      ok: false,
      checkedAt: started,
      latency: Date.now() - started,
      status: 0,
      error: String(error?.message || 'network_error').slice(0, 240),
      model: targetModel,
      baseUrl: baseUrl(),
    };
  }
  const latency = Date.now() - started;
  let payload = null;
  try { payload = await response.json(); } catch { payload = null; }
  const embedded = payload && typeof payload === 'object' ? payload.error : null;
  const ok = response.ok && !embedded;
  const message = embedded
    ? String(embedded.message || embedded.type || 'upstream_error')
    : response.ok ? '' : String(payload?.message || payload?.error || `HTTP ${response.status}`);
  return {
    ok,
    checkedAt: started,
    latency,
    status: response.status,
    error: ok ? '' : message.slice(0, 240),
    model: targetModel,
    baseUrl: baseUrl(),
  };
}

// Key-specific failures are worth retrying on the next key; a broken model or a
// bad URL is not. This keeps the banner honest when one of several keys is dead.
function keySpecific(result) {
  if (result.status === 0) return true;
  if ([401, 402, 403, 429].includes(result.status)) return true;
  return /insufficient|balance|quota|invalid (?:api )?key|unauthori[sz]ed|forbidden|rate.?limit|top.?up/i.test(result.error || '');
}

async function probe(model = HEALTH_MODEL) {
  const started = Date.now();
  const targetModel = String(model || HEALTH_MODEL).trim() || HEALTH_MODEL;
  // Every effective key is tried: a health banner that reports the first, dead key
  // as an outage of the whole gateway is misleading when another key still works.
  const keys = upstreamKeys();
  if (!keys.length) {
    return { ok: false, checkedAt: started, latency: 0, status: 0, error: 'no_upstream_key', model: targetModel, baseUrl: baseUrl() };
  }
  let first = null;
  for (const key of keys) {
    const result = await probeKey(key, targetModel, started);
    if (result.ok) return result;
    if (!first) first = result;
    if (!keySpecific(result)) return result;
  }
  return first;
}

// Returns the cached result when it is fresh, otherwise probes once. `force`
// skips the cache but still honours the lock, so a tap-spam on "check now" does
// not turn into a burst of upstream requests.
export async function checkUpstream({ force = false, model = '' } = {}) {
  if (!redisConfigured()) return null;
  // The runtime override may hold a different key than the env; load it first so a
  // forced check reports the keys the gateway would actually use.
  await refreshUpstreamOverride({ force });
  // An explicit model is an admin diagnostic: probe it directly and never cache
  // the answer, because the dashboard banner describes one fixed health model.
  const target = String(model || '').trim();
  if (target && target !== HEALTH_MODEL) return probe(target);
  const cached = await readUpstreamHealth();
  const age = healthFreshness(cached);
  const ttl = cached?.ok === false ? UNHEALTHY_TTL : HEALTHY_TTL;
  if (!force && cached && age < ttl) return cached;

  let locked = false;
  try {
    locked = Boolean(await redisSet(LOCK_KEY, String(Date.now()), { nx: true, ex: LOCK_TTL }));
  } catch {
    locked = false;
  }
  if (!locked) return cached;
  try {
    const result = await probe();
    try {
      await redisSet(HEALTH_KEY, result, { ex: RESULT_TTL });
    } catch {
      // A cached result is nice to have, not required.
    }
    return result;
  } finally {
    try { await redisDelete(LOCK_KEY); } catch { /* expires on its own */ }
  }
}

// What the public status endpoint may reveal: no key names, no upstream body.
export function publicHealth(health) {
  if (!health) return { ok: null, checkedAt: 0, stale: true };
  const age = healthFreshness(health);
  return {
    ok: health.ok,
    checkedAt: health.checkedAt,
    stale: age > 10 * 60 * 1000,
  };
}
