import { randomUUID } from 'node:crypto';
import { redisDelete, redisGet, redisSadd, redisSet, redisSmembers, redisSrem } from './redis.js';

const noticeKey = (apiKey) => `notice:${apiKey}`;
const orderKey = (orderId) => `notices:order:${orderId}`;
const indexKey = 'notices:index';

export function funpayOrderUrl(orderId) {
  return `https://funpay.com/orders/${encodeURIComponent(orderId)}/`;
}

export function normalizeOrderId(value) {
  const raw = String(value || '').trim().replace(/^#/, '');
  return /^[A-Za-z0-9]{1,40}$/.test(raw) ? raw : '';
}

function normalizeNotice(value) {
  if (!value) return null;
  if (typeof value === 'string') {
    try {
      return normalizeNotice(JSON.parse(value));
    } catch {
      return null;
    }
  }
  if (typeof value !== 'object' || typeof value.orderId !== 'string') return null;
  return {
    id: String(value.id || ''),
    kind: String(value.kind || 'order-confirmation'),
    orderId: value.orderId,
    orderUrl: String(value.orderUrl || funpayOrderUrl(value.orderId)),
    createdAt: String(value.createdAt || ''),
    createdBy: String(value.createdBy || 'admin'),
  };
}

export async function getNotice(apiKey) {
  if (!apiKey || typeof apiKey !== 'string') return null;
  return normalizeNotice(await redisGet(noticeKey(apiKey)));
}

export async function getNotices(apiKey) {
  const notice = await getNotice(apiKey);
  return notice ? [notice] : [];
}

export async function setNotice(apiKey, input) {
  const orderId = normalizeOrderId(input?.orderId);
  if (!apiKey || !orderId) throw new Error('A key and a FunPay order are required.');
  const previous = await getNotice(apiKey);
  const notice = {
    id: randomUUID(),
    kind: 'order-confirmation',
    orderId,
    orderUrl: funpayOrderUrl(orderId),
    createdAt: new Date().toISOString(),
    createdBy: input.createdBy === 'plugin' ? 'plugin' : 'admin',
  };
  await redisSet(noticeKey(apiKey), notice);
  if (previous?.orderId && previous.orderId !== orderId) {
    await redisSrem(orderKey(previous.orderId), apiKey);
  }
  await redisSadd(orderKey(orderId), apiKey);
  await redisSadd(indexKey, orderId);
  return notice;
}

export async function acknowledgeNotice(apiKey, id) {
  const notice = await getNotice(apiKey);
  if (!notice) return false;
  if (id && String(id) !== notice.id) return false;
  await redisDelete(noticeKey(apiKey));
  await redisSrem(orderKey(notice.orderId), apiKey);
  return true;
}

export async function removeNoticesByOrder(orderId) {
  const normalized = normalizeOrderId(orderId);
  if (!normalized) return 0;
  const keys = await redisSmembers(orderKey(normalized));
  let removed = 0;
  for (const apiKey of Array.isArray(keys) ? keys : []) {
    const notice = await getNotice(apiKey);
    if (!notice || notice.orderId !== normalized) continue;
    await redisDelete(noticeKey(apiKey));
    removed += 1;
  }
  await redisDelete(orderKey(normalized));
  await redisSrem(indexKey, normalized);
  return removed;
}

export async function listNoticeOrders() {
  const ids = await redisSmembers(indexKey);
  const orders = [];
  for (const orderId of Array.isArray(ids) ? ids : []) {
    const keys = await redisSmembers(orderKey(orderId));
    const live = [];
    for (const apiKey of Array.isArray(keys) ? keys : []) {
      const notice = await getNotice(apiKey);
      if (notice?.orderId === orderId) live.push(apiKey);
      else await redisSrem(orderKey(orderId), apiKey);
    }
    if (!live.length) {
      await redisSrem(indexKey, orderId);
      continue;
    }
    orders.push({ orderId, count: live.length });
  }
  return orders;
}
