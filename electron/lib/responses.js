/**
 * Транспорт OpenAI Responses API (/v1/responses).
 *
 * Нужен потому, что часть моделей (например gpt-5.6-sol и gpt-6.1-sol на
 * AgentRouter) не принимает /v1/chat/completions и отвечает 400 с указанием
 * использовать /v1/responses. Формат отличается от chat:
 *   - tools плоские: { type: 'function', name, parameters } без обёртки function;
 *   - история идёт в input, системный промпт — в instructions;
 *   - вызовы инструментов — это items типа function_call, а не delta.tool_calls.
 *
 * Модуль приводит внутреннюю chat-форму сообщений к input и обратно, чтобы
 * цикл агента в agent.js оставился единым для обоих транспортов.
 */

/**
 * GPT-5+ и аналоги принимают только дефолтную температуру: явная value
 * даёт 400 «Unsupported parameter: 'temperature'». Список расширяется
 * по имени модели, чтобы не гонять повторные запросы.
 */
export function supportsTemperature(model) {
  return !/^gpt-[5-9]/i.test(String(model || '').trim());
}

/** Системный текст в Responses API уходит отдельным полем, а не сообщением. */
export function splitSystem(messages) {
  const system = messages
    .filter((m) => m.role === 'system')
    .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
    .join('\n\n');
  const rest = messages.filter((m) => m.role !== 'system');
  return { system, rest };
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return content == null ? '' : JSON.stringify(content);
  return content
    .map((part) => {
      if (typeof part === 'string') return part;
      if (part?.type === 'text' || part?.type === 'input_text' || part?.type === 'output_text') {
        return part.text || '';
      }
      // data URL в текст не кладём: это мегабайты base64 вместо картинки.
      if (part?.type === 'image_url') return '[изображение]';
      return '';
    })
    .filter(Boolean)
    .join('\n');
}

/**
 * Chat-история → input[] для /v1/responses.
 * Вызовы инструмента и их результаты становятся items function_call /
 * function_call_output — без них модель не увидит продолжение цикла.
 */
export function toInput(messages) {
  const input = [];
  for (const message of messages) {
    if (message.role === 'assistant' && Array.isArray(message.tool_calls) && message.tool_calls.length) {
      const text = textOf(message.content);
      if (text) input.push({ role: 'assistant', content: [{ type: 'output_text', text }] });
      for (const call of message.tool_calls) {
        input.push({
          type: 'function_call',
          call_id: call.id,
          name: call.function?.name,
          arguments: call.function?.arguments || '{}',
        });
      }
      continue;
    }
    if (message.role === 'tool') {
      input.push({
        type: 'function_call_output',
        call_id: message.tool_call_id,
        output: textOf(message.content),
      });
      continue;
    }
    // Сообщение пользователя с картинками: input_text + input_image (бэклог F1).
    if (message.role === 'user' && Array.isArray(message.content) && message.content.some((p) => p?.type === 'image_url')) {
      const parts = [];
      for (const part of message.content) {
        if (part?.type === 'image_url' && part.image_url?.url) parts.push({ type: 'input_image', image_url: part.image_url.url });
        else if (part?.type === 'text' && part.text) parts.push({ type: 'input_text', text: part.text });
      }
      if (parts.length) input.push({ role: 'user', content: parts });
      continue;
    }
    const text = textOf(message.content);
    if (!text) continue;
    input.push({
      role: message.role === 'assistant' ? 'assistant' : 'user',
      content: [{ type: message.role === 'assistant' ? 'output_text' : 'input_text', text }],
    });
  }
  return input;
}

/** Chat-схема инструмента { type:'function', function:{...} } → плоская схема Responses. */
export function toResponseTools(tools) {
  return tools
    .map((tool) => {
      const schema = tool?.schema || tool;
      const fn = schema?.function || schema;
      if (!fn?.name) return null;
      return {
        type: 'function',
        name: fn.name,
        description: fn.description || '',
        parameters: fn.parameters || { type: 'object', properties: {} },
        strict: false,
      };
    })
    .filter(Boolean);
}

/** Тело запроса /v1/responses со стримингом. */
function responseBody({ model, instructions, input, tools, temperature, effort }) {
  return {
    model,
    instructions: instructions || undefined,
    input,
    stream: true,
    ...(tools?.length ? { tools } : {}),
    ...(temperature != null && supportsTemperature(model) ? { temperature } : {}),
    // Глубина рассуждений и краткое изложение размышлений (CC7.11).
    ...(effort ? { reasoning: { effort, summary: 'auto' } } : {}),
  };
}

/** Накопитель хода: текст, размышления, вызовы инструментов в порядке появления. */
function createTurnState(emit) {
  const calls = new Map(); // call_id -> { id, name, arguments }
  const order = [];
  const turn = { content: '', reasoning: '', usage: null };
  const addCall = (key, slot) => {
    if (calls.has(key)) return;
    calls.set(key, slot);
    order.push(key);
  };
  return {
    turn,
    calls,
    order,
    addCall,
    emit,
    toolCalls: () =>
      order
        .map((key) => calls.get(key))
        .filter((c) => c && c.name)
        .map((c) => ({ id: c.id, name: c.name, arguments: c.arguments || '{}' })),
  };
}

const isFunctionCall = (event) => event.item?.type === 'function_call';

/** Обработчики событий стрима по типу. */
const STREAM_HANDLERS = {
  'response.output_text.delta': (s, event) => {
    if (!event.delta) return;
    s.turn.content += event.delta;
    s.emit({ type: 'delta', text: event.delta });
  },
  'response.reasoning_summary_text.delta': (s, event) => {
    if (!event.delta) return;
    s.turn.reasoning += event.delta;
    s.emit({ type: 'reasoning', text: event.delta });
  },
  'response.output_item.added': (s, event) => {
    if (!isFunctionCall(event)) return;
    const { item } = event;
    const key = item.call_id || item.id || `call_${s.order.length}`;
    s.addCall(key, { id: key, name: item.name || '', arguments: '' });
  },
  'response.function_call_arguments.delta': (s, event) => {
    const slot = s.calls.get(event.call_id || event.item_id);
    if (slot && event.delta) slot.arguments += event.delta;
  },
  'response.output_item.done': (s, event) => {
    if (!isFunctionCall(event)) return;
    const { item } = event;
    const key = item.call_id || item.id;
    const slot = s.calls.get(key) || { id: key, name: '', arguments: '' };
    if (item.name) slot.name = item.name;
    if (item.arguments) slot.arguments = item.arguments;
    s.addCall(key, slot);
  },
  // Некоторые шлюзы не отдают дельты, а присылают готовый объект ответа.
  'response.completed': (s, event) => finishFromResponse(s, event.response),
  'response.incomplete': (s, event) => finishFromResponse(s, event.response),
};

/** Готовый объект ответа: дополняет то, чего не было в дельтах. */
function finishFromResponse(s, response) {
  if (!response) return;
  if (response.usage) s.turn.usage = response.usage;
  const built = collectFromResponse(response);
  if (built.content && !s.turn.content) {
    s.emit({ type: 'delta', text: built.content });
    s.turn.content = built.content;
  }
  if (built.reasoning && !s.turn.reasoning) s.turn.reasoning = built.reasoning;
  for (const call of built.toolCalls) s.addCall(call.id, call);
}

/**
 * Один ход модели через /v1/responses со стримингом.
 * Возвращает { content, reasoning, toolCalls } в chat-форме, чтобы
 * вызывающий код не зависел от транспорта.
 */
export async function streamResponseTurn({ client, model, instructions, input, tools, temperature, effort = '', signal, emit = () => {}, touch = () => {} }) {
  const stream = await client.responses.create(responseBody({ model, instructions, input, tools, temperature, effort }), { signal });
  const s = createTurnState(emit);
  for await (const event of stream) {
    if (signal?.aborted) break;
    // Каждое событие — признак жизни: сторож простоя в agent.js сбрасывается.
    touch();
    const type = event?.type || '';
    if (Object.hasOwn(STREAM_HANDLERS, type)) STREAM_HANDLERS[type](s, event);
  }
  return { ...s.turn, toolCalls: s.toolCalls() };
}

/** Разобрать готовый объект ответа (fallback, если дельт не было). */
export function collectFromResponse(response) {
  let content = '';
  let reasoning = '';
  const toolCalls = [];
  for (const item of response?.output || []) {
    if (item.type === 'message') {
      for (const part of item.content || []) {
        if (part.type === 'output_text' && part.text) content += part.text;
      }
    } else if (item.type === 'function_call') {
      toolCalls.push({
        id: item.call_id || item.id || `call_${toolCalls.length}`,
        name: item.name || '',
        arguments: item.arguments || '{}',
      });
    } else if (item.type === 'reasoning') {
      for (const summary of item.summary || []) {
        if (summary?.text) reasoning += summary.text;
      }
    }
  }
  return { content, reasoning, toolCalls };
}

/** Признак того, что модель требует /v1/responses вместо chat/completions. */
export function isResponsesRequired(err) {
  const text = `${err?.message || ''} ${err?.error?.message || ''}`;
  return /\/v1\/responses/i.test(text) && /chat\/completions/i.test(text);
}
