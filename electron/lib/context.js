/**
 * Контекст модели: оценка, разбор по частям, компакция (бэклог CC5.1–CC5.3).
 *
 * Точное число токенов знает только провайдер (usage.input последнего шага).
 * До первого ответа — оценка по символам. Компакция заменяет старую часть
 * истории сводкой: в сессии остаётся маркер `role: 'compaction'`, модели
 * уходит сводка и сообщения после маркера. Полная история не удаляется.
 *
 * Модуль не зависит от Electron.
 */
import { safeSlice } from './text-safe.js';

export const DEFAULT_CONTEXT = 128_000;
export const AUTO_COMPACT_AT = 0.8;

/** Грубая оценка: ~3 символа на токен для смеси кириллицы, кода и JSON. */
export function estimateTokens(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  return Math.ceil(text.length / 3);
}

/** Сообщения, которые видит модель: после последнего маркера компакции, сводка — первым. */
export function activeHistory(history) {
  let index = -1;
  for (let i = history.length - 1; i >= 0; i -= 1) {
    if (history[i]?.role === 'compaction') {
      index = i;
      break;
    }
  }
  if (index === -1) return history;
  const marker = history[index];
  return [
    { role: 'user', content: `[Сводка предыдущей части диалога — она заменяет ранние сообщения]\n\n${marker.content}` },
    // Компакция внутри хода (ADR 0131): задача пользователя этого хода идёт модели дословно.
    ...(marker.task ? [{ role: 'user', content: `[Текущая задача пользователя — дословно; работа над ней продолжается]\n\n${marker.task}` }] : []),
    ...history.slice(index + 1),
  ];
}

/** Размер истории, которую видит модель, в символах JSON (то же мерило, что у обрезки). */
export function activeChars(history) {
  return JSON.stringify(activeHistory(history)).length;
}

/** Порог обрезки в символах для окна модели: ~3 символа на токен (как estimateTokens). */
export function trimLimitFor(window = DEFAULT_CONTEXT) {
  return Math.max(60_000, Math.round(Number(window || DEFAULT_CONTEXT) * 3));
}

/**
 * Последний известный размер запроса от провайдера и что добавилось после:
 * usage.input + usage.output того ответа + оценка более поздних сообщений.
 */
export function lastKnownTokens(history) {
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const m = history[i];
    if (m?.role === 'compaction') return null;
    if (m?.role === 'assistant' && m.usage?.input) {
      const after = history.slice(i + 1).reduce((n, x) => n + estimateTokens(x.content) + estimateTokens(x.tool_calls || ''), 0);
      return m.usage.input + (m.usage.output || 0) + after;
    }
  }
  return null;
}

/**
 * Разбор контекста по частям для /context.
 * @returns {{ window, used, exact, parts: Array<{ key, label, tokens }> }}
 */
export function contextBreakdown({ system = '', tools = [], history = [], window = DEFAULT_CONTEXT }) {
  const active = activeHistory(history);
  const sum = (filter) => active.filter(filter).reduce((n, m) => n + estimateTokens(m.content) + estimateTokens(m.tool_calls || ''), 0);
  const parts = [
    { key: 'system', label: 'Системный промпт, AGENTS.md, память', tokens: estimateTokens(system) },
    { key: 'tools', label: `Описания инструментов (${tools.length})`, tokens: estimateTokens(tools) },
    { key: 'summary', label: 'Сводка после компакции', tokens: active === history ? 0 : estimateTokens(active[0].content) },
    { key: 'user', label: 'Сообщения пользователя', tokens: sum((m, i) => m.role === 'user' && !(active !== history && i === 0)) },
    { key: 'assistant', label: 'Ответы агента и вызовы', tokens: sum((m) => m.role === 'assistant') },
    { key: 'tool', label: 'Результаты инструментов', tokens: sum((m) => m.role === 'tool') },
    { key: 'other', label: 'Рантаймы и ревизор', tokens: sum((m) => m.role === 'runtime' || m.role === 'review') },
  ];
  const estimated = parts.reduce((n, p) => n + p.tokens, 0);
  const exact = lastKnownTokens(history);
  return { window, used: exact || estimated, exact: Boolean(exact), estimated, parts };
}

/**
 * Где резать для компакции: оставить последние ходы, которые вместе не больше
 * `keepTokens`, и всегда хотя бы последнее сообщение пользователя с ответом.
 * Режем только по границе хода (перед сообщением пользователя) — пары
 * tool_calls → tool не разрываются. Возвращает индекс в history или -1.
 */
export function compactionCut(history, { keepTokens = 20_000 } = {}) {
  const start = (() => {
    for (let i = history.length - 1; i >= 0; i -= 1) if (history[i]?.role === 'compaction') return i + 1;
    return 0;
  })();
  const tokensFrom = (i) => history.slice(i).reduce((n, m) => n + estimateTokens(m.content) + estimateTokens(m.tool_calls || ''), 0);
  const userIdx = [];
  for (let i = start; i < history.length; i += 1) if (history[i]?.role === 'user') userIdx.push(i);
  let cut = -1;
  if (userIdx.length >= 2) {
    cut = userIdx[userIdx.length - 1];
    for (let k = userIdx.length - 2; k >= 1; k -= 1) {
      if (tokensFrom(userIdx[k]) > keepTokens) break;
      cut = userIdx[k];
    }
    if (cut <= start) cut = -1;
    // Последний ход сам по себе влезает — режем между ходами, как раньше.
    if (cut >= 0 && tokensFrom(cut) <= keepTokens) return cut;
  }
  // Длинный ход (ADR 0131): один запрос пользователя и десятки шагов агента. Режем внутри хода
  // перед началом шага (assistant после результатов инструментов) — пары tool_calls → tool целы;
  // задачу хода compactHistory закрепляет в маркере.
  const last = userIdx.length ? userIdx[userIdx.length - 1] : start - 1;
  // Ход влезает в запас — резать внутри него незачем.
  if (tokensFrom(Math.max(last, start)) <= keepTokens) return cut;
  const steps = [];
  for (let i = Math.max(last + 2, start + 1); i < history.length; i += 1) {
    const prev = history[i - 1]?.role;
    if (history[i]?.role === 'assistant' && prev !== 'assistant' && prev !== 'user' && prev !== 'compaction') steps.push(i);
  }
  if (!steps.length) return cut;
  let inTurn = steps[steps.length - 1];
  for (let k = steps.length - 2; k >= 0; k -= 1) {
    if (tokensFrom(steps[k]) > keepTokens) break;
    inTurn = steps[k];
  }
  return inTurn;
}

/** Текст для модели-суммаризатора. */
export function compactionPrompt(messages, instructions = '') {
  const lines = messages.map((m) => {
    if (m.role === 'compaction') return `## Ранняя сводка\n${m.content}`;
    if (m.role === 'tool') return `## Результат ${m.name || 'инструмента'}\n${safeSlice(m.content, 4000)}`;
    if (m.role === 'assistant') {
      const calls = (m.tool_calls || []).map((c) => `вызов ${c.function?.name}(${safeSlice(c.function?.arguments, 400)})`).join('\n');
      return `## Агент\n${m.content || ''}${calls ? `\n${calls}` : ''}`;
    }
    return `## ${m.role === 'user' ? 'Пользователь' : m.role}\n${safeSlice(m.display || m.content, 8000)}`;
  });
  return [
    'Сожми эту часть диалога агента с пользователем в сводку, которой хватит, чтобы продолжить работу без исходных сообщений.',
    'Сохрани: цель и требования пользователя, принятые решения и почему, изменённые файлы и что в них сделано,',
    'команды и их результаты (ошибки — дословно), что проверено, что осталось сделать, открытые вопросы.',
    'Если работа над последней задачей ещё идёт — что агент сделал по ней, на каком шаге остановился и какой шаг следующий.',
    'Не выдумывай. Пиши по-русски, списками, без вступлений.',
    instructions ? `Особо учти: ${instructions}` : '',
    '',
    ...lines,
  ]
    .filter((line) => line !== '')
    .join('\n');
}

/** Нужна ли автокомпакция перед следующим запросом. */
export function needsCompaction(history, { window = DEFAULT_CONTEXT, threshold = AUTO_COMPACT_AT, system = '', tools = [] } = {}) {
  const { used } = contextBreakdown({ system, tools, history, window });
  // Второе мерило — символы (ADR 0131): провайдер считает токены экономнее оценки, и без этого
  // обрезка по символам срабатывала раньше компакции и молча теряла начало диалога.
  return used >= window * threshold || activeChars(history) >= trimLimitFor(window) * threshold;
}
