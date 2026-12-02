/**
 * IPC: доски (качество, архитектура, доставка; ADR 0090, ADR 0127), рендер схем PlantUML.
 * Перенесено из main.js без изменения поведения (ADR 0142).
 */
import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, dialog } from 'electron';
import { runAgent } from '../lib/agent.js';
import { readArtifact, writeArtifact, artifactsRoot } from '../lib/artifacts.js';
import { requireAdmin, requireRole } from '../lib/auth.js';
import { loadBoards, saveBoards, saveBoardSection, generateViews, saveBaseline, scanQuality, correctionPrompt, recordCorrection, updateCorrection } from '../lib/boards.js';
import { buildContext as calibrationContext, calibrate, renderMarkdown as calibrationMarkdown } from '../lib/calibrator.js';
import { createRecorder } from '../lib/checkpoints.js';
import { loadSettings, publicSettings, dataDir } from '../lib/config.js';
import * as sandbox from '../lib/container.js';
import { DEFAULT_CONTEXT } from '../lib/context.js';
import { runStage } from '../lib/deploy.js';
import { editDiagram, applyDiagram } from '../lib/diagram-agent.js';
import { currentBranch } from '../lib/git-guard.js';
import { gitStatus, gitDiff, gitHead } from '../lib/git.js';
import { checkCommand } from '../lib/guardrails.js';
import { resolveModel, modelContext } from '../lib/models.js';
import * as multica from '../lib/multica.js';
import { listChanges as openspecChanges } from '../lib/openspec.js';
import { createPlantuml } from '../lib/plantuml.js';
import { loadPlugins } from '../lib/plugins.js';
import { acquireProject } from '../lib/project-lock.js';
import { createSession, getSession, saveSession } from '../lib/sessions.js';

/** @param {import('electron').IpcMain} ipc @param {import('../app-context.js').AppContext} ctx */
export function register(ipc, ctx) {
  const { audit, isTrusted, projectOf, activeProjectFor, agentSettings, agentTracer, attributionFor, denyApprovals, fallbackFor, loadPluginsFor, logError, makeApprover, makeAsker, mcp, multicaTarget, needTrust, openBoardWindow, policyFor, runState, send } = ctx;
  // ---------- доски ----------

  ipc.handle('boards:open', (_e, payload) => openBoardWindow(payload?.board || 'delivery', payload?.focus || ''));

  ipc.handle('boards:load', (_e, payload) => {
    const projectDir = projectOf(payload);
    return { boards: loadBoards(projectDir), projectDir, settings: publicSettings() };
  });

  ipc.handle('boards:save', (_e, payload) => {
    requireRole('developer');
    // Версия секции (F9, ADR 0062): правка поверх чужого сохранения — конфликт, а не потеря.
    return saveBoardSection(projectOf(payload), payload.section, payload.data, payload.rev);
  });

  ipc.handle('boards:views', async (_e, payload) => {
    const projectDir = projectOf(payload);
    return generateViews(projectDir, await gitHead(projectDir));
  });

  ipc.handle('boards:baseline', async (_e, payload) => {
    requireRole('developer');
    const projectDir = projectOf(payload);
    return saveBaseline(projectDir, await gitHead(projectDir));
  });

  ipc.handle('boards:scan', async (_e, payload) =>
    scanQuality(projectOf(payload), { loadPlugins: loadPluginsFor }),
  );

  ipc.handle('boards:git', (_e, payload) => gitStatus(projectOf(payload)));
  // MR → задачи Multica MAI (E3.C4, ADR 0128): слитый MR закрывает задачу, открытый — «на ревью».
  ipc.handle('ship:syncIssues', async (_e, payload) => {
    const dir = projectOf(payload);
    if (!dir) return { ok: false, error: 'проект не выбран' };
    try {
      const { collectRecentMrs } = await import('../lib/ship/mr-status.js');
      const mrs = await collectRecentMrs({ cwd: dir, days: 14 });
      return multica.syncMrIssues(mrs, { target: multicaTarget(dir), dryRun: Boolean(payload?.dryRun) });
    } catch (err) {
      return { ok: false, error: String(err?.message || err).slice(0, 300), plan: [], applied: [], skipped: [] };
    }
  });
  // Статус MR MAI Ship (E3.C2, ADR 0125): только чтение, вход — glab пользователя.
  ipc.handle('ship:status', async (_e, payload) => {
    const dir = projectOf(payload);
    if (!dir) return { ok: false, error: 'проект не выбран' };
    try {
      const { collectMrStatuses } = await import('../lib/ship/mr-status.js');
      return { ok: true, items: await collectMrStatuses({ cwd: dir, limit: 10 }), at: new Date().toISOString() };
    } catch (err) {
      return { ok: false, error: String(err?.message || err).slice(0, 300) };
    }
  });
  // Локальный steward (E3.C3, ADR 0129): только чтение GitLab через glab → задача агенту в чат.
  ipc.handle('ship:localFix', async (_e, payload) => {
    const dir = projectOf(payload);
    if (!dir) return { ok: false, error: 'проект не выбран' };
    try {
      const { collectRedCi, localStewardPrompt, currentBranch } = await import('../lib/ship/local-steward.js');
      const iid = Number(payload?.iid) > 0 ? Number(payload.iid) : null;
      const data = await collectRedCi({ cwd: dir, iid, branch: iid ? '' : await currentBranch(dir) });
      if (data.error) return { ok: false, error: data.error };
      return {
        ok: true,
        prompt: localStewardPrompt(data, String(payload?.args || '').slice(0, 2000)),
        mr: { iid: data.mr.iid, title: data.mr.title, url: data.mr.url, branch: data.mr.branch },
        jobs: data.jobs.map((j) => ({ name: j.name, kind: j.kind })),
        findings: data.findings.length,
      };
    } catch (err) {
      return { ok: false, error: String(err?.message || err).slice(0, 300) };
    }
  });
  ipc.handle('boards:diff', (_e, payload) => gitDiff(projectOf(payload), payload?.file || ''));

  ipc.handle('boards:stageRun', (event, payload) => {
    requireAdmin();
    const window = BrowserWindow.fromWebContents(event.sender);
    const state = runState(window);
    if (state.stage) return { ok: false, error: 'Стадия уже выполняется' };

    const projectDir = projectOf(payload);
    // Команда стадии лежит в boards.json проекта: её мог подложить чужой
    // репозиторий. Без доверия к папке стадии не запускаются (A1.11, ADR 0028).
    if (!isTrusted(projectDir)) {
      return { ok: false, error: 'Стадии запускают команды из boards.json проекта — сначала доверьте папку в главном окне.' };
    }
    const data = loadBoards(projectDir);
    const stage = (data.runners.stages || []).find((s) => s.id === payload.stageId);
    if (!stage) return { ok: false, error: 'Стадия не найдена' };

    const command = payload.command || stage.command;
    if (!command) return { ok: false, error: 'Не задана команда стадии' };

    const guard = checkCommand(command, { guardrails: loadSettings().guardrails });
    if (!guard.allowed) return { ok: false, error: `Guardrails: ${guard.reason}` };

    stage.status = 'running';
    stage.lastRunAt = new Date().toISOString();
    saveBoards(projectDir, data);

    const handle = runStage({
      projectDir,
      command,
      onData: (text) => send(window, { type: 'stage:chunk', stageId: stage.id, text }),
      onExit: ({ code, error, log }) => {
        state.stage = null;
        const next = loadBoards(projectDir);
        const item = (next.runners.stages || []).find((s) => s.id === stage.id);
        if (item) {
          item.status = code === 0 ? 'ok' : 'error';
          item.lastExit = code;
          item.log = String(log || '').slice(-60_000);
          item.lastRunAt = new Date().toISOString();
        }
        saveBoards(projectDir, next);
        if (code !== 0) {
          logError({ source: 'deploy', stage: stage.id, command, message: error || `код ${code}` });
        }
        send(window, {
          type: 'stage:exit',
          stageId: stage.id,
          code,
          error,
          log: item?.log || '',
        });
      },
    });

    state.stage = handle;
    return { ok: true, stageId: stage.id, command };
  });

  ipc.handle('boards:stageStop', (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    runState(window).stage?.kill();
    return true;
  });

  ipc.handle('boards:runtimeStatus', (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const state = runState(window);
    return {
      runtimes: loadSettings().runtimes || {},
      running: Boolean(state.runtime),
      stageRunning: Boolean(state.stage),
    };
  });

  ipc.handle('boards:errors', () => {
    try {
      return JSON.parse(fs.readFileSync(path.join(dataDir(), 'errors.json'), 'utf8'));
    } catch {
      return [];
    }
  });

  ipc.handle('boards:clearErrors', () => {
    fs.writeFileSync(path.join(dataDir(), 'errors.json'), '[]', 'utf8');
    return true;
  });

  ipc.handle('boards:correction', async (event, payload) => {
    requireRole('developer');
    const window = BrowserWindow.fromWebContents(event.sender);
    const state = runState(window);
    if (state.correction) return { ok: false, error: 'Самокоррекция уже выполняется' };

    const projectDir = projectOf(payload);
    const trustGate = needTrust(projectDir);
    if (trustGate) return trustGate;
    const trusted = isTrusted(projectDir);
    const settings = loadSettings();
    const resolved = resolveModel(settings, payload.model || settings.activeModel);
    if (!resolved.provider.apiKey) return { ok: false, error: 'Нет ключа выбранного провайдера' };
    const boards = loadBoards(projectDir);
    const selected = (boards.quality.issues || []).filter(
      (issue) => issue.status !== 'ignored' && (!payload.issueIds?.length || payload.issueIds.includes(issue.id)),
    );
    if (!selected.length) return { ok: false, error: 'Нет проблем для исправления' };
    const lock = acquireProject(projectDir, { label: 'самокоррекция' });
    if (!lock.ok) return { ok: false, busy: true, error: lock.error };

    const session = createSession({
      title: `Самокоррекция · ${new Date().toLocaleString('ru-RU')}`,
      model: payload.model || settings.activeModel,
      projectDir,
    });
    // Самокоррекция работает в проекте папки, если он открыт (CW1.5).
    const project = activeProjectFor(projectDir);
    const prompt = correctionPrompt(projectDir, selected);
    session.messages.push({ role: 'user', content: prompt });
    saveSession(session);

    const correction = recordCorrection(projectDir, {
      issueIds: selected.map((i) => i.id),
      sessionId: session.id,
      status: 'running',
      summary: '',
    });

    const controller = new AbortController();
    state.correction = controller;
    let plugins;
    try {
      plugins = await loadPluginsFor(projectDir);
    } catch (err) {
      state.correction = null;
      lock.release();
      return { ok: false, error: `Плагины не загрузились: ${err?.message || String(err)}` };
    }
    const { tools: pluginTools, transforms } = plugins;

    (async () => {
      try {
        const history = await runAgent({
          settings: agentSettings(settings),
          provider: resolved.provider,
          projectDir,
          model: resolved.modelId,
          attribution: attributionFor(resolved),
          messages: session.messages,
          signal: controller.signal,
          mcp,
          pluginTools,
          transforms,
          permissionMode: session.permissionMode || '',
          policy: policyFor(session.id, projectDir),
          audit,
          trusted,
          // Размер контекста модели — для индикатора и автокомпакции (CC5.1, CC5.3).
          contextWindow: modelContext(resolved.providerId, resolved.modelId, resolved.provider) || DEFAULT_CONTEXT,
          // Трассировка прогона в OTLP (F22, ADR 0063), если телеметрия включена.
          tracer: agentTracer(),
          // Запасная модель при сбое основной (ADR 0057).
          fallback: fallbackFor(settings, payload.model || settings.activeModel),
          // Чекпоинты правок для отката (CC6.1).
          checkpoint: createRecorder({ dataDir: dataDir(), sessionId: session.id, projectDir }),
          extraDirs: [...new Set([...(project?.extraDirs || []), ...(getSession(session.id)?.extraDirs || [])])].filter((d) => fs.existsSync(d)),
          kind: getSession(session.id)?.kind || 'code',
          project,
          // История сохраняется после каждого шага: при сбое выполненные
          // правки и команды не пропадают из сессии (они уже на диске).
          onHistory: (history) => {
            session.messages = history;
            saveSession(session);
          },
          emit: (e) => send(window, e),
          approve: makeApprover(window, state, session.id),
          ask: makeAsker(window, state, session.id, projectDir),
        });
        session.messages = history;
        saveSession(session);
        if (controller.signal.aborted) throw new Error('Остановлено пользователем');
        const scan = await scanQuality(projectDir, { loadPlugins: loadPluginsFor });
        updateCorrection(projectDir, correction.id, {
          status: 'done',
          finishedAt: new Date().toISOString(),
          summary: `Осталось проблем: ${scan.summary.open}`,
        });
        send(window, {
          type: 'correction:done',
          correctionId: correction.id,
          sessionId: session.id,
          issues: scan.issues,
          summary: scan.summary,
        });
      } catch (err) {
        const aborted = controller.signal.aborted;
        updateCorrection(projectDir, correction.id, {
          status: aborted ? 'stopped' : 'error',
          finishedAt: new Date().toISOString(),
          summary: aborted ? 'остановлено пользователем' : err?.message || String(err),
        });
        send(window, {
          type: 'correction:error',
          correctionId: correction.id,
          message: aborted ? 'Остановлено пользователем' : err?.message || String(err),
        });
        if (!aborted) logError({ source: 'correction', message: err?.message || String(err) });
      } finally {
        state.correction = null;
        state.approvals.clear();
        lock.release();
      }
    })();

    return { ok: true, sessionId: session.id, correctionId: correction.id, issues: selected.length };
  });

  ipc.handle('boards:correctionStop', (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const state = runState(window);
    denyApprovals(state);
    state.correction?.abort();
    return true;
  });

  ipc.handle('boards:exportView', async (event, payload) => {
    const projectDir = projectOf(payload);
    const { views } = generateViews(projectDir, await gitHead(projectDir));
    const view = views[payload.view];
    if (!view) return { ok: false, error: 'Представление не найдено' };
    const dir = path.join(artifactsRoot(projectDir), 'exports');
    fs.mkdirSync(dir, { recursive: true });
    if (payload.view === 'openapi') {
      const file = path.join(dir, 'openapi.json');
      fs.writeFileSync(file, JSON.stringify(view.spec, null, 2), 'utf8');
      return { ok: true, file };
    }
    const file = path.join(dir, `${payload.view}.puml`);
    fs.writeFileSync(file, view.puml, 'utf8');
    return { ok: true, file, puml: view.puml };
  });

  /**
   * Скачивание схемы в выбранном формате. Для SVG/PNG рендерер присылает уже
   * готовые данные, для PUML/JSON main генерирует их из модели.
   */
  ipc.handle('boards:exportDiagram', async (event, payload) => {
    const projectDir = projectOf(payload);
    const format = String(payload.format || '').toLowerCase();
    const allowed = new Set(['svg', 'png', 'puml', 'json']);
    if (!allowed.has(format)) return { ok: false, error: `Неизвестный формат: ${format}` };

    const { views } = generateViews(projectDir, await gitHead(projectDir));
    const view = views[payload.view];
    if (!view) return { ok: false, error: 'Представление не найдено' };

    const safeView = String(payload.view || 'diagram').replace(/[^a-z0-9_-]/gi, '-');
    const stamp = new Date().toISOString().slice(0, 10);
    const ext = format === 'json' ? 'json' : format;
    const filename = `${safeView}-${stamp}.${ext}`;
    const filters = {
      svg: [{ name: 'SVG', extensions: ['svg'] }],
      png: [{ name: 'PNG', extensions: ['png'] }],
      puml: [{ name: 'PlantUML', extensions: ['puml', 'plantuml'] }],
      json: [{ name: 'JSON', extensions: ['json'] }],
    }[format];

    let data = payload.data;
    if (format === 'puml') data = view.puml || '';
    if (format === 'json') {
      if (payload.view === 'openapi') {
        data = JSON.stringify(view.spec || {}, null, 2);
      } else {
        // Для обычных представлений JSON — это снимок модели и исходников схемы,
        // чтобы файл можно было передать в другой инструмент или сравнить.
        const boards = loadBoards(projectDir);
        data = JSON.stringify(
          {
            view: payload.view,
            title: view.title,
            puml: view.puml,
            model: boards.architecture?.model || {},
          },
          null,
          2,
        );
      }
    }
    if ((format === 'svg' || format === 'png') && payload.view !== 'openapi') {
      // Из PlantUML в main (ADR 0127): та же схема, что на экране, PNG — без растеризации окна.
      const r = await plantuml.render(view.puml || '', format);
      if (!r.ok) return { ok: false, error: r.error || 'PlantUML не отрисовал схему' };
      data = format === 'png' ? r.png : r.svg;
    }
    if (!data) return { ok: false, error: 'Нет данных для сохранения' };

    const window = BrowserWindow.fromWebContents(event.sender);
    const { canceled, filePath } = await dialog.showSaveDialog(window, {
      title: 'Скачать схему',
      defaultPath: path.join(app.getPath('downloads'), filename),
      filters,
    });
    if (canceled || !filePath) return { ok: false, canceled: true };

    if (format === 'png') fs.writeFileSync(filePath, data);
    else fs.writeFileSync(filePath, data, 'utf8');
    return { ok: true, file: filePath, format };
  });

  /**
   * Растеризация SVG в PNG через скрытое offscreen-окно.
   * Схемы досок рисует PlantUML в main (ADR 0127); растеризация осталась для произвольного SVG:
   * canvas в рендерере «тускнеет» на SVG с foreignObject, а nativeImage не декодирует SVG.
   * Offscreen-окно рендерит ту же разметку Chromium и отдаёт снимок без ограничения tainted canvas.
   */
  ipc.handle('boards:rasterize', async (_e, payload) => {
    const svg = String(payload?.svg || '');
    if (!svg.trim()) return { ok: false, error: 'Пустой SVG' };
    const factor = Math.min(Math.max(Number(payload?.scale) || 2, 1), 3);
    const baseWidth = Math.max(1, Math.ceil(Number(payload?.width) || 1200));
    const baseHeight = Math.max(1, Math.ceil(Number(payload?.height) || 800));
    const width = Math.min(baseWidth * factor, 6000);
    const height = Math.min(baseHeight * factor, 6000);

    let win;
    try {
      win = new BrowserWindow({
        show: false,
        width,
        height,
        webPreferences: { offscreen: true, contextIsolation: true, sandbox: true },
      });
      const html = `<!doctype html><html><head><meta charset="utf-8">
      <style>
        html, body { margin: 0; padding: 0; background: #10131b; overflow: hidden; }
        svg { display: block; width: ${width}px; height: ${height}px; }
      </style></head><body>${svg}</body></html>`;
      await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
      await new Promise((resolve) => setTimeout(resolve, 250));
      const image = await win.webContents.capturePage();
      if (image.isEmpty()) return { ok: false, error: 'Снимок получился пустым' };
      return { ok: true, dataUrl: image.toDataURL(), width, height };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    } finally {
      win?.destroy();
    }
  });

  ipc.handle('boards:diagramChat', async (_e, payload) => {
    requireRole('developer');
    const settings = loadSettings();
    let resolved;
    try {
      resolved = resolveModel(settings, payload.model || settings.activeModel);
    } catch (err) {
      return { ok: false, error: err.message };
    }
    if (!resolved.provider.apiKey) {
      return { ok: false, error: `Не задан API-ключ провайдера «${resolved.provider.name}».` };
    }
    try {
      return await editDiagram({
        provider: resolved.provider,
        model: resolved.modelId,
        settings,
        projectDir: projectOf(payload),
        view: payload.view,
        message: String(payload.message || ''),
        history: Array.isArray(payload.history) ? payload.history : [],
      });
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  /** Вход калибратора (F15): PRD, модель и C1–C3, ADR (доска и docs/adr), OpenSpec. */
  function gatherCalibration(projectDir) {
    const readSafe = (file, n = 20_000) => {
      try {
        return fs.readFileSync(file, 'utf8').slice(0, n);
      } catch {
        return '';
      }
    };
    const data = loadBoards(projectDir);
    const { views } = generateViews(projectDir, '');
    const adrs = (data.architecture?.adrs || []).map((a) => {
      let content = '';
      try {
        content = a.artifactId ? readArtifact(projectDir, a.artifactId)?.content || '' : '';
      } catch {
        /* артефакт удалён */
      }
      return { title: a.title, status: a.status, content };
    });
    const adrDir = path.join(projectDir, 'docs', 'adr');
    try {
      for (const name of fs.readdirSync(adrDir).filter((n) => /^\d{3,4}-.*\.md$/.test(n)).sort().slice(-40)) {
        const text = readSafe(path.join(adrDir, name), 4000);
        adrs.push({ title: /^#\s+(.+)$/m.exec(text)?.[1] || name, status: /Статус:\*{0,2}\s*([^\s,]+)/i.exec(text)?.[1] || '', content: text });
      }
    } catch {
      /* нет docs/adr */
    }
    const openspec = openspecChanges(projectDir).map((c) => ({ name: c.name, title: c.title, summary: c.summary, open: c.tasks.filter((t) => !t.done).map((t) => t.text) }));
    return calibrationContext({ prd: readSafe(path.join(projectDir, 'docs', 'PRD.md')) || readSafe(path.join(projectDir, 'PRD.md')), model: data.architecture?.model || {}, views, adrs, openspec });
  }

  const CALIBRATION_ID = 'calibration:architecture';

  /** Калибровка архитектуры и PRD (F15, ADR 0090): отчёт → артефакт note с версиями. */
  ipc.handle('boards:calibrate', async (_e, payload = {}) => {
    requireRole('developer');
    const log = [];
    const settings = loadSettings();
    try {
      const resolved = resolveModel(settings, payload.model || settings.activeModel);
      const projectDir = projectOf(payload);
      const context = gatherCalibration(projectDir);
      log.push(`Контекст собран: ${context.length} симв.`);
      let prev = null;
      try {
        prev = readArtifact(projectDir, CALIBRATION_ID);
      } catch {
        /* первый запуск */
      }
      const result = await calibrate({
        provider: resolved.provider,
        model: resolved.modelId,
        context,
        prev: prev?.meta?.report || null,
        prevBaseline: prev?.meta?.baseline || '',
        onLog: (line) => log.push(line),
      });
      const at = new Date().toISOString();
      const artifact = writeArtifact(projectDir, {
        id: CALIBRATION_ID,
        kind: 'note',
        name: 'Калибровка архитектуры',
        title: 'Калибровка архитектуры и PRD',
        content: calibrationMarkdown(result.report, { at, model: resolved.modelId, baseline: result.baseline }),
        meta: { report: result.report, baseline: result.baseline, model: resolved.modelId, at },
        note: result.diff ? `калибровка: +${result.diff.added.length} −${result.diff.resolved.length}` : 'первая калибровка',
      });
      log.push(`Сохранено: ${CALIBRATION_ID} v${artifact.current}`);
      return { ok: true, ...result, at, artifact: { id: artifact.id, current: artifact.current }, log };
    } catch (err) {
      return { ok: false, error: err?.message || String(err), log };
    }
  });

  /** Применить предложение агента схем (F10, ADR 0086). Только admin. */
  ipc.handle('boards:diagramApply', (_e, payload = {}) => {
    requireRole('developer');
    try {
      return applyDiagram({ projectDir: projectOf(payload), proposal: payload.proposal, baseHash: String(payload.baseHash || '') });
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  ipc.handle('boards:saveView', (_e, payload) => {
    requireRole('developer');
    const projectDir = projectOf(payload);
    const { views } = generateViews(projectDir, '');
    const view = views[payload.view];
    if (!view) return { ok: false, error: 'Представление не найдено' };
    const artifact = writeArtifact(projectDir, {
      id: `diagram:${payload.view}`,
      kind: payload.view === 'openapi' ? 'openapi' : 'diagram',
      name: `Архитектура · ${payload.view}`,
      title: view.title,
      content: payload.view === 'openapi' ? JSON.stringify(view.spec, null, 2) : `${view.puml}\n`,
      meta: { view: payload.view, generatedAt: new Date().toISOString() },
      note: 'сгенерировано доской архитектуры',
    });
    return { ok: true, artifact };
  });

  // Рендер схем досок (ADR 0127): PlantUML локально (Java + plantuml.jar) или сервер команды.
  const plantuml = createPlantuml({ getSettings: () => loadSettings(), dataDir: dataDir() });
  ipc.handle('boards:renderDiagram', async (_e, payload) => {
    const r = await plantuml.render(String(payload?.text || ''), payload?.format === 'png' ? 'png' : 'svg');
    return { ok: r.ok, svg: r.svg || '', png: r.png ? r.png.toString('base64') : '', error: r.error || '', engine: r.engine || '', setup: Boolean(r.setup) };
  });
  ipc.handle('boards:plantumlStatus', () => plantuml.status());
}
