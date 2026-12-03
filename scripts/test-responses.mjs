/**
 * Офлайн-тест транспорта /v1/responses: конвертация сообщений, схем
 * инструментов, разбор ответа и выбор параметров. Сеть не нужна.
 */
import assert from 'node:assert/strict';
import {
  splitSystem,
  toInput,
  toResponseTools,
  collectFromResponse,
  isResponsesRequired,
  supportsTemperature,
  streamResponseTurn,
} from '../electron/lib/responses.js';

let pass = 0;
let fail = 0;
function ok(name, fn) {
  try {
    fn();
    pass += 1;
    console.log(`  OK   ${name}`);
  } catch (err) {
    fail += 1;
    console.log(`  FAIL ${name}: ${err.message}`);
  }
}

console.log('\n[1] Системный промпт выносится в instructions');
ok('system собирается в одну строку', () => {
  const { system, rest } = splitSystem([
    { role: 'system', content: 'А' },
    { role: 'user', content: 'вопрос' },
    { role: 'system', content: 'Б' },
  ]);
  assert.equal(system, 'А\n\nБ');
  assert.equal(rest.length, 1);
  assert.equal(rest[0].role, 'user');
});
ok('без system пустая строка', () => {
  assert.equal(splitSystem([{ role: 'user', content: 'x' }]).system, '');
});

console.log('\n[2] Chat-история → input[]');
ok('user получает input_text', () => {
  const input = toInput([{ role: 'user', content: 'привет' }]);
  assert.equal(input[0].role, 'user');
  assert.equal(input[0].content[0].type, 'input_text');
});
ok('assistant получает output_text', () => {
  const input = toInput([{ role: 'assistant', content: 'ответ' }]);
  assert.equal(input[0].content[0].type, 'output_text');
});
ok('tool_calls становятся function_call', () => {
  const input = toInput([
    {
      role: 'assistant',
      content: 'читаю',
      tool_calls: [{ id: 'c1', function: { name: 'read_file', arguments: '{"path":"a"}' } }],
    },
  ]);
  assert.equal(input.length, 2, 'текст и вызов — отдельные items');
  assert.equal(input[0].content[0].text, 'читаю');
  assert.equal(input[1].type, 'function_call');
  assert.equal(input[1].call_id, 'c1');
  assert.equal(input[1].name, 'read_file');
  assert.equal(input[1].arguments, '{"path":"a"}');
});
ok('роль tool становится function_call_output', () => {
  const input = toInput([{ role: 'tool', tool_call_id: 'c1', content: 'содержимое' }]);
  assert.equal(input[0].type, 'function_call_output');
  assert.equal(input[0].call_id, 'c1');
  assert.equal(input[0].output, 'содержимое');
});
ok('пустые сообщения отбрасываются', () => {
  assert.equal(toInput([{ role: 'assistant', content: '' }]).length, 0);
});
ok('изображение уходит частью input_image, а не текстом', () => {
  const input = toInput([
    { role: 'user', content: [{ type: 'text', text: 'смотри' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] },
  ]);
  assert.equal(input[0].content[0].type, 'input_text');
  assert.match(input[0].content[0].text, /смотри/);
  assert.equal(input[0].content[1].type, 'input_image');
  assert.equal(input[0].content[1].image_url, 'data:image/png;base64,AAAA');
});
ok('картинка в ответе инструмента не превращается в base64-текст', () => {
  const input = toInput([
    { role: 'tool', tool_call_id: 'c1', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] },
  ]);
  assert.doesNotMatch(input[0].output, /base64/);
});

console.log('\n[3] Схемы инструментов');
ok('chat-обёртка function разворачивается', () => {
  const [tool] = toResponseTools([
    { schema: { type: 'function', function: { name: 'grep', description: 'd', parameters: { type: 'object' } } } },
  ]);
  assert.equal(tool.type, 'function');
  assert.equal(tool.name, 'grep');
  assert.equal(tool.function, undefined, 'обёртки function быть не должно');
  assert.deepEqual(tool.parameters, { type: 'object' });
});
ok('схема без имени отбрасывается', () => {
  assert.equal(toResponseTools([{ schema: { function: {} } }]).length, 0);
});

console.log('\n[4] Разбор готового ответа (fallback без дельт)');
ok('текст, reasoning и вызовы из output[]', () => {
  const parsed = collectFromResponse({
    output: [
      { type: 'reasoning', summary: [{ text: 'думаю' }] },
      { type: 'message', content: [{ type: 'output_text', text: 'привет' }] },
      { type: 'function_call', call_id: 'c9', name: 'grep', arguments: '{"pattern":"x"}' },
    ],
  });
  assert.equal(parsed.content, 'привет');
  assert.equal(parsed.reasoning, 'думаю');
  assert.equal(parsed.toolCalls[0].id, 'c9');
  assert.equal(parsed.toolCalls[0].name, 'grep');
});
ok('пустой ответ не падает', () => {
  assert.deepEqual(collectFromResponse(undefined), { content: '', reasoning: '', toolCalls: [] });
});

console.log('\n[5] Детектор «нужен /v1/responses»');
ok('русско-китайское сообщение шлюза распознано', () => {
  assert.ok(isResponsesRequired({
    message: '模型 gpt-5.6-sol 不支持 /v1/chat/completions 接口，请改用 /v1/responses',
  }));
});
ok('английский вариант распознан', () => {
  assert.ok(isResponsesRequired({ message: 'does not support /v1/chat/completions, please use /v1/responses' }));
});
ok('обычная ошибка не считается', () => {
  assert.equal(isResponsesRequired({ message: 'invalid api key' }), false);
  assert.equal(isResponsesRequired({ message: '429 rate limit' }), false);
});

console.log('\n[6] Температура по имени модели');
ok('gpt-5+ не шлёт temperature', () => {
  assert.equal(supportsTemperature('gpt-5.6-sol'), false);
  assert.equal(supportsTemperature('gpt-6.1-sol'), false);
});
ok('остальные шлют', () => {
  assert.ok(supportsTemperature('deepseek-v4.1-flash'));
  assert.ok(supportsTemperature('qwen3.8-flash-next'));
  assert.ok(supportsTemperature('gpt-4o'));
  assert.ok(supportsTemperature(''));
});

// Стрим /v1/responses (таблица обработчиков событий): фейковый клиент отдаёт события по одному.
async function okAsync(name, fn) {
  try {
    await fn();
    pass += 1;
    console.log(`  OK   ${name}`);
  } catch (err) {
    fail += 1;
    console.log(`  FAIL ${name}: ${err.message}`);
  }
}
const fakeClient = (events, seen = {}) => ({
  responses: {
    create: async (body, options) => {
      seen.body = body;
      seen.options = options;
      return (async function* stream() {
        yield* events;
      })();
    },
  },
});

console.log('\n[7] Стрим ответа');
await okAsync('текст и размышления дельтами, событие на каждую дельту', async () => {
  const emitted = [];
  let touched = 0;
  const seen = {};
  const turn = await streamResponseTurn({
    client: fakeClient(
      [
        { type: 'response.output_text.delta', delta: 'При' },
        { type: 'response.output_text.delta', delta: 'вет' },
        { type: 'response.output_text.delta', delta: '' },
        { type: 'response.reasoning_summary_text.delta', delta: 'думаю' },
        { type: 'response.unknown' },
        { type: 'toString' },
      ],
      seen,
    ),
    model: 'gpt-4o',
    instructions: 'будь краток',
    input: [],
    tools: [{ type: 'function', name: 'read_file' }],
    temperature: 0.2,
    effort: 'high',
    emit: (e) => emitted.push(e),
    touch: () => (touched += 1),
  });
  assert.equal(turn.content, 'Привет');
  assert.equal(turn.reasoning, 'думаю');
  assert.deepEqual(turn.toolCalls, []);
  assert.equal(turn.usage, null);
  assert.deepEqual(emitted.map((e) => e.type), ['delta', 'delta', 'reasoning']);
  assert.equal(touched, 6);
  assert.equal(seen.body.stream, true);
  assert.equal(seen.body.temperature, 0.2);
  assert.deepEqual(seen.body.reasoning, { effort: 'high', summary: 'auto' });
  assert.equal(seen.body.tools.length, 1);
});
await okAsync('вызов инструмента: имя при добавлении, аргументы дельтами, порядок сохранён', async () => {
  const turn = await streamResponseTurn({
    client: fakeClient([
      { type: 'response.output_item.added', item: { type: 'function_call', call_id: 'c1', name: 'read_file' } },
      { type: 'response.output_item.added', item: { type: 'message' } },
      { type: 'response.output_item.added', item: { type: 'function_call', id: 'c2', name: 'list_dir' } },
      { type: 'response.function_call_arguments.delta', call_id: 'c1', delta: '{"path":' },
      { type: 'response.function_call_arguments.delta', item_id: 'c1', delta: '"a.js"}' },
      { type: 'response.function_call_arguments.delta', call_id: 'нет такого', delta: 'x' },
      { type: 'response.output_item.done', item: { type: 'function_call', id: 'c2', arguments: '{"path":"."}' } },
      { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'c3', name: 'grep', arguments: '{}' } },
      { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'c4' } },
    ]),
    model: 'm',
    input: [],
  });
  assert.deepEqual(turn.toolCalls, [
    { id: 'c1', name: 'read_file', arguments: '{"path":"a.js"}' },
    { id: 'c2', name: 'list_dir', arguments: '{"path":"."}' },
    { id: 'c3', name: 'grep', arguments: '{}' },
  ]);
});
await okAsync('шлюз без дельт: готовый ответ даёт текст, вызовы и usage', async () => {
  const emitted = [];
  const turn = await streamResponseTurn({
    client: fakeClient([
      { type: 'response.completed' },
      {
        type: 'response.completed',
        response: {
          usage: { input_tokens: 3 },
          output: [
            { type: 'message', content: [{ type: 'output_text', text: 'готово' }] },
            { type: 'function_call', call_id: 'k1', name: 'read_file', arguments: '{}' },
          ],
        },
      },
    ]),
    model: 'm',
    input: [],
    emit: (e) => emitted.push(e),
  });
  assert.equal(turn.content, 'готово');
  assert.deepEqual(turn.usage, { input_tokens: 3 });
  assert.equal(turn.toolCalls[0]?.name, 'read_file');
  assert.deepEqual(emitted, [{ type: 'delta', text: 'готово' }]);
});
await okAsync('готовый ответ не затирает текст из дельт; остановка прерывает стрим', async () => {
  const controller = new AbortController();
  const turn = await streamResponseTurn({
    client: fakeClient([
      { type: 'response.output_text.delta', delta: 'из дельт' },
      { type: 'response.incomplete', response: { output: [{ type: 'message', content: [{ type: 'output_text', text: 'другое' }] }] } },
    ]),
    model: 'm',
    input: [],
    signal: controller.signal,
  });
  assert.equal(turn.content, 'из дельт');
  controller.abort();
  const stopped = await streamResponseTurn({ client: fakeClient([{ type: 'response.output_text.delta', delta: 'x' }]), model: 'm', input: [], signal: controller.signal });
  assert.equal(stopped.content, '');
});

console.log(`\nИтог: ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
