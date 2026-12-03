import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
/**
 * Выполнение одного вызова инструмента через PolicyEngine (ADR 0027).
 *
 * Инструменты сами разрешение не спрашивают: цикл агента вызывает
 * `runToolCall`, который решает allow / ask / deny для любого источника —
 * встроенного инструмента, MCP или плагина. Новый инструмент нельзя
 * «забыть» защитить.
 *
 * Модуль не зависит от Electron.
 */
import { classifyTool, evaluate, subjectOf, summarize, suggestRules } from './policy.js';
import { effectiveCommand } from './tools/shell.js';
import { pushViolation, currentBranch, DEFAULT_PROTECTED } from './git-guard.js';
import { unifiedDiff } from './diff.js';
import { safeSlice, safeTail } from './text-safe.js';

const ARGS_PREVIEW = 2000;

/**
 * Описание инструмента для цикла агента.
 * @param {object} schema OpenAI tool schema `{type:'function', function:{name,...}}`
 * @param {object} meta { source: 'builtin'|'plugin'|'mcp', kind?, annotations?, run, precheck? }
 */
export function toolEntry(schema, meta = {}) {
  const name = schema?.function?.name || '';
  return {
    name,
    schema: { type: 'function', function: schema.function },
    source: meta.source || 'builtin',
    cls: classifyTool(name, meta),
    run: meta.run,
    precheck: meta.precheck,
    preview: meta.preview,
    assess: meta.assess,
  };
}

/** Ответ пользователя в едином виде. Старый approve возвращал true / false / строку. */
export function normalizeAnswer(answer) {
  if (answer === true) return { allow: true };
  if (answer === false || answer == null) return { allow: false };
  if (typeof answer === 'string') return { allow: false, message: answer };
  return {
    allow: answer.allow === true,
    remember: answer.remember || null,
    rules: Array.isArray(answer.rules) ? answer.rules : [],
    feedback: String(answer.feedback || '').trim(),
    message: answer.message || '',
  };
}

/* ---------- единый лимит вывода (CC1.13, ADR 0054) ---------- */

export const MAX_TOOL_OUTPUT = 30_000;
const KEEP_DAYS = 7;

const WRITE_CHUNK = 256 * 1024;

/**
 * Записать текст частями и посчитать строки: между частями main-процесс обрабатывает события.
 * Граница части не режет суррогатную пару — иначе в файл попал бы U+FFFD.
 */
async function writeInChunks(file, content) {
  const handle = await fs.promises.open(file, 'w');
  let lines = 1;
  try {
    for (let pos = 0; pos < content.length; ) {
      let end = Math.min(pos + WRITE_CHUNK, content.length);
      const code = content.charCodeAt(end - 1);
      if (end < content.length && code >= 0xd800 && code <= 0xdbff) end -= 1;
      const part = content.slice(pos, end);
      for (let i = part.indexOf('\n'); i !== -1; i = part.indexOf('\n', i + 1)) lines += 1;
      await handle.write(part, null, 'utf8');
      pos = end;
    }
  } finally {
    await handle.close();
  }
  return lines;
}

/**
 * Длинный результат любого инструмента (встроенного, MCP, плагина) — целиком в
 * файл `<данные>/tool-output/…`, модели — начало, конец и путь `@вывод/…`.
 * Без папки вывода — просто обрезка. Запись и уборка старых файлов — асинхронно (R5.3).
 */
export async function spillOutput(ctx, tool, content) {
  if (content.length <= MAX_TOOL_OUTPUT) return content;
  // Границы — по символам, а не по кодовым единицам: разрезанная суррогатная
  // пара даёт одиночный surrogate и 400 от шлюза (ADR 0107).
  const head = safeSlice(content, Math.floor(MAX_TOOL_OUTPUT * 0.7));
  const tail = safeTail(content, Math.floor(MAX_TOOL_OUTPUT * 0.2));
  if (!ctx?.outputDir) return `${head}\n\n… обрезано ${content.length - head.length - tail.length} символов …\n\n${tail}`;
  try {
    await fs.promises.mkdir(ctx.outputDir, { recursive: true });
    const now = Date.now();
    for (const name of await fs.promises.readdir(ctx.outputDir)) {
      const full = path.join(ctx.outputDir, name);
      try {
        if (now - (await fs.promises.stat(full)).mtimeMs > KEEP_DAYS * 86_400_000) await fs.promises.rm(full, { force: true });
      } catch {
        /* файл занят — удалится в следующий раз */
      }
    }
    const name = `${new Date(now).toISOString().replace(/[:.]/g, '-')}-${String(tool).replace(/[^\w-]/g, '_').slice(0, 40)}-${crypto.randomBytes(3).toString('hex')}.txt`;
    const lines = await writeInChunks(path.join(ctx.outputDir, name), content);
    return `${head}\n\n… вывод длиннее ${MAX_TOOL_OUTPUT} символов (${content.length} символов, ${lines} строк). Полностью — @вывод/${name}: read_file с offset/limit или grep по этому пути …\n\n${tail}`;
  } catch {
    return `${head}\n\n… обрезано …\n\n${tail}`;
  }
}

function preview(args) {
  const json = JSON.stringify(args ?? {}, null, 2);
  return json.length > ARGS_PREVIEW ? `${safeSlice(json, ARGS_PREVIEW)}\n…` : json;
}

function deniedText(entry, decision, answer) {
  if (decision.action === 'deny') return decision.reason || 'Действие запрещено политикой.';
  if (answer?.message) return answer.message;
  const base = `Пользователь отклонил вызов ${entry.name}.`;
  return answer?.feedback ? `${base} Пользователь пишет: ${answer.feedback}` : base;
}

/** Ошибка аргументов до вопроса пользователю: текст ошибки или null. */
function precheckProblem(entry, ctx, args) {
  if (typeof entry.precheck !== 'function') return null;
  try {
    return entry.precheck(ctx, args) || null;
  } catch (err) {
    return `Ошибка: ${err?.message || String(err)}`;
  }
}

/** Diff правки — в запрос разрешения и в карточку результата (CC7.3). */
function previewDiff(entry, ctx, args) {
  if (typeof entry.preview !== 'function') return null;
  try {
    const { before, after } = entry.preview(ctx, args) || {};
    return before !== undefined && after !== undefined ? unifiedDiff(before, after) : null;
  } catch {
    return null;
  }
}

/** Защита веток (CC11.6): пуш в main/master запрещён в любом режиме, как guardrails. */
function guardProtectedBranches(decision, { entry, ctx, command, subject }) {
  if (entry.cls !== 'exec' || decision.action === 'deny') return decision;
  const why = pushViolation(command ?? subject, { protectedBranches: ctx.protectedBranches ?? DEFAULT_PROTECTED, branchOf: () => currentBranch(ctx.projectDir) });
  return why ? { ...decision, action: 'deny', source: 'protected-branch', reason: `Запрещено: ${why}. Защищённые ветки — «Настройки» → «Защищённые ветки».` } : decision;
}

/** В прочитанном нашлись внушённые указания (CC2.10): «Авто» больше не решает молча. */
function guardInjection(decision, { entry, policy }) {
  const taint = policy.getTaint ? policy.getTaint() : null;
  if (!taint || decision.action !== 'allow' || decision.source !== 'classifier' || entry.cls === 'read') return decision;
  return {
    ...decision,
    action: 'ask',
    source: 'injection',
    risk: 'high',
    recommended: 'deny',
    why: `в прочитанном (${taint.source}${taint.path ? ` ${taint.path}` : ''}) найдено похожее на внушённые указания — ${taint.why}: «${taint.snippet}». Проверьте, что действие нужно вам`,
  };
}

/**
 * Оплата и покупки в браузере агента (CW4.2): спросить всегда, даже при правиле allow и в
 * «Без вопросов»/«Авто»; в «Не спрашивать» — запрет. @returns {{ decision, forced }}
 */
async function guardPayment(decision, { entry, ctx, args, mode }) {
  if (decision.action === 'deny' || entry.source !== 'builtin' || typeof entry.assess !== 'function') return { decision, forced: false };
  const why = await entry.assess(ctx, args);
  if (!why) return { decision, forced: false };
  return {
    forced: true,
    decision:
      mode === 'dontAsk'
        ? { ...decision, action: 'deny', source: 'browser-payment', reason: `Без пользователя нельзя: ${why}` }
        : { ...decision, action: 'ask', source: 'browser-payment', risk: 'high', recommended: 'deny', why: `${why} — такие действия подтверждает только пользователь` },
  };
}

/**
 * PreToolUse (ADR 0035): хук не может разрешить то, что запретили guardrails, правило deny или
 * «План», но может запретить, потребовать вопрос или снять его. @returns {{ decision, hookNote }}
 */
async function applyPreToolHook(decision, { entry, args, mode, hooks, forced }) {
  if (decision.action === 'deny' || !hooks?.has('PreToolUse', entry.name)) return { decision, hookNote: '' };
  const hook = await hooks.run('PreToolUse', { tool_name: entry.name, tool_input: args, tool_class: entry.cls, permission_mode: mode });
  let next = decision;
  if (hook.decision === 'deny') {
    next = { ...decision, action: 'deny', source: 'hook', reason: `Хук PreToolUse отклонил вызов: ${hook.reason || 'без причины'}` };
  } else if (hook.decision === 'ask' && decision.action === 'allow') {
    next = { ...decision, action: 'ask', source: 'hook', why: hook.reason || 'так требует хук PreToolUse' };
  } else if (hook.decision === 'allow' && decision.action === 'ask' && !forced) {
    next = { ...decision, action: 'allow', source: 'hook' };
  }
  return { decision: next, hookNote: hook.context.length ? hook.context.join('\n') : '' };
}

/** Вопрос пользователю, если решение — «спросить». @returns ответ или null */
async function askApproval(decision, { entry, args, subject, approve, forced, diff }) {
  if (decision.action !== 'ask') return null;
  if (typeof approve !== 'function') return { allow: false, message: 'Подтверждение недоступно — действие отклонено.' };
  return normalizeAnswer(
    await approve({
      tool: entry.name,
      source: entry.source,
      cls: entry.cls,
      summary: summarize({ tool: entry.name, cls: entry.cls, args, subject }),
      subject,
      args: preview(args),
      risk: decision.risk,
      why: decision.why,
      decisionSource: decision.source,
      recommended: decision.recommended,
      rule: decision.rule || null,
      // Оплату запомнить нельзя: каждое такое действие — отдельное решение.
      suggestions: forced ? [] : suggestRules({ tool: entry.name, cls: entry.cls, subject }),
      mode: decision.mode,
      diff,
    }),
  );
}

/** В историю — укороченный diff: полный размер сессии не нужен. */
const shortDiffOf = (diff) => (diff ? { added: diff.added, removed: diff.removed, created: diff.created, lines: diff.lines.slice(0, 120), truncated: diff.truncated || diff.lines.length > 120 } : null);

/**
 * Контекст запуска. Плагины старого формата сами зовут ctx.approve — вызов уже разрешён.
 * ask, progress и signal — только встроенным инструментам; плагину уходят данные (ADR 0030).
 */
function runContext(ctx, builtin) {
  const only = (value) => (builtin ? value : undefined);
  return { ...ctx, approve: async () => true, ask: only(ctx.ask), progress: only(ctx.progress), signal: only(ctx.signal), todos: only(ctx.todos), beforeWrite: only(ctx.beforeWrite), grantRules: only(ctx.grantRules) };
}

/** PostToolUse: контекст от хука дописывается к результату; block — замечание агенту. */
async function applyPostToolHook(content, { entry, args, hooks }) {
  if (!hooks?.has('PostToolUse', entry.name)) return content;
  const post = await hooks.run('PostToolUse', { tool_name: entry.name, tool_input: args, tool_response: safeSlice(content, 20000) });
  let next = content;
  if (post.context.length) next = `${next}\n\n[Хук PostToolUse]\n${post.context.join('\n')}`;
  if (post.decision === 'block') next = `${next}\n\n[Хук PostToolUse: ${post.reason || 'результат не принят'}. Исправь и проверь снова.]`;
  return next;
}

/** Запуск разрешённого вызова. */
async function executeAllowed({ entry, args, ctx, hooks, decision, hookNote, diff }) {
  try {
    const builtin = entry.source === 'builtin';
    const result = await entry.run(runContext(ctx, builtin), args);
    // Встроенный инструмент может вернуть { content, images } — картинки для модели (CW2.5).
    const images = builtin && result && typeof result === 'object' && Array.isArray(result.images) ? result.images : null;
    let content = await spillOutput(ctx, entry.name, String(images ? result.content : result));
    if (hookNote) content = `${content}\n\n[Хук PreToolUse]\n${hookNote}`;
    content = await applyPostToolHook(content, { entry, args, hooks });
    return { ok: true, content, decision, approved: true, diff: shortDiffOf(diff), ...(images ? { images } : {}) };
  } catch (err) {
    return { ok: false, content: `Ошибка: ${err?.message || String(err)}`, decision, approved: true };
  }
}

/**
 * @param {object} p
 * @param {object} p.entry   элемент из toolEntry
 * @param {object} p.args    разобранные аргументы
 * @param {object} p.ctx     контекст инструмента (projectDir, guardrails, …)
 * @param {object} p.policy  { getMode(), getRules(), role }
 * @param {Function} p.approve async (request) → answer
 * @param {Function} [p.audit] (record) → void
 * @returns {Promise<{ok:boolean, content:string, decision:object, approved:boolean}>}
 */
export async function runToolCall({ entry, args, ctx, policy = {}, approve, audit, hooks = null }) {
  const started = Date.now();
  const mode = policy.getMode ? policy.getMode() : 'manual';
  const rules = policy.getRules ? policy.getRules() : {};
  const command = entry.cls === 'exec' ? effectiveCommand(ctx, args) : undefined;
  const subject = subjectOf({ tool: entry.name, cls: entry.cls, args, projectDir: ctx.projectDir, command, roots: ctx.roots, browserHost: ctx.browser?.host?.() || '' });

  const record = (extra) => {
    try {
      audit?.({ at: new Date().toISOString(), tool: entry.name, source: entry.source, cls: entry.cls, subject: subject == null ? null : String(subject).slice(0, 500), mode, ms: Date.now() - started, ...extra });
    } catch {
      /* журнал не должен ломать прогон */
    }
  };

  // Ошибку аргументов показываем до вопроса пользователю.
  const problem = precheckProblem(entry, ctx, args);
  if (problem) {
    record({ decision: 'precheck', reason: problem });
    return { ok: false, content: problem, decision: { action: 'precheck' }, approved: false };
  }
  const diff = previewDiff(entry, ctx, args);

  let decision = evaluate({ tool: entry.name, cls: entry.cls, subject, mode, rules, guardrails: ctx.guardrails, role: policy.role || 'admin' });
  decision = guardProtectedBranches(decision, { entry, ctx, command, subject });
  decision = guardInjection(decision, { entry, policy });
  const payment = await guardPayment(decision, { entry, ctx, args, mode });
  const { forced } = payment;
  const pre = await applyPreToolHook(payment.decision, { entry, args, mode, hooks, forced });
  decision = pre.decision;

  const answer = await askApproval(decision, { entry, args, subject, approve, forced, diff });
  const allowed = decision.action === 'allow' || (decision.action === 'ask' && answer?.allow === true);
  record({
    decision: decision.action,
    source_of_decision: decision.source,
    rule: decision.rule || null,
    risk: decision.risk,
    answer: answer ? { allow: answer.allow, remember: answer.remember || null, rules: answer.rules || [] } : null,
  });
  if (!allowed) return { ok: false, content: deniedText(entry, decision, answer), decision, approved: false };
  return executeAllowed({ entry, args, ctx, hooks, decision, hookNote: pre.hookNote, diff });
}
