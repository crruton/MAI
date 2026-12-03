/**
 * Какие изменения настроек требуют роли admin (вынесено из обработчика settings:save, R5.1).
 * Правило получает изменение (patch) и текущие настройки и отвечает «нужен admin».
 * Модуль без Electron: проверяется в scripts/test-settings-admin.mjs.
 */
import { normalizeShellSandbox } from './shell-sandbox.js';

// Настройки, которые расширяют права агента или меняют изоляцию: любое значение — только admin.
const ADMIN_KEYS = ['projectDir', 'providers', 'infra', 'repowise', 'runtimes', 'auth', 'guardrails', 'telemetry', 'marketplaces', 'webSearch'];

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** Строковая настройка с значением по умолчанию изменилась. */
const changed = (key, fallback) => (patch, current) => key in patch && String(patch[key] || fallback) !== String(current[key] || fallback);
/** Канал без секретов: токен и адрес сравниваются отдельно (маска «***»). */
const withoutSecrets = (list) => JSON.stringify((list || []).map(({ token: _t, url: _u, ...rest }) => rest));

const ADMIN_RULES = [
  (patch) => ADMIN_KEYS.some((key) => patch[key]) || 'protectedBranches' in patch,
  (patch, current) => 'allowOutsideProject' in patch && Boolean(patch.allowOutsideProject) !== Boolean(current.allowOutsideProject),
  // Ослабить фильтр секретов (N3).
  changed('secretFilter', 'mask'),
  // Оболочка команд агента (F26) меняет, как исполняются команды.
  changed('shell', 'auto'),
  // Webhook уведомлений (CW5.4) отправляет данные наружу.
  (patch, current) => {
    const url = patch.notifications?.webhookUrl;
    return url !== undefined && url !== '***' && String(url || '') !== String(current.notifications?.webhookUrl || '');
  },
  // Каналы мессенджеров (CW5.4) отправляют данные наружу: любое изменение, кроме маски «***».
  (patch, current) => {
    const channels = patch.notifications?.channels;
    if (!Array.isArray(channels)) return false;
    const secretsChanged = channels.some((c) => (c.token && c.token !== '***') || (c.url && c.url !== '***'));
    return secretsChanged || withoutSecrets(channels) !== withoutSecrets(current.notifications?.channels);
  },
  // Сайты без вопросов для браузера агента (CW4.2) расширяют права.
  (patch, current) => Boolean(patch.browserSites) && !same(patch.browserSites.allow || [], current.browserSites?.allow || []),
  (patch, current) => Boolean(patch.shellSandbox) && !same(normalizeShellSandbox({ ...current.shellSandbox, ...patch.shellSandbox }), normalizeShellSandbox(current.shellSandbox)),
];

/** Нужна ли роль admin, чтобы сохранить это изменение настроек. */
export function settingsNeedAdmin(patch, current) {
  const p = patch || {};
  const c = current || {};
  return ADMIN_RULES.some((rule) => rule(p, c));
}
