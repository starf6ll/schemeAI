import net from 'node:net';
import tls from 'node:tls';
import { Redis } from '@upstash/redis';

let restClient;
let restConfigKey = '';
let localClient = null;
let localClientUrl = '';

function restConnection() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url, token } : null;
}

// On a VPS the database lives on the same machine. REDIS_URL switches every
// helper below to a small built-in RESP client, while Vercel-style installs keep
// using the Upstash REST credentials.
function localConnection() {
  const url = String(process.env.REDIS_URL || '').trim();
  return url || null;
}

export function redisConfigured() {
  return Boolean(localConnection() || restConnection());
}

// ---------------------------------------------------------------------------
// Minimal RESP2 client for a local Redis (REDIS_URL=redis://[:pass@]host:port/db)
// ---------------------------------------------------------------------------

function parseRedisUrl(raw) {
  const url = new URL(raw);
  if (url.protocol !== 'redis:' && url.protocol !== 'rediss:') {
    throw new Error('REDIS_URL must start with redis:// or rediss://.');
  }
  const db = Number((url.pathname || '/0').replace(/^\//, '') || 0);
  return {
    host: url.hostname || '127.0.0.1',
    port: Number(url.port || 6379),
    tls: url.protocol === 'rediss:',
    username: decodeURIComponent(url.username || ''),
    password: decodeURIComponent(url.password || ''),
    db: Number.isInteger(db) && db >= 0 ? db : 0,
  };
}

function encodeCommand(args) {
  let out = `*${args.length}\r\n`;
  for (const arg of args) {
    const text = String(arg);
    out += `$${Buffer.byteLength(text)}\r\n${text}\r\n`;
  }
  return out;
}

function parseReply(buffer, offset) {
  if (offset >= buffer.length) return { incomplete: true };
  const type = buffer[offset];
  const lineEnd = buffer.indexOf('\r\n', offset + 1);
  if (lineEnd === -1) return { incomplete: true };
  const line = buffer.toString('utf8', offset + 1, lineEnd);
  if (type === 43) return { value: line, next: lineEnd + 2 }; // +
  if (type === 45) return { error: line, next: lineEnd + 2 }; // -
  if (type === 58) return { value: Number(line), next: lineEnd + 2 }; // :
  if (type === 36) { // $ bulk string
    const length = Number(line);
    if (length < 0) return { value: null, next: lineEnd + 2 };
    const start = lineEnd + 2;
    const end = start + length;
    if (buffer.length < end + 2) return { incomplete: true };
    return { value: buffer.toString('utf8', start, end), next: end + 2 };
  }
  if (type === 42) { // * array
    const count = Number(line);
    if (count < 0) return { value: null, next: lineEnd + 2 };
    const items = [];
    let cursor = lineEnd + 2;
    for (let index = 0; index < count; index += 1) {
      const item = parseReply(buffer, cursor);
      if (item.incomplete) return { incomplete: true };
      if (item.error !== undefined) return item;
      items.push(item.value);
      cursor = item.next;
    }
    return { value: items, next: cursor };
  }
  throw new Error(`Unsupported Redis reply type: ${String.fromCharCode(type)}`);
}

// Upstash deserializes JSON-looking strings automatically. Mirror that so the
// rest of the codebase sees objects and numbers from both backends.
function autoParse(value) {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return value; }
}

function serializeValue(value) {
  if (typeof value === 'string') return value;
  if (value === undefined) return 'null';
  return JSON.stringify(value);
}

function serializeArg(value) {
  if (typeof value === 'string') return value;
  if (value === undefined || value === null) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function toHash(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  const hash = {};
  if (Array.isArray(raw)) {
    for (let index = 0; index + 1 < raw.length; index += 2) {
      hash[String(raw[index])] = raw[index + 1];
    }
  }
  return hash;
}

export class LocalRedisClient {
  constructor(url) {
    this.config = parseRedisUrl(url);
    this.socket = null;
    this.connected = false;
    this.buffer = Buffer.alloc(0);
    this.pending = [];
    this.ready = null;
    this.connecting = null;
  }

  connect() {
    if (this.ready) return this.ready;
    if (this.connecting) return this.connecting;
    const config = this.config;
    this.connecting = new Promise((resolve, reject) => {
      let socket;
      try {
        socket = config.tls
          ? tls.connect({
            host: config.host,
            port: config.port,
            servername: net.isIP(config.host) ? undefined : config.host,
          })
          : net.connect({ host: config.host, port: config.port });
      } catch (error) {
        this.connecting = null;
        reject(error);
        return;
      }
      this.socket = socket;
      this.buffer = Buffer.alloc(0);
      let settled = false;
      const failConnect = (error) => {
        if (settled) return;
        settled = true;
        reject(error);
      };
      socket.setNoDelay?.(true);
      socket.setKeepAlive?.(true, 30_000);
      socket.once(config.tls ? 'secureConnect' : 'connect', () => {
        this.connected = true;
        this.handshake().then(() => {
          if (this.socket !== socket) {
            failConnect(new Error('Redis connection was replaced.'));
            return;
          }
          this.ready = Promise.resolve();
          this.connecting = null;
          if (!settled) {
            settled = true;
            resolve();
          }
        }).catch((error) => {
          this.reset(error);
          failConnect(error);
        });
      });
      socket.on('data', (chunk) => {
        if (this.socket === socket) this.onData(chunk);
      });
      socket.on('error', (error) => {
        if (this.socket === socket) this.reset(error);
        failConnect(error);
      });
      socket.on('close', () => {
        const error = new Error('Redis connection closed.');
        if (this.socket === socket) this.reset(error);
        failConnect(error);
      });
    });
    return this.connecting;
  }

  async handshake() {
    const { password, username, db } = this.config;
    if (password) {
      const command = username ? ['AUTH', username, password] : ['AUTH', password];
      await this.requestMany([{ args: command }]);
    }
    if (db) await this.requestMany([{ args: ['SELECT', String(db)] }]);
  }

  reset(error) {
    const socket = this.socket;
    this.socket = null;
    this.connected = false;
    this.ready = null;
    this.connecting = null;
    this.buffer = Buffer.alloc(0);
    if (socket) {
      socket.removeAllListeners();
      socket.on('error', () => {});
      socket.destroy();
    }
    const pending = this.pending;
    this.pending = [];
    for (const item of pending) item.reject(error);
  }

  onData(chunk) {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    while (this.pending.length) {
      let parsed;
      try {
        parsed = parseReply(this.buffer, 0);
      } catch (error) {
        this.reset(error);
        return;
      }
      if (parsed.incomplete) return;
      this.buffer = this.buffer.subarray(parsed.next);
      const item = this.pending.shift();
      if (parsed.error !== undefined) {
        const error = new Error(parsed.error);
        error.name = 'RedisReplyError';
        item.reject(error);
      } else {
        try {
          item.resolve(item.transform ? item.transform(parsed.value) : parsed.value);
        } catch (error) {
          item.reject(error);
        }
      }
    }
  }

  // Low-level write used by pipelines and the migration script. Every entry is
  // `{ args: [...], transform?: (value) => value }`, results keep the same order.
  requestMany(entries) {
    return new Promise((resolve, reject) => {
      const socket = this.socket;
      if (!socket || !this.connected) {
        reject(new Error('Redis is not connected.'));
        return;
      }
      const promises = entries.map(({ transform }) => new Promise((res, rej) => {
        this.pending.push({ resolve: res, reject: rej, transform });
      }));
      socket.write(entries.map(({ args }) => encodeCommand(args)).join(''));
      Promise.all(promises).then(resolve, reject);
    });
  }

  async command(args, transform) {
    await this.connect();
    const [value] = await this.requestMany([{ args, transform }]);
    return value;
  }

  setCommand(key, value, options = {}) {
    const args = ['SET', key, serializeValue(value)];
    if (options?.ex !== undefined) args.push('EX', String(Math.max(1, Math.round(Number(options.ex)))));
    if (options?.px !== undefined) args.push('PX', String(Math.max(1, Math.round(Number(options.px)))));
    if (options?.nx) args.push('NX');
    if (options?.xx) args.push('XX');
    return args;
  }

  set(key, value, options) {
    return this.command(this.setCommand(key, value, options), (reply) => (reply === 'OK' ? 'OK' : null));
  }

  get(key) {
    return this.command(['GET', key], autoParse);
  }

  del(...keys) {
    return this.command(['DEL', ...keys], Number);
  }

  eval(script, keys = [], args = []) {
    const keyList = Array.isArray(keys) ? keys : [keys];
    const argList = Array.isArray(args) ? args : args === undefined ? [] : [args];
    const command = [
      'EVAL', String(script), String(keyList.length),
      ...keyList.map(String), ...argList.map(serializeArg),
    ];
    return this.command(command, autoParse);
  }

  lrange(key, start, stop) {
    return this.command(['LRANGE', key, String(start), String(stop)], (value) => (
      Array.isArray(value) ? value.map(autoParse) : []
    ));
  }

  sadd(key, ...members) {
    return this.command(['SADD', key, ...members.map(String)], Number);
  }

  srem(key, ...members) {
    return this.command(['SREM', key, ...members.map(String)], Number);
  }

  smembers(key) {
    return this.command(['SMEMBERS', key], (value) => (
      Array.isArray(value) ? value.map(String) : []
    ));
  }

  hgetall(key) {
    return this.command(['HGETALL', key], toHash);
  }

  scard(key) {
    return this.command(['SCARD', key], Number);
  }

  ping() {
    return this.command(['PING']);
  }

  pipeline() {
    return new LocalPipeline(this);
  }

  close() {
    this.reset(new Error('Redis client closed.'));
  }
}

class LocalPipeline {
  constructor(client) {
    this.client = client;
    this.entries = [];
  }

  add(args, transform) {
    this.entries.push({ args, transform });
    return this;
  }

  set(key, value, options) {
    return this.add(this.client.setCommand(key, value, options), (reply) => (reply === 'OK' ? 'OK' : null));
  }

  get(key) {
    return this.add(['GET', key], autoParse);
  }

  del(...keys) {
    return this.add(['DEL', ...keys], Number);
  }

  hgetall(key) {
    return this.add(['HGETALL', key], toHash);
  }

  lrange(key, start, stop) {
    return this.add(['LRANGE', key, String(start), String(stop)], (value) => (
      Array.isArray(value) ? value.map(autoParse) : []
    ));
  }

  scard(key) {
    return this.add(['SCARD', key], Number);
  }

  async exec() {
    if (!this.entries.length) return [];
    const entries = this.entries;
    this.entries = [];
    await this.client.connect();
    return this.client.requestMany(entries);
  }
}

export function createLocalRedisClient(url) {
  return new LocalRedisClient(url);
}

export function closeRedis() {
  localClient?.close();
  localClient = null;
  localClientUrl = '';
  restClient = undefined;
  restConfigKey = '';
}

export function getRedis() {
  const local = localConnection();
  if (local) {
    if (!localClient || localClientUrl !== local) {
      localClient?.close();
      localClient = new LocalRedisClient(local);
      localClientUrl = local;
    }
    return localClient;
  }
  const config = restConnection();
  if (!config) {
    throw new Error('Redis is not configured. Set REDIS_URL (local VPS Redis) or KV_REST_API_URL and KV_REST_API_TOKEN.');
  }
  const key = `${config.url}\n${config.token}`;
  if (!restClient || restConfigKey !== key) {
    restClient = new Redis(config);
    restConfigKey = key;
  }
  return restClient;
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
