import assert from 'node:assert/strict';
import net from 'node:net';
import { test } from 'node:test';
import { closeRedis, getRedis, redisConfigured, redisGet, redisSet } from '../lib/redis.js';

function bulk(value) {
  if (value === null || value === undefined) return '$-1\r\n';
  return `$${Buffer.byteLength(value)}\r\n${value}\r\n`;
}
function integer(value) { return `:${Number(value)}\r\n`; }
function array(items) {
  if (items === null) return '*-1\r\n';
  return `*${items.length}\r\n${items.join('')}`;
}

function parseCommand(buffer, offset) {
  if (offset >= buffer.length) return null;
  if (buffer[offset] !== 42) return null;
  const lineEnd = buffer.indexOf('\r\n', offset);
  if (lineEnd === -1) return null;
  const count = Number(buffer.toString('utf8', offset + 1, lineEnd));
  const args = [];
  let cursor = lineEnd + 2;
  for (let index = 0; index < count; index += 1) {
    if (cursor >= buffer.length || buffer[cursor] !== 36) return null;
    const end = buffer.indexOf('\r\n', cursor);
    if (end === -1) return null;
    const length = Number(buffer.toString('utf8', cursor + 1, end));
    const start = end + 2;
    const finish = start + length;
    if (buffer.length < finish + 2) return null;
    args.push(buffer.toString('utf8', start, finish));
    cursor = finish + 2;
  }
  return { args, next: cursor };
}

async function fakeRedis(fn) {
  const commands = [];
  const strings = new Map();
  const sets = new Map();
  const hashes = new Map();
  const lists = new Map();
  const setOf = (key) => {
    if (!sets.has(key)) sets.set(key, new Set());
    return sets.get(key);
  };
  function execute(args) {
    const verb = args[0].toUpperCase();
    const rest = args.slice(1);
    if (verb === 'AUTH') return rest.at(-1) === 'secret' ? '+OK\r\n' : '-ERR invalid password\r\n';
    if (verb === 'SELECT') return '+OK\r\n';
    if (verb === 'PING') return '+PONG\r\n';
    if (verb === 'SET') {
      const [key, value, ...options] = rest;
      let nx = false;
      for (let index = 0; index < options.length; index += 1) {
        const option = options[index].toUpperCase();
        if (option === 'NX') nx = true;
        if (option === 'EX' || option === 'PX') index += 1;
      }
      if (nx && strings.has(key)) return bulk(null);
      strings.set(key, value);
      return '+OK\r\n';
    }
    if (verb === 'GET') {
      const value = strings.get(rest[0]);
      return value === undefined ? bulk(null) : bulk(value);
    }
    if (verb === 'DEL') {
      let removed = 0;
      for (const key of rest) {
        if (strings.delete(key)) removed += 1;
        if (sets.delete(key)) removed += 1;
        if (hashes.delete(key)) removed += 1;
        if (lists.delete(key)) removed += 1;
      }
      return integer(removed);
    }
    if (verb === 'SADD') {
      const set = setOf(rest[0]);
      let added = 0;
      for (const member of rest.slice(1)) if (!set.has(member)) { set.add(member); added += 1; }
      return integer(added);
    }
    if (verb === 'SREM') {
      const set = setOf(rest[0]);
      let removed = 0;
      for (const member of rest.slice(1)) if (set.delete(member)) removed += 1;
      return integer(removed);
    }
    if (verb === 'SMEMBERS') return array([...setOf(rest[0])].map(bulk));
    if (verb === 'SCARD') return integer(setOf(rest[0]).size);
    if (verb === 'HGETALL') {
      const hash = hashes.get(rest[0]) || new Map();
      return array([...hash.entries()].flatMap(([field, value]) => [bulk(field), bulk(value)]));
    }
    if (verb === 'LRANGE') {
      const list = lists.get(rest[0]) || [];
      return array(list.map(bulk));
    }
    if (verb === 'EVAL') return integer(7);
    return `-ERR unknown command '${verb}'\r\n`;
  }
  const server = net.createServer((socket) => {
    let buffer = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      let parsed;
      while ((parsed = parseCommand(buffer, 0))) {
        buffer = buffer.subarray(parsed.next);
        commands.push(parsed.args);
        socket.write(execute(parsed.args));
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const url = `redis://:secret@127.0.0.1:${port}/0`;
  const names = ['REDIS_URL', 'KV_REST_API_URL', 'KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN'];
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  for (const name of names) delete process.env[name];
  process.env.REDIS_URL = url;
  const client = getRedis();
  try {
    assert.equal(redisConfigured(), true);
    await fn({ commands, strings, sets, lists, client });
  } finally {
    closeRedis();
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await new Promise((resolve) => server.close(resolve));
  }
}

test('local Redis mode authenticates, serializes JSON values and supports NX locks', async () => {
  await fakeRedis(async ({ commands }) => {
    assert.equal(await redisSet('key:sk-fixture', { status: 'active', initialMillions: 5 }), 'OK');
    assert.deepEqual(await redisGet('key:sk-fixture'), { status: 'active', initialMillions: 5 });
    await redisSet('balance:sk-fixture', 5_000_000);
    assert.equal(await redisGet('balance:sk-fixture'), 5_000_000);
    assert.equal(await redisSet('upstream:health:lock', '1', { nx: true, ex: 45 }), 'OK');
    assert.equal(await redisSet('upstream:health:lock', '2', { nx: true, ex: 45 }), null);
    assert.equal(await redisGet('upstream:health:lock'), 1);
    assert.deepEqual(commands.slice(0, 3), [
      ['AUTH', 'secret'],
      ['SET', 'key:sk-fixture', '{"status":"active","initialMillions":5}'],
      ['GET', 'key:sk-fixture'],
    ]);
    assert.ok(commands.some((command) => command.join(' ') === 'SET upstream:health:lock 1 EX 45 NX'));
  });
});

test('local Redis pipeline returns Upstash-shaped results and forwards EVAL', async () => {
  await fakeRedis(async ({ client }) => {
    const pipeline = client.pipeline();
    pipeline.set('key:a', { status: 'active' });
    pipeline.set('balance:a', 1_000_000);
    pipeline.hgetall('stats:total');
    pipeline.lrange('history:a', 0, 9);
    pipeline.scard('stats:keyids');
    const result = await pipeline.exec();
    assert.deepEqual(result, ['OK', 'OK', {}, [], 0]);
    assert.deepEqual(await client.get('key:a'), { status: 'active' });
    assert.equal(await client.eval("return redis.call('INCRBY', KEYS[1], ARGV[1])", ['balance:a'], ['250']), 7);
  });
});

test('local Redis errors are rejected instead of returning undefined', async () => {
  await fakeRedis(async ({ client }) => {
    await assert.rejects(() => client.command(['NOPE']), /unknown command/);
    assert.equal(await client.ping(), 'PONG');
  });
});
