// Telegram Rich Message rendering for the admin bot.
//
// The bot first tries sendRichMessage with rich HTML (Bot API 10.1+): headings,
// tables, expandable details, LaTeX and coloured callback buttons. Older Bot API
// servers reject the method or the markup, so every caller also gets a compact
// plain-text version that is sent with sendMessage instead.

const HTML_ESCAPE = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => HTML_ESCAPE[character]);
}

const numberFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
const compactFormat = new Intl.NumberFormat('ru-RU', { notation: 'compact', maximumFractionDigits: 1 });

export function num(value) {
  return numberFormat.format(Math.round(Number(value) || 0));
}

export function compact(value) {
  return compactFormat.format(Number(value) || 0);
}

export function percent(part, total, digits = 0) {
  const value = Number(total) > 0 ? (Number(part) / Number(total)) * 100 : 0;
  return `${value.toFixed(digits).replace('.', ',')}%`;
}

export function bar(part, total, width = 12) {
  const ratio = Number(total) > 0 ? Math.min(1, Math.max(0, Number(part) / Number(total))) : 0;
  const filled = Math.round(ratio * width);
  return `${'█'.repeat(filled)}${'░'.repeat(Math.max(0, width - filled))}`;
}

const SPARK = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'];

export function sparkline(values) {
  const list = (Array.isArray(values) ? values : []).map((value) => Math.max(0, Number(value) || 0));
  if (!list.length) return '';
  const max = Math.max(...list);
  if (max <= 0) return SPARK[0].repeat(list.length);
  return list.map((value) => SPARK[Math.min(SPARK.length - 1, Math.round((value / max) * (SPARK.length - 1)))]).join('');
}

export function clock(value) {
  const date = new Date(Number(value) || 0);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('ru-RU', {
    timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit',
    hour: '2-digit', minute: '2-digit',
  }).format(date);
}

export function shortDay(day) {
  const [, month, date] = String(day || '').split('-');
  return month && date ? `${date}.${month}` : String(day || '');
}

function modelName(id) {
  const text = String(id || 'unknown');
  return text.length > 26 ? `${text.slice(0, 25)}…` : text;
}

function buttonRow(buttons) {
  return `<tg-button-row align="center">${buttons.map(({ label, data, style }) => (
    `<tg-button type="callback_data"${style ? ` style="${style}"` : ''} data="${escapeHtml(data)}">${escapeHtml(label)}</tg-button>`
  )).join('')}</tg-button-row>`;
}

function dayBlock(stats) {
  const days = (stats.days || []).filter((row) => row.requests > 0).slice(-10);
  if (!days.length) return '';
  const max = Math.max(...days.map((row) => row.requests));
  const rows = days.map((row) => {
    const width = max > 0 ? Math.max(1, Math.round((row.requests / max) * 12)) : 1;
    return `${shortDay(row.day)} ${'█'.repeat(width)}${'░'.repeat(12 - width)} ${String(row.requests).padStart(4, ' ')}`;
  }).join('\n');
  return `<pre>${escapeHtml(rows)}</pre>`;
}

function modelTable(stats) {
  const models = (stats.models || []).slice(0, 8);
  if (!models.length) return '<p>Пока ни одной модели.</p>';
  const total = stats.total.requests || 1;
  const rows = models.map((model) => (
    `<tr><td><code>${escapeHtml(modelName(model.id))}</code></td>`
    + `<td align="right">${num(model.requests)}</td>`
    + `<td align="right">${percent(model.requests, total)}</td>`
    + `<td align="right">${num(model.charged)}</td>`
    + `<td>${bar(model.requests, total, 8)}</td></tr>`
  )).join('');
  return `<table bordered striped compact>
<caption>Сообщения по моделям</caption>
<tr><th align="left">Модель</th><th align="right">Запросов</th><th align="right">Доля</th><th align="right">Наши токены</th><th align="left">Шкала</th></tr>
${rows}</table>`;
}

function keyTable(stats) {
  const keys = (stats.keys || []).slice(0, 6);
  if (!keys.length) return '';
  const max = Math.max(...keys.map((key) => key.value));
  const rows = keys.map((key) => (
    `<tr><td><tg-spoiler>${escapeHtml(key.name)}</tg-spoiler></td>`
    + `<td align="right">${num(key.value)}</td>`
    + `<td>${bar(key.value, max, 8)}</td></tr>`
  )).join('');
  return `<table bordered striped compact>
<caption>Топ ключей по расходу</caption>
<tr><th align="left">Ключ</th><th align="right">Наши токены</th><th align="left">Шкала</th></tr>
${rows}</table>`;
}

function recentTable(stats) {
  const recent = stats.recent || [];
  if (!recent.length) return '<p>Журнал пока пуст.</p>';
  const rows = recent.map((entry, index) => (
    `<tr><td>${index + 1}</td>`
    + `<td>${escapeHtml(clock(entry.at))}</td>`
    + `<td><code>${escapeHtml(modelName(entry.model))}</code></td>`
    + `<td><tg-spoiler>${escapeHtml(entry.key)}</tg-spoiler></td>`
    + `<td align="right">${num(entry.charged)}</td>`
    + `<td>${entry.orderId ? `<a href="https://funpay.com/orders/${encodeURIComponent(entry.orderId)}/">#${escapeHtml(entry.orderId)}</a>` : '—'}</td>`
    + `<td>${escapeHtml(entry.buyer || '—')}</td></tr>`
  )).join('');
  return `<table bordered striped compact>
<caption>Последние ${recent.length} запросов</caption>
<tr><th>#</th><th>Время</th><th>Модель</th><th>Ключ</th><th align="right">Наши токены</th><th>Заказ</th><th>Покупатель</th></tr>
${rows}</table>`;
}

function messagesBlock(stats) {
  const recent = (stats.recent || []).filter((entry) => entry.text);
  if (!recent.length) return '';
  const items = recent.map((entry, index) => (
    `<p><b>#${index + 1}</b> <code>${escapeHtml(modelName(entry.model))}</code> · ${escapeHtml(clock(entry.at))}<br>`
    + `«${escapeHtml(entry.text)}»</p>`
  )).join('');
  return `<details><summary>💬 Сообщения пользователей (${recent.length})</summary>${items}</details>`;
}

function hoursBlock(stats) {
  const hours = stats.hours || [];
  const active = hours.filter((row) => row.requests > 0);
  if (!active.length) return '';
  const spark = sparkline(hours.map((row) => row.requests));
  const peak = active.reduce((best, row) => row.requests > best.requests ? row : best, active[0]);
  return `<p>Пик за сутки: <b>${String(peak.hour).padStart(2, '0')}:00</b> · ${num(peak.requests)} запросов</p>
<pre>00 ${escapeHtml(spark)} 24</pre>`;
}

export function formatStatsHtml(stats) {
  const total = stats.total;
  const requests = total.requests;
  const today = stats.today || { requests: 0, charged: 0, real: 0 };
  const yesterday = stats.yesterday || { requests: 0, charged: 0, real: 0 };
  const growth = yesterday.requests > 0
    ? `${today.requests >= yesterday.requests ? '▲' : '▼'} ${percent(Math.abs(today.requests - yesterday.requests), yesterday.requests)}`
    : '—';
  return `<h1>📊 FreezerAI · статистика</h1>
<p>Срез: <b>${escapeHtml(clock(stats.generatedAt))}</b> · часовой пояс Москвы</p>
<h2>💰 Наши токены</h2>
<table bordered striped compact>
<caption>Списано за всё время</caption>
<tr><th align="left">Метрика</th><th align="right">Значение</th></tr>
<tr><td>Наши токены</td><td align="right"><b>${num(total.charged)}</b></td></tr>
<tr><td>Реальные токены</td><td align="right">${num(total.real)}</td></tr>
<tr><td>Запросов</td><td align="right">${num(requests)}</td></tr>
<tr><td>Средний чек</td><td align="right">${num(total.avgCharged)}</td></tr>
<tr><td>Вход / выход</td><td align="right">${num(total.prompt)} / ${num(total.completion)}</td></tr>
<tr><td>Ошибки</td><td align="right">${num(total.errors)} · ${percent(total.errors, requests)}</td></tr>
<tr><td>Активных ключей</td><td align="right">${num(stats.keyCount)}</td></tr>
</table>
<p>Сегодня: <b>${num(today.charged)}</b> токенов · ${num(today.requests)} запросов · ${growth} к вчера</p>
<p><code>${bar(today.charged, total.charged || today.charged, 18)}</code> ${percent(today.charged, total.charged)} от всего объёма</p>
<h2>📈 Расход по дням</h2>
${dayBlock(stats) || '<p>Нет данных.</p>'}
${hoursBlock(stats)}
<h2>🤖 Модели</h2>
${modelTable(stats)}
${keyTable(stats) ? `<h2>🔑 Ключи</h2>${keyTable(stats)}` : ''}
<h2>📨 Последние запросы</h2>
${recentTable(stats)}
${messagesBlock(stats)}
${(stats.errors || []).length ? `<details><summary>⚠️ Ошибки (${stats.errors.length})</summary>${stats.errors.map((row) => `<p><code>${escapeHtml(row.name)}</code> — ${num(row.value)}</p>`).join('')}</details>` : ''}
<blockquote expandable>В «Последних запросах» видно сообщение пользователя, модель, ключ, номер заказа и ник покупателя на FunPay. Ключи скрыты спойлером — нажми, чтобы показать.</blockquote>
${buttonRow([
    { label: '🔄 Обновить', data: 'stats:refresh', style: 'primary' },
    { label: '🩺 Проверить API', data: 'health:check', style: 'success' },
    { label: '🏠 Меню', data: 'menu:show', style: 'link' },
  ])}`;
}

export function formatStatsText(stats) {
  const total = stats.total;
  const today = stats.today || { requests: 0, charged: 0, real: 0 };
  const lines = [
    '📊 FreezerAI · статистика',
    `Срез: ${clock(stats.generatedAt)} (МСК)`,
    '',
    `💰 Наши токены: ${num(total.charged)}`,
    `Реальные: ${num(total.real)} · запросов: ${num(total.requests)} · средний чек: ${num(total.avgCharged)}`,
    `Вход/выход: ${num(total.prompt)} / ${num(total.completion)}`,
    `Ошибки: ${num(total.errors)} (${percent(total.errors, total.requests)}) · активных ключей: ${num(stats.keyCount)}`,
    `Сегодня: ${num(today.charged)} токенов · ${num(today.requests)} запросов`,
    `${bar(today.charged, total.charged || today.charged, 18)} ${percent(today.charged, total.charged)}`,
    '',
    '📈 Расход по дням',
  ];
  for (const row of (stats.days || []).filter((day) => day.requests > 0).slice(-10)) {
    lines.push(`${shortDay(row.day)}  ${num(row.charged)} токенов · ${num(row.requests)} запросов`);
  }
  lines.push('', '🤖 Модели');
  for (const model of (stats.models || []).slice(0, 8)) {
    lines.push(`${bar(model.requests, total.requests || 1, 8)} ${modelName(model.id)} — ${num(model.requests)} (${percent(model.requests, total.requests)}) · ${num(model.charged)} токенов`);
  }
  if ((stats.keys || []).length) {
    lines.push('', '🔑 Топ ключей');
    for (const key of stats.keys.slice(0, 6)) lines.push(`${key.name} — ${num(key.value)}`);
  }
  lines.push('', '📨 Последние запросы');
  for (const [index, entry] of (stats.recent || []).entries()) {
    lines.push(`${index + 1}. ${clock(entry.at)} · ${entry.model} · ${entry.key} · ${num(entry.charged)} ток. · заказ ${entry.orderId || '—'} · ${entry.buyer || '—'}`);
    if (entry.text) lines.push(`   «${entry.text}»`);
  }
  if (!(stats.recent || []).length) lines.push('Журнал пока пуст.');
  return lines.join('\n');
}

export function formatHealthHtml(health, { checked = true } = {}) {
  const ok = health?.ok === true;
  const unknown = health?.ok !== true && health?.ok !== false;
  const title = unknown ? '❔ Нет данных' : ok ? '✅ API работает' : '🔴 API недоступен';
  const rows = health ? `
<tr><td>Состояние</td><td align="right"><b>${ok ? '✅ норма' : '🔴 ошибка'}</b></td></tr>
<tr><td>Проверено</td><td align="right">${escapeHtml(clock(health.checkedAt))}</td></tr>
<tr><td>Задержка</td><td align="right">${num(health.latency)} мс</td></tr>
<tr><td>HTTP</td><td align="right">${health.status || '—'}</td></tr>
<tr><td>Модель пробы</td><td align="right"><code>${escapeHtml(health.model || '—')}</code></td></tr>
${health.error ? `<tr><td>Ошибка</td><td align="right">${escapeHtml(health.error)}</td></tr>` : ''}` : '';
  return `<h1>🩺 API-доступ</h1>
<h2>${title}</h2>
${checked && !unknown ? '<p>Проверка выполнена только что на одном токене.</p>' : ''}
${rows ? `<table bordered striped compact><caption>Диагностика</caption>${rows}</table>` : '<p>Проверка ещё не запускалась.</p>'}
<p>${bar(health?.latency || 0, Math.max(1000, health?.latency || 0), 14)} ${num(health?.latency || 0)} мс до Etage</p>
<blockquote expandable>Проба идёт напрямую в Etage на модели <code>${escapeHtml(health?.model || 'deepseek-v4.1-flash')}</code> с лимитом 1 токен. Покупательские ключи и баланс не затрагиваются.</blockquote>
${buttonRow([
    { label: '🩺 Проверить снова', data: 'health:check', style: 'primary' },
    { label: '📊 Статистика', data: 'stats:refresh', style: 'success' },
  ])}`;
}

export function formatHealthText(health) {
  const ok = health?.ok === true;
  const status = health?.ok === false ? '🔴 недоступен' : ok ? '✅ работает' : '❔ нет данных';
  return [
    '🩺 API-доступ',
    `Состояние: ${status}`,
    health ? `Проверено: ${clock(health.checkedAt)} (МСК)` : 'Проверка ещё не запускалась.',
    health ? `Задержка: ${num(health.latency)} мс · HTTP ${health.status || '—'}` : '',
    health?.error ? `Ошибка: ${health.error}` : '',
  ].filter(Boolean).join('\n');
}
