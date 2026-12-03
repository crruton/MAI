#!/usr/bin/env node
/**
 * Сквозной тест (e2e): настоящее приложение (main + preload + окно) в чистом профиле и фейковый
 * OpenAI-совместимый провайдер на 127.0.0.1. Пользователь работает через окно, как человек:
 *
 *   1. пишет в поле ввода и отправляет — агент вызывает list_files (стрим), ответ в ленте, чат в списке;
 *   2. просит создать файл — карточка «Разрешить действие?», «Да» — файл на диске;
 *   3. просит удалить файл — «Нет» — файл на месте, агент получил отказ;
 *   4. перезапуск с тем же профилем — чаты в списке, открытый чат показывает ответ.
 *
 * Настройка провайдера и доверие к папке — через window.mai (то же, что делает окно настроек).
 *   node scripts/test-e2e.mjs
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { launchApp } from './lib/electron-app.mjs';
import { check, pass, fail } from './lib/check.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Сценарии провайдера по последнему запросу пользователя: вызов инструмента, затем ответ. */
const SCENARIOS = [
  { match: /что в проекте/i, call: ['list_files', { path: '.' }], answer: 'В проекте один файл: readme.md.' },
  { match: /создай заметку/i, call: ['write_file', { path: 'note.txt', content: 'привет из e2e' }], answer: 'Заметка создана.' },
  { match: /удали readme/i, call: ['delete_file', { path: 'readme.md' }], answer: 'Удаление отклонено, файл оставлен.' },
];

async function fakeProvider() {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      // Список моделей — только с верным ключом: так онбординг проверяет ключ (шаг «Ключ модели»).
      if (req.method === 'GET' && req.url.endsWith('/models')) {
        const ok = req.headers.authorization === 'Bearer test-key';
        res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' });
        res.end(JSON.stringify(ok ? { object: 'list', data: [{ id: 'm1', object: 'model' }] } : { error: { message: 'неверный ключ' } }));
        return;
      }
      const body = raw ? JSON.parse(raw) : {};
      const messages = body.messages || [];
      requests.push({ stream: Boolean(body.stream), last: messages.at(-1)?.role });
      if (!body.stream) {
        // Заголовок чата и прочие служебные запросы без стрима.
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'x', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: 'Чат e2e' }, finish_reason: 'stop' }] }));
        return;
      }
      const userText = String([...messages].reverse().find((m) => m.role === 'user')?.content || '');
      const scenario = SCENARIOS.find((s) => s.match.test(userText));
      const lastUser = messages.findLastIndex((m) => m.role === 'user');
      const toolAnswered = messages.slice(lastUser).some((m) => m.role === 'tool');
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
      if (!scenario) {
        chunk({ role: 'assistant', content: 'Не понял запрос.' }, 'stop');
      } else if (toolAnswered) {
        const [head, ...tail] = scenario.answer.split(' ');
        chunk({ role: 'assistant', content: `${head} ` });
        chunk({ content: tail.join(' ') }, 'stop');
      } else {
        const [name, args] = scenario.call;
        chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `call_${name}`, type: 'function', function: { name, arguments: '' } }] });
        chunk({ tool_calls: [{ index: 0, function: { arguments: JSON.stringify(args) } }] }, 'tool_calls');
      }
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}/v1`, requests, close: () => new Promise((resolve) => server.close(resolve)) };
}

/** Ждать, пока выражение в окне станет истинным; вернуть его значение или null по таймауту. */
async function waitFor(app, expression, timeoutMs = 20_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const value = await app.evaluate(`(() => { try { return ${expression}; } catch { return null; } })()`).catch(() => null);
    if (value) return value;
    await sleep(200);
  }
  return null;
}

const feedText = `(document.querySelector('#messages')?.innerText || '')`;

/** Ввести текст в поле и нажать «Отправить» — как человек. */
async function send(app, text) {
  await app.evaluate(`(() => {
    const input = document.querySelector('#input');
    input.focus();
    input.value = ${JSON.stringify(text)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#send').click();
  })()`);
}

/** Нажать вариант на карточке разрешения: 'Да' или 'Нет'. */
const answerCard = (app, label) =>
  app.evaluate(`(() => {
    const button = [...document.querySelectorAll('.approval-card .approve-option')].find((b) => b.textContent.includes(${JSON.stringify(label)}) && !b.textContent.includes('не спрашивать'));
    button?.click();
    return Boolean(button);
  })()`);

async function main() {
  const provider = await fakeProvider();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mai-e2e-data-'));
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'mai-e2e-project-'));
  fs.writeFileSync(path.join(project, 'readme.md'), '# проект e2e\n');
  let app = await launchApp({ dataDir });
  try {
    console.log('[0] профиль: шлюз без ключа, модель, папка проекта, доверие');
    await app.evaluate(`window.mai.settings.save(${JSON.stringify({ providers: { fake: { name: 'Fake', baseURL: provider.url, apiKey: '', models: [{ id: 'm1' }] } }, activeModel: 'fake/m1', projectDir: project, permissionMode: 'manual' })})`);
    await app.evaluate(`window.mai.trust.set(${JSON.stringify(project)}, 'trusted')`);
    await app.evaluate('location.reload()').catch(() => {});
    check('окно загрузилось с настройками', Boolean(await waitFor(app, `document.querySelector('#input') && document.querySelector('#send')`)));

    console.log('\n[0a] первый запуск без ключа: онбординг начинается с ключа');
    const keyStep = await waitFor(app, `document.querySelector('.modal .onboarding-key') && document.querySelector('.modal').innerText`, 10_000);
    check('онбординг: шаг 1 из 4 — ключ модели, с адресом шлюза', /Шаг 1 из 4 · Ключ модели/i.test(keyStep || '') && String(keyStep).includes(provider.url), String(keyStep).slice(0, 300));
    const typeKey = (key) => app.evaluate(`(() => { const i = document.querySelector('.onboarding-key'); i.value = ${JSON.stringify(key)}; document.querySelector('.onboarding-key-save').click(); })()`);
    await typeKey('wrong-key');
    check('неверный ключ: понятная ошибка, шаг не пройден', Boolean(await waitFor(app, `/Не получилось/.test(document.querySelector('.onboarding-key-status')?.textContent || '') && document.querySelector('.onboarding-key')`, 10_000)));
    await typeKey('test-key');
    const roleStep = await waitFor(app, `/Шаг 2 из 4 · Чем вы занимаетесь/i.test(document.querySelector('.modal')?.innerText || '')`, 10_000);
    check('верный ключ: проверен на шлюзе, дальше — выбор роли', Boolean(roleStep));
    check('ключ сохранён: у провайдера есть ключ', (await app.evaluate(`window.mai.settings.get().then((s) => s.providers.fake.apiKeySet)`)) === true);
    // Человек может закрыть онбординг крестиком и работать дальше.
    await app.evaluate(`document.querySelector('.modal button.x')?.click()`);
    check('онбординг закрыт крестиком', Boolean(await waitFor(app, `!document.querySelector('.modal')`, 5000)));

    console.log('\n[1] вопрос из поля ввода → list_files → ответ в ленте');
    await send(app, 'Что в проекте?');
    const answer1 = await waitFor(app, `${feedText}.includes('В проекте один файл: readme.md.') && ${feedText}`);
    check('ответ модели в ленте', Boolean(answer1), (await app.evaluate(feedText)).slice(-400));
    check('вопрос пользователя в ленте', String(answer1).includes('Что в проекте?'));
    const cards1 = await app.evaluate(`[...document.querySelectorAll('.tool-card')].map((c) => ({ name: c.querySelector('.tool-name')?.textContent, ok: c.querySelector('.tool-dot')?.classList.contains('ok'), body: c.querySelector('.tool-body')?.textContent || '' }))`);
    check('карточка List: успешно, в результате readme.md', cards1.some((c) => c.name === 'List' && c.ok && c.body.includes('readme.md')), JSON.stringify(cards1).slice(0, 400));
    check('поле ввода очищено', (await app.evaluate(`document.querySelector('#input').value`)) === '');
    check('чат появился в списке', Boolean(await waitFor(app, `document.querySelectorAll('#sessions .session').length >= 1`, 10_000)));

    console.log('\n[2] запись файла: карточка разрешения → «Да» → файл на диске');
    await send(app, 'Создай заметку');
    const card2 = await waitFor(app, `document.querySelector('.approval-card')?.innerText`);
    check('карточка «Разрешить действие?» для write_file', Boolean(card2) && /write_file/.test(card2), String(card2).slice(0, 300));
    check('файла до ответа нет', !fs.existsSync(path.join(project, 'note.txt')));
    check('нажата «Да»', await answerCard(app, 'Да'));
    check('ответ после записи', Boolean(await waitFor(app, `${feedText}.includes('Заметка создана.')`)));
    check('файл записан на диск', fs.existsSync(path.join(project, 'note.txt')) && fs.readFileSync(path.join(project, 'note.txt'), 'utf8') === 'привет из e2e');
    check('карточка закрыта', !(await app.evaluate(`Boolean(document.querySelector('.approval-card'))`)));

    console.log('\n[3] удаление: карточка разрешения → «Нет» → файл на месте');
    await send(app, 'Удали readme');
    const card3 = await waitFor(app, `document.querySelector('.approval-card')?.innerText`);
    check('карточка для delete_file', Boolean(card3) && /delete_file/.test(card3), String(card3).slice(0, 300));
    check('нажата «Нет»', await answerCard(app, 'Нет'));
    check('агент продолжил после отказа', Boolean(await waitFor(app, `${feedText}.includes('Удаление отклонено, файл оставлен.')`)));
    check('readme.md не удалён', fs.existsSync(path.join(project, 'readme.md')));
    const sessionsBefore = await app.evaluate(`document.querySelectorAll('#sessions .session').length`);

    console.log('\n[4] перезапуск с тем же профилем: чаты и история на месте');
    await app.close();
    app = await launchApp({ dataDir });
    const restored = await waitFor(app, `document.querySelectorAll('#sessions .session').length`, 20_000);
    check('список чатов восстановлен', restored >= 1 && restored === sessionsBefore, `было ${sessionsBefore}, стало ${restored}`);
    await app.evaluate(`document.querySelector('#sessions .session')?.click()`);
    check('открытый чат показывает историю', Boolean(await waitFor(app, `${feedText}.includes('Удаление отклонено, файл оставлен.') || ${feedText}.includes('В проекте один файл')`)), (await app.evaluate(feedText)).slice(0, 300));

    console.log('\n[5] провайдер');
    const streamed = provider.requests.filter((r) => r.stream);
    check('шесть запросов со стримом: по два на сценарий', streamed.length === 6, JSON.stringify(provider.requests));
    check('второй запрос каждого сценария несёт результат инструмента', streamed.filter((r) => r.last === 'tool').length === 3, JSON.stringify(streamed));
  } finally {
    await app.close().catch(() => {});
    await provider.close();
    for (const dir of [dataDir, project]) {
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      } catch {
        /* Electron может ещё держать кеш профиля; временная папка не влияет на результат */
      }
    }
  }
  console.log(`\ne2e: ${pass} OK, ${fail} FAIL`);
  return fail ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
