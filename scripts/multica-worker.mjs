#!/usr/bin/env node
/**
 * MAI как исполнитель задач Multica (E2.6, ADR 0139): задачи, назначенные агенту MAI, выполняет
 * безголовый `mai -p` в папке проекта; итог — комментарием, статус — in_review или blocked.
 *
 *   node scripts/multica-worker.mjs --agent mai-dev [--project <папка>] [--once] [--interval 60]
 *        [--max 1] [--mode dontAsk|acceptEdits|plan] [--allow "run_shell(npm test*)"]… [--max-turns N]
 *        [--dry-run]
 *
 * Workspace и проект Multica — как у синхронизации (`.mai-code/multica.json`, настройки).
 * Режим по умолчанию — dontAsk: агент делает только то, что разрешено правилами --allow.
 */
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (n, d = '') => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const all = (n) => args.flatMap((a, i) => (a === n && args[i + 1] ? [args[i + 1]] : []));

const { runWorkerOnce, formatReport } = await import('../electron/lib/multica-worker.js');
const { runCli, resolveTarget } = await import('../electron/lib/multica.js');
const { loadSettings } = await import('../electron/lib/config.js');

/** `mai -p -` с задачей через stdin; итог — последняя JSON-строка stdout. */
export function runMai(prompt, { cwd, mode, allow = [], maxTurns = 0, userDataDir = '' }) {
  // userDataDir — своя папка данных приложения (дымовой тест на поддельной модели).
  const argv = [path.join(root, 'bin', 'mai.mjs'), ...(userDataDir ? [`--user-data-dir=${userDataDir}`] : []), '-p', '-', '--output', 'json', '--mode', mode, '--kind', 'code', '--cwd', cwd, ...(maxTurns ? ['--max-turns', String(maxTurns)] : []), ...allow.flatMap((r) => ['--allow', r])];
  return new Promise((resolve) => {
    const child = spawn(process.execPath, argv, { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, MAI_NO_SANDBOX: process.env.MAI_NO_SANDBOX || '' } });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('exit', (code) => {
      let r = null;
      try {
        r = JSON.parse(out.trim().split('\n').filter((l) => l.startsWith('{')).at(-1));
      } catch {
        r = null;
      }
      resolve(r ? { ok: Boolean(r.ok), result: r.result || '', error: r.error || '', usage: r.usage || null, session: r.session_id || '' } : { ok: false, error: `mai завершился с кодом ${code}: ${err.trim().slice(-300)}` });
    });
    child.stdin.end(prompt);
  });
}

async function main() {
  if (args.includes('--help') || args.includes('-h')) {
    console.log('node scripts/multica-worker.mjs --agent <агент Multica> [--project папка] [--once] [--interval с] [--max N] [--mode dontAsk|acceptEdits|plan] [--allow правило]… [--max-turns N] [--dry-run]');
    return 0;
  }
  const settings = loadSettings();
  const worker = settings.multica?.worker || {};
  const projectDir = path.resolve(opt('--project', settings.projectDir || process.cwd()));
  const agent = opt('--agent', worker.agent || '');
  const mode = opt('--mode', worker.mode || 'dontAsk');
  const allow = [...(worker.allow || []), ...all('--allow')];
  const target = resolveTarget({ projectDir, trusted: true, user: { workspaceId: settings.multica?.workspaceId || '' } });
  const params = { agent, target, projectDir, exec: (a, o) => runCli(a, o), runMai, maxTasks: Number(opt('--max', worker.max || 1)), mode, allow, maxTurns: Number(opt('--max-turns', worker.maxTurns || 0)), dryRun: args.includes('--dry-run') };
  const interval = Number(opt('--interval', 60));
  for (;;) {
    try {
      const r = await runWorkerOnce(params);
      console.log(`${new Date().toISOString().slice(11, 19)} ${formatReport(r, { dryRun: params.dryRun })}`);
      for (const e of [...r.skipped, ...r.errors]) console.log(`  · ${e}`);
    } catch (err) {
      console.error(`multica-worker: ${err.message}`);
      if (args.includes('--once')) return 1;
    }
    if (args.includes('--once') || params.dryRun) return 0;
    await new Promise((r) => setTimeout(r, Math.max(15, interval) * 1000));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => (process.exitCode = code));
}
