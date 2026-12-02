/**
 * Покрытие для тестов, которые сами идут в Electron (`electron scripts/test-*.mjs`, R0.3).
 * Electron не пишет NODE_V8_COVERAGE, поэтому main-процесс отдаёт покрытие через node:inspector,
 * а окна — через отладчик webContents. Без NODE_V8_COVERAGE всё — пустые операции.
 *
 *   import { startCoverage, watchWindow, finishCoverage } from './lib/electron-test-coverage.mjs';
 *   (покрытие main-процесса включается при импорте — импортируйте модуль первым)
 *   await watchWindow(win);          // после создания окна, до loadFile
 *   await finishCoverage();          // перед app.exit / process.exit
 */
import fs from 'node:fs';
import path from 'node:path';
import inspector from 'node:inspector';
import { fileURLToPath, pathToFileURL } from 'node:url';

const dir = process.env.NODE_V8_COVERAGE || '';
const repoUrl = pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')).href.toLowerCase();
let session = null;
const windows = [];

const own = (result) =>
  result.filter((s) => {
    const u = String(s.url || '').toLowerCase();
    return u.startsWith(repoUrl) && !u.includes('/node_modules/');
  });

function write(kind, result) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `coverage-electron-${kind}-${process.pid}-${Date.now()}.json`), JSON.stringify({ result: own(result) }));
}

const post = (method, params = {}) => new Promise((ok, fail) => session.post(method, params, (err, res) => (err ? fail(err) : ok(res))));

export function startCoverage() {
  if (!dir || session) return;
  session = new inspector.Session();
  session.connect();
  session.post('Profiler.enable');
  session.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
}

export async function watchWindow(win) {
  if (!dir) return;
  const dbg = win.webContents.debugger;
  dbg.attach('1.3');
  // Не ждём ответа: у окна до первой загрузки нет процесса renderer, и await висел бы вечно.
  // Команды встают в очередь и выполняются, когда renderer поднимается, до кода страницы.
  dbg.sendCommand('Profiler.enable').catch(() => {});
  dbg.sendCommand('Profiler.startPreciseCoverage', { callCount: true, detailed: true }).catch(() => {});
  windows.push(win);
  // Скрипты старой страницы после перехода уходят из памяти вместе с покрытием: снимаем его
  // перед каждой загрузкой (тесты открывают в одном окне и чат, и доски).
  const load = win.loadFile.bind(win);
  win.loadFile = async (...args) => {
    await takeWindow(win);
    return load(...args);
  };
}

async function takeWindow(win) {
  if (win.isDestroyed() || !win.webContents.getURL()) return;
  try {
    const { result } = await win.webContents.debugger.sendCommand('Profiler.takePreciseCoverage');
    if (result.length) write('renderer', result);
  } catch {
    /* окно закрыто или ещё не загрузилось — тест от этого не падает */
  }
}

// Включается при импорте: статические импорты теста выполнятся уже под покрытием.
startCoverage();

export async function finishCoverage() {
  if (!dir) return;
  for (const win of windows) await takeWindow(win);
  if (session) {
    const { result } = await post('Profiler.takePreciseCoverage');
    write('main', result);
  }
}
