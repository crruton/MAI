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
