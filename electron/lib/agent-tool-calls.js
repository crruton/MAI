/**
 * Вызов инструмента на шаге агента (R3.1): подготовка контекста вызова, PolicyEngine и
 * подтверждение (tool-runner.js), спан, автопроверка после правки (CC1.11); затем результат —
 * вложенные AGENTS.md (CC4.1), признаки внушённых указаний (CC2.10), изменённые файлы, картинки
 * read_file (CC1.3), запись в историю. Вынесено из runAgentInner (agent.js) без изменения поведения.
 * `env.history()` — функция: историю переписывают плагины; `env.injection.taint` — общий с политикой.
 */
import path from 'node:path';
import { runToolCall } from './tool-runner.js';
import { resolveIn } from './workroots.js';
import { runDiagnostics, formatDiagnostics } from './diagnostics.js';
import { nestedInstructions } from './instructions.js';
import { isDataTool, detectInjection } from './injection.js';
import { classifyTool } from './policy.js';
import { isImageFile } from './vision.js';
import { parseArgs } from './agent.js';
import { normalizeRoots } from './workroots.js';
import { effectiveSandbox } from './shell-sandbox.js';
import { ocrImage } from './ocr.js';

/** Выполнить вызов. @returns {Promise<{ call: object, args: object, outcome: object }>} */
export async function executeCall(call, env) {
  const { secretFilter, signal, emit, tools, allTools, toolCtx, skillGrants, audit, checkpoint, tracer, runSpan, policyCtx, approve, hooks, settings, trusted, projectDir, history: getHistory } = env;

    // Знаки [СКРЫТО:…] в аргументах — обратно в значения (N3): файл не испортится.
    const args = parseArgs(secretFilter.unmask(call.function.arguments));
    let outcome;
    if (signal.aborted) {
      // Ответ на каждый tool_call обязателен, иначе следующий запрос получит 400.
      outcome = { ok: false, content: 'Остановлено пользователем до выполнения.' };
    } else {
      emit({ type: 'tool_call', id: call.id, name: call.function.name, args });
      const entry = tools.find((t) => t.name === call.function.name) || allTools.find((t) => t.name === call.function.name);
      if (!entry) {
        outcome = { ok: false, content: `Ошибка: инструмент ${call.function.name} недоступен в текущем режиме или не существует` };
      } else {
        // Живой вывод команды в карточку (CC7.4) и «Стоп», который останавливает процесс.
        const callCtx = {
          ...toolCtx,
          signal,
          progress: (text) => emit({ type: 'tool_progress', id: call.id, text: String(text).slice(0, 8000) }),
          todos: (todos) => emit({ type: 'todos', todos }),
          grantRules: (rules, skill) => {
            const fresh = rules.filter((r) => !skillGrants.includes(r));
            if (!fresh.length) return;
            skillGrants.push(...fresh);
            emit({ type: 'notice', level: 'info', text: `Навык «${skill}» разрешил на этот прогон: ${fresh.join(', ')}` });
            audit?.({ at: new Date().toISOString(), tool: 'load_skill', source: 'skill', cls: 'read', subject: skill, decision: 'grant', rules: fresh });
          },
          // Чекпоинт правки — к последнему сообщению пользователя (CC6.1).
          beforeWrite: (file) => {
            try {
              let turn = -1;
              for (let k = getHistory().length - 1; k >= 0; k -= 1) {
                if (getHistory()[k].role === 'user') {
                  turn = k;
                  break;
                }
              }
              checkpoint?.record(file, turn);
            } catch {
              /* чекпоинт не должен ломать правку */
            }
          },
        };
        // Спан инструмента (F22): класс, решение PolicyEngine, подтверждение, время.
        // Имя навыка — для метрик использования навыков (E1.12); файл навыка — не загрузка.
        const skillName = entry.name === 'load_skill' && !args?.file ? String(args?.name || '').toLowerCase().slice(0, 80) : '';
        const toolSpan = tracer.start('agent.tool', { 'agent.tool': entry.name, 'agent.tool.class': entry.cls, 'agent.tool.source': entry.source, ...(skillName ? { 'agent.skill': skillName } : {}) }, runSpan);
        callCtx.span = toolSpan;
        try {
          outcome = await runToolCall({ entry, args, ctx: callCtx, policy: policyCtx, approve, audit, hooks });
          toolSpan.end({
            'agent.decision': outcome.decision?.action,
            'agent.decision.source': outcome.decision?.source,
            'agent.decision.risk': outcome.decision?.risk,
            'agent.approved': outcome.approved,
            'agent.tool.ok': outcome.ok !== false,
          });
        } catch (err) {
          toolSpan.end({}, err?.message || String(err));
          throw err;
        }
        // Автопроверка после правки (CC1.11): ошибки — сразу в результат правки.
        if (settings.autoDiagnostics && trusted && outcome?.ok !== false && entry.cls === 'write' && typeof args?.path === 'string' && /\.((c|m)?(j|t)sx?|pyi?)$/i.test(args.path) && !signal.aborted) {
          try {
            const file = resolveIn(toolCtx.roots, args.path, { allowOutside: Boolean(settings.allowOutsideProject) });
            const result = await runDiagnostics(projectDir, { file, signal, timeoutMs: 60_000 });
            if (result.items.some((i) => i.severity === 'error')) {
              outcome = { ...outcome, content: `${outcome.content}\n\n[Диагностика после правки]\n${formatDiagnostics({ ...result, items: result.items.filter((i) => i.severity === 'error') }, projectDir)}` };
            }
          } catch {
            /* проверка не должна ломать правку */
          }
        }
      }
    }
    return { call, args, outcome };
}

/** Результат вызова — в историю и ленту. */
export function recordResult(item, env) {
  const { emit, audit, settings, trusted, projectDir, loadedInstructions, injection, touched, toolCtx, snapshot, history: getHistory } = env;

    const { call, args } = item;
    let { outcome } = item;
    // Вложенный AGENTS.md папки, которую агент тронул впервые (CC4.1) — к результату.
    if (trusted && outcome.ok && typeof args?.path === 'string') {
      try {
        const nested = nestedInstructions(projectDir, path.resolve(projectDir, args.path), loadedInstructions);
        if (nested.length) {
          outcome = {
            ...outcome,
            content: `${outcome.content}\n\n${nested.map((n) => `[Правила из ${n.rel} — действуют для файлов этой папки]\n${n.text}`).join('\n\n')}`,
          };
          emit({ type: 'notice', text: `Загружены правила: ${nested.map((n) => n.rel).join(', ')}` });
        }
      } catch {
        /* инструкции не должны ломать шаг */
      }
    }
    if (!injection.taint && isDataTool(call.function.name)) {
      const hit = detectInjection(outcome.content);
      if (hit) {
        injection.taint = { ...hit, source: call.function.name, path: args?.path || args?.query || '' };
        emit({ type: 'notice', level: 'warn', text: `В прочитанном (${call.function.name}${injection.taint.path ? ` ${injection.taint.path}` : ''}) похоже на внушённые указания: ${hit.why}. До конца ответа действия агента — только с вашего подтверждения.` });
        audit?.({ at: new Date().toISOString(), tool: call.function.name, source: 'injection', cls: 'read', subject: String(injection.taint.path).slice(0, 300), decision: 'injection.taint', reason: hit.why, snippet: hit.snippet });
      }
    }
    if (outcome.ok !== false && typeof args?.path === 'string' && ['write', 'delete'].includes(classifyTool(call.function.name))) touched.add(args.path);
    emit({ type: 'tool_result', id: call.id, name: call.function.name, content: outcome.content, ok: outcome.ok, diff: outcome.diff || null });
    // read_file картинки (CC1.3): путь — в результат, сама картинка уйдёт в запрос.
    let images = Array.isArray(outcome.images) && outcome.images.length ? outcome.images : null;
    if (!images && call.function.name === 'read_file' && outcome.ok !== false && isImageFile(args?.path) && /^Изображение /.test(String(outcome.content))) {
      try {
        images = [resolveIn(toolCtx.roots, args.path, { allowOutside: Boolean(settings.allowOutsideProject) })];
      } catch {
        images = null;
      }
    }
    getHistory().push({
      role: 'tool',
      tool_call_id: call.id,
      name: call.function.name,
      content: outcome.content,
      ...(outcome.diff ? { diff: outcome.diff } : {}),
      ...(images ? { images } : {}),
    });
    snapshot();
}

/**
 * Контекст вызова инструментов на шаге: рабочие папки, вывод, отметки чтения, песочница, OCR,
 * поиск и т. п. (вынесено из runAgentInner). `vision` — функция: модель может перестать принимать картинки.
 */
export function createToolContext({ projectDir, attribution, extraDirs, settings, readFiles, route, kind, project, trusted, ask, skillDirs }) {
  return {
    projectDir,
    // Кто и какой моделью делает коммит (E2.7, ADR 0116).
    attribution,
    // Папка длинных выводов (CC1.13) — тоже рабочая: агент дочитывает её read_file/grep.
    roots: normalizeRoots(projectDir, [...extraDirs, ...(settings.outputDir ? [{ dir: settings.outputDir, name: 'вывод' }] : [])]),
    outputDir: settings.outputDir || null,
    // Какие файлы агент прочитал в этом прогоне — правка вслепую запрещена (CC1.2).
    readFiles,
    // Видит ли модель картинки — read_file отвечает по-разному (CC1.3).
    vision: () => route.useImages,
    allowOutsideProject: settings.allowOutsideProject,
    guardrails: settings.guardrails,
    repowise: settings.repowise,
    // Песочница с учётом вида чата и проекта (CW1.3).
    shellSandbox: effectiveSandbox(settings.shellSandbox, { kind, project }),
    trashDir: settings.trashDir,
    // PDF из Markdown через Chromium (CW2.4) — функция из main.
    renderPdf: settings.renderPdf,
    renderPng: settings.renderPng,
    browser: settings.browser || null,
    // OCR (F19): тот же движок, что у кнопки вложения; настройки — из приложения.
    ocr: settings.ocr?.enabled === false ? null : (filePath, opts = {}) => ocrImage({ filePath, ...opts, settings }),
    previewDir: settings.previewDir,
    // Защищённые ветки (CC11.6): по умолчанию main и master.
    protectedBranches: Array.isArray(settings.protectedBranches) ? settings.protectedBranches : undefined,
    // Поиск: провайдер и ключ из настроек (ADR 0056).
    webConfig: settings.webSearch || {},
    dockerAvailable: settings.dockerAvailable,
    trusted,
    ask,
    skillDirs,
  };
}
