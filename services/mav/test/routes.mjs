/**
 * Маршруты HTTP-сервера без сети и без ключа MAI: статусы и ошибки
 * для каждой ветки таблицы маршрутов, с MAV_API_KEY и без него.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../src/server.js';

const CASES = [
  ['GET', '/api/voices', null, 200, '"voices"'],
  ['GET', '/api/health', null, 200, '"ok":true'],
  ['POST', '/api/chapters', JSON.stringify({ text: '# A\nhello\n# B\nworld' }), 200, '"characters":5'],
  ['GET', '/api/history', null, 200, '"items":[]'],
  ['GET', '/api/audio/abc', null, 404, 'Запись не найдена'],
  ['DELETE', '/api/audio/abc', null, 404, '"ok":false'],
  ['POST', '/api/voice-match', 'form', 400, 'Нужен файл референса'],
  ['POST', '/api/analyze', 'form', 400, 'Нужен файл в поле file'],
  ['POST', '/api/dub', 'form', 400, 'Нужен аудиофайл'],
  ['POST', '/api/synthesize', JSON.stringify({ engine: 'nope', text: 'x' }), 400, 'не настроен'],
  ['POST', '/api/synthesize', '{oops', 400, 'корректным JSON'],
  ['GET', '/api/nothing', null, 404, 'Неизвестный маршрут'],
  ['PUT', '/api/voices', null, 404, 'Неизвестный маршрут'],
  ['POST', '/index.html', 'x', 405, 'Метод не поддерживается'],
  ['GET', '/', null, 200, '<!doctype html>'],
];

let passed = 0;
let failed = 0;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mav-routes-'));

async function check(label, base, [method, route, body, status, needle], headers) {
  const form = new FormData();
  form.append('gender', 'male');
  const res = await fetch(base + route, { method, headers, body: body === 'form' ? form : body });
  const text = await res.text();
  try {
    assert.equal(res.status, status, `${label} ${method} ${route}: статус`);
    assert.ok(text.includes(needle), `${label} ${method} ${route}: нет «${needle}» в ${text.slice(0, 120)}`);
    passed += 1;
  } catch (err) {
    failed += 1;
    console.log(`FAIL ${err.message}`);
  }
}

async function run(apiKey) {
  const { server } = createServer({ dataDir: dir, apiKey, version: 'test', mai: { baseURL: 'http://127.0.0.1:9', apiKey: 'x' } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = apiKey ? { authorization: `Bearer ${apiKey}` } : {};
  const label = apiKey ? 'с ключом' : 'без ключа';
  for (const c of CASES) await check(label, base, c, c[1].startsWith('/api/') ? headers : {});
  if (apiKey) {
    await check(label, base, ['GET', '/api/voices', null, 401, 'Нужен ключ'], {});
    await check(label, base, ['GET', '/api/voices', null, 401, 'Нужен ключ'], { authorization: 'Bearer wrong' });
    await check(label, base, ['GET', `/api/audio/abc?key=${apiKey}`, null, 404, 'Запись не найдена'], {});
    await check(label, base, ['DELETE', `/api/audio/abc?key=${apiKey}`, null, 401, 'Нужен ключ'], {});
  }
  await new Promise((resolve) => server.close(resolve));
}

await run('');
await run('secret');
fs.rmSync(dir, { recursive: true, force: true });
console.log(`\nМаршруты: ${passed} ok, ${failed} fail\n`);
process.exit(failed ? 1 : 0);
