/**
 * IPC: инфраструктура команды (синхронизация артефактов, секреты, поиск) и repowise.
 * Очередь автосинхронизации подписывается на запись артефактов при регистрации.
 * Перенесено из main.js без изменения поведения (ADR 0142).
 */
import { app, shell } from 'electron';
import { onArtifactWrite } from '../lib/artifacts.js';
import { requireRole } from '../lib/auth.js';
import { loadSettings, saveSettings } from '../lib/config.js';
import { checkCommand } from '../lib/guardrails.js';
import * as infra from '../lib/infra.js';
import * as repowise from '../lib/repowise.js';
import { createSyncQueue } from '../lib/sync-queue.js';
import { flushMetrics } from '../lib/telemetry.js';

/** @param {import('electron').IpcMain} ipc @param {import('../app-context.js').AppContext} ctx */
export function register(ipc, ctx) {
  const { mcp, projectOf } = ctx;
  // ---------- инфраструктура ----------

  const infraResult = async (fn) => {
    try {
      return { ok: true, result: await fn() };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  };

  ipc.handle('infra:status', () => infra.probe());

  // Автосинхронизация хранилища (F12, ADR 0087): правки артефактов → фоновая очередь.
  const autoSyncEnabled = () => {
    const cfg = loadSettings().infra || {};
    return Boolean(cfg.autoSync && (cfg.postgresUrl || cfg.seaweedUrl));
  };

  const syncQueue = createSyncQueue({
    run: (projectDir) => infra.autoSync(projectDir, { embed: loadSettings().infra?.autoSyncEmbed !== false }),
    debounceMs: Number(process.env.MAI_SYNC_DEBOUNCE_MS || 5000),
  });
  onArtifactWrite((projectDir, artifact) => {
    if (autoSyncEnabled()) syncQueue.schedule(projectDir, artifact?.id || '');
  });
  app.on('before-quit', () => syncQueue.stop());
  // Метрики агента (F23): последнюю порцию — при выходе, без ожидания.
  app.on('before-quit', () => void flushMetrics());
  ipc.handle('infra:syncStatus', (_e, payload) => ({ enabled: autoSyncEnabled(), ...syncQueue.status(projectOf(payload)) }));
  ipc.handle('infra:syncNow', async (_e, payload) => {
    requireRole('lead');
    return { enabled: autoSyncEnabled(), ...(await syncQueue.flush(projectOf(payload))) };
  });
  ipc.handle('infra:sync', (_e, payload) =>
    infraResult(() => infra.syncAll(projectOf(payload), { embed: payload?.embed !== false })),
  );
  ipc.handle('infra:pushSecrets', () => infraResult(() => infra.pushSecrets()));
  ipc.handle('infra:pullSecrets', () => infraResult(() => infra.pullSecrets()));
  ipc.handle('infra:search', (_e, payload) =>
    infraResult(() => infra.remoteSearch(projectOf(payload), payload.query)),
  );
  ipc.handle('infra:upload', (_e, payload) => infraResult(() => infra.uploadArtifacts(projectOf(payload))));
  ipc.handle('infra:download', (_e, payload) =>
    infraResult(() => infra.downloadArtifact(projectOf(payload), payload.id)),
  );

  // ---------- repowise ----------

  const repowiseResult = async (fn) => {
    try {
      return { ok: true, ...(await fn()) };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  };

  ipc.handle('repowise:status', async (_e, payload) => {
    const base = await repowise.status(projectOf(payload));
    // Состояние MCP-сервера `serve --no-ui` (F13): проверка ping, перезапуски.
    const settings = loadSettings();
    const saved = settings.mcpServers?.repowise;
    const configured = Boolean(saved);
    // Конфиг, сохранённый до F13, — без таймаута и перезапуска: дополняем.
    if (saved && saved.callTimeoutMs === undefined) {
      const { callTimeoutMs, restartOnTimeout, retryOnTimeout } = repowise.mcpConfig(saved.cwd || projectOf(payload));
      const upgraded = { ...saved, callTimeoutMs, restartOnTimeout, retryOnTimeout };
      saveSettings({ mcpServers: { ...settings.mcpServers, repowise: upgraded } });
      const live = mcp.servers.get('repowise');
      if (live) live.config = upgraded;
    }
    if (configured && mcp.servers.has('repowise')) await mcp.checkHealth('repowise').catch(() => {});
    return { ...base, mcp: configured ? mcp.status().find((s) => s.name === 'repowise') || { name: 'repowise', status: 'disconnected', restarts: 0 } : null };
  });
  ipc.handle('repowise:restartMcp', async () => {
    requireRole('developer');
    const config = loadSettings().mcpServers?.repowise;
    if (!config) return { ok: false, error: 'MCP repowise не подключён — нажмите «Подключить MCP»' };
    const res = mcp.servers.has('repowise') ? await mcp.restart('repowise') : await mcp.connect('repowise', config);
    return { ...res, mcp: mcp.status().find((s) => s.name === 'repowise') || null };
  });
  ipc.handle('repowise:install', () => repowiseResult(() => repowise.install()));
  ipc.handle('repowise:init', (_e, payload) =>
    repowiseResult(() => repowise.init(projectOf(payload), { editorSetup: Boolean(payload?.editorSetup) })),
  );
  ipc.handle('repowise:update', (_e, payload) => repowiseResult(() => repowise.update(projectOf(payload))));
  ipc.handle('repowise:doctor', (_e, payload) => repowiseResult(() => repowise.doctor(projectOf(payload))));
  ipc.handle('repowise:ask', (_e, payload) =>
    repowiseResult(() => repowise.ask(projectOf(payload), payload.question)),
  );
  ipc.handle('repowise:search', (_e, payload) =>
    repowiseResult(() => repowise.search(projectOf(payload), payload.query)),
  );
  ipc.handle('repowise:context', (_e, payload) =>
    repowiseResult(() => repowise.context(projectOf(payload), payload.files)),
  );
  ipc.handle('repowise:risk', (_e, payload) =>
    repowiseResult(() => repowise.risk(projectOf(payload), payload.range)),
  );
  ipc.handle('repowise:distill', (_e, payload) => {
    // Команда выполняется в оболочке: те же guardrails, что у run_shell.
    const guard = checkCommand(String(payload?.command || ''), { guardrails: loadSettings().guardrails });
    if (!guard.allowed) return { ok: false, output: `Guardrails заблокировали команду: ${guard.reason}` };
    return repowiseResult(() => repowise.distill(projectOf(payload), payload.command));
  });

  ipc.handle('repowise:connectMcp', async (_e, payload) => {
    const projectDir = projectOf(payload);
    const settings = loadSettings();
    const servers = { ...(settings.mcpServers || {}) };
    servers.repowise = repowise.mcpConfig(projectDir);
    saveSettings({ mcpServers: servers });
    const result = await mcp.sync(servers);
    return { ok: Boolean(result.repowise?.ok), status: mcp.status(), result };
  });

  ipc.handle('repowise:serve', async (_e, payload) => {
    const projectDir = projectOf(payload);
    const res = await repowise.serve(projectDir);
    if (res.url) await shell.openExternal(res.url);
    return res;
  });

  ipc.handle('repowise:stopServe', (_e, payload) => repowise.stopServe(projectOf(payload)));
}
