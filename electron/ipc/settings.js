/**
 * IPC: настройки и телеметрия, голосовой ввод (MAS и провайдеры, F18; ADR 0021), роли и вход
 * (Keycloak, локальная роль). Перенесено из main.js без изменения поведения (ADR 0142).
 */
import { authStatus, configureAuth, setLocalRole, loginKeycloak, logout, requireAdmin, ensureSession } from '../lib/auth.js';
import { loadSettings, saveSettings, publicSettings } from '../lib/config.js';
import { masStatus, masTranscribe, masConfig } from '../lib/mas.js';
import { resolveModel } from '../lib/models.js';
import { normalizeShellSandbox } from '../lib/shell-sandbox.js';
import { telemetryStatus } from '../lib/telemetry.js';
import { voiceConfig, providerVoiceStatus, providerTranscribe } from '../lib/voice.js';

// Каналы домена: объявляются при загрузке, регистрируются в register() через guardIpc.
const handlers = [];
const handle = (channel, fn) => handlers.push([channel, fn]);
// Контекст main-процесса (ADR 0142): задаётся в register() до регистрации каналов.
let mcp, mcpConfigs, applyTheme, refreshTeamProfile;

// ---------- настройки ----------

handle('settings:get', () => publicSettings());
handle('telemetry:status', () => telemetryStatus());

// ---------- MAS: распознавание речи ----------

handle('mas:status', () => masStatus());

handle('mas:config', () => {
  const config = masConfig();
  return { enabled: config.enabled, url: config.url, model: config.model, tokenSet: Boolean(config.token) };
});

handle('mas:transcribe', async (_e, payload) => {
  const wav = payload?.wav;
  if (!wav || !wav.byteLength) throw new Error('Пустая запись');
  return masTranscribe({ wav: Buffer.from(wav), model: payload?.model });
});

// Голосовой ввод (F18, ADR 0092): движок — MAS или провайдер (audio/transcriptions).
handle('voice:status', async () => {
  const settings = loadSettings();
  const config = voiceConfig(settings);
  if (config.engine === 'provider') return providerVoiceStatus(config, (key) => resolveModel(settings, key));
  return { ...(await masStatus()), engine: 'mas' };
});
handle('voice:transcribe', async (_e, payload) => {
  const wav = payload?.wav;
  if (!wav || !wav.byteLength) throw new Error('Пустая запись');
  const settings = loadSettings();
  const config = voiceConfig(settings);
  if (config.engine === 'provider') return providerTranscribe({ wav, config, resolve: (key) => resolveModel(settings, key) });
  return { ...(await masTranscribe({ wav: Buffer.from(wav) })), engine: 'mas' };
});

handle('settings:save', async (_e, patch) => {
  // Настройки, которые расширяют права агента или меняют изоляцию, — только admin.
  if (patch.projectDir || patch.providers || patch.infra || patch.repowise || patch.runtimes || patch.auth || patch.guardrails || patch.telemetry || patch.marketplaces || patch.webSearch || 'protectedBranches' in (patch || {})) {
    requireAdmin();
  }
  const current = loadSettings();
  if ('allowOutsideProject' in (patch || {}) && Boolean(patch.allowOutsideProject) !== Boolean(current.allowOutsideProject)) requireAdmin();
  // Ослабить фильтр секретов (N3) — только admin.
  if ('secretFilter' in (patch || {}) && String(patch.secretFilter || 'mask') !== String(current.secretFilter || 'mask')) requireAdmin();
  // Оболочка команд агента (F26) меняет, как исполняются команды, — только admin.
  if ('shell' in (patch || {}) && String(patch.shell || 'auto') !== String(current.shell || 'auto')) requireAdmin();
  // Webhook уведомлений (CW5.4) отправляет данные наружу — только admin.
  if (patch?.notifications && patch.notifications.webhookUrl !== undefined && patch.notifications.webhookUrl !== '***' && String(patch.notifications.webhookUrl || '') !== String(current.notifications?.webhookUrl || '')) requireAdmin();
  // Каналы мессенджеров (CW5.4) отправляют данные наружу: любое изменение, кроме маски «***», — только admin.
  if (Array.isArray(patch?.notifications?.channels)) {
    const strip = (list) => JSON.stringify((list || []).map(({ token: _t, url: _u, ...rest }) => rest));
    const secretsChanged = patch.notifications.channels.some((c) => (c.token && c.token !== '***') || (c.url && c.url !== '***'));
    if (secretsChanged || strip(patch.notifications.channels) !== strip(current.notifications?.channels)) requireAdmin();
  }
  // Сайты без вопросов для браузера агента (CW4.2) расширяют права — только admin.
  if (patch?.browserSites && JSON.stringify(patch.browserSites.allow || []) !== JSON.stringify(current.browserSites?.allow || [])) requireAdmin();
  if (patch?.shellSandbox && JSON.stringify(normalizeShellSandbox({ ...current.shellSandbox, ...patch.shellSandbox })) !== JSON.stringify(normalizeShellSandbox(current.shellSandbox))) {
    requireAdmin();
  }
  const clean = { ...patch };
  delete clean.apiKey;
  delete clean.baseURL;
  delete clean.model;
  const next = saveSettings(clean);
  if ('theme' in (patch || {})) applyTheme(next.theme);
  if (patch.mcpServers) await mcp.sync(mcpConfigs(next.projectDir));
  return publicSettings();
});

// ---------- роли и доступ ----------

handle('auth:status', () => ensureSession().catch(() => authStatus()));

handle('auth:configure', (_e, payload) => {
  requireAdmin();
  return configureAuth(payload || {});
});

handle('auth:login', async () => {
  try {
    const result = await loginKeycloak();
    const team = await refreshTeamProfile().catch((err) => ({ ok: false, error: err?.message || String(err) }));
    return { ok: true, ...result, team };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
});

handle('auth:logout', () => logout());

// Локальная роль — это переключатель интерфейса, а не граница безопасности.
// Разрешаем менять её без admin, иначе guest не сможет вернуться назад.
// В режиме Keycloak роль приходит из токена и здесь не меняется.
handle('auth:setRole', (_e, role) => setLocalRole(role));

/** @param {import('electron').IpcMain} ipc @param {import('../app-context.js').AppContext} ctx */
export function register(ipc, ctx) {
  ({ mcp, mcpConfigs, applyTheme, refreshTeamProfile } = ctx);
  for (const [channel, fn] of handlers) ipc.handle(channel, fn);
}
