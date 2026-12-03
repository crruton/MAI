#!/usr/bin/env node
/**
 * Замер синхронного I/O main-процесса (R5.3): сколько main стоит на типовом действии модулей
 * trust, trash, team-profile, tool-runner, worktree. Синхронный вызов в обработчике IPC — это ровно
 * столько, сколько окно не отвечает. Асинхронный вызов main не держит: для него меряется самая
 * длинная пауза event loop за время операции (таймер 5 мс).
 *
 *   node scripts/bench-main-io.mjs           таблица
 *   node scripts/bench-main-io.mjs --json    JSON (для сравнения до и после)
 *
 * Без Electron: модули не импортируют его. Данные — во временной папке; репозиторий для worktree и
 * профиля команды — локальный, сеть не нужна.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspectProject, listTrust, setTrust, trustState } from '../electron/lib/trust.js';
import { listTrash, moveToTrash } from '../electron/lib/trash.js';
import * as team from '../electron/lib/team-profile.js';
import { spillOutput } from '../electron/lib/tool-runner.js';
import * as wt from '../electron/lib/worktree.js';

const LIMIT_MS = 50;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mai-bench-io-'));
const results = [];

/** Самая длинная пауза event loop, пока идёт fn: для синхронного fn — всё его время. */
async function measure(name, fn, { runs = 3 } = {}) {
  let worst = 0;
  let total = 0;
  for (let i = 0; i < runs; i += 1) {
    let last = performance.now();
    let maxGap = 0;
    const timer = setInterval(() => {
      const now = performance.now();
      maxGap = Math.max(maxGap, now - last);
      last = now;
    }, 5);
    const started = performance.now();
    await fn(i);
    const elapsed = performance.now() - started;
    clearInterval(timer);
    const block = Math.max(maxGap, performance.now() - last);
    worst = Math.max(worst, block);
    total += elapsed;
  }
  results.push({ name, blockMs: Math.round(worst), totalMs: Math.round(total / runs) });
}

function makeTree(dir, files, size = 2048) {
  fs.mkdirSync(dir, { recursive: true });
  const body = 'x'.repeat(size);
  for (let i = 0; i < files; i += 1) {
    const sub = path.join(dir, `d${i % 20}`);
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(path.join(sub, `f${i}.txt`), body);
  }
}

const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });

/** Репозиторий на 3 000 файлов с одним коммитом. */
function makeRepo(dir) {
  makeTree(dir, 3000, 512);
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['-c', 'user.email=bench@local', '-c', 'user.name=bench', 'add', '-A']);
  git(dir, ['-c', 'user.email=bench@local', '-c', 'user.name=bench', 'commit', '-qm', 'init']);
  return dir;
}

async function main() {
  const data = path.join(tmp, 'data');
  fs.mkdirSync(data, { recursive: true });
  const project = path.join(tmp, 'project');
  makeTree(path.join(project, '.mai-code', 'skills'), 200);

  // trust: состояние папки и окно доверия.
  for (let i = 0; i < 200; i += 1) setTrust(data, path.join(tmp, `p${i}`), 'trusted');
  await measure('trust: trustState', () => trustState(data, project));
  await measure('trust: listTrust (200 папок)', () => listTrust(data));
  await measure('trust: inspectProject', () => inspectProject(project));

  // trash: удаление папки на 2 000 файлов и список корзины.
  const trashDir = path.join(data, 'trash');
  for (let i = 0; i < 3; i += 1) makeTree(path.join(project, `big${i}`), 2000);
  await measure('trash: moveToTrash (2 000 файлов)', (i) => moveToTrash(path.join(project, `big${i}`), trashDir, { projectDir: project }));
  await measure('trash: listTrash', () => listTrash(trashDir));

  // tool-runner: вывод инструмента 5 МБ уходит в файл.
  const big = 'строка вывода\n'.repeat(380_000);
  await measure('tool-runner: spillOutput 5 МБ', () => spillOutput({ outputDir: path.join(data, 'tool-output') }, 'run_shell', big));

  // team-profile: git clone профиля из локального репозитория.
  const profileRepo = makeRepo(path.join(tmp, 'team-repo'));
  fs.writeFileSync(path.join(profileRepo, team.PROFILE_FILE), JSON.stringify({ name: 'bench' }));
  git(profileRepo, ['-c', 'user.email=bench@local', '-c', 'user.name=bench', 'add', '-A']);
  git(profileRepo, ['-c', 'user.email=bench@local', '-c', 'user.name=bench', 'commit', '-qm', 'profile']);
  const source = { git: true, url: profileRepo };
  await measure('team-profile: refreshProfile (3 000 файлов)', () => team.refreshProfile(source, data), { runs: 2 });

  // worktree: изоляция субагента — корень, копия, изменения, удаление.
  const repo = makeRepo(path.join(tmp, 'repo'));
  await measure('worktree: repoRoot', () => wt.repoRoot(repo));
  const copies = [];
  await measure('worktree: createWorktree (3 000 файлов)', async () => copies.push(await wt.createWorktree({ repo, baseDir: path.join(tmp, 'wt') })), { runs: 2 });
  fs.writeFileSync(path.join(copies[0].dir, 'd1', 'f1.txt'), 'изменено');
  fs.writeFileSync(path.join(copies[0].dir, 'new.txt'), 'новый');
  await measure('worktree: worktreeChanges', () => wt.worktreeChanges(copies[0]));
  await measure('worktree: removeWorktree', (i) => (copies[i] ? wt.removeWorktree(copies[i]) : null), { runs: 2 });

  const json = process.argv.includes('--json');
  if (json) {
    console.log(JSON.stringify(results, null, 2));
  } else {
    console.log('действие | main стоит, мс (худшее) | длится, мс (среднее)');
    for (const r of results) console.log(`${r.name} | ${r.blockMs}${r.blockMs > LIMIT_MS ? ' ⚠' : ''} | ${r.totalMs}`);
    const over = results.filter((r) => r.blockMs > LIMIT_MS);
    console.log(`\nблокировок > ${LIMIT_MS} мс: ${over.length} из ${results.length}`);
  }
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
