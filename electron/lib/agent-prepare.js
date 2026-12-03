/**
 * Подготовка шага агента (R3.1): автокомпакция у порога контекста (CC5.3), событие заполнения
 * контекста, хуки плагинов над историей (ADR 0030). Вынесено из runAgentInner без изменения
 * поведения.
 */
import { contextBreakdown, needsCompaction } from './context.js';
import { compactHistory } from './agent.js';

/**
 * Автокомпакция: у порога контекста старая часть → сводка, а не молчаливая обрезка.
 * История сжимается на месте. @returns {Promise<'stopped'|undefined>} 'stopped' — пользователь остановил
 */
export async function autoCompact({ settings, history, contextWindow, system, tools, hooks, route, signal, emit, snapshot }) {
  if (settings.autoCompact === false || !needsCompaction(history, { window: contextWindow, system, tools: tools.map((t) => t.schema) })) return undefined;
  emit({ type: 'compact:start', auto: true });
  try {
    // Хук PreCompact может подсказать, что обязательно сохранить в сводке.
    const pre = hooks?.has('PreCompact') ? await hooks.run('PreCompact', { trigger: 'auto' }) : null;
    const marker = await compactHistory({ client: route.client, model: route.model, history, signal, keepTokens: Math.round(contextWindow * 0.25), auto: true, instructions: pre?.context?.join('\n') || '' });
    if (marker) {
      emit({ type: 'compaction', marker });
      snapshot();
    }
  } catch (err) {
    if (signal.aborted) return 'stopped';
    emit({ type: 'notice', text: `Автокомпакция не удалась: ${err?.message || String(err)}. Старые сообщения будут обрезаны.` });
  }
  return undefined;
}

/** Заполнение контекста — в окно. */
export function emitContext({ system, tools, history, contextWindow, emit }) {
  const view = contextBreakdown({ system, tools: tools.map((t) => t.schema), history, window: contextWindow });
  emit({ type: 'context', used: view.used, window: contextWindow, exact: view.exact });
}

/** Хуки плагинов над историей: плагин живёт в отдельном процессе, хук асинхронный. @returns история */
export async function applyTransforms(transforms, history) {
  let next = history;
  for (const transform of transforms) {
    try {
      const result = await transform(next);
      if (Array.isArray(result)) next = result;
    } catch {
      /* плагин не должен ломать диалог */
    }
  }
  return next;
}
