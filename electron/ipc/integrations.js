/**
 * IPC: Multica, Docker-песочницы, MCP-серверы, каталог коннекторов (CW3.1, ADR 0052).
 * Перенесено из main.js без изменения поведения (ADR 0142).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireAdmin, requireRole } from '../lib/auth.js';
import { loadSettings, saveSettings, dataDir } from '../lib/config.js';
import { listConnectors, connectorServerConfig } from '../lib/connectors.js';
import * as sandbox from '../lib/container.js';
import * as infra from '../lib/infra.js';
import { localConnectors } from '../lib/local-connectors.js';
import { catalogDir, CATALOG } from '../lib/marketplace.js';
import * as multica from '../lib/multica.js';
import * as repowise from '../lib/repowise.js';
import { updateLocalMcp } from '../lib/settings-levels.js';

/** Папка electron/ — как __dirname в main.js. */
const __dirname = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Каналы домена: объявляются при загрузке, регистрируются в register() через guardIpc.
const handlers = [];
const handle = (channel, fn) => handlers.push([channel, fn]);
// Контекст main-процесса (ADR 0142): задаётся в register() до регистрации каналов.
let audit, isTrusted, mcp, mcpConfigs, projectOf, managed, marketplaces, mcpSources, needTrust, projectMcpConfig, teamProfile, multicaTarget;

// ---------- Multica ----------

handle('multica:status', () => multica.status());
handle('multica:install', () => {
  requireAdmin();
  return multica.installCli();
});

handle('multica:auth', () => multica.authStatus(multicaTarget()));
handle('multica:issues', (_e, limit) => multica.listIssues(limit || 30, multicaTarget()));
handle('multica:target', (_e, projectDir) => multicaTarget(projectDir));
handle('multica:projectLink', (_e, projectDir) => multica.projectLink(multicaTarget(projectDir)));
handle('multica:workspaces', () => multica.listWorkspaces());
handle('multica:projects', (_e, workspaceId) => multica.listProjects({ workspaceId: workspaceId || multicaTarget().workspaceId }));
handle('multica:setTarget', (_e, payload) => {
  requireRole('lead');
  const dir = payload?.projectDir || loadSettings().projectDir;
  if (!dir) throw new Error('Не выбрана папка проекта');
  if (!isTrusted(dir)) return needTrust(dir) || { ok: false, error: 'Папка проекта не доверена: настройки Multica в неё не записываются' };
  return multica.saveProjectTarget(dir, { workspaceId: payload?.workspaceId, projectId: payload?.projectId }, { scope: payload?.scope || 'project' });
});
/** Каталог для отдачи навыков: подключённый в /packages по имени или корень MAI из исходников. */
function skillCatalogRoot(name) {
  if (name) {
    const market = marketplaces().find((m) => m.name === name);
    if (!market) throw new Error(`Каталог «${name}» не подключён в /packages`);
    return catalogDir(market, dataDir());
  }
  const own = path.join(__dirname, '..');
  if (fs.existsSync(path.join(own, CATALOG))) return own;
  const first = marketplaces()[0];
  if (!first) throw new Error('Нет каталога: подключите его в /packages → «Каталоги»');
  return catalogDir(first, dataDir());
}
// Навыки каталога → Multica MAI (E1.8, ADR 0113).
handle('multica:pushSkills', (_e, payload) => {
  requireRole('lead');
  const names = Array.isArray(payload?.names) ? payload.names.map(String) : [];
  return multica.pushCatalogSkills(skillCatalogRoot(payload?.market), multicaTarget(payload?.projectDir), { names, prune: Boolean(payload?.prune), dryRun: Boolean(payload?.dryRun) });
});
handle('multica:syncDocs', (_e, projectDir) => {
  requireRole('developer');
  const dir = projectDir || loadSettings().projectDir;
  return multica.syncOpenSpec(dir, multicaTarget(dir));
});
// Статусы Multica → галочки в openspec/changes/*/tasks.md (F14, ADR 0089).
handle('multica:pullStatuses', (_e, projectDir) => {
  requireRole('developer');
  const dir = projectDir || loadSettings().projectDir;
  return multica.pullStatuses(dir, { target: multicaTarget(dir) });
});
// Состав workspace из профиля команды (E2.4, ADR 0136): dryRun — план, иначе приглашения и squads.
handle('multica:roster', (_e, payload = {}) => {
  requireRole('admin');
  const dir = payload.projectDir || loadSettings().projectDir;
  const desired = teamProfile().multica || {};
  if (!desired.members?.length && !desired.projects?.length && !desired.squads?.length) return { ok: false, error: 'в профиле команды нет multica.members, projects или squads' };
  return multica.applyRoster(desired, { target: multicaTarget(dir), dryRun: payload.dryRun !== false });
});

// ---------- Docker-песочницы ----------

handle('sandbox:status', () => sandbox.dockerStatus());
handle('sandbox:list', () => sandbox.listContainers());
handle('sandbox:start', (_e, payload) => {
  requireAdmin();
  return sandbox.startContainer(payload || {});
});
handle('sandbox:stop', (_e, payload) => {
  requireAdmin();
  return sandbox.stopContainer(payload?.name, { remove: payload?.remove !== false });
});
handle('sandbox:logs', (_e, payload) => sandbox.containerLogs(payload?.name, payload?.lines || 200));
handle('sandbox:exec', (_e, payload) => {
  requireAdmin();
  return sandbox.execInContainer(payload?.name, payload?.command);
});

// ---------- MCP ----------

handle('mcp:status', () => mcp.status());
handle('mcp:configs', (_e, projectDir) => mcpConfigs(projectDir));
handle('mcp:scopes', (_e, projectDir) => Object.fromEntries(mcpSources(projectDir).map(({ name, scope }) => [name, scope])));
/** Личный MCP-сервер проекта (CC9.5): .mai-code/mcp.local.json, только доверенная папка. */
handle('mcp:saveLocal', async (_e, payload = {}) => {
  const dir = payload.projectDir || loadSettings().projectDir;
  const name = String(payload.name || '').trim();
  if (!dir || !isTrusted(dir)) return { ok: false, error: 'Папка не доверена — локальные MCP-серверы не сохраняются' };
  if (!/^[\w.-]{1,64}$/.test(name)) return { ok: false, error: 'Неверное имя сервера' };
  updateLocalMcp(dir, name, payload.config || null);
  const result = payload.config ? await mcp.connect(name, payload.config) : (await mcp.disconnect(name), { ok: true });
  return { ok: true, connect: result };
});
handle('mcp:sync', async (_e, projectDir) => {
  const settings = loadSettings();
  return mcp.sync(mcpConfigs(projectDir || settings.projectDir));
});
handle('mcp:connect', async (_e, name, projectDir) => {
  const config = mcpConfigs(projectDir)[name];
  if (!config) return { ok: false, error: 'Сервер не найден в настройках' };
  return mcp.connect(name, config);
});
handle('mcp:login', async (_e, name, projectDir) => {
  const config = mcpConfigs(projectDir)[name];
  if (!config) return { ok: false, error: 'Сервер не найден в настройках' };
  const result = await mcp.login(name, config);
  audit({ at: new Date().toISOString(), type: 'mcp_login', server: name, ok: result.ok });
  return result;
});
handle('mcp:logout', (_e, name) => mcp.logout(name));

/* ---------- каталог коннекторов (CW3.1, ADR 0052) ---------- */

function connectorCatalog() {
  const org = managed();
  return listConnectors({ managed: org.connectors, onlyManaged: org.onlyManagedConnectors });
}

handle('connectors:list', () => {
  const servers = loadSettings().mcpServers || {};
  const status = mcp.status();
  return connectorCatalog().map((c) => {
    const name = Object.keys(servers).find((n) => servers[n]?.connector === c.id);
    const st = name ? status.find((s) => s.name === name) : null;
    return { ...c, installed: Boolean(name), server: name || null, status: st?.status || (name ? 'не подключён' : ''), loggedIn: Boolean(st?.loggedIn) };
  });
});

/** Локальные коннекторы (CW3.3, ADR 0072): проверки параллельно, у каждой свой предел. */
const settle = (fn, ms) => Promise.race([Promise.resolve().then(fn).catch((err) => ({ error: err?.message || String(err) })), new Promise((r) => setTimeout(() => r(null), ms))]);
handle('connectors:local', async () => {
  const settings = loadSettings();
  const [rw, mc, inf] = await Promise.all([settle(() => repowise.detect(), 8000), settle(() => multica.status(), 8000), settle(() => infra.probe(), 8000)]);
  return localConnectors({ repowise: rw, repowiseEnabled: Boolean(settings.repowise?.enabled), multica: mc, infra: inf, config: settings.infra || {} });
});

/** Включить/выключить локальный коннектор здесь же. Только admin. */
handle('connectors:localToggle', (_e, payload = {}) => {
  if (payload.id !== 'repowise') return { ok: false, error: 'Этот сервис включается в своей настройке' };
  const settings = loadSettings();
  saveSettings({ repowise: { ...(settings.repowise || {}), enabled: payload.enabled === true } });
  audit({ at: new Date().toISOString(), tool: 'connectors:localToggle', source: 'user', cls: 'external', subject: `repowise → ${payload.enabled === true ? 'on' : 'off'}`, decision: 'allow' });
  return { ok: true };
});

/** Подключить из каталога: запись в mcpServers, для OAuth — сразу вход в браузере. Только admin. */
handle('connectors:add', async (_e, payload = {}) => {
  const connector = connectorCatalog().find((c) => c.id === payload.id);
  if (!connector) return { ok: false, error: 'Нет такого коннектора в каталоге' };
  let config;
  try {
    config = connectorServerConfig(connector, { token: payload.token });
  } catch (err) {
    return { ok: false, error: err.message };
  }
  const settings = loadSettings();
  saveSettings({ mcpServers: { ...(settings.mcpServers || {}), [connector.id]: config } });
  audit({ at: new Date().toISOString(), tool: 'connectors:add', source: 'user', cls: 'external', subject: `${connector.id} ← ${connector.url}`, decision: 'allow' });
  const fresh = mcpConfigs(settings.projectDir)[connector.id] || config;
  let result = await mcp.connect(connector.id, fresh);
  if (!result.ok && result.needsAuth && connector.auth === 'oauth') result = await mcp.login(connector.id, fresh);
  return result.ok ? { ok: true, tools: result.tools } : { ok: false, error: result.error, saved: true };
});

handle('connectors:remove', async (_e, id) => {
  const settings = loadSettings();
  const servers = { ...(settings.mcpServers || {}) };
  const name = Object.keys(servers).find((n) => servers[n]?.connector === id);
  if (!name) return { ok: false, error: 'Коннектор не подключён' };
  delete servers[name];
  saveSettings({ mcpServers: servers });
  await mcp.logout(name);
  return { ok: true };
});
handle('mcp:remove', async (_e, name, projectDir) => {
  const settings = loadSettings();
  const dir = projectDir || settings.projectDir;
  if (dir && isTrusted(dir) && projectMcpConfig(dir, 'mcp.local.json')[name]) updateLocalMcp(dir, name, null);
  const servers = { ...(settings.mcpServers || {}) };
  delete servers[name];
  saveSettings({ mcpServers: servers });
  await mcp.disconnect(name);
  return true;
});

/** @param {import('electron').IpcMain} ipc @param {import('../app-context.js').AppContext} ctx */
export function register(ipc, ctx) {
  ({ audit, isTrusted, mcp, mcpConfigs, projectOf, managed, marketplaces, mcpSources, needTrust, projectMcpConfig, teamProfile, multicaTarget } = ctx);
  for (const [channel, fn] of handlers) ipc.handle(channel, fn);
}
