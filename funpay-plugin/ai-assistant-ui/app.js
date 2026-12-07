/* FreezerAI AI Assistant · local control panel */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const THEME_KEY = 'freezerai-assistant-theme';
  const POLL_MS = 5000;

  const state = {
    config: null,
    lots: [],
    chats: [],
    replies: [],
    stats: {},
    lastTest: null,
    snapshotAt: 0,
    pluginAlive: false,
    paths: null,
    signature: '',
    testStartedAt: 0,
    testTimer: null,
    testing: false,
    dirty: false,
    toastTimer: null,
  };

  /* ---------------------------------------------------------------- utils */

  function node(tag, props = {}, ...children) {
    const element = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (value == null || value === false) continue;
      if (key === 'class') element.className = value;
      else if (key === 'text') element.textContent = value;
      else if (key === 'html') element.innerHTML = value;
      else if (key.startsWith('on') && typeof value === 'function') {
        element.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (value === true) element.setAttribute(key, '');
      else element.setAttribute(key, value);
    }
    for (const child of children.flat(3)) {
      if (child == null || child === false) continue;
      element.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return element;
  }

  function icon(name, className) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    if (className) svg.setAttribute('class', className);
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#${name}`);
    svg.append(use);
    return svg;
  }

  function number(value, fallback = 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }

  function money(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
    return new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(value);
  }

  function when(timestamp) {
    if (!timestamp) return '—';
    const date = new Date(timestamp * 1000);
    if (Number.isNaN(date.getTime())) return '—';
    const today = new Date();
    const sameDay = date.toDateString() === today.toDateString();
    return date.toLocaleString('ru-RU', sameDay
      ? { hour: '2-digit', minute: '2-digit' }
      : { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  }

  function ago(timestamp) {
    if (!timestamp) return 'ещё не отвечал';
    const seconds = Math.max(0, Math.floor(Date.now() / 1000 - timestamp));
    if (seconds < 60) return 'только что';
    if (seconds < 3600) return `${Math.floor(seconds / 60)} мин назад`;
    if (seconds < 86400) return `${Math.floor(seconds / 3600)} ч назад`;
    return `${Math.floor(seconds / 86400)} дн назад`;
  }

  async function api(path, options = {}) {
    const response = await fetch(path, {
      headers: { 'content-type': 'application/json' },
      cache: 'no-store',
      ...options,
    });
    let payload = null;
    try {
      payload = await response.json();
    } catch (error) {
      payload = { ok: false, error: `HTTP ${response.status}` };
    }
    if (!response.ok || payload.ok === false) {
      throw new Error((payload && payload.error) || `HTTP ${response.status}`);
    }
    return payload;
  }

  function toast(message, tone) {
    const element = $('toast');
    element.textContent = message;
    element.dataset.tone = tone || '';
    element.classList.add('show');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => element.classList.remove('show'), 3200);
  }

  /* --------------------------------------------------------------- theme */

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme === 'light' ? 'light' : 'dark';
    try { localStorage.setItem(THEME_KEY, theme); } catch (error) { /* ignore */ }
  }

  function initTheme() {
    let theme = 'dark';
    try { theme = localStorage.getItem(THEME_KEY) || 'dark'; } catch (error) { /* ignore */ }
    applyTheme(theme);
  }

  /* ---------------------------------------------------------------- tabs */

  function selectTab(name) {
    document.querySelectorAll('.tab').forEach((tab) => {
      const active = tab.dataset.tab === name;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    document.querySelectorAll('.panel').forEach((panel) => {
      panel.classList.toggle('is-active', panel.id === `tab-${name}`);
    });
    if (location.hash !== `#${name}`) history.replaceState(null, '', `#${name}`);
  }

  function initTabs() {
    document.querySelectorAll('.tab').forEach((tab) => {
      tab.addEventListener('click', () => selectTab(tab.dataset.tab));
    });
    const initial = (location.hash || '#lots').slice(1);
    if (['lots', 'profiles', 'chats', 'settings'].includes(initial)) selectTab(initial);
  }

  /* -------------------------------------------------------------- status */

  function renderStatus(data) {
    const config = data.config || {};
    const pluginChip = $('chip-plugin');
    pluginChip.dataset.state = data.pluginAlive ? 'ok' : 'warn';
    pluginChip.querySelector('span').textContent = data.pluginAlive ? 'Плагин на связи' : 'Плагин не запущен';

    const aiChip = $('chip-ai');
    aiChip.dataset.state = config.enabled ? 'ok' : 'off';
    aiChip.querySelector('span').textContent = config.enabled ? 'Ассистент включён' : 'Ассистент выключен';

    const modelChip = $('chip-model');
    modelChip.querySelector('span').textContent = config.model || '—';
    modelChip.title = `Текст: ${config.model || '—'} · Картинки: ${config.visionModel || '—'}`;

    $('offline-banner').hidden = Boolean(data.pluginAlive);
  }

  /* ---------------------------------------------------------------- lots */

  function lotEntry(lot) {
    const config = state.config || {};
    const stored = (config.lots || {})[String(lot.id)];
    return {
      enabled: stored ? Boolean(stored.enabled) : Boolean(config.unmappedLotsEnabled),
      profileId: (stored && stored.profileId) || config.defaultProfileId || '',
    };
  }

  function profileOptions(selected, withEmpty) {
    const profiles = (state.config && state.config.profiles) || [];
    const options = [];
    if (withEmpty) options.push(node('option', { value: '' }, 'Все профили'));
    for (const profile of profiles) {
      options.push(node('option', { value: profile.id, selected: profile.id === selected },
        `${profile.emoji || '🤖'} ${profile.name}`));
    }
    return options;
  }

  function lotCard(lot) {
    const entry = lotEntry(lot);
    const amount = lot.amount;
    const tone = amount === 0 ? 'out' : typeof amount === 'number' && amount <= 3 ? 'low' : 'ok';
    const stock = typeof amount === 'number'
      ? (amount > 0 ? `${amount} шт.` : 'нет в наличии')
      : 'наличие ?';

    const toggle = node('input', { type: 'checkbox', checked: entry.enabled, 'aria-label': 'Ассистент для лота' });
    toggle.addEventListener('change', () => saveLot(lot, { enabled: toggle.checked, profileId: entry.profileId }));

    const select = node('select', { 'aria-label': 'Профиль для лота' }, profileOptions(entry.profileId, false));
    select.addEventListener('change', () => saveLot(lot, { enabled: entry.enabled, profileId: select.value }));

    return node('article', { class: 'lot-card', 'data-enabled': entry.enabled ? 'true' : 'false' },
      node('div', { class: 'lot-head' },
        node('h3', { class: 'lot-title', title: lot.title || '' }, lot.title || 'Без названия'),
        node('label', { class: 'switch', title: entry.enabled ? 'Ассистент отвечает по этому лоту' : 'Ассистент выключен' },
          toggle, node('span', { class: 'track' }))),
      node('div', { class: 'lot-meta' },
        node('span', {}, `#${lot.id}`),
        lot.category ? node('span', { class: 'sep' }, lot.category) : null,
        node('span', { class: 'sep' }, entry.enabled ? 'ИИ включён' : 'ИИ выключен')),
      node('div', { class: 'lot-price-row' },
        node('div', { class: 'lot-price' }, money(lot.price), node('small', {}, ' ₽')),
        node('span', { class: 'stock', 'data-tone': tone }, stock)),
      node('div', { class: 'lot-foot' },
        select,
        node('a', {
          class: 'link-btn',
          href: lot.url || '#',
          target: '_blank',
          rel: 'noopener noreferrer',
          title: 'Открыть лот на FunPay',
          'aria-label': 'Открыть лот на FunPay',
        }, icon('i-external'))));
  }

  function renderLots() {
    const grid = $('lots-grid');
    const search = ($('lots-search').value || '').trim().toLowerCase();
    const filter = $('lots-profile-filter').value;
    const config = state.config || {};
    const lots = state.lots || [];

    const visible = lots.filter((lot) => {
      const haystack = `${lot.title || ''} ${lot.id || ''} ${lot.category || ''}`.toLowerCase();
      if (search && !haystack.includes(search)) return false;
      if (filter && lotEntry(lot).profileId !== filter) return false;
      return true;
    });

    grid.replaceChildren(...visible.map(lotCard));
    $('lots-empty').hidden = visible.length > 0;

    const enabledCount = lots.filter((lot) => lotEntry(lot).enabled).length;
    $('lots-counter').textContent = lots.length
      ? `${enabledCount} из ${lots.length} лотов с ИИ`
      : 'нет данных';
    $('lots-search').closest('.toolbar').hidden = lots.length === 0;

    const filterSelect = $('lots-profile-filter');
    const previous = filterSelect.value;
    filterSelect.replaceChildren(...profileOptions(previous, true));
    filterSelect.value = previous;
  }

  async function saveLot(lot, entry) {
    try {
      const payload = await api('/api/lots', {
        method: 'POST',
        body: JSON.stringify({ lots: [{ id: lot.id, enabled: entry.enabled, profileId: entry.profileId }] }),
      });
      state.config = payload.config;
      renderLots();
      toast(entry.enabled ? 'ИИ включён для лота' : 'ИИ выключен для лота');
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  /* ------------------------------------------------------------ profiles */

  function lotsForProfile(profileId) {
    return (state.lots || []).filter((lot) => lotEntry(lot).profileId === profileId).length;
  }

  function profileCard(profile) {
    const config = state.config || {};
    const isDefault = config.defaultProfileId === profile.id;
    const toggle = node('input', { type: 'checkbox', checked: profile.enabled !== false, 'aria-label': 'Профиль включён' });
    toggle.addEventListener('change', () => {
      const profiles = (state.config.profiles || []).map((item) => (
        item.id === profile.id ? { ...item, enabled: toggle.checked } : item
      ));
      saveProfiles(profiles, toggle.checked ? 'Профиль включён' : 'Профиль выключен');
      profile.enabled = toggle.checked;
      renderProfiles();
    });

    return node('article', { class: 'profile-card' },
      node('div', { class: 'profile-top' },
        node('span', { class: 'profile-emoji' }, profile.emoji || '🤖'),
        node('div', { class: 'grow' },
          node('h3', { class: 'profile-name' },
            profile.name,
            isDefault ? node('span', { class: 'badge' }, 'по умолчанию') : null,
            profile.enabled === false ? node('span', { class: 'badge dim' }, 'выключен') : null))),
      node('p', { class: 'profile-preview' }, profile.prompt || 'Без дополнительных инструкций — работает по общим правилам.'),
      node('div', { class: 'profile-foot' },
        node('span', { class: 'lot-meta' }, `${lotsForProfile(profile.id)} лот(ов)`),
        node('label', { class: 'switch', title: 'Профиль включён' }, toggle, node('span', { class: 'track' })),
        node('button', { class: 'btn btn-secondary', type: 'button', onclick: () => openProfile(profile) },
          icon('i-edit'), 'Изменить')));
  }

  function renderProfiles() {
    const config = state.config || {};
    const profiles = config.profiles || [];
    $('profiles-grid').replaceChildren(
      ...profiles.map(profileCard),
      node('button', { class: 'new-card', type: 'button', onclick: () => openProfile(null) },
        icon('i-plus'), node('span', {}, 'Новый ассистент')),
    );
    const select = $('default-profile');
    select.replaceChildren(...profileOptions(config.defaultProfileId, false));
    select.value = config.defaultProfileId || (profiles[0] && profiles[0].id) || '';
  }

  async function saveProfiles(profiles, message) {
    try {
      const payload = await api('/api/profiles', {
        method: 'POST',
        body: JSON.stringify({ profiles }),
      });
      state.config = payload.config;
      renderProfiles();
      renderLots();
      if (message) toast(message);
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  function openProfile(profile) {
    $('profile-title').textContent = profile ? 'Ассистент' : 'Новый ассистент';
    $('profile-id').value = profile ? profile.id : '';
    $('profile-emoji').value = profile ? profile.emoji || '🤖' : '🧊';
    $('profile-name').value = profile ? profile.name : '';
    $('profile-prompt').value = profile ? profile.prompt || '' : '';
    $('delete-profile').hidden = !profile;
    $('profile-dialog').showModal();
    setTimeout(() => $('profile-name').focus(), 30);
  }

  function submitProfile(event) {
    event.preventDefault();
    const submitter = event.submitter;
    if (submitter && submitter.value === 'cancel') {
      $('profile-dialog').close();
      return;
    }
    const name = $('profile-name').value.trim();
    if (!name) {
      $('profile-name').focus();
      return;
    }
    const currentId = $('profile-id').value;
    const profileId = currentId || `p${Date.now().toString(36).slice(-5)}`;
    const profile = {
      id: profileId,
      name,
      emoji: $('profile-emoji').value.trim() || '🤖',
      enabled: true,
      prompt: $('profile-prompt').value.trim(),
    };
    const profiles = (state.config.profiles || []).slice();
    const index = profiles.findIndex((item) => item.id === profileId);
    if (index >= 0) {
      profile.enabled = profiles[index].enabled !== false;
      profiles[index] = profile;
    } else {
      profiles.push(profile);
    }
    saveProfiles(profiles, 'Ассистент сохранён');
    $('profile-dialog').close();
  }

  function deleteProfile() {
    const profileId = $('profile-id').value;
    if (!profileId) return;
    const profiles = (state.config.profiles || []).filter((item) => item.id !== profileId);
    if (!profiles.length) {
      toast('Нужен хотя бы один ассистент', 'error');
      return;
    }
    if (!confirm('Удалить этого ассистента? Лоты, привязанные к нему, перейдут на профиль по умолчанию.')) return;
    saveProfiles(profiles, 'Ассистент удалён');
    $('profile-dialog').close();
  }

  /* --------------------------------------------------------------- chats */

  function renderChats(data) {
    const paused = (data.chats || []).filter((chat) => chat.paused);
    const config = data.config || {};

    $('paused-badge').hidden = paused.length === 0;
    $('paused-badge').textContent = String(paused.length);

    $('paused-list').replaceChildren(...paused.map((chat) => node('article', { class: 'chat-card' },
      node('h3', {}, chat.chatName || `Чат ${chat.chatId}`),
      node('p', {}, chat.lotTitle ? `Лот: ${chat.lotTitle}` : 'Лот не определён'),
      node('div', { class: 'row' },
        node('span', { class: 'reply-tag' }, chat.pausedBy === 'buyer' ? 'позвал оператора' : 'пауза вручную'),
        node('span', { class: 'reply-tag' }, `${chat.replies || 0} ответ(ов)`),
        node('a', { class: 'btn btn-ghost', href: `https://funpay.com/chat/?node=${encodeURIComponent(chat.chatId)}`, target: '_blank', rel: 'noopener noreferrer' }, 'Открыть'),
        node('button', {
          class: 'btn btn-primary',
          type: 'button',
          onclick: () => sendCommand('resume_chat', { chatId: chat.chatId }, 'Ассистент вернулся в чат'),
        }, icon('i-check'), 'Вернуть ИИ')))));
    $('paused-empty').hidden = paused.length > 0;

    const stats = data.stats || {};
    $('chat-stats').replaceChildren(
      node('div', { class: 'stat' }, node('b', {}, String(stats.replies || 0)), node('span', {}, 'ответов')),
      node('div', { class: 'stat' }, node('b', {}, String(stats.blocked || 0)), node('span', {}, 'блокировок')),
      node('div', { class: 'stat' }, node('b', {}, String(stats.operator || 0)), node('span', {}, 'операторов')),
      node('div', { class: 'stat' }, node('b', {}, String(stats.errors || 0)), node('span', {}, 'ошибок')),
    );

    const replies = (data.replies || []).slice(0, 40);
    $('replies-list').replaceChildren(...replies.map((reply) => node('article', { class: 'reply' },
      node('div', { class: 'reply-head' },
        node('strong', {}, reply.chatName || `Чат ${reply.chatId}`),
        node('span', {}, when(reply.at)),
        node('span', {}, '·'),
        node('span', {}, ago(reply.at)),
        node('span', { class: 'reply-tag' }, reply.model || '—'),
        reply.ms ? node('span', { class: 'reply-tag' }, `${reply.ms} мс`) : null),
      reply.lotTitle ? node('div', { class: 'reply-head' }, node('span', {}, 'Лот: '), node('span', {}, reply.lotTitle)) : null,
      node('p', { class: 'reply-q' }, reply.question || '—'),
      node('p', { class: 'reply-a' }, reply.answer || '—'))));
    $('replies-empty').hidden = replies.length > 0;

    const last = data.lastTest;
    if (last && (!state.testing || last.at >= state.testStartedAt - 2)) renderTest(last);
    $('path-note').textContent = data.paths
      ? `Cardinal: ${data.paths.cardinal}\nКонфиг: ${data.paths.config}\nСнимок: ${data.paths.snapshot}`
      : '';

    const globalToggle = $('global-enabled');
    if (document.activeElement !== globalToggle) globalToggle.checked = Boolean(config.enabled);
    $('chip-model').querySelector('span').textContent = config.model || '—';
  }

  async function sendCommand(action, extra, message) {
    try {
      await api('/api/command', { method: 'POST', body: JSON.stringify({ action, ...extra }) });
      if (message) toast(message);
      setTimeout(load, 900);
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  /* ------------------------------------------------------------ settings */

  function settingsValues() {
    return {
      apiBase: $('api-base').value.trim(),
      model: $('model').value.trim(),
      visionModel: $('vision-model').value.trim(),
      replyDelay: number($('reply-delay').value, 4),
      maxChars: number($('max-chars').value, 700),
      maxTokens: number($('max-tokens').value, 700),
      historyLimit: number($('history-limit').value, 12),
      greetingWindowHours: number($('greeting-window').value, 0),
      operatorPauseHours: number($('operator-pause').value, 24),
      maxRepliesPerHour: number($('max-replies').value, 15),
      refreshMinutes: number($('refresh-minutes').value, 10),
      replyToImages: $('reply-images').checked,
      unmappedLotsEnabled: $('unmapped-lots').checked,
      notifyTelegram: $('notify-telegram').checked,
      notifyOnOperator: $('notify-operator').checked,
      operatorCommand: $('operator-command').value.trim(),
      greetingRu: $('greeting-ru').value,
      greetingEn: $('greeting-en').value,
      knowledge: $('knowledge').value,
    };
  }

  function fillSettings(config) {
    $('api-base').value = config.apiBase || '';
    $('model').value = config.model || '';
    $('vision-model').value = config.visionModel || '';
    $('reply-delay').value = config.replyDelay;
    $('max-chars').value = config.maxChars;
    $('max-tokens').value = config.maxTokens;
    $('history-limit').value = config.historyLimit;
    $('greeting-window').value = config.greetingWindowHours;
    $('operator-pause').value = config.operatorPauseHours;
    $('max-replies').value = config.maxRepliesPerHour;
    $('refresh-minutes').value = config.refreshMinutes;
    $('reply-images').checked = Boolean(config.replyToImages);
    $('unmapped-lots').checked = Boolean(config.unmappedLotsEnabled);
    $('notify-telegram').checked = Boolean(config.notifyTelegram);
    $('notify-operator').checked = Boolean(config.notifyOnOperator);
    $('operator-command').value = config.operatorCommand || '';
    $('greeting-ru').value = config.greetingRu || '';
    $('greeting-en').value = config.greetingEn || '';
    $('knowledge').value = config.knowledge || '';

    $('api-key').value = '';
    $('api-key').placeholder = config.apiKeySet ? `Ключ задан: ${config.apiKeyHint}` : 'sk-...';
    $('key-hint').textContent = config.apiKeySet
      ? 'Ключ сохранён в конфиге Cardinal. Чтобы заменить — введи новый и сохрани.'
      : 'Ключ хранится только в конфиге Cardinal на этом компьютере.';
    $('key-state').textContent = config.apiKeySet ? 'ключ задан' : 'нет ключа';
    $('key-state').dataset.state = config.apiKeySet ? 'ok' : 'warn';
  }

  function markDirty() {
    state.dirty = true;
    $('savebar').hidden = false;
  }

  async function saveSettings() {
    const payload = settingsValues();
    const key = $('api-key').value.trim();
    if (key && !key.includes('•') && !key.includes('…')) payload.apiKey = key;
    try {
      const response = await api('/api/config', { method: 'POST', body: JSON.stringify(payload) });
      state.config = response.config;
      state.dirty = false;
      $('savebar').hidden = true;
      fillSettings(response.config);
      renderStatus({ ...state, config: response.config, pluginAlive: state.pluginAlive });
      renderLots();
      renderProfiles();
      toast('Настройки сохранены');
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  async function toggleGlobal(enabled) {
    try {
      const response = await api('/api/config', { method: 'POST', body: JSON.stringify({ enabled }) });
      state.config = response.config;
      renderStatus({ config: response.config, pluginAlive: state.pluginAlive });
      renderLots();
      toast(enabled ? 'Ассистент включён' : 'Ассистент выключен');
    } catch (error) {
      toast(error.message, 'error');
      $('global-enabled').checked = !enabled;
    }
  }

  /* ---------------------------------------------------------------- test */

  function renderTest(last) {
    const box = $('test-result');
    box.hidden = false;
    box.dataset.state = last.error ? 'error' : '';
    box.replaceChildren(
      node('div', { class: 'test-head' },
        node('span', {}, when(last.at)),
        node('span', {}, `модель: ${last.model || '—'}`),
        last.ms ? node('span', {}, `${last.ms} мс`) : null,
        last.lotId ? node('span', {}, `лот #${last.lotId}`) : null),
      node('div', {}, last.error ? `Ошибка: ${last.error}` : (last.answer || 'Пустой ответ')),
    );
  }

  async function runTest() {
    const text = $('test-text').value.trim();
    if (!text) {
      $('test-text').focus();
      toast('Напиши сообщение для проверки', 'error');
      return;
    }
    $('test-result').hidden = false;
    $('test-result').dataset.state = '';
    $('test-result').replaceChildren(node('div', { class: 'test-head' }, node('span', {}, 'Отправляю запрос…')));
    $('run-test').disabled = true;
    state.testStartedAt = Math.floor(Date.now() / 1000);
    state.testing = true;
    try {
      await api('/api/command', {
        method: 'POST',
        body: JSON.stringify({ action: 'test', text, lotId: $('test-lot').value }),
      });
      toast('Проверяю, ответ появится здесь');
      const started = Date.now();
      const baseline = state.lastTest ? state.lastTest.at : 0;
      clearInterval(state.testTimer);
      state.testTimer = setInterval(async () => {
        if (Date.now() - started > 70000) {
          clearInterval(state.testTimer);
          state.testing = false;
          $('run-test').disabled = false;
          toast('Модель долго не отвечает', 'error');
          return;
        }
        await load(true);
        if (state.lastTest && state.lastTest.at !== baseline && state.lastTest.at >= state.testStartedAt - 2) {
          clearInterval(state.testTimer);
          state.testing = false;
          renderTest(state.lastTest);
          $('run-test').disabled = false;
        }
      }, 1800);
    } catch (error) {
      state.testing = false;
      $('run-test').disabled = false;
      toast(error.message, 'error');
    }
  }

  /* ---------------------------------------------------------------- load */

  function signature(data) {
    return JSON.stringify({
      lots: (data.lots || []).map((lot) => [lot.id, lot.title, lot.price, lot.amount, lot.active]),
      lotsCfg: data.config && data.config.lots,
      profiles: data.config && data.config.profiles,
      defaults: data.config && [data.config.defaultProfileId, data.config.unmappedLotsEnabled],
    });
  }

  function settingsBusy() {
    const panel = $('tab-settings');
    const active = document.activeElement;
    return state.dirty || (active && panel.contains(active) && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName));
  }

  async function load(silent) {
    try {
      const data = await api('/api/state');
      state.config = data.config;
      state.lots = data.lots || [];
      state.chats = data.chats || [];
      state.replies = data.replies || [];
      state.stats = data.stats || {};
      state.lastTest = data.lastTest || null;
      state.pluginAlive = Boolean(data.pluginAlive);
      state.snapshotAt = data.snapshotAt || 0;

      renderStatus(data);
      const nextSignature = signature(data);
      if (nextSignature !== state.signature) {
        state.signature = nextSignature;
        renderLots();
        renderProfiles();
        const testLot = $('test-lot');
        const previous = testLot.value;
        testLot.replaceChildren(
          node('option', { value: '' }, 'Без конкретного лота'),
          ...state.lots.map((lot) => node('option', { value: lot.id, selected: String(lot.id) === previous },
            `#${lot.id} · ${(lot.title || '').slice(0, 70)}`)),
        );
        testLot.value = previous;
      }
      renderChats(data);
      if (!settingsBusy()) {
        fillSettings(data.config);
        state.dirty = false;
        $('savebar').hidden = true;
      }
    } catch (error) {
      if (!silent) toast('Панель не может связаться с сервером', 'error');
    }
  }

  /* ---------------------------------------------------------------- init */

  function init() {
    initTheme();
    initTabs();

    $('theme').addEventListener('click', () => {
      applyTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light');
    });
    $('refresh').addEventListener('click', () => { load(); toast('Обновлено'); });

    $('lots-search').addEventListener('input', renderLots);
    $('lots-profile-filter').addEventListener('change', renderLots);

    $('global-enabled').addEventListener('change', (event) => toggleGlobal(event.target.checked));

    $('default-profile').addEventListener('change', async (event) => {
      try {
        const response = await api('/api/config', {
          method: 'POST',
          body: JSON.stringify({ defaultProfileId: event.target.value }),
        });
        state.config = response.config;
        renderProfiles();
        renderLots();
        toast('Профиль по умолчанию обновлён');
      } catch (error) {
        toast(error.message, 'error');
      }
    });

    $('new-profile').addEventListener('click', () => openProfile(null));
    $('profile-form').addEventListener('submit', submitProfile);
    $('delete-profile').addEventListener('click', deleteProfile);
    $('profile-dialog').addEventListener('click', (event) => {
      if (event.target === $('profile-dialog')) $('profile-dialog').close();
    });

    $('tab-settings').addEventListener('input', markDirty);
    $('tab-settings').addEventListener('change', markDirty);
    $('save-settings').addEventListener('click', saveSettings);
    $('save-settings-2').addEventListener('click', saveSettings);
    $('discard-settings').addEventListener('click', () => {
      state.dirty = false;
      $('savebar').hidden = true;
      fillSettings(state.config || {});
    });

    $('toggle-key').addEventListener('click', () => {
      const field = $('api-key');
      const show = field.type === 'password';
      field.type = show ? 'text' : 'password';
      $('toggle-key').textContent = show ? 'Скрыть' : 'Показать';
    });

    $('run-test').addEventListener('click', runTest);

    document.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        if (!$('tab-settings').classList.contains('is-active')) selectTab('settings');
        saveSettings();
      }
    });

    load();
    setInterval(load, POLL_MS);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
