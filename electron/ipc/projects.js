/**
 * IPC: рабочие копии (CC11.5, ADR 0076), доверие к папке (ADR 0028), песочницы проектов,
 * проекты (CW1.5, ADR 0065), результаты задачи (CW2.6, ADR 0047).
 * Перенесено из main.js без изменения поведения (ADR 0142).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { BrowserWindow, dialog, shell } from 'electron';
import { loadSettings, saveSettings, dataDir } from '../lib/config.js';
import { requireAdmin, requireRole } from '../lib/auth.js';
import { setTrust, removeTrust, listTrust, inspectProject } from '../lib/trust.js';
import { repoRoot, realPath, createWorktree, listWorktrees, removeWorktree, worktreeId } from '../lib/worktree.js';
import { createWorkspace, listWorkspaces, sandboxRoot } from '../lib/workspace.js';
import { sessionResults, previewResult, resultFile } from '../lib/results.js';
import { retirePluginHosts } from '../lib/plugin-host.js';

const worktreesDir = () => path.join(dataDir(), 'worktrees');

// Каналы домена: объявляются при загрузке, регистрируются в register() через guardIpc.
const handlers = [];
const handle = (channel, fn) => handlers.push([channel, fn]);
// Контекст main-процесса (ADR 0142): задаётся в register() до регистрации каналов.
let audit, mcp, mcpConfigs, isTrusted, projectTrust, projectStore;

handle('worktree:list', (_e, projectDir) => {
  const repo = repoRoot(String(projectDir || loadSettings().projectDir || ''));
  if (!repo) return { ok: false, error: 'Папка проекта — не git-репозиторий с коммитами' };
  const ours = realPath(worktreesDir());
  return { ok: true, repo, items: listWorktrees(repo).map((w) => ({ ...w, ours: w.dir.startsWith(ours) })) };
});

/** Новая копия на ветке `mai/wt-<имя>` и переход в неё: новый чат работает там. */
handle('worktree:create', (_e, payload = {}) => {
  const source = String(payload.projectDir || loadSettings().projectDir || '');
  const repo = repoRoot(source);
  if (!repo) return { ok: false, error: 'Папка проекта — не git-репозиторий с коммитами' };
  const id = worktreeId(payload.name) || `wt-${crypto.randomBytes(3).toString('hex')}`;
  try {
    const wt = createWorktree({ repo, baseDir: path.join(worktreesDir(), path.basename(repo)), id, branchPrefix: 'mai/wt-' });
    // Копия доверенного репозитория — того же доверия: код в ней тот же.
    if (isTrusted(repo)) setTrust(dataDir(), wt.dir, 'trusted');
    const dir = path.join(wt.dir, path.relative(repo, realPath(source)));
    retirePluginHosts();
    saveSettings({ projectDir: dir, activeProject: null });
    audit({ at: new Date().toISOString(), tool: 'worktree:create', source: 'user', cls: 'write', subject: `${wt.branch} ← ${repo}`, decision: 'allow' });
    return { ok: true, dir, branch: wt.branch, repo };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
});

handle('worktree:open', (_e, dir) => {
  const target = realPath(String(dir || ''));
  if (!fs.existsSync(target)) return { ok: false, error: 'Папки нет' };
  retirePluginHosts();
  saveSettings({ projectDir: target, activeProject: null });
  return { ok: true, dir: target };
});

/** Убрать копию: несохранённое коммитится в её ветку, ветка остаётся. Основную папку — нельзя. */
handle('worktree:remove', (_e, payload = {}) => {
  const repo = repoRoot(String(payload.repo || ''));
  const dir = realPath(String(payload.dir || ''));
  const item = repo ? listWorktrees(repo).find((w) => w.dir === dir) : null;
  if (!item || item.main) return { ok: false, error: 'Это не рабочая копия этого репозитория' };
  try {
    removeWorktree({ repo, dir, branch: item.branch }, { keepBranch: true });
    removeTrust(dataDir(), dir);
    if (realPath(loadSettings().projectDir || '') === dir) saveSettings({ projectDir: repo, activeProject: null });
    return { ok: true, branch: item.branch };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
});

// ---------- доверие к папке (ADR 0028) ----------

handle('trust:get', (_e, projectDir) => {
  const dir = projectDir || loadSettings().projectDir;
  return { projectDir: dir, ...projectTrust(dir), found: inspectProject(dir) };
});

/**
 * Доверить папку может только admin: это включает исполнение её кода.
 * «Ограниченно» доступно всем — это только сужает возможности.
 */
handle('trust:set', async (_e, payload) => {
  const { projectDir, state } = payload || {};
  if (state === 'trusted') requireAdmin();
  const result = setTrust(dataDir(), projectDir, state);
  // MCP проекта подключается или отключается сразу.
  await mcp.sync(mcpConfigs(loadSettings().projectDir)).catch(() => {});
  return { ok: true, projectDir, ...result, found: inspectProject(projectDir) };
});

handle('trust:list', () => listTrust(dataDir()));

handle('trust:remove', async (_e, projectDir) => {
  requireAdmin();
  const result = removeTrust(dataDir(), projectDir);
  await mcp.sync(mcpConfigs(loadSettings().projectDir)).catch(() => {});
  return { ok: true, projectDir, ...result };
});

// ---------- песочницы проектов ----------

handle('workspace:root', () => sandboxRoot());
handle('workspace:list', () => listWorkspaces());
handle('workspace:create', async (_e, payload) => {
  requireRole('developer');
  try {
    const result = createWorkspace(payload || {});
    saveSettings({ projectDir: result.projectDir });
    return { ok: true, ...result };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
});

handle('projects:list', () => ({ projects: projectStore().list(), active: loadSettings().activeProject || null }));
/** Выбор папки для проекта в системном диалоге: путь из окна только из этого диалога. */
handle('projects:pickDir', async (event) => {
  const picked = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), { properties: ['openDirectory'] });
  return picked.canceled ? null : picked.filePaths[0] || null;
});
handle('projects:save', (_e, payload = {}) => {
  try {
    const project = projectStore().save(payload);
    audit({ at: new Date().toISOString(), tool: 'projects:save', source: 'user', cls: 'write', subject: `${project.name} · ${project.primaryDir}`, decision: 'allow' });
    return { ok: true, project };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
});
handle('projects:remove', (_e, id) => {
  projectStore().remove(String(id));
  if (loadSettings().activeProject === id) saveSettings({ activeProject: null });
  return { ok: true };
});
/** Открыть проект: основная папка становится текущей, новые чаты — с его папками, видом и инструкциями. */
handle('projects:activate', (_e, id) => {
  const project = id ? projectStore().get(String(id)) : null;
  if (id && !project) return { ok: false, error: 'Проект не найден' };
  retirePluginHosts();
  saveSettings(project ? { projectDir: project.primaryDir, activeProject: project.id } : { activeProject: null });
  return { ok: true, project };
});

/* ---------- результаты задачи (CW2.6, ADR 0047) ---------- */

handle('results:list', (_e, sessionId) => (sessionId ? sessionResults(dataDir(), sessionId) : []));
handle('results:preview', (_e, payload = {}) => {
  try {
    return { ok: true, ...previewResult(dataDir(), payload.sessionId, payload.file) };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
});
/** Открыть программой по умолчанию — только документ или картинку из результатов этого чата. */
handle('results:open', async (_e, payload = {}) => {
  try {
    const item = resultFile(dataDir(), payload.sessionId, payload.file);
    if (!item.openable) return { ok: false, error: 'Такой файл не открывается из приложения — «Показать в папке»' };
    const error = await shell.openPath(item.file);
    return error ? { ok: false, error } : { ok: true };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
});
handle('results:show', (_e, payload = {}) => {
  try {
    const item = resultFile(dataDir(), payload.sessionId, payload.file);
    shell.showItemInFolder(item.status === 'deleted' ? path.dirname(item.file) : item.file);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
});

/** @param {import('electron').IpcMain} ipc @param {import('../app-context.js').AppContext} ctx */
export function register(ipc, ctx) {
  ({ audit, mcp, mcpConfigs, isTrusted, projectTrust, projectStore } = ctx);
  for (const [channel, fn] of handlers) ipc.handle(channel, fn);
}
