/**
 * IPC: память проекта и глобальная (CC4.3), артефакты проекта.
 * Перенесено из main.js без изменения поведения (ADR 0142).
 */
import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, dialog, shell } from 'electron';
import { listArtifacts, readArtifact, writeArtifact, artifactHistory, readVersion, restoreArtifact, deleteArtifact, diffArtifact, importExisting, searchArtifacts, exportArtifact, stats as artifactStats, artifactsRoot } from '../lib/artifacts.js';
import { requireRole } from '../lib/auth.js';
import { buildExport, fileNameFor, chatToMarkdown, FORMATS } from '../lib/export/index.js';
import { readMemoryState, saveMemory, saveMemoryFile, memoryVersion, restoreMemory } from '../lib/memory.js';

// Каналы домена: объявляются при загрузке, регистрируются в register() через guardIpc.
const handlers = [];
const handle = (channel, fn) => handlers.push([channel, fn]);
// Контекст main-процесса (ADR 0142): задаётся в register() до регистрации каналов.
let projectOf, isTrusted, teamProfile;

// ---------- память ----------

handle('memory:read', (_e, projectDir) => readMemoryState(projectDir));
handle('memory:write', (_e, { file, content, projectDir }) => {
  requireRole('developer');
  return saveMemoryFile(projectOf({ projectDir }), file, content);
});

/** Быстрая запись `# текст` из поля ввода (CC4.3): строка в конец памяти, без дублей. */
handle('memory:append', (_e, payload = {}) => {
  const projectDir = projectOf(payload);
  const scope = payload.scope === 'global' ? 'global' : 'project';
  const text = String(payload.text || '').trim().slice(0, 4000);
  if (!text) return { ok: false, error: 'Пустая запись' };
  const state = readMemoryState(projectDir);
  const current = String(state[scope] || '');
  const line = text.startsWith('- ') ? text : `- ${text}`;
  if (current.includes(text)) return { ok: true, changed: false, scope };
  const separator = current.trim() ? (current.endsWith('\n') ? '' : '\n') : '';
  const result = saveMemory(projectDir, { scope, content: `${current}${separator}${line}\n`, note: 'запись из поля ввода (#)' });
  return { ok: true, changed: true, scope, version: result.version };
});

handle('memory:save', (_e, payload) => {
  requireRole('developer');
  return saveMemory(projectOf(payload), { scope: payload.scope, content: payload.content, note: payload.note });
});

handle('memory:version', (_e, payload) =>
  memoryVersion(projectOf(payload), payload.scope, payload.version),
);

handle('memory:restore', (_e, payload) => {
  requireRole('developer');
  return restoreMemory(projectOf(payload), payload.scope, payload.version);
});

// ---------- артефакты ----------

handle('artifacts:list', (_e, payload) =>
  listArtifacts(projectOf(payload), { kind: payload?.kind || '', query: payload?.query || '' }),
);

handle('artifacts:get', (_e, payload) => readArtifact(projectOf(payload), payload.id));

handle('artifacts:save', (_e, payload) => {
  requireRole('developer');
  const projectDir = projectOf(payload);
  const artifact = writeArtifact(projectDir, payload.artifact || {});
  return { ok: true, artifact, stats: artifactStats(projectDir) };
});

handle('artifacts:history', (_e, payload) => artifactHistory(projectOf(payload), payload.id));

handle('artifacts:version', (_e, payload) =>
  readVersion(projectOf(payload), payload.id, payload.version),
);

handle('artifacts:restore', (_e, payload) => {
  requireRole('developer');
  return restoreArtifact(projectOf(payload), payload.id, payload.version);
});

handle('artifacts:delete', (_e, payload) => {
  requireRole('developer');
  return deleteArtifact(projectOf(payload), payload.id);
});

handle('artifacts:diff', (_e, payload) =>
  diffArtifact(projectOf(payload), payload.id, payload.from, payload.to),
);

handle('artifacts:search', (_e, payload) =>
  searchArtifacts(projectOf(payload), payload.query || ''),
);

handle('artifacts:import', (_e, payload) => {
  requireRole('developer');
  return importExisting(projectOf(payload));
});

handle('artifacts:stats', (_e, payload) => artifactStats(projectOf(payload)));

handle('artifacts:openFolder', async (_e, payload) => {
  const dir = artifactsRoot(projectOf(payload));
  fs.mkdirSync(dir, { recursive: true });
  await shell.openPath(dir);
  return dir;
});

handle('artifacts:export', async (event, payload) => {
  const projectDir = projectOf(payload);
  const artifact = readArtifact(projectDir, payload.id);
  const ext = artifact.kind === 'openapi' ? 'json' : artifact.kind === 'plugin' ? 'js' : artifact.kind === 'diagram' ? 'puml' : 'md';
  const result = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), {
    defaultPath: path.join(projectDir, `${artifact.slug}.${ext}`),
    filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
  });
  if (result.canceled || !result.filePath) return { ok: false, canceled: true };
  exportArtifact(projectDir, payload.id, result.filePath);
  return { ok: true, file: result.filePath };
});

/**
 * Экспорт ответа агента в файл: md, txt, docx, xlsx.
 *
 * Сборка содержимого — в `electron/lib/export`, здесь только диалог сохранения
 * и запись. Форматы не требуют сети и внешних библиотек. См. ADR 0025.
 */
async function saveExport(event, markdown, format, title) {
  const key = String(format || 'md').toLowerCase();
  if (!FORMATS[key]) {
    return { ok: false, error: `Неизвестный формат: ${format}. Доступны: ${Object.keys(FORMATS).join(', ')}` };
  }
  const text = String(markdown || '');
  if (!text.trim()) return { ok: false, error: 'Нечего сохранять: ответ пуст' };

  let built;
  try {
    built = buildExport(text, key, { title });
  } catch (err) {
    return { ok: false, error: err.message };
  }

  const window = BrowserWindow.fromWebContents(event.sender);
  const { canceled, filePath } = await dialog.showSaveDialog(window, {
    title: 'Скачать ответ',
    defaultPath: path.join(app.getPath('downloads'), fileNameFor(text, built.ext)),
    filters: [{ name: FORMATS[key].name, extensions: [built.ext] }],
  });
  if (canceled || !filePath) return { ok: false, canceled: true };

  try {
    fs.writeFileSync(filePath, built.data);
  } catch (err) {
    return { ok: false, error: `Не удалось записать файл: ${err.message}` };
  }
  return { ok: true, file: filePath, format: key };
}

handle('export:message', async (event, payload) =>
  saveExport(event, payload?.markdown, payload?.format, payload?.title),
);

handle('export:chat', async (event, payload) => {
  const messages = Array.isArray(payload?.messages) ? payload.messages : [];
  const markdown = chatToMarkdown(messages, { title: payload?.title });
  return saveExport(event, markdown, payload?.format, payload?.title);
});

handle('artifacts:applyToFile', (_e, payload) => {
  requireRole('developer');
  const projectDir = projectOf(payload);
  const artifact = readArtifact(projectDir, payload.id);
  const target = artifact.meta?.file;
  if (!target) return { ok: false, error: 'У артефакта нет привязанного файла' };
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, artifact.content, 'utf8');
  return { ok: true, file: target };
});

/** @param {import('electron').IpcMain} ipc @param {import('../app-context.js').AppContext} ctx */
export function register(ipc, ctx) {
  ({ projectOf, isTrusted, teamProfile } = ctx);
  for (const [channel, fn] of handlers) ipc.handle(channel, fn);
}
