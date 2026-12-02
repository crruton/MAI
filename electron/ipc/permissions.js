/**
 * IPC: режимы и правила разрешений (ADR 0027, ADR 0038), рантаймы (ADR 0029).
 * Перенесено из main.js без изменения поведения (ADR 0142).
 */
import fs from 'node:fs';
import path from 'node:path';
import { BrowserWindow, dialog } from 'electron';
import { adoptDraftUploads } from '../lib/attachments.js';
import { readAudit } from '../lib/audit.js';
import { authStatus, requireAdmin } from '../lib/auth.js';
import { loadSettings, saveSettings, dataDir } from '../lib/config.js';
import { normalizeMode, MODE_INFO, PERMISSION_MODES } from '../lib/permissions.js';
import { effectiveMode, mergeRules, parseRule, classifyTool, evaluate, relativeSubject } from '../lib/policy.js';
import { acquireProject } from '../lib/project-lock.js';
import { startRuntime, describeRuntime, probeRuntime, permissionPlan, exportRuntimes, importRuntimes } from '../lib/runtimes.js';
import { createSession, getSession, saveSession, setSessionMode, addSessionRules, removeSessionRules } from '../lib/sessions.js';
import { readProjectLevels, updateLocalRules, projectSettingsFiles } from '../lib/settings-levels.js';
import { emitSpan } from '../lib/telemetry.js';

/** @param {import('electron').IpcMain} ipc @param {import('../app-context.js').AppContext} ctx */
export function register(ipc, ctx) {
  const { audit, isTrusted, managed, policyFor, rulesFor, bypassBlocked, needTrust, runState, runtimeMode, logError, send } = ctx;
  // ---------- рантаймы ----------

  ipc.handle('runtimes:list', () => loadSettings().runtimes || {});

  ipc.handle('runtimes:save', (_e, runtimes) => {
    requireAdmin();
    saveSettings({ runtimes });
    return loadSettings().runtimes;
  });

  // Экспорт и импорт рантаймов (F7, ADR 0085): файл JSON, без значений env.
  ipc.handle('runtimes:export', async (event) => {
    const { canceled, filePath } = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), {
      title: 'Сохранить рантаймы',
      defaultPath: 'mai-runtimes.json',
      filters: [{ name: 'Рантаймы MAI', extensions: ['json'] }],
    });
    if (canceled || !filePath) return { ok: false, canceled: true };
    const data = exportRuntimes(loadSettings().runtimes || {});
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
    return { ok: true, path: filePath, count: Object.keys(data.runtimes).length };
  });

  ipc.handle('runtimes:import', async (event, payload = {}) => {
    requireAdmin();
    const { canceled, filePaths } = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
      title: 'Открыть рантаймы',
      properties: ['openFile'],
      filters: [{ name: 'Рантаймы MAI', extensions: ['json'] }],
    });
    if (canceled || !filePaths?.[0]) return { ok: false, canceled: true };
    try {
      if (fs.statSync(filePaths[0]).size > 2 * 1024 * 1024) throw new Error('файл больше 2 МБ');
      const result = importRuntimes(JSON.parse(fs.readFileSync(filePaths[0], 'utf8')), loadSettings().runtimes || {}, { replace: payload.replace === true });
      if (result.added.length || result.replaced.length) saveSettings({ runtimes: result.runtimes });
      audit({ at: new Date().toISOString(), tool: 'runtimes:import', source: 'user', cls: 'exec', subject: `+${result.added.join(',')} ~${result.replaced.join(',')}`.slice(0, 300), decision: 'allow' });
      const { runtimes: _r, ...report } = result;
      return { ok: true, ...report };
    } catch (err) {
      return { ok: false, error: `Не удалось импортировать: ${err?.message || err}` };
    }
  });

  ipc.handle('runtimes:probe', (_e, payload) => {
    const runtimes = loadSettings().runtimes || {};
    const ids = payload?.runtime ? [payload.runtime] : Object.keys(runtimes);
    const result = {};
    for (const id of ids) {
      if (runtimes[id]) result[id] = probeRuntime(runtimes[id]);
    }
    return result;
  });

  function runtimeSession(payload, settings, prompt, model, projectDir, display = prompt) {
    let session = payload.sessionId ? getSession(payload.sessionId) : null;
    if (!session) session = createSession({ title: '', model, projectDir });
    session.projectDir = projectDir;
    session.model = model;
    const adopted = adoptDraftUploads(projectDir, session.id);
    if (adopted) prompt = String(prompt).split(adopted.from).join(adopted.to);
    session.messages.push({ role: 'user', content: prompt, display });
    if (!session.title || session.title === 'Новый чат') session.title = display.slice(0, 60);
    saveSession(session);
    return session;
  }

  ipc.handle('runtimes:run', async (event, payload) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const state = runState(window);
    if (state.runtime || state.runtimeGroup?.length) return { ok: false, error: 'Рантайм уже выполняется' };

    const settings = loadSettings();
    const runtime = settings.runtimes?.[payload.runtime];
    if (!runtime) return { ok: false, error: 'Рантайм не найден' };
    if (runtime.enabled === false) return { ok: false, error: 'Рантайм выключен. Включите его в панели «Рантаймы».' };
    if (!runtime.command) return { ok: false, error: 'У рантайма не задана команда' };

    const projectDir = payload.projectDir || settings.projectDir;
    const trustGate = needTrust(projectDir);
    if (trustGate) return trustGate;
    const model = payload.model || settings.activeModel || '';
    const prompt = String(payload.text || '').trim();
    if (!prompt) return { ok: false, error: 'Пустой запрос' };

    // Режим проверяется до записи сообщения в чат: отказ — это ошибка запуска, а не ответ рантайма.
    const permissionMode = runtimeMode(payload.sessionId, projectDir);
    const permission = permissionPlan(runtime, permissionMode);
    if (!permission.ok) return { ok: false, error: permission.error, permissionDenied: true };
    // Рантайм с правом записи занимает папку (A3.6); только чтение — нет.
    const lock = permission.readOnly || permissionMode === 'plan'
      ? { ok: true, release: () => {} }
      : acquireProject(projectDir, { label: `рантайм ${runtime.name || payload.runtime}` });
    if (!lock.ok) return { ok: false, busy: true, error: lock.error };

    const session = runtimeSession(payload, settings, prompt, model, projectDir, payload.displayText || prompt);
    const startedAt = Date.now();

    const handle = startRuntime({
      runtime,
      prompt,
      model,
      projectDir,
      permissionMode,
      onData: (text) => send(window, { type: 'runtime:chunk', runtimeId: payload.runtime, text }),
      onExit: ({ code, error, output }) => {
        state.runtime = null;
        lock.release();
        emitSpan('runtime.run', {
          startMs: startedAt,
          endMs: Date.now(),
          attributes: { runtime: payload.runtime, mode: runtime.mode || 'host', code },
          error: error || '',
        });
        session.messages.push({
          role: 'runtime',
          runtimeId: payload.runtime,
          name: runtime.name || payload.runtime,
          content: output || '',
          code,
        });
        saveSession(session);
        if (error || (code !== 0 && code !== null)) {
          logError({
            source: 'runtime',
            runtime: payload.runtime,
            message: error || `Рантайм завершился с кодом ${code}`,
          });
        }
        send(window, {
          type: 'runtime:exit',
          runtimeId: payload.runtime,
          code,
          error,
          sessionId: session.id,
          name: runtime.name || payload.runtime,
          output: output || '',
        });
      },
    });

    state.runtime = handle;
    send(window, {
      type: 'runtime:start',
      runtimeId: payload.runtime,
      name: runtime.name || payload.runtime,
      command: describeRuntime(runtime, { prompt, model, projectDir, target: runtime.target || '' }, permissionMode),
    });

    return { ok: true, sessionId: session.id, title: session.title };
  });

  /** Параллельный запуск нескольких включённых рантаймов на один запрос. */
  ipc.handle('runtimes:runMany', async (event, payload) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const state = runState(window);
    if (state.runtime || state.runtimeGroup?.length) return { ok: false, error: 'Рантайм уже выполняется' };

    const settings = loadSettings();
    const ids = Array.isArray(payload?.runtimes) ? payload.runtimes : [];
    const selected = [];
    for (const id of ids) {
      const runtime = settings.runtimes?.[id];
      if (!runtime || runtime.enabled === false || !runtime.command) continue;
      selected.push({ id, runtime });
    }
    if (!selected.length) return { ok: false, error: 'Нет включённых рантаймов с командой' };

    const projectDir = payload.projectDir || settings.projectDir;
    const trustGate = needTrust(projectDir);
    if (trustGate) return trustGate;
    const model = payload.model || settings.activeModel || '';
    const prompt = String(payload.text || '').trim();
    if (!prompt) return { ok: false, error: 'Пустой запрос' };

    const permissionMode = runtimeMode(payload.sessionId, projectDir);
    const refused = selected
      .map(({ id, runtime }) => ({ id, plan: permissionPlan(runtime, permissionMode) }))
      .filter((item) => !item.plan.ok);
    if (refused.length) {
      return { ok: false, permissionDenied: true, error: refused.map((item) => item.plan.error).join('\n') };
    }
    // Несколько агентов с правом записи в одной папке — та же гонка, что A3.6:
    // группа занимает папку целиком, пока не завершится последний.
    const writers = permissionMode !== 'plan' && selected.some(({ runtime }) => !permissionPlan(runtime, permissionMode).readOnly);
    if (writers && selected.length > 1) {
      return {
        ok: false,
        error:
          'Несколько рантаймов с правом записи в одну папку перезапишут правки друг друга. ' +
          'Запустите их в режиме «План» или по одному.',
      };
    }
    const lock = writers ? acquireProject(projectDir, { label: 'группа рантаймов' }) : { ok: true, release: () => {} };
    if (!lock.ok) return { ok: false, busy: true, error: lock.error };

    const session = runtimeSession(payload, settings, prompt, model, projectDir, payload.displayText || prompt);
    let pending = selected.length;
    const handles = [];
    state.runtimeGroup = handles;

    for (const { id, runtime } of selected) {
      const name = runtime.name || id;
      const startedAt = Date.now();
      send(window, {
        type: 'runtime:start',
        runtimeId: id,
        name,
        command: describeRuntime(runtime, { prompt, model, projectDir, target: runtime.target || '' }, permissionMode),
      });
      const handle = startRuntime({
        runtime,
        prompt,
        model,
        projectDir,
        permissionMode,
        onData: (text) => send(window, { type: 'runtime:chunk', runtimeId: id, text }),
        onExit: ({ code, error, output }) => {
          emitSpan('runtime.run', {
            startMs: startedAt,
            endMs: Date.now(),
            attributes: { runtime: id, mode: runtime.mode || 'host', code, parallel: true },
            error: error || '',
          });
          session.messages.push({ role: 'runtime', runtimeId: id, name, content: output || '', code });
          saveSession(session);
          if (error || (code !== 0 && code !== null)) {
            logError({ source: 'runtime', runtime: id, message: error || `Рантайм завершился с кодом ${code}` });
          }
          pending -= 1;
          if (pending <= 0) {
            state.runtimeGroup = null;
            lock.release();
          }
          send(window, {
            type: 'runtime:exit',
            runtimeId: id,
            code,
            error,
            sessionId: session.id,
            name,
            output: output || '',
            pending: Math.max(0, pending),
          });
        },
      });
      handles.push(handle);
    }

    return { ok: true, sessionId: session.id, title: session.title, runtimes: selected.map((s) => s.id) };
  });

  ipc.handle('runtimes:stop', (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const state = runState(window);
    state.runtime?.kill();
    for (const handle of state.runtimeGroup || []) handle.kill();
    return true;
  });

  // ---------- режимы разрешений ----------

  /**
   * Режим живёт в сессии. Если сессии ещё нет (новый чат), отдаём значение
   * по умолчанию из настроек — его увидит селектор до первого сообщения.
   */
  ipc.handle('permissions:modes', (_e, sessionId) => {
    const settings = loadSettings();
    const session = sessionId ? getSession(sessionId) : null;
    const role = authStatus().role;
    const dir = session?.projectDir || settings.projectDir;
    const org = managed();
    const levels = readProjectLevels(dir, { trusted: isTrusted(dir) });
    const blocked = bypassBlocked(dir);
    const clamp = (mode) => (effectiveMode(mode, role) === 'bypass' && blocked ? 'manual' : effectiveMode(mode, role));
    return {
      current: clamp(session?.permissionMode || settings.permissionMode),
      fallback: clamp(settings.permissionMode),
      sessionId: session?.id || null,
      role,
      // «Без вопросов» недоступен гостю, в недоверенной папке и при запрете организации.
      modes: PERMISSION_MODES.map((id) => ({
        ...MODE_INFO[id],
        disabled: Boolean(id === 'bypass' && blocked),
        ...(id === 'bypass' && org.disableBypassMode ? { reason: 'запрещён настройками организации' } : {}),
      })),
      rules: {
        managed: org.permissions,
        global: mergeRules(settings.permissions),
        project: levels.project,
        local: levels.local,
        session: mergeRules(session?.permissionRules),
      },
      managed: { present: org.present, file: org.file, disableBypassMode: org.disableBypassMode },
      files: dir ? projectSettingsFiles(dir) : null,
      trusted: isTrusted(dir),
    };
  });

  /**
   * Сохраняет режим в сессию. Если сессии нет, запоминаем как значение по
   * умолчанию: иначе выбор в новом чате потерялся бы до первого сообщения.
   * Проверка роли — здесь, в main: интерфейс можно обойти.
   */
  ipc.handle('permissions:set', (_e, payload) => {
    const { mode, sessionId } = payload || {};
    const next = normalizeMode(mode);
    if (MODE_INFO[next]?.adminOnly && authStatus().role !== 'admin') {
      return { ok: false, error: `Режим «${MODE_INFO[next].label}» доступен только роли admin`, mode: effectiveMode(next, 'guest') };
    }
    if (next === 'bypass' && managed().disableBypassMode) {
      return { ok: false, error: 'Режим «Без вопросов» запрещён настройками организации', mode: 'manual' };
    }
    if (sessionId) {
      const session = setSessionMode(sessionId, next);
      if (session) return { ok: true, mode: next, sessionId: session.id, scope: 'session' };
    }
    saveSettings({ permissionMode: next });
    return { ok: true, mode: next, sessionId: null, scope: 'default' };
  });

  /** Что будет с вызовом при текущих режиме и правилах — для панели «Разрешения» (CC2.9). */
  ipc.handle('permissions:explain', (_e, payload = {}) => {
    const session = payload.sessionId ? getSession(payload.sessionId) : null;
    const dir = session?.projectDir || loadSettings().projectDir;
    const tool = String(payload.tool || 'run_shell');
    const cls = classifyTool(tool);
    const { rules, origin } = rulesFor(session?.id, dir);
    const mode = policyFor(session?.id, dir).getMode();
    const subject = cls === 'exec' ? String(payload.subject || '') : payload.subject ? relativeSubject(dir, payload.subject) : null;
    const decision = evaluate({ tool, cls, subject, mode, rules, guardrails: loadSettings().guardrails, role: authStatus().role });
    return { ...decision, tool, cls, subject, levels: decision.rule ? origin[`${decision.action}:${decision.rule}`] || origin[`allow:${decision.rule}`] || [] : [] };
  });

  /** Правила разрешений: сессия или глобально. Глобальные меняет только admin. */
  ipc.handle('permissions:rules', (_e, payload) => {
    const { sessionId, scope = 'session', kind = 'allow', add = [], remove = [] } = payload || {};
    const valid = (list) => (list || []).map(String).filter((rule) => parseRule(rule));
    if (scope === 'local') {
      // Личные правила проекта (ADR 0038): только для доверенной папки, меняет admin.
      requireAdmin();
      const session = sessionId ? getSession(sessionId) : null;
      const dir = session?.projectDir || loadSettings().projectDir;
      if (!isTrusted(dir)) return { ok: false, error: 'Папка не доверена — правила проекта не сохраняются' };
      return { ok: true, rules: updateLocalRules(dir, { kind, add: valid(add), remove: valid(remove) }) };
    }
    if (scope === 'global') {
      requireAdmin();
      const current = mergeRules(loadSettings().permissions);
      const key = ['allow', 'ask', 'deny'].includes(kind) ? kind : 'allow';
      const drop = new Set(valid(remove));
      current[key] = [...current[key].filter((r) => !drop.has(r)), ...valid(add).filter((r) => !current[key].includes(r))];
      saveSettings({ permissions: current });
      return { ok: true, rules: current };
    }
    if (!sessionId) return { ok: false, error: 'нет сессии' };
    if (remove?.length) removeSessionRules(sessionId, valid(remove));
    const updated = add?.length ? addSessionRules(sessionId, kind, valid(add)) : getSession(sessionId);
    return { ok: true, rules: mergeRules(updated?.permissionRules) };
  });

  ipc.handle('permissions:audit', (_e, payload) => {
    requireAdmin();
    return readAudit(dataDir(), { limit: Number(payload?.limit) || 200 });
  });
}
