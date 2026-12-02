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
