/**
 * IPC: вложения чата, слэш-команды и упоминания файлов (CC7.7–CC7.9), чекпоинты и откат (CC6.1),
 * рабочие папки чата (CW1.2, ADR 0045). Перенесено из main.js без изменения поведения (ADR 0142).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BrowserWindow, dialog, shell } from 'electron';
import { saveImage, uploadsRoot } from '../lib/attachments.js';
import { rewindPlan, rewindFiles, checkpointTurns } from '../lib/checkpoints.js';
import { BUILTIN_COMMANDS, listCustomCommands, expandTemplate, searchFiles, promptArgs } from '../lib/commands.js';
import { loadSettings, saveSettings, dataDir } from '../lib/config.js';
import { packageDirs } from '../lib/packages.js';
import { acquireProject } from '../lib/project-lock.js';
import { removeTree } from '../lib/remove-tree.js';
import { getSession, saveSession, setSessionDirs, setSessionKind } from '../lib/sessions.js';
import { listSkills } from '../lib/skills.js';
import { normalizeRoots } from '../lib/workroots.js';

/** @param {import('electron').IpcMain} ipc @param {import('../app-context.js').AppContext} ctx */
export function register(ipc, ctx) {
  const { audit, isTrusted, mcp, packagesFor, runState, getMainWindow } = ctx;
  // ---------- слэш-команды и упоминания файлов (CC7.7–CC7.9) ----------

  ipc.handle('commands:list', (_e, projectDir) => {
    const dir = projectDir || loadSettings().projectDir;
    const trusted = isTrusted(dir);
    const custom = listCustomCommands(dir, dataDir(), { includeProject: trusted, extraDirs: packageDirs(packagesFor(dir), 'commands') }).map(({ name, description, argumentHint, source }) => ({
      name,
      description,
      argumentHint,
      source,
    }));
    const taken = new Set([...BUILTIN_COMMANDS.map((c) => c.name), ...custom.map((c) => c.name.toLowerCase())]);
    const skills = listSkills(dir, { includeProject: trusted, extraDirs: packageDirs(packagesFor(dir), 'skills') })
      .filter((skill) => /^[a-z0-9][a-z0-9_-]*$/i.test(skill.name) && !taken.has(skill.name.toLowerCase()))
      .map((skill) => ({ name: skill.name, description: skill.description || 'навык', argumentHint: '<задача>', source: 'skill' }));
    const customNames = new Set(custom.map((c) => c.name.toLowerCase()));
    // /commit и /review можно заменить своей командой (ADR 0059).
    const builtins = BUILTIN_COMMANDS.filter((c) => !(c.overridable && customNames.has(c.name)));
    // Промпты MCP-серверов (CC9.4, ADR 0071): /mcp__сервер__промпт.
    const prompts = mcp.listPrompts().map((p) => ({
      name: p.command,
      description: p.description || `промпт ${p.name} сервера ${p.server}`,
      argumentHint: p.arguments.map((a) => (a.required ? `<${a.name}>` : `[${a.name}]`)).join(' '),
      source: 'mcp',
    }));
    return [...builtins.map((c) => ({ ...c, source: 'builtin' })), ...custom, ...skills, ...prompts];
  });

  /** Своя команда или навык → текст запроса агенту. */
  ipc.handle('commands:expand', async (_e, payload = {}) => {
    const dir = payload.projectDir || loadSettings().projectDir;
    const name = String(payload.name || '').toLowerCase();
    // Промпт MCP (CC9.4): сервер собирает текст запроса из аргументов.
    const prompt = mcp.listPrompts().find((p) => p.command.toLowerCase() === name);
    if (prompt) {
      try {
        return { ok: true, source: 'mcp', prompt: await mcp.getPrompt(prompt.command, promptArgs(prompt.arguments, payload.args)) };
      } catch (err) {
        return { ok: false, error: err?.message || String(err) };
      }
    }
    const trusted = isTrusted(dir);
    const custom = listCustomCommands(dir, dataDir(), { includeProject: trusted, extraDirs: packageDirs(packagesFor(dir), 'commands') }).find((c) => c.name.toLowerCase() === name);
    if (custom) return { ok: true, prompt: expandTemplate(custom.body, payload.args), source: custom.source };
    const skill = listSkills(dir, { includeProject: trusted, extraDirs: packageDirs(packagesFor(dir), 'skills') }).find((s) => s.name.toLowerCase() === name);
    if (skill) {
      const task = String(payload.args || '').trim();
      return {
        ok: true,
        source: 'skill',
        prompt: `Используй навык «${skill.name}»: загрузи его инструментом load_skill и действуй по нему.${task ? `\n\nЗадача: ${task}` : ''}`,
      };
    }
    return { ok: false, error: `Команда /${payload.name} не найдена` };
  });

  /** Ресурсы MCP для подсказки `@сервер:uri` (CC9.3). */
  ipc.handle('mcp:resources', () => mcp.listResources().map(({ server, uri, name, description, mimeType }) => ({ server, uri, name, description, mimeType })));

  ipc.handle('files:search', (_e, payload = {}) => {
    const dir = payload.projectDir || loadSettings().projectDir;
    if (!dir) return [];
    return searchFiles(dir, payload.query, { limit: 20 });
  });

  // ---------- вложения ----------

  ipc.handle('attachments:add', (_e, payload) => {
    try {
      const { projectDir, sessionId, paths } = payload || {};
      return { ok: true, ...saveFromPaths({ projectDir, sessionId, paths }) };
    } catch (err) {
      return { ok: false, error: err?.message || String(err), entries: [], errors: [] };
    }
  });

  ipc.handle('attachments:addImage', (_e, payload) => {
    try {
      const { projectDir, sessionId, name, dataUrl } = payload || {};
      return { ok: true, entry: saveImage({ projectDir, sessionId, name, dataUrl }) };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  ipc.handle('attachments:pick', async (_e, payload) => {
    const { projectDir, sessionId } = payload || {};
    const result = await dialog.showOpenDialog(getMainWindow(), {
      properties: ['openFile', 'multiSelections'],
      title: 'Прикрепить файлы',
      filters: [
        { name: 'Все файлы', extensions: ['*'] },
        { name: 'Документы', extensions: ['pdf', 'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'txt', 'md', 'csv'] },
        { name: 'Архивы', extensions: ['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz'] },
        { name: 'Изображения', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'] },
      ],
    });
    if (result.canceled || !result.filePaths.length) return { ok: true, entries: [], errors: [] };
    try {
      return { ok: true, ...saveFromPaths({ projectDir, sessionId, paths: result.filePaths }) };
    } catch (err) {
      return { ok: false, error: err?.message || String(err), entries: [], errors: [] };
    }
  });

  ipc.handle('attachments:remove', (_e, payload) => {
    const { projectDir, path: target } = payload || {};
    if (!projectDir || !target) return { ok: false, error: 'нет пути' };
    const full = path.resolve(projectDir, target);
    const rel = path.relative(uploadsRoot(projectDir), full);
    // Удалять можно только внутри папки вложений: иначе агент сотрёт файлы проекта.
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      return { ok: false, error: 'путь вне папки вложений' };
    }
    try {
      removeTree(full);
      fs.rmSync(`${full}.txt`, { force: true });
      fs.rmSync(`${full}.index.txt`, { force: true });
      removeTree(`${full}.extracted`);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  ipc.handle('attachments:open', async (_e, payload) => {
    const { projectDir, path: target } = payload || {};
    if (!projectDir || !target) return false;
    const full = path.resolve(projectDir, target);
    const rel = path.relative(projectDir, full);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return false;
    await shell.openPath(full);
    return true;
  });

  // ---------- чекпоинты и откат (CC6.1) ----------

  ipc.handle('checkpoints:turns', (_e, sessionId) => (sessionId ? checkpointTurns(dataDir(), sessionId) : []));

  /** Что вернёт откат к сообщению: файлы и меняются ли они с тех пор. */
  ipc.handle('checkpoints:plan', (_e, payload = {}) => {
    const session = payload.sessionId ? getSession(payload.sessionId) : null;
    if (!session) return { ok: false, error: 'Чат не найден' };
    const turn = Number(payload.turn);
    const message = session.messages?.[turn];
    if (message?.role !== 'user') return { ok: false, error: 'Откат возможен только к сообщению пользователя' };
    return {
      ok: true,
      text: message.display || message.content || '',
      later: session.messages.length - turn,
      files: rewindPlan(dataDir(), session.id, turn).map((f) => ({ ...f, file: path.relative(session.projectDir || '', f.file) || f.file })),
    };
  });

  /**
   * Откат к сообщению пользователя: `code` — файлы, `conversation` — история
   * (сообщение и всё после него удаляются, текст возвращается в поле ввода), `both`.
   */
  ipc.handle('checkpoints:rewind', (event, payload = {}) => {
    const state = runState(BrowserWindow.fromWebContents(event.sender));
    if (state.controller) return { ok: false, error: 'Агент работает — остановите его перед откатом' };
    const session = payload.sessionId ? getSession(payload.sessionId) : null;
    if (!session) return { ok: false, error: 'Чат не найден' };
    const turn = Number(payload.turn);
    const message = session.messages?.[turn];
    if (message?.role !== 'user') return { ok: false, error: 'Откат возможен только к сообщению пользователя' };
    const mode = ['code', 'conversation', 'both'].includes(payload.mode) ? payload.mode : 'both';
    const lock = acquireProject(session.projectDir, { label: 'откат' });
    if (!lock.ok) return { ok: false, busy: true, error: lock.error };
    try {
      let files = { restored: [], failed: [] };
      if (mode !== 'conversation') files = rewindFiles(dataDir(), session.id, turn);
      if (mode !== 'code') {
        session.messages = session.messages.slice(0, turn);
        saveSession(session);
      }
      audit({ at: new Date().toISOString(), tool: 'rewind', source: 'user', cls: 'write', subject: `ход ${turn}`, mode, decision: 'allow', restored: files.restored.length });
      return { ok: true, mode, text: message.display || message.content || '', messages: session.messages, ...files };
    } finally {
      lock.release();
    }
  });

  /* ---------- рабочие папки чата (CW1.2, ADR 0045) ---------- */

  function sessionDirsView(sessionId) {
    const session = sessionId ? getSession(sessionId) : null;
    const projectDir = session?.projectDir || loadSettings().projectDir;
    return {
      ok: true,
      roots: normalizeRoots(projectDir, (session?.extraDirs || []).filter((d) => fs.existsSync(d))),
      missing: (session?.extraDirs || []).filter((d) => !fs.existsSync(d)),
    };
  }

  ipc.handle('session:dirs', (_e, sessionId) => sessionDirsView(sessionId));

  /** «Код / Задача» (CW1.1, ADR 0046). Без чата — значение по умолчанию для новых. */
  ipc.handle('session:setKind', (_e, payload = {}) => {
    const kind = payload.kind === 'task' ? 'task' : 'code';
    if (payload.sessionId && getSession(payload.sessionId)) {
      setSessionKind(payload.sessionId, kind);
      return { ok: true, kind, scope: 'session' };
    }
    saveSettings({ defaultKind: kind });
    return { ok: true, kind, scope: 'default' };
  });
  ipc.handle('session:kind', (_e, sessionId) => {
    const session = sessionId ? getSession(sessionId) : null;
    return { kind: session?.kind || (loadSettings().defaultKind === 'task' ? 'task' : 'code'), sessionId: session?.id || null };
  });

  /** Добавить папку к чату: выбор в системном диалоге — путь из окна не принимается. Расширяет доступ агента — admin. */
  ipc.handle('session:addDir', async (event, sessionId) => {
    const session = sessionId ? getSession(sessionId) : null;
    if (!session) return { ok: false, error: 'Сначала начните чат' };
    const window = BrowserWindow.fromWebContents(event.sender);
    const picked = await dialog.showOpenDialog(window, { title: 'Папка для этого чата', properties: ['openDirectory', 'multiSelections'] });
    if (picked.canceled || !picked.filePaths.length) return { ok: false, cancelled: true };
    const home = os.homedir();
    const bad = picked.filePaths.find((d) => path.resolve(d) === path.parse(path.resolve(d)).root || path.resolve(d) === home);
    if (bad) return { ok: false, error: `Нельзя дать доступ ко всему диску или домашней папке: ${bad}` };
    setSessionDirs(session.id, [...(session.extraDirs || []), ...picked.filePaths]);
    audit({ at: new Date().toISOString(), tool: 'session:addDir', source: 'user', cls: 'read', subject: picked.filePaths.join(', '), decision: 'allow' });
    return sessionDirsView(session.id);
  });

  ipc.handle('session:removeDir', (_e, payload = {}) => {
    const session = payload.sessionId ? getSession(payload.sessionId) : null;
    if (!session) return { ok: false, error: 'Нет чата' };
    setSessionDirs(session.id, (session.extraDirs || []).filter((d) => path.resolve(d) !== path.resolve(String(payload.dir || ''))));
    return sessionDirsView(session.id);
  });
}
