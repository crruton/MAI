/**
 * Шаг модели (R3.1): сторож простоя, ход (agent-turn.js), переход на текстовый протокол и без
 * картинок, повторы при временных сбоях (CC13.3), запасная модель (CC13.2, ADR 0057), спан шага
 * (F22). Вынесено из runAgentInner (agent.js) без изменения поведения.
 * `route` и `fallbackUse` меняются здесь и видны прогону: запасная модель — до конца прогона.
 */
import { modelTurn } from './agent-turn.js';
import { parseTextToolCalls, isToolsUnsupported } from './text-tools.js';
import { isImageRejected } from './vision.js';
import { isTransient, retryDelay, RETRY_DELAYS, describeError, sleep, needsFallback } from './retry.js';

/** Сколько ждём первого байта и паузы между чанками, прежде чем считать ход зависшим. */
const IDLE_TIMEOUT_MS = 120_000;

/** Пауза для сообщений: 120000 → «120 с», 300 → «0.3 с». */
function seconds(ms) {
  return ms >= 1000 ? `${Math.round(ms / 1000)} с` : `${(ms / 1000).toFixed(1)} с`;
}

/**
 * Сторож простоя одного хода модели.
 *
 * Раньше `for await` по стриму ждал бесконечно: если шлюз принимал соединение
 * и молчал, агент висел без сообщений, а кнопка «Стоп» не помогала, потому что
 * запрос уже был отправлен. Сторож даёт свой signal, который рвётся по тишине,
 * и позволяет отличить простой от остановки пользователем.
 */
function idleGuard(signal, ms, onIdle) {
  const local = new AbortController();
  let timedOut = false;
  let timer = null;
  const onAbort = () => local.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const touch = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      onIdle();
      local.abort();
    }, ms);
  };
  const stop = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    signal?.removeEventListener('abort', onAbort);
  };
  touch();
  return { signal: local.signal, touch, stop, timedOut: () => timedOut };
}

/** @returns {Promise<{ content: string, reasoning: string, calls: object[], usage: object|null }>} */
export async function runStep({ route, gateway, settings, signal, emit, tools, effort, buildRequest, textToolsAllowed, fallback, fallbackUse, tracer, runSpan, iteration }) {
  let content = '';
  let reasoning = '';
  let validCalls = [];
  let turnUsage = null;

  // Сторож простоя на один ход: тишина в стриме дольше idleMs
  // означает зависший шлюз, а не долгую работу модели.
  const idleMs = Number(settings.idleTimeoutMs) > 0 ? Number(settings.idleTimeoutMs) : IDLE_TIMEOUT_MS;
  const guard = idleGuard(signal, idleMs, () => {
    emit({
      type: 'notice',
      text: `Модель молчит дольше ${seconds(idleMs)} — ход прерван. Повторите запрос.`,
    });
  });

  // Ход модели (agent-turn.js): частичный результат виден и при ошибке посреди потока.
  const runTurn = async (requestMessages) => {
    const out = { content, reasoning, calls: validCalls, usage: turnUsage, useResponses: route.useResponses };
    try {
      await modelTurn({ client: route.client, model: route.model, caps: route.caps, textTools: route.textTools, gateway, requestMessages, tools, settings, effort, guard, signal, emit, out });
    } finally {
      ({ content, reasoning, calls: validCalls, usage: turnUsage, useResponses: route.useResponses } = out);
    }
  };

  const resetTurn = () => {
    content = '';
    reasoning = '';
    validCalls = [];
    turnUsage = null;
  };
  // Текстовый протокол (CC13.4): вызовы — из блоков <tool_call> в ответе.
  const takeTextCalls = () => {
    if (!route.textTools || validCalls.length || !content.includes('<tool_call>')) return;
    const parsed = parseTextToolCalls(content);
    content = parsed.text;
    validCalls = parsed.calls;
    if (parsed.errors.length) emit({ type: 'notice', level: 'warn', text: `Не разобран вызов инструмента: ${parsed.errors[0]}` });
  };
  const attempt = async () => {
    try {
      await runTurn(buildRequest(route.useImages));
      takeTextCalls();
    } catch (err) {
      // Шлюз отверг инструменты (CC13.4): дальше — текстовый протокол, этот же шаг заново.
      if (!signal.aborted && !route.textTools && textToolsAllowed && isToolsUnsupported(err)) {
        route.caps = { ...route.caps, tools: false };
        route.textTools = true;
        gateway.toolsNoticeShown = true;
        resetTurn();
        emit({ type: 'notice', level: 'warn', text: `${route.model} не поддерживает вызов инструментов — перехожу на текстовый протокол` });
        return attempt();
      }
      // Шлюз не принял изображение — повторяем шаг без картинок, один раз на прогон.
      if (signal.aborted || !route.useImages || !isImageRejected(err)) throw err;
      route.useImages = false;
      resetTurn();
      emit({ type: 'notice', text: `${route.model} не принял изображение — продолжаю без картинок (путь к файлу и OCR в тексте запроса).` });
      await runTurn(buildRequest(false));
      takeTextCalls();
    }
  };
  // Спан шага (F22): запрос к модели с повторами.
  const stepSpan = tracer.start('agent.step', { 'agent.model': route.model, 'agent.iteration': iteration + 1 }, runSpan);
  let retries = 0;
  try {
    // Повторы при временных сбоях (CC13.3) и запасная модель (CC13.2), ADR 0057.
    for (let retry = 0; ; retry += 1) {
      try {
        await attempt();
        break;
      } catch (err) {
        if (signal.aborted || guard.timedOut()) throw err;
        // Повторяем, только если модель ещё ничего не показала: иначе текст в ленте задвоится.
        const clean = !content && !reasoning && !validCalls.length;
        if (clean && isTransient(err) && retry < RETRY_DELAYS.length) {
          const wait = retryDelay(err, retry);
          emit({ type: 'notice', level: 'warn', text: `${route.model}: ${describeError(err)} — повтор через ${Math.round(wait / 1000)} с (${retry + 1} из ${RETRY_DELAYS.length})` });
          await sleep(wait, signal);
          resetTurn();
          retries += 1;
          continue;
        }
        if (clean && fallback?.provider && !fallbackUse.active && needsFallback(err)) {
          fallbackUse.active = true;
          const failed = route.model;
          route.use(fallback.provider, fallback.model);
          resetTurn();
          retry = -1;
          emit({ type: 'notice', level: 'warn', text: `${failed} недоступна (${describeError(err)}) — дальше отвечает запасная модель ${fallback.label || route.model}` });
          emit({ type: 'model:fallback', from: failed, to: fallback.label || route.model });
          continue;
        }
        throw err;
      }
    }
    // Сторож оборвал поток: пустой ответ — не успех, а простой шлюза.
    if (guard.timedOut() && !signal.aborted) throw new Error('Модель не отвечала');
    stepSpan.end({
      'agent.model': route.model,
      'agent.transport': route.useResponses ? 'responses' : 'chat',
      'agent.retries': retries,
      'agent.fallback': fallbackUse.active,
      'agent.tool_calls': validCalls.length,
      'gen_ai.usage.input_tokens': turnUsage?.input ?? turnUsage?.prompt_tokens,
      'gen_ai.usage.output_tokens': turnUsage?.output ?? turnUsage?.completion_tokens,
    });
  } catch (err) {
    stepSpan.end({ 'agent.model': route.model, 'agent.retries': retries }, signal.aborted ? 'остановлено' : err?.message || String(err));
    // Простой превращаем в понятную ошибку: иначе пользователь видит
    // «Request was aborted» и не понимает, что делать.
    if (guard.timedOut() && !signal.aborted) {
      throw new Error(
        `Модель не отвечала ${seconds(idleMs)} — ход прерван. Проверьте провайдера и повторите запрос.`,
      );
    }
    throw err;
  } finally {
    guard.stop();
  }

  return { content, reasoning, calls: validCalls, usage: turnUsage };
}
