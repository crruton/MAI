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

/**
 * Ход модели. `out` — { content, reasoning, calls, usage, useResponses }: читается и пишется.
 * @param {object} p
 * @param {object} p.client клиент OpenAI-совместимого API
 * @param {string} p.model
 * @param {object} p.caps возможности модели (capabilities.js)
 * @param {boolean} p.textTools инструменты текстовым протоколом
 * @param {ReturnType<typeof createGateway>} p.gateway
 * @param {object[]} p.requestMessages
 * @param {object[]} p.tools записи инструментов ({ schema })
 */
export async function modelTurn({ client, model, caps, textTools, gateway, requestMessages, tools, settings, effort, guard, signal, emit, out }) {
  const runViaResponses = async () => {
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
  };

  if (out.useResponses) {
    await runViaResponses();
    return;
  }
  try {
    if (!caps.tools && !gateway.toolsNoticeShown) {
      gateway.toolsNoticeShown = true;
      emit({ type: 'notice', level: 'warn', text: textTools ? `${model} не поддерживает вызов инструментов — инструменты через текстовый протокол` : `${model} не вызывает инструменты — агент только отвечает текстом` });
    }
    const body = {
      model,
      // Кэш промпта (CC5.4): метки cache_control там, где провайдер их понимает.
      messages: caps.cache && gateway.cacheSupported && settings.promptCache !== false ? withCacheControl(requestMessages) : requestMessages,
      ...(caps.tools && !textTools ? { tools: tools.map((t) => t.schema) } : {}),
      ...requestOptions(caps, { temperature: settings.temperature ?? 0.3, effort: gateway.effortSupported ? effort : '' }),
      stream: true,
    };
    let stream;
    try {
      stream = await client.chat.completions.create(
        gateway.streamUsage ? { ...body, stream_options: { include_usage: true } } : body,
        { signal: guard.signal },
      );
    } catch (err) {
      // Шлюз не знает reasoning_effort — повторяем без него и больше не шлём (CC7.11).
      if (gateway.cacheSupported && body.messages !== requestMessages && /cache_control/i.test(String(err?.message || ''))) {
        gateway.cacheSupported = false;
        body.messages = requestMessages;
        emit({ type: 'notice', text: `${model}: шлюз не принимает метки кэша — без них` });
        stream = await client.chat.completions.create(gateway.streamUsage ? { ...body, stream_options: { include_usage: true } } : body, { signal: guard.signal });
      } else if (body.reasoning_effort && /reasoning_effort|reasoning|unrecognized|unknown param|extra.?(inputs|fields)/i.test(String(err?.message || ''))) {
        gateway.effortSupported = false;
        delete body.reasoning_effort;
        emit({ type: 'notice', text: `${model}: шлюз не принимает глубину рассуждений — без неё` });
        stream = await client.chat.completions.create(gateway.streamUsage ? { ...body, stream_options: { include_usage: true } } : body, { signal: guard.signal });
      } else {
        if (!gateway.streamUsage || !isStreamOptionsRejected(err)) throw err;
        gateway.streamUsage = false;
        stream = await client.chat.completions.create(body, { signal: guard.signal });
      }
    }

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
      for (const call of delta.tool_calls || []) {
        const index = call.index ?? calls.length;
        calls[index] ??= { id: '', name: '', arguments: '' };
        if (call.id) calls[index].id = call.id;
        if (call.function?.name) calls[index].name = call.function.name;
        if (call.function?.arguments) calls[index].arguments += call.function.arguments;
      }
    }
    out.calls = calls.filter((c) => c && c.name);
  } catch (err) {
    // Шлюз требует /v1/responses — повторяем этот же шаг новым транспортом.
    if (signal.aborted || guard.timedOut() || !isResponsesRequired(err)) throw err;
    out.useResponses = true;
    out.content = '';
    out.reasoning = '';
    emit({ type: 'notice', text: `${model}: только /v1/responses — переключаюсь на него.` });
    await runViaResponses();
  }
}
