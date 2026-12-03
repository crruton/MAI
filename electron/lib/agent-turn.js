/**
 * Один ход модели (R3.1, эпик R): запрос через /v1/chat/completions или /v1/responses, разбор
 * потока, обход ограничений шлюза. Вынесено из runAgentInner (agent.js) без изменения поведения.
 *
 * Состояние, которое живёт весь прогон, — в `gateway`: что шлюз не принимает (метки кэша, глубину
 * рассуждений, stream_options) и показано ли предупреждение про инструменты. Результат хода
 * пишется в `out` прямо по ходу потока: при ошибке посреди ответа вызывающий видит, что модель
 * уже успела показать, и не повторяет шаг (иначе текст в ленте задвоится).
 */
import { requestOptions, withCacheControl } from './capabilities.js';
import { isStreamOptionsRejected, normalizeUsage } from './usage.js';
import { splitSystem, toInput, toResponseTools, streamResponseTurn, isResponsesRequired } from './responses.js';
import { toApiMessage } from './agent.js';

/** Флаги шлюза на весь прогон. */
export function createGateway() {
  return { cacheSupported: true, effortSupported: true, streamUsage: true, toolsNoticeShown: false };
}

/**
 * Обёртка потока: каждый `next()` рвётся по сигналу.
 *
 * SDK получает signal, но не все шлюзы и не все версии SDK его соблюдают:
 * `for await` тогда ждёт вечно. Обёртка гарантирует выход по тишине.
 * Закрытие потока не ожидается: `return()` зависшего генератора сам ждёт
 * ответа шлюза, а нам нужен немедленный выход.
 */
export async function* abortableStream(stream, signal) {
  const iterator = stream[Symbol.asyncIterator]();
  const close = () => {
    try {
      iterator.return?.()?.catch?.(() => {});
    } catch {
      /* поток уже закрыт */
    }
  };
  try {
    for (;;) {
      if (signal?.aborted) return;
      const next = iterator.next();
      const aborted = new Promise((resolve) => {
        const onAbort = () => resolve({ aborted: true });
        if (signal?.aborted) onAbort();
        else signal?.addEventListener('abort', onAbort, { once: true });
      });
      const result = await Promise.race([next, aborted]);
      if (result?.aborted) return;
      if (result.done) return;
      yield result.value;
    }
  } finally {
    close();
  }
}

/** Ход через /v1/responses: итог в out (content, reasoning, calls). */
async function responsesTurn({ client, model, caps, textTools, gateway, requestMessages, tools, settings, effort, guard, emit, out }) {
  const { system: instructions, rest } = splitSystem(requestMessages);
  const turn = await streamResponseTurn({
    client,
    model,
    instructions,
    input: toInput(rest.map(toApiMessage)),
    tools: caps.tools && !textTools ? toResponseTools(tools) : [],
    temperature: caps.temperature ? settings.temperature ?? 0.3 : null,
    effort: gateway.effortSupported && caps.effort.includes(effort) ? effort : '',
    signal: guard.signal,
    emit,
    touch: guard.touch,
  });
  out.content = turn.content;
  out.reasoning = turn.reasoning;
  out.calls = turn.toolCalls;
}

/** Тело chat/completions со стримингом: кэш промпта (CC5.4), инструменты, температура и глубина. */
function completionBody({ model, caps, textTools, gateway, requestMessages, tools, settings, effort }) {
  return {
    model,
    messages: caps.cache && gateway.cacheSupported && settings.promptCache !== false ? withCacheControl(requestMessages) : requestMessages,
    ...(caps.tools && !textTools ? { tools: tools.map((t) => t.schema) } : {}),
    ...requestOptions(caps, { temperature: settings.temperature ?? 0.3, effort: gateway.effortSupported ? effort : '' }),
    stream: true,
  };
}

const errorText = (err) => String(err?.message || '');

/**
 * Шлюз отказал в параметре: метки кэша, глубина рассуждений или stream_options. Параметр
 * снимается (и больше не шлётся), запрос повторяется; иначе ошибка уходит выше.
 */
function retryWithout(err, { body, gateway, requestMessages, model, emit }) {
  if (gateway.cacheSupported && body.messages !== requestMessages && /cache_control/i.test(errorText(err))) {
    gateway.cacheSupported = false;
    body.messages = requestMessages;
    emit({ type: 'notice', text: `${model}: шлюз не принимает метки кэша — без них` });
    return true;
  }
  // Шлюз не знает reasoning_effort — повторяем без него и больше не шлём (CC7.11).
  if (body.reasoning_effort && /reasoning_effort|reasoning|unrecognized|unknown param|extra.?(inputs|fields)/i.test(errorText(err))) {
    gateway.effortSupported = false;
    delete body.reasoning_effort;
    emit({ type: 'notice', text: `${model}: шлюз не принимает глубину рассуждений — без неё` });
    return true;
  }
  if (!gateway.streamUsage || !isStreamOptionsRejected(err)) throw err;
  gateway.streamUsage = false;
  return true;
}

/** Открыть стрим chat/completions; один повтор без параметра, который шлюз не принял. */
async function openCompletionStream(client, body, ctx) {
  const create = () => client.chat.completions.create(ctx.gateway.streamUsage ? { ...body, stream_options: { include_usage: true } } : body, { signal: ctx.guard.signal });
  try {
    return await create();
  } catch (err) {
    retryWithout(err, { ...ctx, body });
    return create();
  }
}

/** Дельта вызова инструмента → накопленный вызов по index. */
function mergeToolCall(calls, call) {
  const index = call.index ?? calls.length;
  calls[index] ??= { id: '', name: '', arguments: '' };
  if (call.id) calls[index].id = call.id;
  if (call.function?.name) calls[index].name = call.function.name;
  if (call.function?.arguments) calls[index].arguments += call.function.arguments;
}

/** Чтение стрима: usage, размышления, текст, вызовы инструментов. */
async function readCompletionStream(stream, { guard, signal, emit, out }) {
  const calls = [];
  for await (const chunk of abortableStream(stream, guard.signal)) {
    if (signal.aborted) break;
    guard.touch();
    if (chunk.usage) out.usage = normalizeUsage(chunk.usage);
    const delta = chunk.choices?.[0]?.delta;
    if (!delta) continue;
    const reasoningDelta = delta.reasoning_content || delta.reasoning;
    if (reasoningDelta) {
      out.reasoning += reasoningDelta;
      emit({ type: 'reasoning', text: reasoningDelta });
    }
    if (delta.content) {
      out.content += delta.content;
      emit({ type: 'delta', text: delta.content });
    }
    for (const call of delta.tool_calls || []) mergeToolCall(calls, call);
  }
  out.calls = calls.filter((c) => c && c.name);
}

/** Модель без вызова инструментов — одно предупреждение за прогон. */
function noticeNoTools({ caps, gateway, textTools, model, emit }) {
  if (caps.tools || gateway.toolsNoticeShown) return;
  gateway.toolsNoticeShown = true;
  emit({ type: 'notice', level: 'warn', text: textTools ? `${model} не поддерживает вызов инструментов — инструменты через текстовый протокол` : `${model} не вызывает инструменты — агент только отвечает текстом` });
}

/**
 * Один ход модели: chat/completions со стримингом или /v1/responses. Итог — в out.
 * @param {object} p
 * @param {object} p.client клиент OpenAI-совместимого API
 * @param {string} p.model
 * @param {object} p.caps возможности модели (capabilities.js)
 * @param {boolean} p.textTools инструменты текстовым протоколом
 * @param {ReturnType<typeof createGateway>} p.gateway
 * @param {object[]} p.requestMessages
 * @param {object[]} p.tools записи инструментов ({ schema })
 */
export async function modelTurn(p) {
  const { client, model, gateway, requestMessages, guard, signal, emit, out } = p;
  if (out.useResponses) {
    await responsesTurn(p);
    return;
  }
  try {
    noticeNoTools(p);
    const stream = await openCompletionStream(client, completionBody(p), { gateway, guard, requestMessages, model, emit });
    await readCompletionStream(stream, p);
  } catch (err) {
    // Шлюз требует /v1/responses — повторяем этот же шаг новым транспортом.
    if (signal.aborted || guard.timedOut() || !isResponsesRequired(err)) throw err;
    out.useResponses = true;
    out.content = '';
    out.reasoning = '';
    emit({ type: 'notice', text: `${model}: только /v1/responses — переключаюсь на него.` });
    await responsesTurn(p);
  }
}
