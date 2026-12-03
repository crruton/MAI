/**
 * Субагенты (CC8.1, CC8.5, CC8.6; ADR 0075): инструменты `agent` и `agent_result`, изоляция в
 * git worktree и слияние по подтверждению. Вынесено из runAgentInner (agent.js) без изменения
 * поведения (R3.1). Изменяемое состояние прогона — через функции `run`: модель и провайдер меняются
 * при запасной модели и планировщике, историю переписывают плагины.
 */
import path from 'node:path';
import os from 'node:os';
import { repoRoot, realPath, createWorktree, worktreeChanges, applyChanges, removeWorktree } from './worktree.js';
import { agentToolSchema, isReadOnlyDef } from './agent-defs.js';
import { toolEntry, normalizeAnswer } from './tool-runner.js';
import { safeSlice } from './text-safe.js';
import { addUsage } from './usage.js';
import { runAgent } from './agent.js';

/** Индекс последнего сообщения пользователя — ход родителя для чекпоинтов (CC6.1); -1 — нет. */
function parentTurnOf(history) {
  for (let k = history.length - 1; k >= 0; k -= 1) if (history[k].role === 'user') return k;
  return -1;
}

/** Изоляция (CC8.5): только в git-репозитории с коммитами. @returns {Promise<{ worktree } | { error }>} */
async function isolatedCopy(projectDir, settings) {
  const repo = await repoRoot(projectDir);
  if (!repo) return { error: 'Ошибка: изоляция worktree недоступна — папка проекта не git-репозиторий с коммитами. Запусти без isolation или сначала сделай коммит.' };
  try {
    return { worktree: await createWorktree({ repo, baseDir: settings.worktreeDir || path.join(os.tmpdir(), 'mai-worktrees') }) };
  } catch (err) {
    return { error: `Ошибка: не удалось создать рабочую копию: ${err.message}` };
  }
}

/** События субагента: в карточку родителя — только ход работы; уведомления — как есть. */
function subagentEmitter(ctx, emit) {
  let steps = 0;
  return {
    steps: () => steps,
    emit: (event) => {
      if (event.type === 'tool_call') {
        steps += 1;
        ctx.progress?.(`▸ ${event.name} ${JSON.stringify(event.args || {}).slice(0, 140)}\n`);
      } else if (event.type === 'notice') {
        emit(event);
      }
    },
  };
}

/** Заголовок и итог субагента: шаги, токены, ответ. */
function subagentReport({ def, args, subHistory, steps, usage, merge }) {
  const final = [...subHistory].reverse().find((m) => m.role === 'assistant' && m.content)?.content || '(субагент не вернул текст)';
  const title = args.description ? ` «${safeSlice(args.description, 80)}»` : '';
  const head = `[Субагент ${def.name}${title}: шагов ${steps}${usage ? `, токенов ↑${usage.input} ↓${usage.output}` : ''}]`;
  return `${head}${merge ? `\n${merge}` : ''}\n\n${safeSlice(final, 20000)}`;
}

/** Подтверждение слияния рабочей копии субагента; без функции подтверждения — отказ. */
async function approveMerge({ approve, def, changes, permissionMode }) {
  if (typeof approve !== 'function') return { allow: false };
  const list = changes.files.map((f) => `${f.status} ${f.path}`).join('\n');
  return normalizeAnswer(
    await approve({
      tool: 'agent_merge',
      source: 'builtin',
      cls: 'write',
      summary: `Слить в проект изменения субагента ${def.name}: файлов ${changes.files.length}`,
      subject: list.slice(0, 2000),
      args: { stat: changes.stat.slice(0, 4000) },
      risk: 'medium',
      why: 'субагент работал в отдельной копии проекта (git worktree); в проект попадёт только то, что вы разрешите',
      decisionSource: 'worktree',
      recommended: 'allow',
      rule: null,
      suggestions: [],
      mode: permissionMode,
    }),
  );
}

/** Инструмент agent_result: состояние и итог фоновых субагентов (CC8.6). */
function agentResultTool(background) {
  return toolEntry(
    {
      type: 'function',
      function: {
        name: 'agent_result',
        description: 'Состояние и итог фоновых субагентов: по id или все запущенные в этом чате.',
        parameters: { type: 'object', properties: { id: { type: 'string' } } },
      },
    },
    {
      source: 'builtin',
      run: (_ctx, a) => {
        const items = a?.id ? [background.get(a.id)].filter(Boolean) : background.list();
        if (!items.length) return a?.id ? `Нет фонового субагента ${a.id}` : 'Фоновых субагентов нет';
        return items.map((t) => `${t.id} · ${t.type} «${t.description}» · ${t.status}${t.result ? `\n${t.result}` : ''}`).join('\n\n');
      },
    },
  );
}

/** Фон (CC8.6): только без вопросов о правках в проекте — чтение или своя копия. execute — сам прогон. */
async function startInBackground(run, { def, args, ctx, worktree, readOnly }, execute) {
  const { background } = run;
  if (!background) {
    if (worktree) await removeWorktree(worktree);
    return 'Ошибка: фоновые субагенты здесь недоступны (нет окна, куда прислать итог).';
  }
  if (!readOnly && !worktree) return 'Ошибка: в фоне можно запускать только субагентов для чтения или с isolation: "worktree".';
  const controller = new AbortController();
  const task = background.start({
    type: def.name,
    description: String(args.description || def.name).slice(0, 80),
    abort: () => controller.abort(),
    run: () => execute(def, args, { ...ctx, progress: null }, worktree, controller.signal),
  });
  return `Субагент ${def.name} запущен в фоне: ${task.id}. Продолжай работу; итог придёт сообщением, проверить раньше — agent_result с id ${task.id}.`;
}

/** Параметры runAgent для субагента: настройки родителя, своя задача, свой каталог и события. */
function subagentOptions(run, { def, args, ctx, worktree, runSignal, emit }) {
  const { settings, projectDir, checkpoint, pluginTools, extraDirs, fallback } = run;
  const parentTurn = parentTurnOf(run.history());
  return {
    settings: { ...settings, maxIterations: settings.subagentMaxIterations || 20, autoCompact: settings.autoCompact },
    provider: run.provider(),
    projectDir: worktree ? path.join(worktree.dir, path.relative(worktree.repo, realPath(projectDir))) : projectDir,
    model: run.model(),
    attribution: run.attribution,
    messages: [{ role: 'user', content: String(args.prompt) }],
    emit,
    approve: run.approve,
    signal: runSignal,
    mcp: run.mcp,
    pluginTools: def.tools ? [] : pluginTools,
    transforms: [],
    reviewer: null,
    permissionMode: run.permissionMode,
    policy: run.policy,
    audit: run.audit,
    trusted: run.trusted,
    // Правки субагента — в чекпоинт хода родителя: откат вернёт и их (CC6.1).
    // В своей копии чекпоинты не нужны: в проект попадёт только то, что слито.
    checkpoint: checkpoint && !worktree ? { record: (file) => checkpoint.record(file, parentTurn) } : null,
    hooks: run.hooks,
    clientFactory: run.clientFactory,
    contextWindow: run.contextWindow,
    skillDirs: run.skillDirs,
    extraDirs: worktree ? [] : extraDirs,
    kind: run.kind,
    fallback: run.usingFallback() ? null : fallback,
    effort: run.effort,
    tracer: run.tracer,
    parentSpan: ctx.span || run.runSpan,
    project: run.project,
    subagent: { def },
  };
}

/** Наложить изменения рабочей копии: сначала в чекпоинт хода (откат вернёт и их, CC6.1). */
async function applyWorktree(run, worktree, changes) {
  const parentTurn = parentTurnOf(run.history());
  for (const f of changes.files) run.checkpoint?.record?.(path.join(worktree.repo, f.path), parentTurn);
  await applyChanges(worktree, changes);
  await removeWorktree(worktree);
  for (const f of changes.files) run.touched.add(path.relative(realPath(run.projectDir), path.join(worktree.repo, f.path)) || f.path);
}

/** Слияние рабочей копии субагента (CC8.5): спросить, наложить, записать в чекпоинт хода. */
async function mergeWorktree(run, def, worktree) {
  let changes;
  try {
    changes = await worktreeChanges(worktree);
  } catch (err) {
    await removeWorktree(worktree, { keepBranch: true });
    return `[Изменения не слиты: ${err.message}]`;
  }
  if (!changes.files.length) {
    await removeWorktree(worktree);
    return '[Рабочая копия: изменений нет]';
  }
  const answer = await approveMerge({ approve: run.approve, def, changes, permissionMode: run.permissionMode });
  if (!answer.allow) {
    await removeWorktree(worktree, { keepBranch: true });
    return `[Изменения не слиты — остались в ветке ${worktree.branch}:\n${changes.stat}]`;
  }
  try {
    await applyWorktree(run, worktree, changes);
    return `[Изменения слиты в проект:\n${changes.stat}]`;
  } catch (err) {
    await removeWorktree(worktree, { keepBranch: true });
    return `[Изменения не слиты: ${err.message}. Они в ветке ${worktree.branch}]`;
  }
}

/**
 * @param {object} run параметры прогона и функции history(), model(), provider(), usingFallback(), addUsage(u)
 * @returns {{ agentEntry: object|null, agentResultEntry: object|null, defOf: (args: object) => object|undefined }}
 */
export function createSubagentTools(run) {
  const { projectDir, settings, signal, background, agentDefs, emit, subagent } = run;
  // Инструмент agent (CC8.1): подзадача — субагенту со своим контекстом.
  const defOf = (args) => (agentDefs || []).find((d) => d.name === args?.type);

  /** Сам прогон субагента; при изоляции — в рабочей копии, затем слияние по подтверждению. */
  const executeSubagent = async (def, args, ctx, worktree, runSignal) => {
    const events = subagentEmitter(ctx, emit);
    const subHistory = await runAgent(subagentOptions(run, { def, args, ctx, worktree, runSignal, emit: events.emit }));
    const usage = subHistory.filter((m) => m.role === 'assistant' && m.usage).reduce((sum, m) => addUsage(sum, m.usage), null);
    if (usage) run.addUsage(usage);
    const merge = worktree ? await mergeWorktree(run, def, worktree) : '';
    return subagentReport({ def, args, subHistory, steps: events.steps(), usage, merge });
  };

  const runSubagent = async (ctx, args) => {
    const def = defOf(args);
    if (!def) return `Ошибка: нет субагента «${args?.type}». Доступны: ${(agentDefs || []).map((d) => d.name).join(', ')}`;
    if (!String(args?.prompt || '').trim()) return 'Ошибка: пустая задача субагента';
    const readOnly = isReadOnlyDef(def);
    // Изоляция (CC8.5): только для пишущих субагентов.
    const isolate = !readOnly && (args.isolation === 'worktree' || def.isolation === 'worktree');
    const copy = isolate ? await isolatedCopy(projectDir, settings) : { worktree: null };
    if (copy.error) return copy.error;
    if (args.background === true) return startInBackground(run, { def, args, ctx, worktree: copy.worktree, readOnly }, executeSubagent);
    return executeSubagent(def, args, ctx, copy.worktree, signal);
  };

  // Итог фонового субагента (CC8.6).
  const agentResultEntry = !subagent && background ? agentResultTool(background) : null;
  const agentEntry = !subagent && agentDefs?.length ? toolEntry(agentToolSchema(agentDefs), { source: 'builtin', run: runSubagent }) : null;
  return { agentEntry, agentResultEntry, defOf };
}
