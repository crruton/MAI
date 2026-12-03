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

const emptyTurn = () => ({ content: '', reasoning: '', calls: [], usage: null });

/** Ход модели (agent-turn.js): частичный результат попадает в s.turn и при ошибке посреди потока. */
async function runTurn(s, requestMessages) {
  const { route } = s;
  const out = { ...s.turn, useResponses: route.useResponses };
  try {
    await modelTurn({ client: route.client, model: route.model, caps: route.caps, textTools: route.textTools, gateway: s.gateway, requestMessages, tools: s.tools, settings: s.settings, effort: s.effort, guard: s.guard, signal: s.signal, emit: s.emit, out });
  } finally {
    const { useResponses, ...turn } = out;
    s.turn = turn;
    route.useResponses = useResponses;
  }
}

/** Текстовый протокол (CC13.4): вызовы — из блоков <tool_call> в ответе. */
function takeTextCalls(s) {
  const { turn } = s;
  if (!s.route.textTools || turn.calls.length || !turn.content.includes('<tool_call>')) return;
  const parsed = parseTextToolCalls(turn.content);
  turn.content = parsed.text;
  turn.calls = parsed.calls;
  if (parsed.errors.length) s.emit({ type: 'notice', level: 'warn', text: `Не разобран вызов инструмента: ${parsed.errors[0]}` });
}

/** Одна попытка шага; отказ шлюза от инструментов или картинок — тот же шаг в другом режиме. */
async function attempt(s) {
  const { route, signal, emit } = s;
  try {
    await runTurn(s, s.buildRequest(route.useImages));
    takeTextCalls(s);
  } catch (err) {
    // Шлюз отверг инструменты (CC13.4): дальше — текстовый протокол, этот же шаг заново.
    if (!signal.aborted && !route.textTools && s.textToolsAllowed && isToolsUnsupported(err)) {
      route.caps = { ...route.caps, tools: false };
      route.textTools = true;
      s.gateway.toolsNoticeShown = true;
      s.turn = emptyTurn();
      emit({ type: 'notice', level: 'warn', text: `${route.model} не поддерживает вызов инструментов — перехожу на текстовый протокол` });
      return attempt(s);
    }
    // Шлюз не принял изображение — повторяем шаг без картинок, один раз на прогон.
    if (signal.aborted || !route.useImages || !isImageRejected(err)) throw err;
    route.useImages = false;
    s.turn = emptyTurn();
    emit({ type: 'notice', text: `${route.model} не принял изображение — продолжаю без картинок (путь к файлу и OCR в тексте запроса).` });
    await runTurn(s, s.buildRequest(false));
    takeTextCalls(s);
  }
}

/**
 * Что делать после ошибки попытки: 'retry' — пауза и повтор (CC13.3), 'fallback' — запасная
 * модель (CC13.2), null — пробросить ошибку. Повторяем, только если модель ещё ничего не
 * показала: иначе текст в ленте задвоится.
 */
async function recover(s, err, retry) {
  const { route, emit, fallback, fallbackUse } = s;
  if (s.signal.aborted || s.guard.timedOut()) return null;
  const clean = !s.turn.content && !s.turn.reasoning && !s.turn.calls.length;
  if (!clean) return null;
  if (isTransient(err) && retry < RETRY_DELAYS.length) {
    const wait = retryDelay(err, retry);
    emit({ type: 'notice', level: 'warn', text: `${route.model}: ${describeError(err)} — повтор через ${Math.round(wait / 1000)} с (${retry + 1} из ${RETRY_DELAYS.length})` });
    await sleep(wait, s.signal);
    s.turn = emptyTurn();
    return 'retry';
  }
  if (fallback?.provider && !fallbackUse.active && needsFallback(err)) {
    fallbackUse.active = true;
    const failed = route.model;
    route.use(fallback.provider, fallback.model);
    s.turn = emptyTurn();
    emit({ type: 'notice', level: 'warn', text: `${failed} недоступна (${describeError(err)}) — дальше отвечает запасная модель ${fallback.label || route.model}` });
    emit({ type: 'model:fallback', from: failed, to: fallback.label || route.model });
    return 'fallback';
  }
  return null;
}

/** Повторы при временных сбоях и запасная модель (ADR 0057); s.retries — число повторов. */
async function attemptWithRecovery(s) {
  for (let retry = 0; ; retry += 1) {
    try {
      await attempt(s);
      return;
    } catch (err) {
      const next = await recover(s, err, retry);
      if (!next) throw err;
      if (next === 'retry') s.retries += 1;
      else retry = -1;
    }
  }
}

/** @returns {Promise<{ content: string, reasoning: string, calls: object[], usage: object|null }>} */
export async function runStep({ route, gateway, settings, signal, emit, tools, effort, buildRequest, textToolsAllowed, fallback, fallbackUse, tracer, runSpan, iteration }) {
  // Сторож простоя на один ход: тишина в стриме дольше idleMs
  // означает зависший шлюз, а не долгую работу модели.
  const idleMs = Number(settings.idleTimeoutMs) > 0 ? Number(settings.idleTimeoutMs) : IDLE_TIMEOUT_MS;
  const guard = idleGuard(signal, idleMs, () => {
    emit({
      type: 'notice',
      text: `Модель молчит дольше ${seconds(idleMs)} — ход прерван. Повторите запрос.`,
    });
  });
  // TTFT: от начала шага (с повторами — как ждёт пользователь) до первого чанка ответа модели.
  const started = Date.now();
  let firstChunkMs = null;
  const timedGuard = {
    ...guard,
    touch: () => {
      if (firstChunkMs === null) firstChunkMs = Date.now() - started;
      guard.touch();
    },
  };
  const s = { route, gateway, settings, signal, emit, tools, effort, buildRequest, textToolsAllowed, fallback, fallbackUse, guard: timedGuard, turn: emptyTurn() };

  // Спан шага (F22): запрос к модели с повторами.
  const stepSpan = tracer.start('agent.step', { 'agent.model': route.model, 'agent.iteration': iteration + 1 }, runSpan);
  s.retries = 0;
  try {
    await attemptWithRecovery(s);
    // Сторож оборвал поток: пустой ответ — не успех, а простой шлюза.
    if (guard.timedOut() && !signal.aborted) throw new Error('Модель не отвечала');
    stepSpan.end({
      'agent.model': route.model,
      'agent.transport': route.useResponses ? 'responses' : 'chat',
      'agent.retries': s.retries,
      'agent.step.duration_ms': Date.now() - started,
      ...(firstChunkMs === null ? {} : { 'gen_ai.server.time_to_first_token': firstChunkMs / 1000 }),
      'agent.fallback': fallbackUse.active,
      'agent.tool_calls': s.turn.calls.length,
      'gen_ai.usage.input_tokens': s.turn.usage?.input ?? s.turn.usage?.prompt_tokens,
      'gen_ai.usage.output_tokens': s.turn.usage?.output ?? s.turn.usage?.completion_tokens,
    });
  } catch (err) {
    stepSpan.end({ 'agent.model': route.model, 'agent.retries': s.retries }, signal.aborted ? 'остановлено' : err?.message || String(err));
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

  const { content, reasoning, calls, usage } = s.turn;
  return { content, reasoning, calls, usage };
}
