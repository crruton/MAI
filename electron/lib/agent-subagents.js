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

/** Изоляция (CC8.5): только в git-репозитории с коммитами. @returns {{ worktree } | { error }} */
function isolatedCopy(projectDir, settings) {
  const repo = repoRoot(projectDir);
  if (!repo) return { error: 'Ошибка: изоляция worktree недоступна — папка проекта не git-репозиторий с коммитами. Запусти без isolation или сначала сделай коммит.' };
  try {
    return { worktree: createWorktree({ repo, baseDir: settings.worktreeDir || path.join(os.tmpdir(), 'mai-worktrees') }) };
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

/**
 * @param {object} run параметры прогона и функции history(), model(), provider(), usingFallback(), addUsage(u)
 * @returns {{ agentEntry: object|null, agentResultEntry: object|null, defOf: (args: object) => object|undefined }}
 */
export function createSubagentTools(run) {
  const { settings, projectDir, attribution, approve, signal, mcp, pluginTools, permissionMode, policy, audit, trusted, checkpoint, hooks, clientFactory, contextWindow, skillDirs, extraDirs, kind, fallback, effort, tracer, runSpan, project, background, agentDefs, emit, subagent, touched } = run;
  // Инструмент agent (CC8.1): подзадача — субагенту со своим контекстом.
  const defOf = (args) => (agentDefs || []).find((d) => d.name === args?.type);

  /** Фон (CC8.6): только без вопросов о правках в проекте — чтение или своя копия. */
  const startInBackground = (def, args, ctx, worktree, readOnly) => {
    if (!background) {
      if (worktree) removeWorktree(worktree);
      return 'Ошибка: фоновые субагенты здесь недоступны (нет окна, куда прислать итог).';
    }
    if (!readOnly && !worktree) return 'Ошибка: в фоне можно запускать только субагентов для чтения или с isolation: "worktree".';
    const controller = new AbortController();
    const task = background.start({
      type: def.name,
      description: String(args.description || def.name).slice(0, 80),
      abort: () => controller.abort(),
      run: () => executeSubagent(def, args, { ...ctx, progress: null }, worktree, controller.signal),
    });
    return `Субагент ${def.name} запущен в фоне: ${task.id}. Продолжай работу; итог придёт сообщением, проверить раньше — agent_result с id ${task.id}.`;
  };

  const runSubagent = async (ctx, args) => {
    const def = defOf(args);
    if (!def) return `Ошибка: нет субагента «${args?.type}». Доступны: ${(agentDefs || []).map((d) => d.name).join(', ')}`;
    if (!String(args?.prompt || '').trim()) return 'Ошибка: пустая задача субагента';
    const readOnly = isReadOnlyDef(def);
    // Изоляция (CC8.5): только для пишущих субагентов.
    const isolate = !readOnly && (args.isolation === 'worktree' || def.isolation === 'worktree');
    const copy = isolate ? isolatedCopy(projectDir, settings) : { worktree: null };
    if (copy.error) return copy.error;
    if (args.background === true) return startInBackground(def, args, ctx, copy.worktree, readOnly);
    return executeSubagent(def, args, ctx, copy.worktree, signal);
  };

  /** Сам прогон субагента; при изоляции — в рабочей копии, затем слияние по подтверждению. */
  const executeSubagent = async (def, args, ctx, worktree, runSignal) => {
    const subDir = worktree ? path.join(worktree.dir, path.relative(worktree.repo, realPath(projectDir))) : projectDir;
    const parentTurn = parentTurnOf(run.history());
    const events = subagentEmitter(ctx, emit);
    const subHistory = await runAgent({
      settings: { ...settings, maxIterations: settings.subagentMaxIterations || 20, autoCompact: settings.autoCompact },
      provider: run.provider(),
      projectDir: subDir,
      model: run.model(),
      attribution,
      messages: [{ role: 'user', content: String(args.prompt) }],
      emit: events.emit,
      approve,
      signal: runSignal,
      mcp,
      pluginTools: def.tools ? [] : pluginTools,
      transforms: [],
      reviewer: null,
      permissionMode,
      policy,
      audit,
      trusted,
      // Правки субагента — в чекпоинт хода родителя: откат вернёт и их (CC6.1).
      // В своей копии чекпоинты не нужны: в проект попадёт только то, что слито.
      checkpoint: checkpoint && !worktree ? { record: (file) => checkpoint.record(file, parentTurn) } : null,
      hooks,
      clientFactory,
      contextWindow,
      skillDirs,
      extraDirs: worktree ? [] : extraDirs,
      kind,
      fallback: run.usingFallback() ? null : fallback,
      effort,
      tracer,
      parentSpan: ctx.span || runSpan,
      project,
      subagent: { def },
    });
    const usage = subHistory.filter((m) => m.role === 'assistant' && m.usage).reduce((sum, m) => addUsage(sum, m.usage), null);
    if (usage) run.addUsage(usage);
    const merge = worktree ? await mergeWorktree(def, worktree) : '';
    return subagentReport({ def, args, subHistory, steps: events.steps(), usage, merge });
  };

  /** Слияние рабочей копии субагента (CC8.5): спросить, наложить, записать в чекпоинт хода. */
  const mergeWorktree = async (def, worktree) => {
    let changes;
    try {
      changes = worktreeChanges(worktree);
    } catch (err) {
      removeWorktree(worktree, { keepBranch: true });
      return `[Изменения не слиты: ${err.message}]`;
    }
    if (!changes.files.length) {
      removeWorktree(worktree);
      return '[Рабочая копия: изменений нет]';
    }
    const answer = await approveMerge({ approve, def, changes, permissionMode });
    if (!answer.allow) {
      removeWorktree(worktree, { keepBranch: true });
      return `[Изменения не слиты — остались в ветке ${worktree.branch}:\n${changes.stat}]`;
    }
    try {
      // В чекпоинт хода — до наложения, чтобы откат вернул и эти правки (CC6.1).
      const parentTurn = parentTurnOf(run.history());
      for (const f of changes.files) checkpoint?.record?.(path.join(worktree.repo, f.path), parentTurn);
      applyChanges(worktree, changes);
      removeWorktree(worktree);
      for (const f of changes.files) touched.add(path.relative(realPath(projectDir), path.join(worktree.repo, f.path)) || f.path);
      return `[Изменения слиты в проект:\n${changes.stat}]`;
    } catch (err) {
      removeWorktree(worktree, { keepBranch: true });
      return `[Изменения не слиты: ${err.message}. Они в ветке ${worktree.branch}]`;
    }
  };

  // Итог фонового субагента (CC8.6).
  const agentResultEntry = !subagent && background ? agentResultTool(background) : null;
  const agentEntry = !subagent && agentDefs?.length ? toolEntry(agentToolSchema(agentDefs), { source: 'builtin', run: runSubagent }) : null;
  return { agentEntry, agentResultEntry, defOf };
}
