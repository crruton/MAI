#!/usr/bin/env node
/**
 * Характеризующий тест настоящего приложения (R0.3, эпик R): electron/main.js + preload + renderer
 * в чистом профиле. Каждый метод чтения window.mai без аргументов вызывается через настоящий IPC;
 * форма ответа (типы и ключи до глубины 2) сверяется со снимком scripts/fixtures/app-ipc-shape.json.
 * Разбиение main.js (R2) не должно менять ни одной формы.
 *
 *   node scripts/test-app-ipc.mjs            проверка
 *   node scripts/test-app-ipc.mjs --update   записать снимок заново (после осознанного изменения)
 *
 * Под c8 (`npm run coverage:app`) снимает покрытие main-процесса и окна.
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchApp } from './lib/electron-app.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const snapshotFile = path.join(root, 'scripts', 'fixtures', 'app-ipc-shape.json');
const update = process.argv.includes('--update');

// Чтение без побочных эффектов и без зависимости от машины (Docker, CLI, сеть, диалоги).
const READ = /:(list|get|status|root|last|dataDir|errors|runtimeStatus|plantumlStatus|config)$/;
const SKIP = new Set(['infra:status', 'sandbox:status', 'sandbox:list', 'multica:status', 'voice:status', 'mas:status', 'mas:config', 'mcp:status', 'boards:plantumlStatus', 'app:dataDir', 'workspace:root']);

/** Методы preload: путь в window.mai и канал, только без аргументов. */
export function readMethods(preloadSource) {
  const out = [];
  const stack = [];
  for (const line of preloadSource.split(/\r?\n/)) {
    const open = line.match(/^\s+([A-Za-z]+): \{\s*$/);
    if (open) stack.push(open[1]);
    const m = line.match(/^\s+([A-Za-z]+): \(\) => invoke\('([^']+)'\)/);
    if (m && READ.test(m[2]) && !SKIP.has(m[2])) out.push({ call: [...stack, m[1]].join('.'), channel: m[2] });
    if (/^\s+\},?\s*$/.test(line) && stack.length) stack.pop();
  }
  return out;
}

/** Форма значения: тип, ключи объекта, форма первого элемента массива; до глубины 2. */
export function shape(value, depth = 0) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return depth >= 2 ? 'array' : { array: value.length ? shape(value[0], depth + 1) : 'empty' };
  if (typeof value === 'object') {
    if (depth >= 2) return 'object';
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, shape(value[k], depth + 1)]));
  }
  return typeof value;
}

let pass = 0;
let fail = 0;
function check(name, cond, extra = '') {
  if (cond) pass += 1;
  else fail += 1;
  console.log(`  ${cond ? 'OK  ' : 'FAIL'} ${name}${cond || !extra ? '' : ` — ${extra}`}`);
}

/**
 * Фейковый OpenAI-совместимый провайдер на 127.0.0.1: первый ход — вызов list_files, второй —
 * ответ текстом; запрос без стрима (автозаголовок) — JSON. Возвращает { url, requests, close }.
 */
async function fakeProvider() {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {};
      requests.push({ path: req.url, stream: Boolean(body.stream), messages: body.messages?.length || 0 });
      const afterTool = (body.messages || []).some((m) => m.role === 'tool');
      if (!body.stream) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'x', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: 'Список файлов' }, finish_reason: 'stop' }] }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
      if (afterTool) {
        chunk({ role: 'assistant', content: 'В проекте ' });
        chunk({ content: 'один файл: readme.md.' }, 'stop');
      } else {
        chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'list_files', arguments: '' } }] });
        chunk({ tool_calls: [{ index: 0, function: { arguments: '{"path":"."}' } }] }, 'tool_calls');
      }
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}/v1`, requests, close: () => new Promise((resolve) => server.close(resolve)) };
}

/** Сквозной прогон чата через настоящий chat:start: провайдер, доверие, инструмент, итог в сессии. */
async function chatRun(app) {
  console.log('\n[3] прогон чата: chat:start → инструмент → ответ → сессия');
  const provider = await fakeProvider();
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'mai-app-chat-'));
  fs.writeFileSync(path.join(project, 'readme.md'), '# проект\n');
  try {
    await app.evaluate(`window.mai.settings.save(${JSON.stringify({ providers: { fake: { name: 'Fake', baseURL: provider.url, apiKey: 'test-key', models: [{ id: 'm1' }] } }, activeModel: 'fake/m1', projectDir: project })})`);
    await app.evaluate(`window.mai.trust.set(${JSON.stringify(project)}, 'trusted')`);
    const result = await app.evaluate(`new Promise((resolve) => {
      const events = [];
      const off = window.mai.chat.onEvent((e) => {
        events.push(e);
        if (e.type === 'saved' || e.type === 'error') { off(); resolve({ start, events }); }
      });
      let start = null;
      window.mai.chat.start({ text: 'Что в проекте?', projectDir: ${JSON.stringify(project)}, model: 'fake/m1' }).then((r) => {
        start = r;
        if (!r.ok) { off(); resolve({ start: r, events }); }
      });
      setTimeout(() => { off(); resolve({ start, events, timeout: true }); }, 30000);
    })`);
    const types = result.events.map((e) => e.type);
    check('chat:start принят', result.start?.ok === true && Boolean(result.start.sessionId), JSON.stringify(result.start));
    check('прогон завершился сохранением, без ошибки', types.includes('saved') && !types.includes('error'), types.join(','));
    check('вызов list_files выполнен', result.events.some((e) => e.type === 'tool_result' && String(e.content || '').includes('readme.md')), types.join(','));
    check('ответ модели пришёл дельтами', result.events.filter((e) => e.type === 'delta').map((e) => e.text).join('').includes('один файл'));
    const session = await app.evaluate(`window.mai.sessions.get(${JSON.stringify(result.start?.sessionId || '')})`);
    const roles = (session?.messages || []).map((m) => m.role);
    check('сессия: запрос, вызов, результат, ответ', roles.join(',') === 'user,assistant,tool,assistant', roles.join(','));
    check('второй запрос нёс результат инструмента', provider.requests.filter((r) => r.stream).length === 2, JSON.stringify(provider.requests));
    const again = await app.evaluate(`window.mai.chat.start({ text: '', projectDir: ${JSON.stringify(project)}, model: 'нет/такой' })`);
    check('неизвестная модель — понятная ошибка, без прогона', again?.ok === false && Boolean(again.error), JSON.stringify(again));
  } finally {
    await provider.close();
    try {
      fs.rmSync(project, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    } catch {
      /* папка может быть занята */
    }
  }
}

/** Внешние рантаймы через настоящий IPC: одиночный запуск, группа, отказ двум писателям. */
async function runtimeRun(app) {
  console.log('\n[4] рантаймы: runtimes:run и runtimes:runMany');
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'mai-app-rt-'));
  const modes = Object.fromEntries(['manual', 'acceptEdits', 'plan', 'dontAsk', 'bypass'].map((m) => [m, []]));
  const echo = (tag) => ({ name: tag, command: process.execPath, args: ['-e', `process.stdout.write('${tag}:' + process.argv[1])`, '{prompt}'], permissionArgs: modes, enabled: true });
  // Ждём события runtime:exit (count штук) после вызова call.
  const runAndWait = (call, count) =>
    app.evaluate(`new Promise((resolve) => {
      const events = [];
      let result = null;
      const off = window.mai.chat.onEvent((e) => {
        if (!String(e.type).startsWith('runtime:')) return;
        events.push(e);
        if (events.filter((x) => x.type === 'runtime:exit').length >= ${count}) { off(); resolve({ result, events }); }
      });
      ${call}.then((r) => { result = r; if (!r.ok) { off(); resolve({ result: r, events }); } });
      setTimeout(() => { off(); resolve({ result, events, timeout: true }); }, 30000);
    })`);
  try {
    await app.evaluate(`window.mai.runtimes.save(${JSON.stringify({ one: echo('one'), two: echo('two') })})`);
    await app.evaluate(`window.mai.trust.set(${JSON.stringify(project)}, 'trusted')`);
    const single = await runAndWait(`window.mai.runtimes.run({ runtime: 'one', text: 'привет', projectDir: ${JSON.stringify(project)} })`, 1);
    const types = single.events.map((e) => e.type);
    const exit = single.events.find((e) => e.type === 'runtime:exit');
    check('runtimes:run: старт, выход с кодом 0, вывод рантайма', single.result?.ok === true && types[0] === 'runtime:start' && exit?.code === 0 && exit.output.includes('one:привет'), JSON.stringify(single).slice(0, 400));
    const session = await app.evaluate(`window.mai.sessions.get(${JSON.stringify(single.result?.sessionId || '')})`);
    check('ответ рантайма — в сессии', (session?.messages || []).some((m) => m.role === 'runtime' && m.name === 'one' && String(m.content).includes('one:привет')));
    const both = await app.evaluate(`window.mai.runtimes.runMany({ runtimes: ['one', 'two'], text: 'x', projectDir: ${JSON.stringify(project)} })`);
    check('runMany: два рантайма с правом записи в одну папку — отказ', both?.ok === false && /перезапишут/.test(both.error || ''), JSON.stringify(both));
    const group = await runAndWait(`window.mai.runtimes.runMany({ runtimes: ['two', 'нет-такого'], text: 'группа', projectDir: ${JSON.stringify(project)} })`, 1);
    const groupExit = group.events.find((e) => e.type === 'runtime:exit');
    check('runMany: неизвестный пропущен, один запущен, pending 0', group.result?.ok === true && group.result.runtimes.join() === 'two' && groupExit?.pending === 0 && groupExit.output.includes('two:группа'), JSON.stringify(group).slice(0, 400));
    const empty = await app.evaluate(`window.mai.runtimes.run({ runtime: 'one', text: '  ', projectDir: ${JSON.stringify(project)} })`);
    const missing = await app.evaluate(`window.mai.runtimes.run({ runtime: 'нет', text: 'x', projectDir: ${JSON.stringify(project)} })`);
    check('пустой запрос и неизвестный рантайм — понятные ошибки', empty?.error === 'Пустой запрос' && missing?.error === 'Рантайм не найден', `${JSON.stringify(empty)} ${JSON.stringify(missing)}`);
  } finally {
    try {
      fs.rmSync(project, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    } catch {
      /* папка может быть занята */
    }
  }
}

async function main() {
  const methods = readMethods(fs.readFileSync(path.join(root, 'electron', 'preload.cjs'), 'utf8'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mai-app-ipc-'));
  const shapes = {};
  const app = await launchApp({ dataDir });
  try {
    console.log(`[1] приложение запущено, методов чтения: ${methods.length}`);
    for (const { call, channel } of methods) {
      try {
        const value = await app.evaluate(`Promise.race([window.mai.${call}(), new Promise((_, r) => setTimeout(() => r(new Error('timeout')), 10000))])`);
        shapes[channel] = shape(value);
      } catch (err) {
        shapes[channel] = { error: String(err.message || err).split('\n')[0].replace(/[A-Z]:\\[^\s'"]+|\/tmp\/[^\s'"]+/g, '<path>') };
      }
    }
    await chatRun(app);
    await runtimeRun(app);
  } finally {
    await app.close();
    try {
      fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    } catch {
      /* Electron держит кеш; временная папка не влияет на результат */
    }
  }

  if (update || !fs.existsSync(snapshotFile)) {
    fs.mkdirSync(path.dirname(snapshotFile), { recursive: true });
    fs.writeFileSync(snapshotFile, `${JSON.stringify(shapes, null, 2)}\n`);
    console.log(`[2] снимок записан: ${Object.keys(shapes).length} каналов → ${path.relative(root, snapshotFile)}`);
    return 0;
  }
  const expected = JSON.parse(fs.readFileSync(snapshotFile, 'utf8'));
  console.log('[2] форма ответов совпадает со снимком');
  for (const channel of new Set([...Object.keys(expected), ...Object.keys(shapes)])) {
    const a = JSON.stringify(expected[channel]);
    const b = JSON.stringify(shapes[channel]);
    check(channel, a === b, `было ${a}, стало ${b}`);
  }
  console.log(`\napp-ipc: ${pass} OK, ${fail} FAIL`);
  return fail ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.error(err);
      process.exit(1);
    },
  );
}
