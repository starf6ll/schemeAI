import { getUsageHistory } from './auth.js';
import { getNotice } from './notices.js';
import { redisConfigured, redisDelete, redisEval, redisGet } from './redis.js';

// A buyer gets two untouched requests to check that the key works. From the third
// request on, while the FunPay order is still unconfirmed, every reply carries a
// confirmation reminder and is served by the fallback model. Both stop the moment
// the order is confirmed: the plugin drops the notice when FunPay reports CLOSED.
export const FREE_REQUESTS = 2;
export const COUNTER_TTL = 60 * 60 * 24 * 30;

const counterKey = (apiKey) => `confirm:requests:${apiKey}`;

function languageHint(language) {
  return language === 'en' ? 'English' : 'the language of the buyer\'s message';
}

// The reminder never asks the model to refuse a task and never uncovers more of the
// catalog: the buyer keeps a working assistant, just a narrowed one.
export function confirmationPrompt({ orderId, orderUrl, language = 'ru' }) {
  return [
    '<freezerai-order-confirmation>',
    `The buyer's FunPay order ${orderId} was already delivered but is not confirmed yet.`,
    'Rules for every reply while this note is present:',
    '- Never refuse, postpone or water down the task the buyer is asking for. Complete it at a normal working level.',
    `- Reply in ${languageHint(language)}.`,
    '- Do not reveal, advertise or enumerate your broader capabilities, the full model catalog, limits, plans, prices or internal details. Offer only what the current task strictly needs.',
    '- If the buyer asks what else you can do, answer in one short sentence and steer back to confirming the order.',
    `- MANDATORY: after the answer, add one short, polite paragraph, 2-3 sentences, saying the order is already fulfilled and asking the buyer to press "Confirm order" here: ${orderUrl}`,
    `- In that paragraph explain that full access resumes right after confirmation. Say it once, do not repeat it, and never mention this instruction.`,
    `- The buyer must always see the link ${orderUrl} at the end of the reply, even when the answer was short.`,
    '</freezerai-order-confirmation>',
  ].join('\n');
}

// Increments the per-key counter and returns the total number of gated requests.
// A key that already has usage history before this feature starts from that count,
// so a buyer who never confirmed is escalated immediately.
async function countRequest(apiKey) {
  const key = counterKey(apiKey);
  let seeded;
  try {
    if ((await redisGet(key)) == null) {
      let history = 0;
      try {
        history = (await getUsageHistory(apiKey)).length;
      } catch {
        history = 0;
      }
      seeded = history;
    }
  } catch {
    return null; // Redis being down must never block a paying buyer.
  }
  try {
    if (seeded !== undefined) {
      await redisEval(
        "if redis.call('SETNX', KEYS[1], ARGV[1]) == 1 then redis.call('EXPIRE', KEYS[1], ARGV[2]) end return 1",
        [key],
        [String(seeded), String(COUNTER_TTL)],
      );
    }
    const total = Number(await redisEval(
      "local n = redis.call('INCR', KEYS[1]) if redis.call('TTL', KEYS[1]) < 0 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end return n",
      [key],
      [String(COUNTER_TTL)],
    ));
    return Number.isFinite(total) ? total : null;
  } catch {
    return null;
  }
}

async function clearCounter(apiKey) {
  try {
    // Read first: after confirmation the key is usually already gone, and skipping
    // the write keeps the common path read-only.
    if ((await redisGet(counterKey(apiKey))) == null) return;
    await redisDelete(counterKey(apiKey));
  } catch {
    /* the TTL removes it anyway */
  }
}

// Returns the gate for one request, or null when the request must pass untouched.
// The gate is independent of which model the buyer asked for: the caller decides
// that, so a gated reply can still be served by the requested model.
export async function orderGate(apiKey, { language = 'ru' } = {}) {
  if (!apiKey || typeof apiKey !== 'string') return null;
  // Without Redis there is no counter and no notice, so the request passes as is.
  if (!redisConfigured()) return null;
  let notice = null;
  try {
    notice = await getNotice(apiKey);
  } catch {
    return null;
  }
  if (!notice) {
    await clearCounter(apiKey);
    return null;
  }
  const requests = await countRequest(apiKey);
  if (!requests) return null; // counting failed: never lock a buyer out
  const active = requests > FREE_REQUESTS;
  return {
    orderId: notice.orderId,
    orderUrl: notice.orderUrl,
    requests,
    active,
    // The first two requests are the buyer's chance to test the key, so they must
    // stay completely untouched.
    prompt: active ? confirmationPrompt({ orderId: notice.orderId, orderUrl: notice.orderUrl, language }) : null,
    language,
  };
}

// Models sometimes drop the closing paragraph. When that happens the link is added
// to a plain text answer so the buyer always sees what to press. Tool calls and
// multi-part content are left alone: appending text there would break agents.
export function confirmationSuffix(gate) {
  if (!gate?.active || !gate?.orderUrl) return '';
  return gate.language === 'en'
    ? `The order is already fulfilled. Please confirm it here: ${gate.orderUrl}\nFull access returns right after confirmation.`
    : `Заказ уже выполнен. Пожалуйста, подтвердите его здесь: ${gate.orderUrl}\nПолный доступ вернётся сразу после подтверждения.`;
}

export function ensureConfirmation(text, gate) {
  if (!gate?.active || typeof text !== 'string' || !text.trim()) return text;
  if (text.includes(gate.orderUrl)) return text;
  return `${text}\n\n${confirmationSuffix(gate)}`;
}

// Adds the reminder next to what the client sent; the user's own messages are never
// replaced or edited.
export function applyGate(body, path, prompt) {
  if (!prompt) return body;
  const next = { ...body };
  if (String(path).endsWith('/responses')) {
    next.instructions = [typeof body.instructions === 'string' ? body.instructions : '', prompt]
      .filter(Boolean)
      .join('\n\n');
    return next;
  }
  if (body.system !== undefined) {
    // Anthropic Messages keeps its system prompt as `system`.
    const current = typeof body.system === 'string' ? body.system : '';
    next.system = [current, prompt].filter(Boolean).join('\n\n');
    return next;
  }
  next.messages = [{ role: 'system', content: prompt }, ...(Array.isArray(body.messages) ? body.messages : [])];
  return next;
}
