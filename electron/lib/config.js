import fs from 'node:fs';
import path from 'node:path';
import { app, safeStorage } from './electron-shim.js';
import { createSecretBox, openSettings, sealSettings, keepUnreadable, plaintextSecrets } from './secrets.js';
import { envCandidates, readEnvFiles } from './env.js';
import { RUNTIME_PRESETS } from './runtimes.js';
import { DEFAULT_GUARDRAILS } from './guardrails.js';
import { normalizeShellSandbox } from './shell-sandbox.js';

const DEFAULTS = {
  temperature: 0.3,
  maxIterations: 30,
  // Режим разрешений: manual | acceptEdits | plan | dontAsk | bypass (lib/permissions.js).
  permissionMode: 'manual',
  // Правила разрешений (ADR 0027): `инструмент` или `инструмент(маска)`.
  // deny сильнее ask, ask сильнее allow. Пример: "run_shell(npm test*)".
  permissions: { allow: [], ask: [], deny: [] },
  allowOutsideProject: false,
  // Браузер агента (CW4.1, CW4.2, ADR 0069).
  browserEnabled: true,
  browserSites: { allow: [], block: [] },
  // Чаты (CC6.8, CC6.9): автозаголовок моделью, срок хранения в днях (0 — бессрочно).
  autoTitle: true,
  // Диагностика после правок кода (CC1.11): tsc/eslint/ruff проекта — может быть медленной.
  autoDiagnostics: false,
  // Инструкции других агентов (CC4.6): CLAUDE.md, GEMINI.md, правила Cursor и Copilot.
  compatInstructions: true,
  // «Запомнить?» после прогона с правками (F4): модель предлагает урок для памяти.
  suggestMemory: true,
  // Уведомления (CW5.4): на рабочем столе и в мессенджер через webhook.
  notifications: { enabled: true, desktop: ['done', 'approval', 'question', 'error', 'background', 'scheduled'], channels: [] },
  // Отложенные инструменты (CC1.12): больше стольких MCP/плагинов — схемы по запросу (0 — никогда).
  deferToolsOver: 25,
  sessionRetentionDays: 0,
  guardrails: DEFAULT_GUARDRAILS,
  telemetry: {
    enabled: false,
    endpoint: 'http://127.0.0.1:4318',
    serviceName: 'mai-code',
  },
  projectDir: '',
  theme: 'dark',
  activeModel: '',
  providers: {},
  runtimes: {},
  infra: {
    // Автосинхронизация артефактов с Postgres/SeaweedFS (F12): выключена по умолчанию.
    autoSync: false,
    enabled: false,
    postgresUrl: 'postgres://mai:mai@127.0.0.1:5433/mai',
    vaultAddr: 'http://127.0.0.1:8200',
    vaultToken: '',
    seaweedUrl: 'http://127.0.0.1:8888',
    embeddingProvider: 'mai',
    embeddingModel: 'bge-m3',
    dimension: 1024,
  },
  repowise: {
    enabled: false,
    distill: true,
  },
  reviewer: {
    enabled: false,
    model: '',
    maxRounds: 2,
  },
  multica: {
    url: 'http://localhost:8080',
    appUrl: 'http://localhost:3000',
    workspaceId: '',
    // Slug workspace для ссылок в Web UI (ADR 0143): /<slug>/projects/<id>.
    workspaceSlug: '',
    command: 'multica',
  },
  // Локальный MAS: распознавание речи для кнопки микрофона.
  // Чистильщик (N7): дни стабильной работы версии и возраст файлов.
  cleaner: { stableDays: 3, previousDays: 14, outputDays: 7 },
  // Сканер обновлений (N6): раз в intervalHours после запуска.
  updateScan: { enabled: true, intervalHours: 24, releasesRepo: 'crruton/MAI' },
  // Фильтр секретов в запросах к модели (N3): mask | warn | block | off.
  secretFilter: 'mask',
  // Оболочка команд агента (F26): auto — cmd.exe на Windows, $SHELL (bash/zsh) или sh.
  shell: 'auto',
  // Голосовой ввод (F18): движок mas (локально) или provider (audio/transcriptions).
  voice: { engine: 'mas', model: '', language: 'ru' },
  mas: {
    enabled: true,
    url: 'http://127.0.0.1:8765',
    token: '',
    model: 'gigaam-v3-e2e-ctc',
  },
  // OCR: распознавание текста на изображениях. Движки — см. lib/ocr.js.
  ocr: {
    enabled: true,
    // auto | winrt | vision | tesseract | mai | off
    engine: 'auto',
    language: 'ru',
    provider: 'mai',
    model: 'hunyuan-ocr',
    maxDimension: 4000,
    scale: 1,
    timeoutMs: 60000,
  },
};

// Модели, которые показываем, если шлюз не отдал /models.
const STATIC_MODELS = {
  // Живой каталог AgentRouter на 2026-12-10: /v1/models отдаёт gpt-6.2-astra и
  // gpt-6.2-sol (gpt-5.6-sol и gpt-6.1-sol из шлюза убраны). Список — только
  // запасной: рабочий приходит из /models и кэшируется на 5 минут.
  agentrouter: [
    { id: 'gpt-6.2-astra', name: 'GPT 6.2 Astra', context: null },
    { id: 'gpt-6.2-sol', name: 'GPT 6.2 Sol', context: null },
  ],
  // OpenAI (ADR 0149). Живой каталог на 2026-12-17: gpt-6.3-astra, gpt-6.2-astra,
  // gpt-6.2-sol, gpt-6-luna и др. Список — запасной, рабочий приходит из /models.
  openai: [
    { id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', context: 1050000, vision: true },
    { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra', context: 1050000, vision: true },
    { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', context: 1050000, vision: true },
  ],
  // Z.AI GLM Coding Plan (ADR 0147). Живой каталог на 2026-12-13:
  // `GET /models` отдаёт glm-4.5…glm-5.4, glm-5.3-flash, glm-5.3-flashx-legal.
  // Берём три модели для кодинга; список — запасной, рабочий приходит из /models.
  zai: [
    { id: 'glm-5.4', name: 'GLM-5.4', context: 1000000, vision: true },
    { id: 'glm-5.3-flash', name: 'GLM-5.3 Flash', context: 1000000, vision: true },
    { id: 'glm-5.3', name: 'GLM-5.3', context: 1000000 },
  ],
  mai: [
    { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', context: 1048576 },
    { id: 'DeepSeek-V4-Flash', name: 'DeepSeek V4 Flash', context: 1048576 },
    { id: 'qwen3.8-27b', name: 'Qwen 3.8 27B', context: 262144 },
    { id: 'qwen3.8-flash-next', name: 'Qwen 3.8 Flash Next', context: 262144 },
  ],
};

// AgentRouter пропускает только клиент Claude Code: с другим User-Agent отдаёт
// 401 «unauthorized client detected». Провайдер MAI на User-Agent не реагирует.
const PROVIDER_USER_AGENT = { agentrouter: 'claude-cli/1.0.0 (external, cli)' };
// Резерв по хосту: помогает старым settings.json без поля userAgent.
const HOST_USER_AGENT = { 'agentrouter.org': 'claude-cli/1.0.0 (external, cli)' };
/** User-Agent для запросов к шлюзу провайдера ('' — дефолт SDK). */
export function providerUserAgent(providerId, provider) {
  const explicit = String(provider?.userAgent || PROVIDER_USER_AGENT[providerId] || '');
  if (explicit) return explicit;
  try {
    const host = new URL(String(provider?.baseURL || '')).hostname.toLowerCase();
    return HOST_USER_AGENT[host] || '';
  } catch {
    return '';
  }
}
function dataDir() {
  const dir = app.getPath('userData');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function settingsPath() {
  return path.join(dataDir(), 'settings.json');
}

function readKeyFromDevFile() {
  const candidates = [
    'C:/Users/User/Desktop/dev/mai-api-key.txt',
    path.join(process.env.USERPROFILE || '', 'Desktop', 'dev', 'mai-api-key.txt'),
  ];
  for (const file of candidates) {
    try {
      const value = fs.readFileSync(file, 'utf8').trim();
      if (value) return value;
    } catch {
      /* нет файла — не страшно */
    }
  }
  return '';
}

function loadEnv() {
  const files = envCandidates({
    dataDir: dataDir(),
    appDir: app.getAppPath(),
    userProfile: process.env.USERPROFILE || '',
  });
  const fromFiles = readEnvFiles(files);
  return { ...fromFiles, ...process.env };
}

function cleanProvider(id, provider) {
  const models = Array.isArray(provider.models)
    ? provider.models
        .filter((m) => m && m.id)
        .map((m) => ({
          id: String(m.id),
          name: m.name || '',
          context: m.context || null,
          // Явный флаг поддержки изображений (бэклог F1); без него — эвристика по имени.
          ...(typeof m.vision === 'boolean' ? { vision: m.vision } : {}),
          // Цена за 1 млн токенов для /cost (CC5.5); без неё показываются только токены.
          ...(m.price && Number.isFinite(Number(m.price.input)) ? { price: { input: Number(m.price.input), output: Number(m.price.output) || 0 } } : {}),
        }))
    : [];
  return {
    id,
    name: provider.name || id,
    baseURL: String(provider.baseURL || '').replace(/\/$/, ''),
    apiKey: provider.apiKey || '',
    userAgent: provider.userAgent || PROVIDER_USER_AGENT[id] || '',
    models,
  };
}

/**
 * Провайдеры из окружения: MAI (`LLM_*`), AgentRouter (`AGENTROUTER_*`),
 * Z.AI GLM Coding Plan (`ZAI_*`, ADR 0147), LiteLLM (`LITELLM_*`, ADR 0148),
 * OpenAI (`OPENAI_*`, ADR 0149).
 * Список моделей берём из STATIC_MODELS: одна модель из старого .env не
 * отражает реальный каталог шлюза.
 */
function envProviders(saved, env) {
  // Миграция со старого формата: один шлюз в baseURL/apiKey/model.
  const baseURL = saved.baseURL || env.LLM_BASE_URL || 'https://api-ai.mai.ru/v1';
  const apiKey = saved.apiKey || env.LLM_API_KEY || readKeyFromDevFile();

  const providers = {
    mai: {
      name: 'MAI',
      baseURL,
      apiKey,
      models: STATIC_MODELS.mai,
    },
  };

  if (env.AGENTROUTER_BASE_URL) {
    providers.agentrouter = {
      name: 'AgentRouter',
      baseURL: env.AGENTROUTER_BASE_URL,
      apiKey: env.AGENTROUTER_API_KEY || '',
      models: STATIC_MODELS.agentrouter,
    };
  }

  // Z.AI: адрес по умолчанию — coding-эндпоинт. Ключ Coding Plan и ключ
  // стандартного API разведены (2026-10-16): с ключом стандартного API шлюз
  // отвечает 429 «Insufficient balance» даже при активной подписке (ADR 0147).
  if (env.ZAI_BASE_URL || env.ZAI_API_KEY) {
    providers.zai = {
      name: 'Z.AI GLM Coding Plan',
      baseURL: env.ZAI_BASE_URL || 'https://api.z.ai/api/coding/paas/v4',
      apiKey: env.ZAI_API_KEY || '',
      models: STATIC_MODELS.zai,
    };
  }

  // OpenAI (ADR 0149): адрес по умолчанию — api.openai.com. Ключ проекта
  // OpenAI начинается с `sk-proj-`. Ключ шлюза (LiteLLM, Codex) на api.openai.com
  // даёт 401, а шлюзы подключаются своими переменными (LITELLM_*, ADR 0148),
  // поэтому провайдер создаётся только с ключом OpenAI.
  const openaiKey = String(env.OPENAI_API_KEY || '').trim();
  if (openaiKey.startsWith('sk-proj-')) {
    providers.openai = {
      name: 'OpenAI',
      baseURL: String(env.OPENAI_BASE_URL || '').trim().replace(/\/+$/, '') || 'https://api.openai.com/v1',
      apiKey: openaiKey,
      models: STATIC_MODELS.openai,
    };
  }

  const gateway = env.LITELLM_BASE_URL?.trim().replace(/\/+$/, '');
  if (gateway && env.LITELLM_API_KEY?.trim()) {
    providers.litellm = {
      name: 'LiteLLM',
      baseURL: gateway.endsWith('/v1') ? gateway : `${gateway}/v1`,
      apiKey: env.LITELLM_API_KEY.trim(),
      models: [],
    };
  }

  return providers;
}

/**
 * Провайдеры: сохранённые в settings.json плюс недостающие из .env.
 *
 * Сохранённый провайдер главнее — ключ и адрес из .env его не перетирают:
 * ключ в settings.json зашифрован (ADR 0031) и уже проверен пользователем.
 * Но если провайдера в настройках нет, он добавляется из .env при каждом
 * старте: иначе `AGENTROUTER_*` работал только при первом запуске, и второй
 * шлюз после установки первого провайдера настроить через .env было нельзя.
 */
function bootstrapProviders(saved, env) {
  const providers = {};
  for (const [id, provider] of Object.entries(saved.providers || {})) {
    providers[id] = cleanProvider(id, provider);
  }
  for (const [id, provider] of Object.entries(envProviders(saved, env))) {
    if (providers[id]) continue;
    providers[id] = cleanProvider(id, provider);
  }
  return providers;
}

function bootstrapRuntimes(saved) {
  const base = RUNTIME_PRESETS;
  const runtimes = {};
  for (const [id, preset] of Object.entries(base)) {
    runtimes[id] = { ...preset, args: [...(preset.args || [])] };
  }
  for (const [id, runtime] of Object.entries(saved.runtimes || {})) {
    runtimes[id] = { ...(runtimes[id] || {}), ...runtime };
  }
  // Старые сохранения не знали про parser — дозаполняем из пресета.
  for (const [id, preset] of Object.entries(base)) {
    if (runtimes[id] && !runtimes[id].parser && preset.parser) runtimes[id].parser = preset.parser;
  }
  return runtimes;
}

/**
 * Секреты в settings.json шифруются хранилищем ОС (ADR 0031). На Linux без
 * keyring Electron использует basic_text — это шифр без ключа ОС, помечаем как weak.
 */
const secretBox = createSecretBox({
  available: () => safeStorage.isEncryptionAvailable(),
  weak: () => process.platform === 'linux' && safeStorage.getSelectedStorageBackend?.() === 'basic_text',
  encrypt: (text) => safeStorage.encryptString(text),
  decrypt: (buffer) => safeStorage.decryptString(buffer),
});

// Пути секретов, которые не удалось расшифровать при последнем чтении.
let unreadableSecrets = [];

function readRawSettings() {
  try {
    return JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
  } catch {
    return {};
  }
}

function writeRawSettings(data) {
  const file = settingsPath();
  const temp = `${file}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(temp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(temp, file);
}

/**
 * Шифрует секреты, которые лежат в settings.json открытым текстом
 * (файлы до ADR 0031). Вызывается после app.ready.
 */
export function migrateSecrets() {
  const raw = readRawSettings();
  const plain = plaintextSecrets(raw);
  if (!plain.length || !secretBox.available()) {
    return { migrated: 0, plaintext: plain, protection: secretBox.protection() };
  }
  writeRawSettings(sealSettings(raw, secretBox));
  return { migrated: plain.length, plaintext: plaintextSecrets(readRawSettings()), protection: secretBox.protection() };
}

function secretsStatus() {
  return { protection: secretBox.protection(), plaintext: plaintextSecrets(readRawSettings()), unreadable: [...unreadableSecrets] };
}

export function loadSettings() {
  const opened = openSettings(readRawSettings(), secretBox);
  let saved = opened.settings;
  unreadableSecrets = opened.unreadable;

  const env = loadEnv();
  const providers = bootstrapProviders(saved, env);

  const settings = {
    ...DEFAULTS,
    ...saved,
    providers,
    runtimes: bootstrapRuntimes(saved),
    guardrails: { ...DEFAULT_GUARDRAILS, ...(saved.guardrails || {}) },
    shellSandbox: normalizeShellSandbox(saved.shellSandbox),
    permissions: {
      allow: Array.isArray(saved.permissions?.allow) ? saved.permissions.allow : [],
      ask: Array.isArray(saved.permissions?.ask) ? saved.permissions.ask : [],
      deny: Array.isArray(saved.permissions?.deny) ? saved.permissions.deny : [],
    },
    telemetry: { ...DEFAULTS.telemetry, ...(saved.telemetry || {}) },
    mas: { ...DEFAULTS.mas, ...(saved.mas || {}) },
    ocr: { ...DEFAULTS.ocr, ...(saved.ocr || {}) },
  };

  if (!settings.projectDir) {
    const desktop = path.join(process.env.USERPROFILE || '', 'Desktop');
    settings.projectDir = fs.existsSync(desktop) ? desktop : process.env.USERPROFILE || '';
  }

  if (!settings.activeModel) {
    const legacy = saved.model ? `mai/${saved.model}` : '';
    const fallbackModel = providers.mai?.models?.[0]?.id || 'deepseek-v4.1-flash';
    settings.activeModel = legacy || `mai/${fallbackModel}`;
  }

  return settings;
}

/** «***» из окна — значит «оставить прежнее значение». */
const MASK = '***';
const keepMasked = (value, previous) => (value === MASK ? previous : value);

/** Провайдеры: пустой ключ или маска — прежний ключ того же провайдера. */
function mergeProviders(patchProviders, current) {
  const providers = {};
  for (const [id, provider] of Object.entries(patchProviders)) {
    const previous = current.providers?.[id] || {};
    const merged = { ...provider };
    if (!merged.apiKey || merged.apiKey === MASK) merged.apiKey = previous.apiKey || '';
    providers[id] = cleanProvider(id, merged);
  }
  return providers;
}

/** Каналы уведомлений: «***» из окна — прежний токен/адрес того же канала (по id). */
function mergeChannels(channels, previous) {
  const old = new Map((previous.channels || []).map((c) => [c.id, c]));
  return channels.map((c) => {
    const was = old.get(c.id) || {};
    // Старый одиночный webhook переехал в канал «legacy».
    const oldUrl = c.id === 'legacy' && !was.url ? previous.webhookUrl : was.url;
    return { ...c, ...(c.token === MASK ? { token: was.token || '' } : {}), ...(c.url === MASK ? { url: oldUrl || '' } : {}) };
  });
}

/** Уведомления (CW5.4): окно видит «***» — такое значение не затирает настоящее. */
function mergeNotifications(patchNotify, current) {
  const previous = current.notifications || {};
  const next = { ...previous, ...patchNotify };
  if (patchNotify.webhookUrl === MASK) next.webhookUrl = previous.webhookUrl || '';
  if (Array.isArray(patchNotify.channels)) next.channels = mergeChannels(patchNotify.channels, previous);
  return next;
}

/** Секрет в объекте настроек: пусто или маска — прежнее значение. */
function withSecret(previous, patchValue, field) {
  const next = { ...previous, ...patchValue };
  if (!next[field] || next[field] === MASK) next[field] = previous[field] || '';
  return next;
}

/** MCP: окно видит заголовки и env как «***» — такие значения не затирают настоящие. */
function mergeMcpServers(patchServers, current) {
  return Object.fromEntries(
    Object.entries(patchServers).map(([name, server]) => {
      const old = current.mcpServers?.[name] || {};
      const restore = (field) =>
        server?.[field] ? { [field]: Object.fromEntries(Object.entries(server[field]).map(([k, v]) => [k, keepMasked(v, old[field]?.[k])]).filter(([, v]) => v !== undefined)) } : {};
      return [name, { ...server, ...restore('headers'), ...restore('env') }];
    }),
  );
}

function mergeWebSearch(patchWeb, current) {
  const provider = ['duckduckgo', 'searxng', 'brave'].includes(patchWeb.provider) ? patchWeb.provider : current.webSearch?.provider || 'duckduckgo';
  const apiKey = patchWeb.apiKey === MASK || patchWeb.apiKey === undefined ? current.webSearch?.apiKey || '' : String(patchWeb.apiKey);
  return { provider, url: String(patchWeb.url ?? current.webSearch?.url ?? ''), apiKey, allowPrivate: patchWeb.allowPrivate === true };
}

/** Разделы настроек, которые сливаются с текущими, а не заменяются целиком (R5.1: таблица). */
const SECTION_MERGERS = {
  providers: mergeProviders,
  notifications: mergeNotifications,
  infra: (value, current) => withSecret(current.infra || {}, value, 'vaultToken'),
  mcpServers: mergeMcpServers,
  webSearch: mergeWebSearch,
  repowise: (value, current) => ({ ...(current.repowise || {}), ...value }),
  shellSandbox: (value, current) => normalizeShellSandbox({ ...(current.shellSandbox || {}), ...value }),
  guardrails: (value, current) => ({ ...(current.guardrails || DEFAULT_GUARDRAILS), ...value }),
  telemetry: (value, current) => ({ ...(current.telemetry || DEFAULTS.telemetry), ...value }),
  ocr: (value, current) => ({ ...(current.ocr || DEFAULTS.ocr), ...value }),
  mas: (value, current) => withSecret(current.mas || DEFAULTS.mas, value, 'token'),
};

export function saveSettings(patch) {
  const current = loadSettings();
  const next = { ...current, ...patch };
  for (const [key, merge] of Object.entries(SECTION_MERGERS)) {
    if (patch[key]) next[key] = merge(patch[key], current);
  }

  // После миграции на реестр провайдеров старые поля не нужны (и не должны лежать открытым ключом).
  if (next.providers && Object.keys(next.providers).length) {
    delete next.apiKey;
    delete next.baseURL;
    delete next.model;
  }

  // На диск — с зашифрованными секретами; в памяти main остаются открытые значения.
  writeRawSettings(keepUnreadable(sealSettings(next, secretBox), readRawSettings(), unreadableSecrets));
  return next;
}

export function publicSettings() {
  const s = loadSettings();
  const providers = {};
  for (const [id, provider] of Object.entries(s.providers)) {
    providers[id] = {
      ...provider,
      apiKey: provider.apiKey ? '***' : '',
      apiKeySet: Boolean(provider.apiKey),
      keyHint: provider.apiKey ? provider.apiKey.slice(0, 6) : '',
    };
  }
  const safe = { ...s, providers };
  safe.infra = {
    ...(s.infra || {}),
    vaultToken: s.infra?.vaultToken ? '***' : '',
    vaultTokenSet: Boolean(s.infra?.vaultToken),
  };
  safe.notifications = {
    ...(s.notifications || DEFAULTS.notifications),
    webhookUrl: s.notifications?.webhookUrl ? '***' : '',
    webhookSet: Boolean(s.notifications?.webhookUrl),
    // Токены ботов и адреса webhook окно видит как «***».
    channels: (s.notifications?.channels || []).map((c) => ({ ...c, ...(c.token ? { token: '***' } : {}), ...(c.url ? { url: '***' } : {}) })),
  };
  safe.mas = {
    ...(s.mas || DEFAULTS.mas),
    token: s.mas?.token ? '***' : '',
    tokenSet: Boolean(s.mas?.token),
  };
  safe.webSearch = { ...(s.webSearch || {}), apiKey: s.webSearch?.apiKey ? '***' : '', apiKeySet: Boolean(s.webSearch?.apiKey) };
  // Заголовки и env MCP-серверов — наружу только факт наличия (ADR 0052).
  safe.mcpServers = Object.fromEntries(
    Object.entries(s.mcpServers || {}).map(([name, server]) => [
      name,
      {
        ...server,
        ...(server?.headers ? { headers: Object.fromEntries(Object.keys(server.headers).map((k) => [k, '***'])) } : {}),
        ...(server?.env ? { env: Object.fromEntries(Object.keys(server.env).map((k) => [k, '***'])) } : {}),
      },
    ]),
  );
  const secrets = secretsStatus();
  safe.secretsProtection = secrets.protection;
  safe.secretsPlaintext = secrets.plaintext.length;
  safe.secretsUnreadable = secrets.unreadable;
  // Старый формат хранил ключ в корне настроек — наружу его не отдаём.
  delete safe.apiKey;
  delete safe.baseURL;
  delete safe.model;
  return safe;
}

export { dataDir, STATIC_MODELS, bootstrapProviders, secretBox };
