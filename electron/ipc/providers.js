/**
 * IPC: провайдеры моделей, список и возможности моделей, локальные модели (N4, ADR 0100).
 * Перенесено из main.js без изменения поведения (ADR 0142).
 */
import { loadSettings, saveSettings, publicSettings, providerUserAgent } from '../lib/config.js';
import { requireAdmin } from '../lib/auth.js';
import { listModels, resolveModel } from '../lib/models.js';
import { modelCapabilities } from '../lib/capabilities.js';
import { detectLocalModels, providerFromLocal } from '../lib/local-models.js';

// Каналы домена: объявляются при загрузке, регистрируются в register() через guardIpc.
const handlers = [];
const handle = (channel, fn) => handlers.push([channel, fn]);

handle('models:list', async (_e, force) => {
  try {
    const { models, errors } = await listModels({ force });
    return { ok: true, models, errors };
  } catch (err) {
    console.error('[models]', err?.message, err?.cause?.message || '');
    return { ok: false, error: err.message };
  }
});

/** Возможности модели для окна (CC13.1): показывать ли переключатель глубины, зрение и т. п. */
handle('models:caps', (_e, key) => {
  try {
    const settings = loadSettings();
    const resolved = resolveModel(settings, key || settings.activeModel);
    return modelCapabilities(resolved.modelId, resolved.provider);
  } catch {
    return null;
  }
});

handle('providers:list', () => publicSettings().providers);

handle('providers:save', async (_e, { id, provider }) => {
  requireAdmin();
  const key = String(id || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
  if (!key) return { ok: false, error: 'Нужен идентификатор провайдера' };
  if (!provider?.baseURL) return { ok: false, error: 'Нужен Base URL' };

  const settings = loadSettings();
  const providers = { ...settings.providers };
  const previous = providers[key] || {};
  const nextKey = provider.apiKey && provider.apiKey !== '***' ? provider.apiKey : previous.apiKey || '';

  providers[key] = {
    name: provider.name || key,
    baseURL: String(provider.baseURL).replace(/\/$/, ''),
    apiKey: nextKey,
    models: (provider.models || []).filter((m) => m?.id),
  };

  saveSettings({ providers });
  return { ok: true, providers: publicSettings().providers };
});

handle('providers:remove', async (_e, id) => {
  requireAdmin();
  const settings = loadSettings();
  if (Object.keys(settings.providers).length <= 1) {
    return { ok: false, error: 'Нельзя удалить последнего провайдера' };
  }
  const providers = { ...settings.providers };
  delete providers[id];
  const patch = { providers };
  if (String(settings.activeModel).startsWith(`${id}/`)) {
    const first = Object.keys(providers)[0];
    patch.activeModel = `${first}/${providers[first].models?.[0]?.id || 'default'}`;
  }
  saveSettings(patch);
  return { ok: true, providers: publicSettings().providers };
});

handle('providers:test', async (_e, id) => {
  const settings = loadSettings();
  const provider = settings.providers[id];
  if (!provider) return { ok: false, error: 'Провайдер не найден' };
  try {
    const ua = providerUserAgent(id, provider);
    const res = await fetch(`${provider.baseURL}/models`, {
      headers: {
        ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
        ...(ua ? { 'User-Agent': ua } : {}),
      },
      signal: AbortSignal.timeout(10_000),
    });
    const text = await res.text();
    if (!res.ok) return { ok: false, status: res.status, error: text.slice(0, 300) };
    const body = JSON.parse(text);
    return { ok: true, status: res.status, count: (body.data || []).length };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
});

// Локальные модели (N4, ADR 0100): найти сервер на этой машине и добавить в один клик.
handle('localModels:detect', () => detectLocalModels({ providers: loadSettings().providers }));
handle('localModels:add', async (_e, payload = {}) => {
  requireAdmin();
  const found = (await detectLocalModels({ providers: loadSettings().providers })).find((f) => f.id === payload.id);
  if (!found) return { ok: false, error: 'Сервер больше не отвечает — запустите его и нажмите «Найти» ещё раз' };
  if (!found.models.length) return { ok: false, error: `${found.name} запущен, но моделей нет — загрузите модель` };
  const settings = loadSettings();
  const { id, provider } = providerFromLocal(found, settings.providers);
  const patch = { providers: { ...settings.providers, [id]: provider } };
  // Первая модель — активной, только если об этом попросили.
  if (payload.activate) patch.activeModel = `${id}/${provider.models[0].id}`;
  saveSettings(patch);
  return { ok: true, id, models: provider.models.length, activeModel: patch.activeModel || '', providers: publicSettings().providers };
});

/** @param {import('electron').IpcMain} ipc @param {import('../app-context.js').AppContext} ctx */
export function register(ipc) {
  for (const [channel, fn] of handlers) ipc.handle(channel, fn);
}
