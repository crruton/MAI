/**
 * IPC: выбор папки проекта, сессии чатов (список, создание, форк, экспорт и импорт), ветка git,
 * прямая команда оболочки. Перенесено из main.js без изменения поведения (ADR 0142).
 */
import fs from 'node:fs';
import path from 'node:path';
import { BrowserWindow, dialog } from 'electron';
import { requireRole } from '../lib/auth.js';
import { loadSettings, saveSettings } from '../lib/config.js';
import { currentBranch } from '../lib/git-guard.js';
import { checkCommand } from '../lib/guardrails.js';
import { retirePluginHosts } from '../lib/plugin-host.js';
import { createSession, getSession, listSessions, saveSession, renameSession, forkSession, importSession } from '../lib/sessions.js';
import { execute as executeShell } from '../lib/tools/shell.js';

// Каналы домена: объявляются при загрузке, регистрируются в register() через guardIpc.
const handlers = [];
const handle = (channel, fn) => handlers.push([channel, fn]);
// Контекст main-процесса (ADR 0142): задаётся в register() до регистрации каналов.
let audit, getMainWindow, removeSessionFully;

// ---------- проект ----------

handle('project:pick', async () => {
  requireRole('developer');
  const result = await dialog.showOpenDialog(getMainWindow(), { properties: ['openDirectory'] });
  if (result.canceled || !result.filePaths[0]) return null;
  // Процесс плагинов старого проекта держит его папку (cwd): останавливаем после текущих вызовов.
  retirePluginHosts();
  // Просто папка — без проекта Cowork (ADR 0065).
  saveSettings({ projectDir: result.filePaths[0], activeProject: null });
  return result.filePaths[0];
});

// ---------- рабочие копии для чатов (CC11.5, ADR 0076) ----------

// ---------- сессии ----------

// Фильтр по проекту и поиск по тексту (CC6.6, CC6.7).
handle('sessions:list', (_e, options) => listSessions(options && typeof options === 'object' ? { projectDir: String(options.projectDir || ''), query: String(options.query || '').slice(0, 200) } : {}));
handle('sessions:get', (_e, id) => getSession(id));
handle('sessions:create', (_e, data) => createSession(data || {}));
/** Удаление чата вместе с вложениями и чекпоинтами. */

handle('sessions:delete', (_e, id) => removeSessionFully(id));

// Переименование и форк (CC6.8, CC6.5, ADR 0073).
handle('sessions:rename', (_e, payload = {}) => {
  const session = renameSession(payload.id, payload.title);
  return session ? { ok: true, title: session.title } : { ok: false, error: 'Нет такого чата или пустое имя' };
});
handle('sessions:fork', (_e, payload = {}) => {
  const session = forkSession(payload.id, { upTo: Number.isInteger(payload.upTo) ? payload.upTo : null });
  return session ? { ok: true, id: session.id, title: session.title } : { ok: false, error: 'Нет такого чата' };
});

// Ветка git для статусной строки (CC7.12).
handle('git:branch', (_e, projectDir) => {
  try {
    return currentBranch(String(projectDir || loadSettings().projectDir || '')) || '';
  } catch {
    return '';
  }
});

// `!команда` (CC7.10, ADR 0074): пользователь сам запускает команду в папке проекта,
// без модели; вывод — в историю чата, агент увидит его следующим ходом.
// Guardrails действуют и здесь. Только admin: это выполнение на машине.
handle('shell:direct', async (event, payload = {}) => {
  const command = String(payload.command || '').trim();
  const session = getSession(payload.sessionId);
  if (!command) return { ok: false, error: 'Пустая команда' };
  if (!session) return { ok: false, error: 'Нет такого чата' };
  const projectDir = session.projectDir || loadSettings().projectDir;
  if (!projectDir || !fs.existsSync(projectDir)) return { ok: false, error: 'Сначала выберите папку проекта' };
  const guard = checkCommand(command, { guardrails: loadSettings().guardrails });
  if (!guard.allowed) return { ok: false, error: `Guardrails заблокировали команду: ${guard.reason}` };
  const output = await executeShell(command, projectDir, {});
  audit({ at: new Date().toISOString(), tool: 'shell:direct', source: 'user', cls: 'exec', subject: command.slice(0, 300), decision: 'allow' });
  const fresh = getSession(session.id);
  fresh.messages.push({
    role: 'user',
    content: `Я сам выполнил команду в папке проекта (без тебя), вот вывод — учти его:\n\n${output}`,
    display: `!${command}\n\n${output.length > 4000 ? `${output.slice(0, 4000)}\n…` : output}`,
    direct: true,
  });
  if (!fresh.title || fresh.title === 'Новый чат') fresh.title = `!${command}`.slice(0, 60);
  saveSession(fresh);
  return { ok: true, output };
});

// Экспорт и импорт чата файлом (CC6.9): JSON с историей, без чекпоинтов и вложений.
handle('sessions:exportFile', async (event, id) => {
  const session = getSession(id);
  if (!session) return { ok: false, error: 'Нет такого чата' };
  const safe = String(session.title || 'chat').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 60);
  const { canceled, filePath } = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), {
    title: 'Сохранить чат',
    defaultPath: `${safe}.mai-chat.json`,
    filters: [{ name: 'Чат MAI', extensions: ['json'] }],
  });
  if (canceled || !filePath) return { ok: false, canceled: true };
  const { run: _run, permissionRules: _rules, ...rest } = session;
  fs.writeFileSync(filePath, JSON.stringify({ format: 'mai-chat', version: 1, exportedAt: new Date().toISOString(), session: rest }, null, 2), 'utf8');
  return { ok: true, path: filePath };
});
handle('sessions:importFile', async (event) => {
  const { canceled, filePaths } = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
    title: 'Открыть чат',
    properties: ['openFile'],
    filters: [{ name: 'Чат MAI', extensions: ['json'] }],
  });
  if (canceled || !filePaths?.[0]) return { ok: false, canceled: true };
  try {
    if (fs.statSync(filePaths[0]).size > 50 * 1024 * 1024) throw new Error('Файл больше 50 МБ');
    const session = importSession(JSON.parse(fs.readFileSync(filePaths[0], 'utf8')));
    return { ok: true, id: session.id, title: session.title };
  } catch (err) {
    return { ok: false, error: `Не удалось импортировать: ${err?.message || err}` };
  }
});

/** @param {import('electron').IpcMain} ipc @param {import('../app-context.js').AppContext} ctx */
export function register(ipc, ctx) {
  ({ audit, getMainWindow, removeSessionFully } = ctx);
  for (const [channel, fn] of handlers) ipc.handle(channel, fn);
}
