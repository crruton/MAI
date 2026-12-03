/**
 * Экраны настроек (R4.1): общие настройки, AGENTS.md, память, доступ и роли, новый проект в
 * отдельной папке (F16), навыки. Перенесено из renderer/app.js без изменения поведения.
 */
import { $, STATUS_DEFAULT, STATUS_ITEMS, api, el, field, fmtDate, openModal, showLoginOnly, state, toast, trustSettingsBlock } from '../app.js';
import { updateChrome } from './chat-view.js';
import { fmtBytes, openCleanup, openPrivacy, openUpdates, tabifySettings } from './commands.js';
import { voice } from './voice.js';

/* ---------- настройки ---------- */

/*
 * Окно настроек собирается из разделов (R4.1). Раздел — { body, collect }: body — элементы окна
 * (с метками вкладок, ADR 0105), collect() — его часть объекта для api.settings.save.
 */
const tabMark = (name) => el('div', { class: 'settings-tab-mark', 'data-tab': name });
const checkbox = (checked, cls) => {
  const box = el('input', cls ? { type: 'checkbox', class: cls } : { type: 'checkbox' });
  box.checked = checked;
  return box;
};
const options = (pairs) => pairs.map(([value, text]) => el('option', { value, text }));
const hintBox = (box, text) => el('label', { class: 'hint-text' }, [box, text]);
const hint = (text) => el('p', { class: 'hint-text', text });
const groupTitle = (text) => el('div', { class: 'docs-group-title', text });
const lines = (area) => area.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
const siteList = (input) => input.value.split(',').map((d) => d.trim()).filter(Boolean);

/** Основное: модель, git, тема, статусная строка. */
function generalSection(settings) {
  const temperature = el('input', { type: 'number', step: '0.1', min: '0', max: '2', value: settings.temperature });
  const maxIterations = el('input', { type: 'number', min: '1', max: '100', value: settings.maxIterations });
  // Git (ADR 0059): защищённые ветки и подпись коммитов.
  const protectedBranches = el('input', { class: 'protected-branches', placeholder: 'main, master (пусто — без защиты)', value: (settings.protectedBranches ?? ['main', 'master']).join(', ') });
  const gitAttribution = el('textarea', { class: 'git-attribution', rows: '2', placeholder: 'Подпись в коммитах агента, например: Co-Authored-By: MAI Code <ai@example.com>' });
  gitAttribution.value = settings.gitAttribution || '';
  // Запасная модель (ADR 0057): на неё агент переходит, если основная недоступна.
  const fallbackModel = el('input', { class: 'fallback-model', placeholder: 'провайдер/модель, например openai/gpt-5-mini', value: settings.fallbackModel || '' });
  // Модель для «Плана» (CC13.5): сильная думает, основная выполняет.
  const planModel = el('input', { class: 'plan-model', placeholder: 'провайдер/модель; пусто — та же, что у чата', value: settings.planModel || '' });
  const outside = checkbox(Boolean(settings.allowOutsideProject));
  // Тема (CC7.16, ADR 0074).
  const theme = el('select', { class: 'theme-select' }, options([['dark', 'Тёмная'], ['light', 'Светлая'], ['system', 'Как в системе']]));
  theme.value = ['dark', 'light', 'system'].includes(settings.theme) ? settings.theme : 'dark';
  // Статусная строка (CC7.12): что показывать.
  const statusOn = new Set(Array.isArray(settings.statusLine) ? settings.statusLine : STATUS_DEFAULT);
  const statusBoxes = STATUS_ITEMS.map(([key, label]) => {
    const box = el('input', { type: 'checkbox', class: 'statusline-item', 'data-item': key });
    box.checked = statusOn.has(key);
    return el('label', { class: 'hint-text' }, [box, ` ${label} `]);
  });
  return {
    body: [
      tabMark('Основное'),
      el('div', { class: 'row' }, [
        field('Температура', temperature),
        field('Максимум шагов агента', maxIterations),
        field('Запасная модель', fallbackModel),
        field('Модель для «Плана»', planModel),
        field('Тема', theme),
        field('Защищённые ветки (пуш запрещён)', protectedBranches),
        field('Подпись в коммитах (/commit)', gitAttribution),
      ]),
      el('label', { class: 'field' }, [el('span', { text: 'Доступ к файлам вне проекта' }), hintBox(outside, ' разрешить абсолютные пути вне папки проекта')]),
      el('div', { class: 'field' }, [el('span', { text: 'Статусная строка под полем ввода' }), el('div', { class: 'statusline-items' }, statusBoxes)]),
    ],
    collect: () => ({
      temperature: Number(temperature.value),
      maxIterations: Number(maxIterations.value),
      fallbackModel: fallbackModel.value.trim(),
      planModel: planModel.value.trim(),
      protectedBranches: protectedBranches.value.split(',').map((b) => b.trim()).filter(Boolean),
      gitAttribution: gitAttribution.value.trim(),
      allowOutsideProject: outside.checked,
      theme: theme.value,
      statusLine: STATUS_ITEMS.map(([key]) => key).filter((key) => statusBoxes.some((l) => l.querySelector(`[data-item=${key}]`)?.checked)),
    }),
  };
}

// Уведомления (CW5.4).
const NOTIFY_KINDS = [['done', 'агент закончил'], ['approval', 'нужно подтверждение'], ['question', 'агент спрашивает'], ['error', 'ошибка'], ['background', 'фоновый субагент'], ['scheduled', 'плановая задача']];
// Каналы мессенджеров (CW5.4): Telegram, MAX, WhatsApp, Rocket.Chat, webhook.
const CHANNEL_FIELDS = {
  telegram: [['token', 'Токен бота (@BotFather)', true], ['chatId', 'chat_id (личка, группа или канал)']],
  max: [['token', 'Токен бота (business.max.ru)', true], ['chatId', 'chat_id или user_id'], ['target', 'Кому', false, [['chat', 'чат (chat_id)'], ['user', 'пользователь (user_id)']]], ['apiBase', 'Адрес API (пусто — platform-api2.max.ru)']],
  whatsapp: [['token', 'Токен WhatsApp Cloud API', true], ['phoneNumberId', 'Phone number ID отправителя'], ['to', 'Номер получателя, например 79001234567'], ['template', 'Шаблон (вне 24-часового окна; пусто — текст)'], ['lang', 'Язык шаблона, например ru']],
  rocketchat: [['url', 'Адрес входящего webhook Rocket.Chat', true]],
  webhook: [['url', 'Адрес webhook: Slack, Mattermost, Discord, Teams', true]],
};
const TYPE_LABELS = [['telegram', 'Telegram'], ['max', 'MAX'], ['whatsapp', 'WhatsApp'], ['rocketchat', 'Rocket.Chat'], ['webhook', 'Webhook (Slack, Mattermost, Discord, Teams)']];
const kindBoxes = (cls, current, fallback) =>
  NOTIFY_KINDS.map(([key, label]) => {
    const box = el('input', { type: 'checkbox', class: cls, 'data-kind': key });
    box.checked = (Array.isArray(current) ? current : fallback).includes(key);
    return el('label', { class: 'hint-text' }, [box, ` ${label} `]);
  });
const checkedKinds = (boxes) => boxes.map((l) => l.querySelector('input')).filter((b) => b.checked).map((b) => b.dataset.kind);

/** Поле канала: список вариантов или ввод (секрет — скрытый). */
function channelInput([key, label, secret, choices], raw) {
  const input = choices ? el('select', { 'data-field': key }, options(choices)) : el('input', { 'data-field': key, ...(secret ? { type: 'password', autocomplete: 'off' } : {}), placeholder: label });
  input.value = raw[key] ?? (choices ? choices[0][0] : '');
  return input;
}

/** Строка канала мессенджера. @returns {{ row, entry }} entry.value() — настройки канала */
function channelRow(raw, onRemove) {
  const id = raw.id || `ch-${Math.random().toString(36).slice(2, 8)}`;
  const row = el('div', { class: 'notify-channel', 'data-id': id });
  const type = el('select', { class: 'channel-type' }, options(TYPE_LABELS));
  type.value = raw.type || 'telegram';
  const enabled = checkbox(raw.enabled !== false, 'channel-enabled');
  const kinds = kindBoxes('channel-kind', raw.kinds, ['done', 'error', 'scheduled']);
  const fieldsBox = el('div', { class: 'row channel-fields' });
  let inputs = {};
  const renderFields = () => {
    inputs = {};
    fieldsBox.replaceChildren(
      ...CHANNEL_FIELDS[type.value].map((spec) => {
        inputs[spec[0]] = channelInput(spec, raw);
        return field(spec[1], inputs[spec[0]]);
      }),
    );
  };
  type.addEventListener('change', renderFields);
  renderFields();
  const test = el('button', {
    class: 'btn ghost small channel-test',
    type: 'button',
    text: 'Проверить',
    title: 'Сначала сохраните настройки',
    onclick: async () => {
      const r = await api.notify?.test(id);
      const ok = Boolean(r?.channels?.[id]);
      toast(ok ? 'Доставлено' : `Не доставлено${r?.errors?.[0] ? `: ${r.errors[0]}` : ' — сохраните настройки и проверьте поля'}`, ok ? 'ok' : 'err');
    },
  });
  const entry = {
    id,
    value: () => {
      const out = { id, type: type.value, enabled: enabled.checked, kinds: checkedKinds(kinds) };
      for (const [k, input] of Object.entries(inputs)) out[k] = input.value.trim();
      return out;
    },
  };
  const remove = el('button', { class: 'btn ghost small channel-remove', type: 'button', text: 'Удалить', onclick: () => { row.remove(); onRemove(entry); } });
  row.append(el('div', { class: 'row' }, [hintBox(enabled, ' '), type, test, remove]), fieldsBox, el('div', { class: 'statusline-items' }, kinds));
  return { row, entry };
}

/** Уведомления: рабочий стол и каналы мессенджеров. */
function notifySection(settings) {
  const nset = settings.notifications || {};
  const notifyOn = checkbox(nset.enabled !== false, 'notify-enabled');
  const desktopKinds = kindBoxes('notify-desktop', nset.desktop, NOTIFY_KINDS.map(([k]) => k));
  const channelsBox = el('div', { class: 'notify-channels' });
  const channelRows = [];
  const addChannel = (raw = { type: 'telegram' }) => {
    const { row, entry } = channelRow(raw, (gone) => channelRows.splice(channelRows.indexOf(gone), 1));
    channelRows.push(entry);
    channelsBox.append(row);
  };
  for (const c of nset.channels || []) addChannel(c);
  // Старая настройка с одним webhook — каналом, чтобы её было видно и можно удалить.
  if (nset.webhookSet && !(nset.channels || []).some((c) => c.id === 'legacy')) addChannel({ id: 'legacy', type: 'webhook', url: '***', kinds: nset.webhook });
  const testDesktop = async () => {
    const r = await api.notify?.test();
    toast(r?.desktop ? 'Показано на рабочем столе' : 'Не показано — уведомления выключены в системе?', r?.desktop ? 'ok' : 'err');
  };
  return {
    body: [
      tabMark('Уведомления'),
      el('div', { class: 'field' }, [el('span', { text: 'Уведомления' }), hintBox(notifyOn, ' на рабочем столе, когда окно MAI не в фокусе:'), el('div', { class: 'statusline-items' }, desktopKinds)]),
      hint('Мессенджеры: в канал уходит только заголовок и суть, без файлов. Токены хранятся зашифрованными; каналы задаёт администратор.'),
      channelsBox,
      el('div', { class: 'row' }, [
        el('button', { class: 'btn ghost small channel-add', type: 'button', text: '＋ Канал', onclick: () => addChannel() }),
        el('button', { class: 'btn ghost small notify-test', type: 'button', text: 'Проверить на рабочем столе', onclick: testDesktop }),
      ]),
    ],
    collect: () => ({ notifications: { enabled: notifyOn.checked, desktop: checkedKinds(desktopKinds), channels: channelRows.map((r) => r.value()), webhookUrl: '', webhook: [] } }),
  };
}

/** Основное: инструкции других агентов, «Запомнить?», чаты. */
function chatsSection(settings) {
  // Инструкции других агентов (CC4.6), «Запомнить?» после прогона (F4), чаты (CC6.8, CC6.9).
  const compat = checkbox(settings.compatInstructions !== false, 'compat-instructions');
  const suggestMem = checkbox(settings.suggestMemory !== false, 'suggest-memory');
  const autoTitle = checkbox(settings.autoTitle !== false, 'auto-title');
  const retention = el('input', { type: 'number', min: '0', max: '3650', class: 'session-retention', value: String(settings.sessionRetentionDays || 0) });
  return {
    body: [
      tabMark('Основное'),
      el('label', { class: 'field' }, [
        el('span', { text: 'Инструкции других агентов' }),
        hintBox(compat, ' читать также CLAUDE.md, GEMINI.md, правила Cursor и Copilot (повторы AGENTS.md пропускаются)'),
        hintBox(suggestMem, ' после работы с правками предлагать «Запомнить?» урок в память (один короткий запрос к модели)'),
      ]),
      el('label', { class: 'field' }, [el('span', { text: 'Чаты' }), hintBox(autoTitle, ' название чата придумывает модель после первого ответа (переименованные вручную не трогает)')]),
      el('div', { class: 'row' }, [field('Хранить чаты, дней (0 — всегда; старые удаляются при запуске)', retention)]),
    ],
    collect: () => ({
      autoTitle: autoTitle.checked,
      compatInstructions: compat.checked,
      suggestMemory: suggestMem.checked,
      sessionRetentionDays: Math.max(0, Math.min(3650, Math.round(Number(retention.value) || 0))),
    }),
  };
}

/** Браузер агента (CW4.1, CW4.2, ADR 0069): включение и сайты без вопросов / под запретом. */
function browserSection(settings) {
  const browserEnabled = checkbox(settings.browserEnabled !== false, 'browser-enabled');
  const browserAllow = el('input', { class: 'browser-allow', placeholder: 'например: wikipedia.org, docs.google.com', value: (settings.browserSites?.allow || []).join(', ') });
  const browserBlock = el('input', { class: 'browser-block', placeholder: 'например: mybank.ru', value: (settings.browserSites?.block || []).join(', ') });
  return {
    body: [
      tabMark('Агент и браузер'),
      el('label', { class: 'field' }, [el('span', { text: 'Браузер агента' }), hintBox(browserEnabled, ' агент может открывать сайты в своём окне, нажимать и заполнять формы (пароли и оплату — только вы)')]),
      el('div', { class: 'row' }, [field('Сайты без вопросов (и поддомены)', browserAllow), field('Сайты под запретом', browserBlock)]),
    ],
    collect: () => ({ browserEnabled: browserEnabled.checked, browserSites: { allow: siteList(browserAllow), block: siteList(browserBlock) } }),
  };
}

/** Ревизор: вторая модель проверяет ответ. */
function reviewerSection(settings) {
  const reviewer = settings.reviewer || {};
  const enabled = checkbox(Boolean(reviewer.enabled));
  const model = el('input', { value: reviewer.model || '', placeholder: 'провайдер/модель или пусто — модель агента' });
  const verify = checkbox(reviewer.verify !== false, 'reviewer-verify');
  const rounds = el('input', { type: 'number', min: '0', max: '5', value: reviewer.maxRounds ?? 2 });
  return {
    body: [
      tabMark('Основное'),
      el('label', { class: 'field' }, [
        el('span', { text: 'Ревизор: вторая модель проверяет ответ' }),
        hintBox(enabled, ' включить approve/revise'),
        hintBox(verify, ' если агент менял файлы — ревизор сам их читает (только чтение)'),
      ]),
      el('div', { class: 'row' }, [field('Модель ревизора', model), field('Раундов доработки', rounds)]),
    ],
    collect: () => ({ reviewer: { enabled: enabled.checked, model: model.value.trim(), maxRounds: Math.max(0, Math.min(5, Number(rounds.value || 0))), verify: verify.checked } }),
  };
}

const SECRETS_TEXT = {
  os: 'Ключи провайдеров, токены Vault и MAS зашифрованы хранилищем ОС: в settings.json их не прочитать.',
  weak: 'Хранилище ключей ОС недоступно (Linux без keyring): ключи зашифрованы без ключа ОС — это слабая защита.',
};

/** Безопасность: хранение ключей, доверие к папкам, guardrails. */
function securitySection(settings) {
  const guard = settings.guardrails || {};
  const guardEnabled = checkbox(guard.enabled !== false);
  const guardDangerous = checkbox(guard.blockDangerous !== false);
  const guardSecrets = checkbox(guard.protectSecrets !== false);
  const guardAllowSecrets = checkbox(Boolean(guard.allowSecrets));
  const guardMaxLength = el('input', { type: 'number', min: '100', max: '20000', value: guard.maxCommandLength ?? 4000 });
  const guardExtra = el('textarea', { rows: '3', placeholder: 'Дополнительные запреты: по одному регулярному выражению в строке' });
  guardExtra.value = (guard.extraDeny || []).join('\n');
  const unreadable = settings.secretsUnreadable || [];
  return {
    body: [
      tabMark('Безопасность'),
      groupTitle('Ключи и токены'),
      el('p', {
        class: `hint-text secrets-${settings.secretsProtection || 'none'}`,
        text: SECRETS_TEXT[settings.secretsProtection] || 'Хранилище ключей ОС недоступно: ключи лежат в settings.json открытым текстом.',
      }),
      unreadable.length ? el('p', { class: 'hint-text secrets-none', text: `Не удалось расшифровать: ${unreadable.join(', ')}. Ключи на диске сохранены; введите их заново, если хранилище ОС сменилось.` }) : null,
      groupTitle('Доверие к папкам'),
      trustSettingsBlock(),
      groupTitle('Guardrails'),
      hintBox(guardEnabled, ' включить guardrails для встроенного агента'),
      hintBox(guardDangerous, ' блокировать разрушительные команды (rm -rf /, format, pipe-to-shell и т. п.)'),
      hintBox(guardSecrets, ' защищать секретные файлы (.env, ключи, .ssh, .npmrc)'),
      hintBox(guardAllowSecrets, ' разрешить доступ к секретам (осторожно)'),
      el('div', { class: 'row' }, [field('Максимальная длина команды', guardMaxLength), field('Дополнительные запреты', guardExtra)]),
      hint('Guardrails не заменяют песочницу: внешние рантаймы запускаются как отдельные процессы/контейнеры и не проходят эти проверки.'),
    ],
    collect: () => ({
      guardrails: {
        enabled: guardEnabled.checked,
        blockDangerous: guardDangerous.checked,
        protectSecrets: guardSecrets.checked,
        allowSecrets: guardAllowSecrets.checked,
        maxCommandLength: Math.max(100, Math.min(20000, Number(guardMaxLength.value || 4000))),
        extraDeny: lines(guardExtra),
      },
    }),
  };
}

/** Оболочка команд агента (F26): auto — по ОС. */
function shellKindOptions() {
  const isWin = /Windows/i.test(navigator.userAgent);
  const local = isWin ? [['cmd', 'cmd.exe'], ['powershell', 'Windows PowerShell']] : [['bash', 'bash'], ['zsh', 'zsh'], ['sh', 'sh']];
  return options([['auto', isWin ? 'авто — cmd.exe' : 'авто — $SHELL (bash/zsh) или sh'], ...local, ['pwsh', 'PowerShell 7 (pwsh)']]);
}

/** Агент: оболочка и песочница команд (ADR 0040), поиск в интернете (ADR 0056). */
function shellWebSection(settings) {
  const shellBox = settings.shellSandbox || {};
  const shellKind = el('select', { class: 'shell-kind' }, shellKindOptions());
  shellKind.value = settings.shell || 'auto';
  const shellMode = el('select', { class: 'shell-sandbox-mode' }, options([['off', 'выключена — команды на компьютере'], ['docker', 'всегда в Docker'], ['tasks', 'в Docker только в чатах «Задача»']]));
  shellMode.value = ['docker', 'tasks'].includes(shellBox.mode) ? shellBox.mode : 'off';
  const shellImage = el('input', { class: 'shell-sandbox-image', value: shellBox.image || 'node:22-bookworm-slim' });
  const shellNetwork = el('select', { class: 'shell-sandbox-network' }, options([['none', 'выключена'], ['bridge', 'включена']]));
  shellNetwork.value = shellBox.network === 'bridge' ? 'bridge' : 'none';
  const shellHost = el('textarea', { rows: '2', class: 'shell-sandbox-host', placeholder: 'Команды на хосте, по маске в строке: git *' });
  shellHost.value = (shellBox.hostCommands || []).join('\n');
  const web = settings.webSearch || {};
  const webProvider = el('select', { class: 'web-provider' }, options([['duckduckgo', 'DuckDuckGo (без ключа)'], ['searxng', 'SearXNG (свой адрес)'], ['brave', 'Brave Search (ключ)']]));
  webProvider.value = web.provider || 'duckduckgo';
  const webUrl = el('input', { class: 'web-url', placeholder: 'https://searx.example.org', value: web.url || '' });
  const webKey = el('input', { class: 'web-key', type: 'password', placeholder: web.apiKeySet ? 'ключ сохранён' : 'ключ Brave Search', value: web.apiKeySet ? '***' : '' });
  const webPrivate = checkbox(Boolean(web.allowPrivate), 'web-private');
  return {
    body: [
      tabMark('Агент и браузер'),
      groupTitle('Команды агента'),
      field('Оболочка run_shell на компьютере', shellKind),
      field('Песочница run_shell (проект в /workspace, папки чата в /mnt, без лишних прав)', shellMode),
      el('div', { class: 'row' }, [field('Образ', shellImage), field('Сеть в контейнере', shellNetwork)]),
      field('На хосте (маски)', shellHost),
      hint('Команда в контейнере — Linux (sh), даже на Windows. Если Docker не запущен, команда не выполнится на хосте молча — агент получит ошибку. Правки файлов проекта из контейнера видны сразу.'),
      groupTitle('Поиск в интернете'),
      el('div', { class: 'row' }, [field('Поисковик', webProvider), field('Адрес SearXNG', webUrl), field('Ключ', webKey)]),
      hintBox(webPrivate, ' разрешить web_fetch адреса локальной сети (localhost, 192.168.*) — осторожно'),
    ],
    collect: () => ({
      webSearch: { provider: webProvider.value, url: webUrl.value.trim(), apiKey: webKey.value, allowPrivate: webPrivate.checked },
      shell: shellKind.value || 'auto',
      shellSandbox: { mode: shellMode.value, image: shellImage.value.trim(), network: shellNetwork.value, hostCommands: lines(shellHost) },
    }),
  };
}

/** Данные и приватность: отчёт /privacy, фильтр секретов (N3), OpenTelemetry. */
function privacySection(settings, close) {
  const secretMode = el('select', { class: 'secret-filter-mode' }, options([
    ['mask', 'маскировать — модель видит [СКРЫТО:…] (рекомендуется)'],
    ['warn', 'предупреждать — отправлять как есть'],
    ['block', 'блокировать — не отправлять запрос'],
    ['off', 'выключен'],
  ]));
  secretMode.value = settings.secretFilter || 'mask';
  const telemetry = settings.telemetry || {};
  const telemetryEnabled = checkbox(Boolean(telemetry.enabled));
  const telemetryEndpoint = el('input', { value: telemetry.endpoint || 'http://127.0.0.1:4318', placeholder: 'http://127.0.0.1:4318' });
  return {
    body: [
      tabMark('Данные и приватность'),
      groupTitle('Куда уходят данные'),
      el('div', { class: 'row' }, [el('button', { class: 'btn settings-privacy', type: 'button', text: 'Открыть отчёт (/privacy)', onclick: () => { close(); openPrivacy(); } })]),
      field('Секреты в запросах к модели (ключи, токены, пароли, номера карт)', secretMode),
      groupTitle('OpenTelemetry'),
      hintBox(telemetryEnabled, ' отправлять логи и трейсы в OTLP-коллектор'),
      field('OTLP HTTP endpoint', telemetryEndpoint),
      hint('Локальный стек: npm run obs:up. Grafana — http://localhost:3001, Tempo/Loki — 72 часа.'),
    ],
    collect: () => ({
      secretFilter: secretMode.value || 'mask',
      telemetry: { enabled: telemetryEnabled.checked, endpoint: telemetryEndpoint.value.trim() || 'http://127.0.0.1:4318', serviceName: 'mai-code' },
    }),
  };
}

async function checkMas() {
  const status = await api.mas.status();
  if (status.ok) toast(`MAS ${status.version}: связь есть, модель ${status.model}`, 'ok');
  else toast(status.error || 'MAS недоступен', 'error');
}

async function checkOcr() {
  const status = await api.ocr.status({ force: true });
  if (!status.ok) {
    toast(status.error || 'OCR недоступен', 'error');
    return;
  }
  const ready = Object.entries(status.engines || {})
    .filter(([, info]) => info.available)
    .map(([id]) => id);
  if (ready.length) toast(`OCR: доступны ${ready.join(', ')}. Выбран ${status.preferred || 'нет'}`, 'ok');
  else toast('OCR: ни один движок не доступен', 'error');
}

/** Голос (F18: MAS локально или провайдер) и OCR. */
function voiceOcrSection(settings) {
  const voiceSettings = settings.voice || {};
  const voiceEngine = el('select', { class: 'voice-engine' }, options([['mas', 'MAS — локально, запись не покидает компьютер'], ['provider', 'Провайдер — audio/transcriptions (Whisper и др.)']]));
  voiceEngine.value = voiceSettings.engine === 'provider' ? 'provider' : 'mas';
  const voiceModel = el('input', { class: 'voice-model', value: voiceSettings.model || '', placeholder: 'openai/whisper-1' });
  const voiceLanguage = el('input', { class: 'voice-language', value: voiceSettings.language || 'ru', placeholder: 'ru' });
  const mas = settings.mas || {};
  const masEnabled = checkbox(mas.enabled !== false);
  const masUrl = el('input', { value: mas.url || 'http://127.0.0.1:8765', placeholder: 'http://127.0.0.1:8765' });
  const masModel = el('input', { value: mas.model || 'gigaam-v3-e2e-ctc', placeholder: 'gigaam-v3-e2e-ctc' });
  const masToken = el('input', { value: '', placeholder: mas.tokenSet ? 'токен сохранён — оставьте пусто' : 'автоматически из %APPDATA%\\MAS\\data\\api-token' });
  const ocr = settings.ocr || {};
  const ocrEnabled = checkbox(ocr.enabled !== false);
  const ocrEngine = el('select', {}, options([
    ['auto', 'Авто — локальный движок, сеть последней'],
    ['winrt', 'Windows (WinRT) — офлайн'],
    ['vision', 'macOS Vision — офлайн'],
    ['tesseract', 'tesseract — офлайн, нужен в PATH'],
    ['mai', 'Шлюз MAI — сеть, расход токенов'],
  ]));
  ocrEngine.value = ocr.engine || 'auto';
  const ocrLanguage = el('input', { value: ocr.language || 'ru', placeholder: 'ru' });
  return {
    body: [
      tabMark('Голос и OCR'),
      groupTitle('Голос — распознавание речи'),
      el('div', { class: 'row' }, [field('Движок', voiceEngine), field('Модель провайдера', voiceModel), field('Язык', voiceLanguage)]),
      hint('Провайдер: модель вида «провайдер/модель» (например, openai/whisper-1); запись уходит этому провайдеру. MAS ниже — локальный движок.'),
      hintBox(masEnabled, ' кнопка микрофона отправляет запись в локальный MAS'),
      el('div', { class: 'row' }, [field('Адрес MAS', masUrl), field('Модель', masModel)]),
      el('div', { class: 'row' }, [field('Токен', masToken), el('button', { class: 'btn', type: 'button', text: 'Проверить связь', onclick: checkMas })]),
      hint('MAS слушает только 127.0.0.1. Токен лежит в %APPDATA%\\MAS\\data\\api-token и подхватывается сам.'),
      groupTitle('OCR — текст на изображениях'),
      hintBox(ocrEnabled, ' кнопка «текст» у изображения распознаёт его'),
      el('div', { class: 'row' }, [field('Движок', ocrEngine), field('Язык', ocrLanguage)]),
      el('div', { class: 'row' }, [el('button', { class: 'btn', type: 'button', text: 'Проверить движки', onclick: checkOcr })]),
      hint('Локальные движки не отправляют изображение в сеть. Шлюз MAI отправляет и расходует токены.'),
    ],
    collect: () => ({
      voice: { engine: voiceEngine.value, model: voiceModel.value.trim(), language: voiceLanguage.value.trim() || 'ru' },
      mas: {
        enabled: masEnabled.checked,
        url: masUrl.value.trim() || 'http://127.0.0.1:8765',
        model: masModel.value.trim() || 'gigaam-v3-e2e-ctc',
        // Пустое поле значит «оставить прежний токен»: иначе сохранение
        // настроек стирало токен удалённого MAS.
        token: masToken.value.trim() || String(mas.token || ''),
      },
      ocr: { enabled: ocrEnabled.checked, engine: ocrEngine.value || 'auto', language: ocrLanguage.value.trim() || 'ru' },
    }),
  };
}

/** Вкладка «Обслуживание» (N9): обновления и место — с кнопками /updates и /cleanup. */
function maintenanceBlock(close) {
  const box = el('div', { class: 'settings-maintenance' }, [hint('Загружаю…')]);
  (async () => {
    const [report, plan] = await Promise.all([api.updates?.last().catch(() => null), api.cleanup?.plan().catch(() => null)]);
    const c = report?.counts || {};
    box.replaceChildren(
      groupTitle('Обновления'),
      hint(report ? `Проверено ${new Date(report.at).toLocaleString()}: высокий риск ${c.high || 0}, средний ${c.medium || 0}, низкий ${c.low || 0}. MAI проверяет раз в сутки.` : 'Ещё не проверялось — MAI проверит в фоне или нажмите «Обновления».'),
      el('div', { class: 'row' }, [el('button', { class: 'btn settings-updates', type: 'button', text: 'Обновления (/updates)', onclick: () => { close(); openUpdates(); } })]),
      groupTitle('Место на диске'),
      hint(plan ? `${plan.bytes ? `Можно освободить ${fmtBytes(plan.bytes)}` : 'Удалять нечего'}${plan.stable ? '' : '; старые копии навыков удалятся, когда версия поработает несколько дней'}.` : '—'),
      el('div', { class: 'row' }, [el('button', { class: 'btn settings-cleanup', type: 'button', text: 'Освободить место (/cleanup)', onclick: () => { close(); openCleanup(); } })]),
    );
  })();
  return box;
}

/** Хвост окна: где лежат настройки, обслуживание, доступ. */
function tailSection(close) {
  return {
    body: [
      tabMark('Основное'),
      hint('Провайдеры и ключи — «Кто выполняет ▾» → «Провайдеры и ключи…». Настройки лежат в %APPDATA%\\mai-code\\settings.json'),
      tabMark('Обслуживание'),
      maintenanceBlock(close),
      tabMark('Доступ'),
      hint('Режим интерфейса (admin/guest), вход через Keycloak и корпоративный режим.'),
      el('div', { class: 'row' }, [el('button', { class: 'btn settings-auth', type: 'button', text: 'Доступ и роли…', onclick: () => { close(); openAuth(); } })]),
    ],
  };
}

export async function openSettings(initialTab = '') {
  const settings = state.settings;
  let modal = null;
  const close = () => modal.close();
  const sections = [
    generalSection(settings),
    notifySection(settings),
    chatsSection(settings),
    browserSection(settings),
    reviewerSection(settings),
    securitySection(settings),
    shellWebSection(settings),
    privacySection(settings, close),
    voiceOcrSection(settings),
    tailSection(close),
  ];
  const save = async () => {
    state.settings = await api.settings.save(Object.assign({}, ...sections.map((s) => s.collect?.() || {})));
    updateChrome();
    modal.close();
    toast('Настройки сохранены', 'ok');
  };
  modal = openModal({
    title: 'Настройки',
    // Вкладки (N9, ADR 0105): метки делят тело окна на разделы, поля и сохранение — прежние.
    body: sections.flatMap((s) => s.body),
    footer: [el('button', { class: 'btn', type: 'button', text: 'Отмена', onclick: close }), el('button', { class: 'btn primary', type: 'button', text: 'Сохранить', onclick: save })],
  });
  tabifySettings(modal, initialTab);
}

/* ---------- AGENTS.md ---------- */

export async function openAgents() {
  if (!state.projectDir) return toast('Сначала выберите папку проекта', 'err');
  const data = await api.agents.read(state.projectDir);
  const projectArea = el('textarea', { rows: '12', placeholder: 'Инструкции для этого проекта…' });
  projectArea.value = data.project;
  const globalArea = el('textarea', { rows: '8', placeholder: 'Глобальные инструкции для всех проектов…' });
  globalArea.value = data.global;

  const modal = openModal({
    title: 'AGENTS.md',
    body: [
      el('p', { class: 'hint-text', text: data.projectFile }),
      projectArea,
      el('p', { class: 'hint-text', text: data.globalFile }),
      globalArea,
    ],
    footer: [
      el('button', {
        class: 'btn',
        type: 'button',
        text: 'Открыть папку',
        onclick: () => api.showItem(data.projectFile),
      }),
      el('button', {
        class: 'btn primary',
        type: 'button',
        text: 'Сохранить',
        onclick: async () => {
          await api.agents.write(data.projectFile, projectArea.value);
          await api.agents.write(data.globalFile, globalArea.value);
          modal.close();
          toast('AGENTS.md сохранён', 'ok');
        },
      }),
    ],
  });
}

/* ---------- память ---------- */

export async function openMemory() {
  if (!state.projectDir) return toast('Сначала выберите папку проекта', 'err');
  const data = await api.memory.read(state.projectDir);
  const versions = data.versions || {};

  const projectArea = el('textarea', { rows: '12', placeholder: 'Уроки и решения этого проекта…' });
  projectArea.value = data.project;
  const globalArea = el('textarea', { rows: '8', placeholder: 'Общие уроки для всех проектов…' });
  globalArea.value = data.global;
  // Индикатор: сколько памяти попадает в промпт (CC4.5).
  const meter = (area, scope) => {
    const limit = data.limits?.[scope]?.limit || (scope === 'project' ? 12000 : 6000);
    const node = el('p', { class: `hint-text memory-meter memory-meter-${scope}` });
    const update = () => {
      const size = area.value.trim().length;
      node.textContent = size > limit ? `⚠ ${size} символов из ${limit}: агент видит в промпте только первые ${limit}, остальное — по запросу memory_read. Сократите или перенесите в AGENTS.md.` : `${size} из ${limit} символов в промпте`;
      node.classList.toggle('over', size > limit);
    };
    area.addEventListener('input', update);
    update();
    return node;
  };
  const projectMeter = meter(projectArea, 'project');
  const globalMeter = meter(globalArea, 'global');

  const historyTitle = el('p', { class: 'hint-text', text: 'История версий: проект' });
  const historyBox = el('div', { class: 'list' });

  const renderHistory = (scope) => {
    historyTitle.textContent = `История версий: ${scope === 'project' ? 'проект' : 'глобальная'}`;
    historyBox.replaceChildren();
    const items = versions[scope] || [];
    if (!items.length) {
      historyBox.append(el('p', { class: 'hint-text', text: 'Версий пока нет: первая появится после сохранения.' }));
      return;
    }
    for (const version of [...items].reverse()) {
      historyBox.append(
        el('div', { class: 'list-item' }, [
          el('div', {}, [
            el('div', { class: 'title', text: `v${version.version}${version.current ? ' · текущая' : ''}` }),
            el('div', {
              class: 'sub',
              text: `${fmtDate(version.at)} · ${version.size} Б · ${version.note || 'без пометки'}`,
            }),
          ]),
          el('div', { class: 'actions' }, [
            el('button', {
              class: 'btn ghost',
              type: 'button',
              text: 'Показать',
              onclick: async () => {
                try {
                  const text = await api.memory.version({ projectDir: state.projectDir, scope, version: version.version });
                  (scope === 'project' ? projectArea : globalArea).value = text;
                  toast(`Версия ${version.version} загружена в поле`, 'ok');
                } catch (err) {
                  toast(`Память: ${err.message}`, 'err');
                }
              },
            }),
            el('button', {
              class: 'btn ghost',
              type: 'button',
              text: 'Откатить',
              onclick: async () => {
                try {
                  await api.memory.restore({ projectDir: state.projectDir, scope, version: version.version });
                  modal.close();
                  toast(`Память откатана к версии ${version.version}`, 'ok');
                  openMemory();
                } catch (err) {
                  toast(`Память: ${err.message}`, 'err');
                }
              },
            }),
          ]),
        ]),
      );
    }
  };

  const modal = openModal({
    title: 'Память (memory.md)',
    body: [
      el('p', {
        class: 'hint-text',
        text: 'Память подмешивается в системный промпт: сначала глобальная, затем проектная. Пишите только подтверждённые уроки.',
      }),
      el('p', { class: 'hint-text', text: data.projectFile }),
      projectArea,
      projectMeter,
      el('p', { class: 'hint-text', text: data.globalFile }),
      globalArea,
      globalMeter,
      el('hr', { style: 'border:0;border-top:1px solid var(--border-soft)' }),
      el('div', { class: 'row' }, [
        el('button', { class: 'btn ghost', type: 'button', text: 'Версии проекта', onclick: () => renderHistory('project') }),
        el('button', { class: 'btn ghost', type: 'button', text: 'Версии глобальной', onclick: () => renderHistory('global') }),
      ]),
      historyTitle,
      historyBox,
    ],
    footer: [
      el('button', {
        class: 'btn',
        type: 'button',
        text: 'Открыть папку',
        onclick: () => api.showItem(data.projectFile),
      }),
      el('button', {
        class: 'btn primary',
        type: 'button',
        text: 'Сохранить',
        onclick: async () => {
          try {
            const project = await api.memory.save({
              projectDir: state.projectDir,
              scope: 'project',
              content: projectArea.value,
            });
            const globalResult = await api.memory.save({
              projectDir: state.projectDir,
              scope: 'global',
              content: globalArea.value,
            });
            versions.project = project.versions;
            versions.global = globalResult.versions;
            renderHistory('project');
            toast(project.changed || globalResult.changed ? 'Память сохранена' : 'Изменений нет', 'ok');
          } catch (err) {
            toast(`Память: ${err.message}`, 'err');
          }
        },
      }),
    ],
  });

  renderHistory('project');
}

/* ---------- доступ и роли ---------- */

/** Роли по возрастанию прав (ADR 0117): каждая следующая включает предыдущие. */
const ROLE_ORDER = ['guest', 'developer', 'lead', 'admin'];
/** Без данных о входе — локальный admin (D1). */
function roleAtLeast(level) {
  const role = state.auth?.role || 'admin';
  return ROLE_ORDER.indexOf(role) >= ROLE_ORDER.indexOf(level);
}

/** Какая роль нужна панели: та же раскладка, что у каналов IPC (ADR 0117). */
const PANEL_LEVEL = { multica: 'developer', memory: 'developer', sandbox: 'developer', skills: 'lead', agents: 'lead', providers: 'admin', runtimes: 'admin', plugins: 'admin' };

export function applyRoleGuard() {
  const developer = roleAtLeast('developer');
  document.body.classList.toggle('role-guest', !developer);
  for (const [panel, level] of Object.entries(PANEL_LEVEL)) {
    const button = document.querySelector(`[data-panel="${panel}"]`);
    if (!button) continue;
    const allowed = roleAtLeast(level);
    button.disabled = !allowed;
    button.title = allowed ? '' : `Нужна роль ${level}`;
  }
  const newProject = $('#new-project-btn');
  if (newProject) {
    newProject.disabled = !developer;
    newProject.title = developer ? 'Создать проект в отдельной папке (это не изоляция: агент работает с вашими правами)' : 'Создание проектов доступно роли developer и выше';
  }
  // Смена папки — от developer; меню проекта открывается всем (N9).
  const projectPick = $('#project-pick');
  if (projectPick) {
    projectPick.disabled = !developer;
    projectPick.title = developer ? 'Сменить папку проекта' : 'Смена проекта доступна роли developer и выше';
  }
  const authButton = $('#auth-btn');
  if (authButton) {
    const role = state.auth?.role || 'admin';
    authButton.textContent = `Доступ · ${role}`;
  }
}

export async function openAuth() {
  const auth = await api.auth.status();
  // Профиль команды (ADR 0118): что пришло от организации.
  const team = await api.team.status().catch(() => ({ configured: false }));
  state.auth = auth;
  applyRoleGuard();

  const issuer = el('input', {
    value: auth.issuer || '',
    placeholder: 'https://keycloak.example.com/realms/mai-code',
  });
  const clientId = el('input', { value: auth.clientId || 'mai-code-desktop' });
  const role = el('select', {}, [
    el('option', { value: 'admin', text: 'admin — полный доступ' }),
    el('option', { value: 'guest', text: 'guest — только чтение и чат' }),
  ]);
  role.value = auth.role || 'admin';
  const status = el('p', {
    class: 'hint-text',
    text: auth.mode === 'keycloak'
      ? `Keycloak: ${auth.user?.name || 'пользователь'}${auth.user?.email ? ` (${auth.user.email})` : ''}`
      : `Локальный режим: ${auth.user?.name || 'администратор'}`,
  });

  const modal = openModal({
    title: 'Доступ и роли',
    body: [
      el('p', {
        class: 'hint-text',
        text: 'Локальные роли разграничивают интерфейс, но не защищают данные от владельца машины. Настоящая граница появляется только при входе через Keycloak и серверном режиме.',
      }),
      status,
      el('dl', { class: 'kv' }, [
        el('dt', { text: 'Режим' }),
        el('dd', { text: auth.mode === 'keycloak' ? 'Keycloak (OIDC)' : 'локальный' }),
        el('dt', { text: 'Роль' }),
        el('dd', { text: auth.role }),
        el('dt', { text: 'Шифрование токенов' }),
        el('dd', { text: auth.encryption ? 'доступно (safeStorage)' : 'недоступно' }),
        el('dt', { text: 'Сессия Keycloak' }),
        el('dd', { text: auth.loggedIn ? 'активна' : 'нет' }),
      ]),
      auth.required ? el('p', { class: 'hint-text auth-corporate', text: `Корпоративный режим: вход обязателен, адрес Keycloak задан организацией (${auth.issuer || '—'}). Локальной роли нет.` }) : null,
      team.configured
        ? el('p', { class: `hint-text auth-team${team.ok ? '' : ' error-text'}`, text: team.ok
          ? `Профиль команды «${team.name}» (${team.from === 'managed' ? 'задан организацией' : 'из настроек'}): каталоги ${team.marketplaces.join(', ') || '—'}, MCP ${team.mcpServers.join(', ') || '—'}${team.agents ? ', AGENTS.md команды' : ''}${team.workspaceId ? `, workspace Multica ${team.workspaceId}` : ''}.`
          : `Профиль команды не применён: ${team.error || 'нет данных'}` })
        : null,
      auth.required ? null : el('div', { class: 'row' }, [field('Issuer Keycloak', issuer), field('Client ID', clientId)]),
      el('div', { class: 'row' }, [
        auth.required ? null : el('button', {
          class: 'btn',
          type: 'button',
          text: 'Сохранить Keycloak',
          onclick: async () => {
            try {
              state.auth = await api.auth.configure({ issuer: issuer.value.trim(), clientId: clientId.value.trim() });
              status.textContent = 'Настройки Keycloak сохранены. Теперь нажмите «Войти через Keycloak».';
              toast('Keycloak настроен', 'ok');
            } catch (err) {
              toast(`Доступ: ${err.message}`, 'err');
            }
          },
        }),
        el('button', {
          class: 'btn primary',
          type: 'button',
          text: 'Войти через Keycloak',
          onclick: async () => {
            status.textContent = 'Открываю браузер. Подтвердите вход и вернитесь в приложение…';
            const res = await api.auth.login();
            if (!res.ok) {
              status.textContent = `Не удалось войти: ${res.error}`;
              toast(`Keycloak: ${res.error}`, 'err');
              return;
            }
            state.auth = res;
            applyRoleGuard();
            status.textContent = `Вход выполнен: ${res.user?.name || 'пользователь'} · роль ${res.role}`;
            toast(`Вход выполнен, роль ${res.role}`, 'ok');
            modal.close();
            openAuth();
          },
        }),
        el('button', {
          class: 'btn ghost',
          type: 'button',
          text: 'Выйти',
          onclick: async () => {
            state.auth = await api.auth.logout();
            modal.close();
            // Корпоративный режим: после выхода — только экран входа.
            if (state.auth.required) return showLoginOnly(state.auth);
            applyRoleGuard();
            toast('Вы вышли, включён локальный admin', 'ok');
            openAuth();
          },
        }),
      ]),
      auth.required ? null : el('div', { class: 'row' }, [
        field('Локальная роль', role),
        el('button', {
          class: 'btn',
          type: 'button',
          text: 'Применить локальную роль',
          onclick: async () => {
            try {
              state.auth = await api.auth.setRole(role.value);
              applyRoleGuard();
              modal.close();
              toast(`Роль: ${state.auth.role}`, 'ok');
              openAuth();
            } catch (err) {
              toast(`Роль: ${err.message}`, 'err');
            }
          },
        }),
      ]),
    ],
    footer: [
      el('button', {
        class: 'btn',
        type: 'button',
        text: 'Где хранится',
        onclick: () => toast('%APPDATA%\\mai-code\\auth.json'),
      }),
      el('button', { class: 'btn primary', type: 'button', text: 'Закрыть', onclick: () => modal.close() }),
    ],
  });
}

/* ---------- новый проект в отдельной папке (F16) ---------- */

export async function newProjectModal() {
  let root = '';
  try {
    root = await api.workspace.root();
  } catch {
    root = '';
  }

  const name = el('input', { placeholder: 'например, acme-portal' });
  const description = el('textarea', { rows: '3', placeholder: 'Одно предложение о проекте' });
  const parent = el('input', { value: root });
  const template = el('select', {}, [
    el('option', { value: 'blank', text: 'Пустой проект' }),
    el('option', { value: 'service', text: 'Сервис: Node + тесты + Docker + CI' }),
    el('option', { value: 'agent-app', text: 'Агентское приложение: каркас агента' }),
  ]);
  const repoHost = el('select', {}, [
    el('option', { value: 'none', text: 'Только локальный git' }),
    el('option', { value: 'github', text: 'GitHub (gh CLI)' }),
    el('option', { value: 'gitlab', text: 'GitLab (glab CLI)' }),
    el('option', { value: 'openscion', text: 'OpenScion (сервер SCM)' }),
  ]);
  const visibility = el('select', {}, [
    el('option', { value: 'private', text: 'Приватный' }),
    el('option', { value: 'public', text: 'Публичный' }),
  ]);

  const modal = openModal({
    title: 'Новый проект в отдельной папке',
    body: [
      el('p', {
        class: 'hint-text',
        text: 'Проект получит отдельную папку, свой .mai-code, memory.md и загрузки. Глобальные навыки и AGENTS.md остаются общими. Это не изоляция: агент работает с вашими правами; процессы и сеть изолирует только Docker («Docker» на панели).',
      }),
      el('div', { class: 'row' }, [field('Имя проекта', name), field('Шаблон', template)]),
      field('Описание', description),
      field('Где создать (родительская папка)', parent),
      el('div', { class: 'row' }, [field('Репозиторий', repoHost), field('Доступ', visibility)]),
      el('p', {
        class: 'hint-text',
        text: 'OpenScion — серверная SCM-система, а не git-хостинг. Будет создан локальный git и инструкция по импорту.',
      }),
    ],
    footer: [
      el('button', { class: 'btn', type: 'button', text: 'Отмена', onclick: () => modal.close() }),
      el('button', {
        class: 'btn primary',
        type: 'button',
        text: 'Создать',
        onclick: async () => {
          if (!name.value.trim()) return toast('Нужно имя проекта', 'err');
          try {
            const res = await api.workspace.create({
              name: name.value.trim(),
              description: description.value.trim(),
              parentDir: parent.value.trim() || root,
              template: template.value,
              repoHost: repoHost.value,
              visibility: visibility.value,
            });
            if (!res.ok) return toast(res.error || 'Не удалось создать проект', 'err');
            state.projectDir = res.projectDir;
            state.settings = await api.settings.get();
            updateChrome();
            modal.close();
            toast(`Проект создан: ${res.projectDir}`, 'ok');
            if (res.remote?.instructions || res.remote?.url) {
              openModal({
                title: 'Проект создан',
                body: [
                  el('p', { class: 'hint-text', text: res.projectDir }),
                  res.remote?.url ? el('p', { text: `Remote: ${res.remote.url}` }) : null,
                  res.remote?.instructions
                    ? el('pre', { class: 'hint-text', text: res.remote.instructions })
                    : el('p', { class: 'hint-text', text: 'Локальный git-репозиторий создан.' }),
                  el('p', {
                    class: 'hint-text',
                    text: res.git?.ok ? 'Начальный коммит создан.' : `git: ${res.git?.error || 'не инициализирован'}`,
                  }),
                ].filter(Boolean),
                footer: [
                  el('button', { class: 'btn', type: 'button', text: 'Открыть папку', onclick: () => api.showItem(res.projectDir) }),
                  el('button', { class: 'btn primary', type: 'button', text: 'Готово', onclick: () => document.querySelector('.modal-backdrop')?.remove() }),
                ],
              });
            }
          } catch (err) {
            toast(`Проект: ${err.message}`, 'err');
          }
        },
      }),
    ],
  });
}

/* ---------- навыки ---------- */

export async function openSkills() {
  if (!state.projectDir) return toast('Сначала выберите папку проекта', 'err');
  const skills = await api.skills.list(state.projectDir);
  const list = el('div', { class: 'list' });
  if (!skills.length) list.append(el('p', { class: 'hint-text', text: 'Навыков пока нет.' }));
  for (const skill of skills) {
    list.append(
      el('div', { class: 'list-item' }, [
        el('div', {}, [
          el('div', { class: 'title', text: skill.name }),
          el('div', { class: 'sub', text: `${skill.description || 'без описания'} · ${skill.scope}${skill.overriddenBy ? ` · не используется: перекрыт навыком «${skill.overriddenBy}» с тем же именем` : ''}` }),
        ]),
        el('div', { class: 'actions' }, [
          el('button', { class: 'btn ghost', type: 'button', text: 'Файл', onclick: () => api.showItem(skill.file) }),
          el('button', {
            class: 'btn ghost',
            type: 'button',
            text: 'Удалить',
            onclick: async () => {
              await api.skills.remove(skill.file);
              modal.close();
              openSkills();
            },
          }),
        ]),
      ]),
    );
  }

  const name = el('input', { placeholder: 'например, review' });
  const description = el('input', { placeholder: 'когда применять навык' });
  const body = el('textarea', { rows: '6', placeholder: 'Инструкции навыка…' });

  const modal = openModal({
    title: 'Навыки',
    body: [
      list,
      el('hr', { style: 'border:0;border-top:1px solid var(--border-soft)' }),
      el('div', { class: 'row' }, [field('Имя', name), field('Описание', description)]),
      field('Текст навыка', body),
      el('p', { class: 'hint-text', text: 'Файл: <проект>/.mai-code/skills/<имя>/SKILL.md — агент видит список и загружает навык по необходимости.' }),
    ],
    footer: [
      el('button', {
        class: 'btn primary',
        type: 'button',
        text: 'Создать навык',
        onclick: async () => {
          if (!name.value.trim()) return toast('Нужно имя навыка', 'err');
          await api.skills.create({
            projectDir: state.projectDir,
            name: name.value,
            description: description.value,
            body: body.value,
            scope: 'project',
          });
          modal.close();
          openSkills();
        },
      }),
    ],
  });
}
