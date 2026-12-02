/**
 * IPC: управление идущим чатом — остановка, очередь сообщений, ответы на вопросы и подтверждения,
 * ручная компакция (CC5.3), разбор контекста (CC5.2). Запуск чата (chat:start) — в main.js вместе
 * с механизмом агента. Перенесено без изменения поведения (ADR 0142).
 */
import crypto from 'node:crypto';
import { BrowserWindow } from 'electron';
import { compactSession, describeContext } from '../lib/agent.js';
import { loadSettings } from '../lib/config.js';
import { DEFAULT_CONTEXT } from '../lib/context.js';
import { resolveModel, modelContext } from '../lib/models.js';
import { packageDirs } from '../lib/packages.js';
import { getSession, saveSession } from '../lib/sessions.js';

// Каналы домена: объявляются при загрузке, регистрируются в register() через guardIpc.
const handlers = [];
const handle = (channel, fn) => handlers.push([channel, fn]);
// Контекст main-процесса (ADR 0142): задаётся в register() до регистрации каналов.
let runState, denyApprovals, isTrusted, mcp, packagesFor, runtimeMode, send, teamProfile;

/** Сколько ждём штатного завершения прогона после «Стоп», прежде чем освободить состояние силой. */
const STOP_GRACE_MS = 5000;

handle('chat:stop', (event) => {
  const window = BrowserWindow.fromWebContents(event.sender);
  const state = runState(window);
  denyApprovals(state);
  const controller = state.controller;
  controller?.abort();
  // Если прогон не завершился за STOP_GRACE_MS (зависший инструмент, MCP,
  // сеть), освобождаем состояние принудительно: иначе следующий запрос
  // навсегда получает «Уже выполняется другой запрос».
  if (controller) {
    setTimeout(() => {
      if (state.controller !== controller) return;
      state.controller = null;
      state.approvals.clear();
      send(window, { type: 'error', message: 'Остановлено пользователем', aborted: true });
    }, STOP_GRACE_MS);
  }
  return true;
});

/** Ручная компакция (`/compact [что учесть]`, CC5.3). Только когда агент не работает. */
handle('chat:compact', async (event, payload = {}) => {
  const state = runState(BrowserWindow.fromWebContents(event.sender));
  if (state.controller) return { ok: false, error: 'Агент работает — сожмите контекст после ответа' };
  const session = payload.sessionId ? getSession(payload.sessionId) : null;
  if (!session) return { ok: false, error: 'Нет чата для компакции' };
  const settings = loadSettings();
  let resolved;
  try {
    resolved = resolveModel(settings, session.model || settings.activeModel);
  } catch (err) {
    return { ok: false, error: err.message };
  }
  if (!resolved.provider.apiKey) return { ok: false, error: `Не задан API-ключ провайдера «${resolved.provider.name}»` };
  try {
    const { marker, history } = await compactSession({
      provider: resolved.provider,
      model: resolved.modelId,
      messages: session.messages || [],
      instructions: String(payload.instructions || '').slice(0, 2000),
    });
    if (!marker) return { ok: false, error: 'Сжимать нечего: в чате меньше двух запросов' };
    session.messages = history;
    saveSession(session);
    return { ok: true, marker, messages: history };
  } catch (err) {
    return { ok: false, error: `Компакция не удалась: ${err?.message || String(err)}` };
  }
});

/** Разбор контекста для `/context` (CC5.2). */
handle('context:stats', (_e, payload = {}) => {
  const settings = loadSettings();
  const session = payload.sessionId ? getSession(payload.sessionId) : null;
  const projectDir = session?.projectDir || payload.projectDir || settings.projectDir;
  let window = DEFAULT_CONTEXT;
  try {
    const resolved = resolveModel(settings, payload.model || session?.model || settings.activeModel);
    window = modelContext(resolved.providerId, resolved.modelId, resolved.provider) || DEFAULT_CONTEXT;
  } catch {
    /* модель не разрешилась — окно по умолчанию */
  }
  return describeContext({
    settings,
    projectDir,
    mode: runtimeMode(session?.id, projectDir),
    trusted: isTrusted(projectDir),
    mcp,
    history: session?.messages || [],
    window,
    skillDirs: packageDirs(packagesFor(projectDir), 'skills'),
    kind: session?.kind || 'code',
  });
});

/** Сообщение во время работы агента: встанет в историю перед следующим шагом. */
handle('chat:queue', (event, payload = {}) => {
  const window = BrowserWindow.fromWebContents(event.sender);
  const state = runState(window);
  if (!state.controller) return { ok: false, idle: true };
  const text = String(payload.text || '').trim();
  if (!text) return { ok: false, error: 'Пустое сообщение' };
  if (state.queue.length >= 10) return { ok: false, error: 'В очереди уже 10 сообщений' };
  const item = { id: crypto.randomUUID(), text: text.slice(0, 100_000), display: String(payload.displayText || text).slice(0, 100_000) };
  state.queue.push(item);
  return { ok: true, id: item.id, size: state.queue.length };
});

handle('chat:unqueue', (event, payload = {}) => {
  const state = runState(BrowserWindow.fromWebContents(event.sender));
  const index = state.queue.findIndex((item) => item.id === payload.id);
  if (index === -1) return { ok: false, error: 'Сообщение уже передано агенту' };
  const [item] = state.queue.splice(index, 1);
  return { ok: true, item };
});

handle('chat:answer', (event, payload = {}) => {
  const window = BrowserWindow.fromWebContents(event.sender);
  const state = runState(window);
  const resolve = state.questions.get(payload.id);
  if (resolve) {
    state.questions.delete(payload.id);
    const answer = payload.answer || {};
    resolve({
      cancelled: answer.cancelled === true,
      answers: Array.isArray(answer.answers) ? answer.answers.map((a) => (Array.isArray(a) ? a.map(String) : String(a ?? ''))) : [],
      action: answer.action === 'revise' ? 'revise' : answer.action === 'approve' ? 'approve' : '',
      mode: String(answer.mode || ''),
      alternative: Number.isInteger(answer.alternative) ? answer.alternative : -1,
      feedback: String(answer.feedback || '').slice(0, 4000),
    });
  }
  return true;
});

handle('chat:approval', (event, payload = {}) => {
  const { id, allow, remember, rules, feedback } = payload;
  const window = BrowserWindow.fromWebContents(event.sender);
  const state = runState(window);
  const resolve = state.approvals.get(id);
  if (resolve) {
    state.approvals.delete(id);
    // allow === undefined означает «модалку закрыли без ответа» — это отказ.
    resolve({
      allow: allow === true,
      remember: ['global', 'session', 'local'].includes(remember) ? remember : null,
      rules: Array.isArray(rules) ? rules.map(String) : [],
      feedback: String(feedback || '').slice(0, 2000),
    });
  }
  return true;
});

/** @param {import('electron').IpcMain} ipc @param {import('../app-context.js').AppContext} ctx */
export function register(ipc, ctx) {
  ({ runState, denyApprovals, isTrusted, mcp, packagesFor, runtimeMode, send, teamProfile } = ctx);
  for (const [channel, fn] of handlers) ipc.handle(channel, fn);
}
