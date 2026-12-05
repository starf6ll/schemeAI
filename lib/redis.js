import { Redis } from '@upstash/redis';

let client;

export function getRedis() {
  if (!process.env.UPSTASH_REDIS_REST_URL || !process.env.UPSTASH_REDIS_REST_TOKEN) {
    throw new Error('Upstash Redis is not configured. Add UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN.');
  }
  client ??= Redis.fromEnv();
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
