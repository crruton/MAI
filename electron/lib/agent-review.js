/**
 * Вердикт ревизора по финальному ответу (F5, ADR 0064; ADR 0006): ревизор-субагент читает
 * изменённые файлы сам, без изменений — проверка ответа моделью. Ревизор недоступен — ответ принят.
 * Вынесено из runAgentInner (agent.js) без изменения поведения (R3.1).
 */
import { modelCapabilities } from './capabilities.js';
import { reviewAnswer, reviewContext, parseVerdict, VERIFY_PROMPT } from './reviewer.js';
import { safeSlice } from './text-safe.js';
import { runAgent, REVIEWER_TOOLS } from './agent.js';

/** @returns {Promise<{ verdict: 'approve'|'revise', reason: string, instructions: string }>} */
export async function reviewVerdict({ reviewer, model, touched, settings, projectDir, currentMode, kind, task, content, signal, mcp, policyCtx, trusted, clientFactory, extraDirs, tracer, runSpan, reviewerClient, emit }) {
  let verdict;
  const reviewModel = reviewer.model || model;
  const reviewCaps = modelCapabilities(reviewModel, reviewer.provider);
  try {
    if (touched.size && reviewer.verify !== false) {
      // Ревизор-субагент (F5, ADR 0064): читает изменённые файлы сам, ничего не меняет.
      const sub = await runAgent({
        settings: { ...settings, maxIterations: 12 },
        provider: reviewer.provider,
        projectDir,
        model: reviewModel,
        messages: [
          {
            role: 'user',
            content: `${VERIFY_PROMPT}\n${reviewContext({ mode: currentMode(), kind })}\n\nЗадача:\n${safeSlice(task, 8000)}\n\nОтвет агента:\n${safeSlice(content, 12000)}\n\nИзменённые файлы:\n${[...touched].slice(0, 50).map((f) => `- ${f}`).join('\n')}`,
          },
        ],
        emit: (e) => (e.type === 'notice' ? emit(e) : undefined),
        approve: async () => ({ allow: false, message: 'Ревизор только читает' }),
        signal,
        mcp,
        pluginTools: [],
        transforms: [],
        policy: { role: policyCtx.role, getMode: () => 'plan', getRules: () => ({}) },
        trusted,
        clientFactory,
        extraDirs,
        kind,
        tracer,
        parentSpan: runSpan,
        subagent: { def: { name: 'reviewer', description: 'ревизор', tools: REVIEWER_TOOLS, prompt: VERIFY_PROMPT } },
      });
      const final = [...sub].reverse().find((m) => m.role === 'assistant' && m.content)?.content || '';
      verdict = parseVerdict(final) || { verdict: 'approve', reason: 'Ревизор не вернул вердикт — ответ принят', instructions: '' };
    } else {
      verdict = await reviewAnswer({
        client: reviewerClient,
        model: reviewModel,
        task,
        answer: content,
        signal,
        mode: currentMode(),
        kind,
        requestOptions: reviewCaps.temperature ? { temperature: 0 } : {},
      });
    }
  } catch (err) {
    verdict = {
      verdict: 'approve',
      reason: `Ревизор недоступен: ${err?.message || String(err)}`,
      instructions: '',
    };
  }
  return verdict;
}

/** Сообщение ассистента по итогам хода: текст, рассуждения, usage, вызовы инструментов. */
export function assistantMessageOf({ content, reasoning, calls, usage, model }) {
  const message = { role: 'assistant', content: content || null, model };
  if (usage) message.usage = usage;
  if (reasoning) message.reasoning = reasoning;
  if (calls.length) {
    message.tool_calls = calls.map((c) => ({
      id: c.id || `call_${Math.random().toString(36).slice(2)}`,
      type: 'function',
      function: { name: c.name, arguments: c.arguments || '{}' },
    }));
  }
  return message;
}

/**
 * Ответ без вызовов инструментов: хук Stop (ADR 0035, не больше 3 раз) и ревизор (не больше
 * maxReviewRounds) могут не принять работу — тогда их замечание в историю и ещё шаг.
 * @returns {Promise<'continue'|'done'>}
 */
export async function finishAnswer({ subagent, hooks, rounds, content, history, snapshot, reviewerClient, maxReviewRounds, userTask, emit, reviewer, route, touched, settings, projectDir, currentMode, kind, signal, mcp, policyCtx, trusted, clientFactory, extraDirs, tracer, runSpan }) {
  // Хук Stop (ADR 0035): может не дать закончить, пока условие не выполнено. Не больше 3 раз.
  if (!subagent && hooks?.has('Stop') && rounds.stop < 3) {
    const stop = await hooks.run('Stop', { last_assistant_message: safeSlice(content, 20000), stop_hook_round: rounds.stop + 1 });
    if (stop.decision === 'block') {
      rounds.stop += 1;
      history.push({
        role: 'hook',
        event: 'Stop',
        content: `[Хук Stop, раунд ${rounds.stop}] Работа не принята: ${stop.reason || 'условие не выполнено'}${stop.context.length ? `\n${stop.context.join('\n')}` : ''}`,
      });
      snapshot();
      return 'continue';
    }
  }
  // Ревизор проверяет финальный ответ. При revise причина добавляется
  // в историю как сообщение пользователя, и цикл продолжается.
  if (!subagent && reviewerClient && rounds.review < maxReviewRounds) {
    const task = String(userTask || '');
    rounds.review += 1;
    emit({ type: 'review:start', round: rounds.review, model: reviewer.model || route.model });
    const verdict = await reviewVerdict({ reviewer, model: route.model, touched, settings, projectDir, currentMode, kind, task, content, signal, mcp, policyCtx, trusted, clientFactory, extraDirs, tracer, runSpan, reviewerClient, emit });
    emit({ type: 'review:result', round: rounds.review, ...verdict });
    if (verdict.verdict === 'revise') {
      history.push({
        role: 'review',
        round: rounds.review,
        content: `[Ревизор, раунд ${rounds.review}] ${verdict.reason}\n\nЧто исправить:\n${verdict.instructions || 'Уточни ответ и проверь результат.'}`,
      });
      snapshot();
      return 'continue';
    }
  }
  return 'done';
}
