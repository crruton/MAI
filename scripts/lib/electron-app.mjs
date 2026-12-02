/**
 * Настоящее приложение MAI под тестом (R0.3, эпик R): electron/main.js + preload + renderer,
 * управление через протокол отладки Chrome (CDP), без изменений кода приложения.
 *
 *   const app = await launchApp({ dataDir, env });
 *   await app.evaluate('window.mai.settings.get()');   // в окне, через настоящий preload и IPC
 *   await app.close();
 *
 * Покрытие: если задан NODE_V8_COVERAGE (его ставит c8), main-процесс и окно отдают точное
 * покрытие V8 и пишут его туда же в формате c8 (`coverage-*.json`). Main-процесс запускается с
 * --inspect-brk, поэтому покрытие включается до первой строки main.js; окно перезагружается после
 * включения, чтобы попал и код загрузки.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const electronPath = createRequire(import.meta.url)('electron');
const repoUrl = pathToFileURL(root).href.toLowerCase();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function targets(port, deadline) {
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) return await res.json();
    } catch {
      /* ещё не поднялся */
    }
    await sleep(200);
  }
  throw new Error(`CDP на порту ${port} не ответил`);
}

/** Минимальный клиент CDP поверх встроенного WebSocket. */
function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    let seq = 0;
    const pending = new Map();
    const listeners = new Map();
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const { ok, fail } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) fail(new Error(`${msg.error.message}`));
        else ok(msg.result);
      } else if (msg.method && listeners.has(msg.method)) {
        for (const fn of listeners.get(msg.method)) fn(msg.params);
      }
    };
    ws.onerror = () => reject(new Error(`CDP: нет соединения ${url}`));
    ws.onopen = () =>
      resolve({
        send: (method, params = {}) =>
          new Promise((ok, fail) => {
            seq += 1;
            pending.set(seq, { ok, fail });
            ws.send(JSON.stringify({ id: seq, method, params }));
          }),
        on: (method, fn) => listeners.set(method, [...(listeners.get(method) || []), fn]),
        close: () => ws.close(),
      });
  });
}

/** Покрытие V8 → файл c8: только файлы репозитория (без node_modules). */
function writeCoverage(dir, kind, result) {
  if (!dir) return;
  const own = result.filter((s) => {
    const u = String(s.url || '').toLowerCase();
    return u.startsWith(repoUrl) && !u.includes('/node_modules/');
  });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `coverage-electron-${kind}-${process.pid}-${Date.now()}.json`), JSON.stringify({ result: own }));
}

/**
 * Запустить приложение. dataDir — пустая папка профиля (`--user-data-dir`).
 * @returns {Promise<{ evaluate: (expr: string) => Promise<any>, close: () => Promise<void>, logs: string[] }>}
 */
export async function launchApp({ dataDir, env = {}, timeoutMs = 60_000 } = {}) {
  const coverageDir = process.env.NODE_V8_COVERAGE || '';
  const [webPort, inspectPort] = await Promise.all([freePort(), freePort()]);
  const args = [`--remote-debugging-port=${webPort}`, `--user-data-dir=${dataDir}`];
  if (coverageDir) args.unshift(`--inspect-brk=${inspectPort}`);
  const childEnv = { ...process.env, ...env, ELECTRON_DISABLE_SANDBOX: '1' };
  delete childEnv.NODE_V8_COVERAGE; // покрытие снимаем через CDP, а не стандартным механизмом node
  const child = spawn(electronPath, [...args, '--no-sandbox', root], { env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  const logs = [];
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => logs.push(String(d)));
  const deadline = Date.now() + timeoutMs;

  let main = null;
  if (coverageDir) {
    const list = await targets(inspectPort, deadline);
    main = await connect(list[0].webSocketDebuggerUrl);
    await main.send('Profiler.enable');
    await main.send('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
    // --inspect-brk ставит паузу на первой строке: снимаем её по событию, а не наугад.
    main.on('Debugger.paused', () => main.send('Debugger.resume').catch(() => {}));
    await main.send('Debugger.enable');
    await main.send('Runtime.runIfWaitingForDebugger');
  }

  let page = null;
  while (!page && Date.now() < deadline) {
    const list = await targets(webPort, deadline);
    page = list.find((t) => t.type === 'page' && /renderer\/index\.html/.test(t.url));
    if (!page) await sleep(300);
  }
  if (!page) throw new Error(`окно приложения не открылось:\n${logs.join('').slice(-2000)}`);
  const win = await connect(page.webSocketDebuggerUrl);
  await win.send('Runtime.enable');
  if (coverageDir) {
    await win.send('Profiler.enable');
    await win.send('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
    await win.send('Page.enable');
    const loaded = new Promise((r) => win.on('Page.loadEventFired', r));
    await win.send('Page.reload', { ignoreCache: true });
    await loaded;
  }

  const evaluate = async (expression) => {
    // Ждём, пока preload выставит window.mai (после загрузки или перезагрузки).
    const wait = Date.now() + 15_000;
    for (;;) {
      const r = await win.send('Runtime.evaluate', { expression: 'typeof window.mai', returnByValue: true });
      if (r.result?.value === 'object') break;
      if (Date.now() > wait) throw new Error('window.mai не появился');
      await sleep(100);
    }
    const r = await win.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result?.value;
  };

  const close = async () => {
    try {
      if (coverageDir) {
        const w = await win.send('Profiler.takePreciseCoverage');
        writeCoverage(coverageDir, 'renderer', w.result);
        if (main) {
          const m = await main.send('Profiler.takePreciseCoverage');
          writeCoverage(coverageDir, 'main', m.result);
        }
      }
    } finally {
      win.close();
      main?.close();
      if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      else child.kill('SIGTERM');
      await new Promise((r) => (child.exitCode !== null ? r() : child.once('exit', r)));
    }
  };

  return { evaluate, close, logs };
}
