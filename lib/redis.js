import { Redis } from '@upstash/redis';

let client;

// Vercel KV names come first; Upstash names stay as a fallback.
function connection() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url, token } : null;
}

export function redisConfigured() {
  return Boolean(connection());
}

export function getRedis() {
  const config = connection();
  if (!config) {
    throw new Error('Redis is not configured. Add KV_REST_API_URL and KV_REST_API_TOKEN.');
  }
  client ??= new Redis(config);
  return client;
}

export async function redisGet(key) {
  return getRedis().get(key);
}

export async function redisSet(key, value, options) {
  return getRedis().set(key, value, options);
}

export async function redisDelete(key) {
  return getRedis().del(key);
}

export async function redisEval(script, keys, args) {
  return getRedis().eval(script, keys, args);
}

export async function redisLrange(key, start, stop) {
  return getRedis().lrange(key, start, stop);
}

export async function redisSadd(key, ...members) {
  return getRedis().sadd(key, ...members);
}

export async function redisSrem(key, ...members) {
  return getRedis().srem(key, ...members);
}

export async function redisSmembers(key) {
  return getRedis().smembers(key);
}
