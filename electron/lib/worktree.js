/**
 * Изоляция субагента в `git worktree` (CC8.5, ADR 0075).
 *
 * Субагент с правом записи работает в отдельной рабочей копии на ветке
 * `mai/agent-<id>` от HEAD проекта. После его работы родитель получает diff;
 * слияние — по подтверждению пользователя: изменения накладываются на рабочую
 * папку проекта трёхсторонне по каждому файлу (`git merge-file`). Отказ — изменения коммитятся в ветку, папка
 * worktree удаляется, ветка остаётся для ручного разбора.
 *
 * Важно: worktree стартует от HEAD — незакоммиченных правок проекта в нём нет.
 * Все функции с git асинхронные (R5.3): копия на 3 000 файлов — секунда работы git, и синхронный
 * вызов держал бы main-процесс, а с ним и окно. Модуль не зависит от Electron.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { removeTreeAsync } from './remove-tree.js';

const MAX_PATCH = 2 * 1024 * 1024;
const MAX_BUFFER = 64 * 1024 * 1024;
const TIMEOUT_MS = 120_000;

/** Процесс git без блокировки: { status, stdout: Buffer, stderr }; таймаут и предел вывода — исключением. */
function runGit(cwd, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd, windowsHide: true });
    const out = [];
    const errOut = [];
    let size = 0;
    let failed = null;
    const stop = (message) => {
      failed = new Error(`git ${args[0]}: ${message}`);
      child.kill();
    };
    const timer = setTimeout(() => stop(`нет ответа за ${TIMEOUT_MS / 1000} с`), TIMEOUT_MS);
    child.stdout.on('data', (d) => {
      size += d.length;
      if (size > MAX_BUFFER) stop(`вывод больше ${MAX_BUFFER} байт`);
      else out.push(d);
    });
    child.stderr.on('data', (d) => errOut.push(d));
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`git ${args[0]}: ${err.message}`));
    });
    child.on('close', (status) => {
      clearTimeout(timer);
      if (failed) reject(failed);
      else resolve({ status, stdout: Buffer.concat(out), stderr: Buffer.concat(errOut).toString('utf8') });
    });
    child.stdin.end(input);
  });
}

/**
 * git: { status, stdout, stderr }. `raw` — stdout буфером (содержимое файлов).
 * Ошибка запуска (нет git) — исключение; ненулевой код — исключение, если не `allowFail`.
 */
async function git(cwd, args, { input, allowFail = false, raw = false } = {}) {
  const res = await runGit(cwd, args, input);
  const stdout = raw ? res.stdout : res.stdout.toString('utf8');
  if (res.status !== 0 && !allowFail) throw new Error(`git ${args.join(' ')}: ${(res.stderr || String(stdout)).trim().slice(0, 400)}`);
  return { status: res.status, stdout, stderr: res.stderr };
}

/** Настоящий путь без коротких имён и ссылок. */
export function realPath(p) {
  try {
    return fs.realpathSync.native(path.resolve(p));
  } catch {
    return path.resolve(p);
  }
}

/** Корень git-репозитория папки или '' (не репозиторий, нет git, нет коммитов). */
export async function repoRoot(dir) {
  try {
    const top = await git(dir, ['rev-parse', '--show-toplevel'], { allowFail: true });
    if (top.status !== 0) return '';
    const head = await git(dir, ['rev-parse', '--verify', 'HEAD'], { allowFail: true });
    // Полный путь: на Windows временная папка бывает в коротком виде (RUNNER~1), а git отдаёт длинный.
    return head.status === 0 ? realPath(top.stdout.trim()) : '';
  } catch {
    return '';
  }
}

/**
 * Новая рабочая копия: `<baseDir>/<id>` на ветке `mai/agent-<id>` от HEAD.
 * @returns {Promise<{ id, dir, branch, repo, base }>}
 */
export async function createWorktree({ repo, baseDir, id = crypto.randomBytes(4).toString('hex'), branchPrefix = 'mai/agent-' }) {
  if (!/^[a-z0-9-]{1,40}$/.test(id)) throw new Error('Неверный id рабочей копии');
  const dir = path.join(baseDir, id);
  if (fs.existsSync(dir)) throw new Error(`Рабочая копия «${id}» уже есть`);
  const branch = `${branchPrefix}${id}`;
  await fs.promises.mkdir(baseDir, { recursive: true });
  const base = (await git(repo, ['rev-parse', 'HEAD'])).stdout.trim();
  await git(repo, ['worktree', 'add', '-b', branch, dir, base]);
  return { id, dir, branch, repo, base };
}

/** Что изменил субагент относительно базы: файлы, статистика и патч (с новыми файлами). */
export async function worktreeChanges(wt) {
  await git(wt.dir, ['add', '-A']);
  const names = (await git(wt.dir, ['diff', '--cached', '--no-renames', '--name-status', wt.base])).stdout.trim();
  const files = names
    ? names.split('\n').map((line) => {
        const [status, ...rest] = line.split('\t');
        return { status: status[0], path: rest[rest.length - 1] };
      })
    : [];
  const stat = files.length ? (await git(wt.dir, ['diff', '--cached', '--no-renames', '--stat', wt.base])).stdout.trim() : '';
  const patch = files.length ? (await git(wt.dir, ['diff', '--cached', '--binary', wt.base])).stdout : '';
  if (patch.length > MAX_PATCH) throw new Error(`Изменения субагента слишком большие (${patch.length} байт) — разберите ветку ${wt.branch} вручную`);
  return { files, stat, patch };
}

/** Содержимое файла в коммите или null, если его там нет. */
async function showAt(repo, rev, file) {
  const res = await git(repo, ['show', `${rev}:${file}`], { allowFail: true, raw: true });
  return res.status === 0 ? res.stdout : null;
}

async function readOrNull(file) {
  try {
    return await fs.promises.readFile(file);
  } catch {
    return null;
  }
}

/** Трёхстороннее слияние текста через `git merge-file`; null — конфликт. */
async function mergeText(base, ours, theirs) {
  const tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'mai-merge-'));
  try {
    const [o, b, t] = ['ours', 'base', 'theirs'].map((n) => path.join(tmp, n));
    await Promise.all([fs.promises.writeFile(o, ours), fs.promises.writeFile(b, base), fs.promises.writeFile(t, theirs)]);
    const res = await git(tmp, ['merge-file', '-p', o, b, t], { allowFail: true, raw: true });
    return res.status === 0 ? res.stdout : null;
  } finally {
    await removeTreeAsync(tmp);
  }
}

const isBinary = (buf) => buf && buf.subarray(0, 8000).includes(0);

/** Шаг слияния одного файла: { step } или { conflict }; null — делать нечего. */
async function planFile(wt, f) {
  const target = path.join(wt.repo, f.path);
  const base = await showAt(wt.repo, wt.base, f.path);
  const ours = await readOrNull(target);
  const theirs = f.status === 'D' ? null : await readOrNull(path.join(wt.dir, f.path));
  if (f.status === 'D') {
    if (ours === null) return null;
    if (base && ours.equals(base)) return { step: { target, remove: true } };
    return { conflict: `${f.path}: вы изменили файл, а субагент его удалил` };
  }
  if (base === null || ours === null || ours.equals(base)) {
    // Новый у субагента или нетронутый у пользователя — просто взять версию субагента.
    if (base === null && ours !== null && !ours.equals(theirs)) return { conflict: `${f.path}: файл есть и у вас, и у субагента` };
    return { step: { target, data: theirs } };
  }
  if (isBinary(ours) || isBinary(theirs) || isBinary(base)) return { conflict: `${f.path}: двоичный файл изменён и вами, и субагентом` };
  const merged = await mergeText(base, ours, theirs);
  return merged === null ? { conflict: `${f.path}: правки пересекаются с вашими` } : { step: { target, data: merged } };
}

/**
 * Наложить изменения на рабочую папку проекта — по файлу, трёхсторонне
 * относительно базы копии: незакоммиченные правки пользователя сохраняются.
 * Сначала проверяются все файлы; конфликт хоть в одном — ошибка, проект не меняется.
 */
export async function applyChanges(wt, changes) {
  const plan = [];
  const conflicts = [];
  for (const f of changes.files) {
    const r = await planFile(wt, f);
    if (r?.step) plan.push(r.step);
    if (r?.conflict) conflicts.push(r.conflict);
  }
  if (conflicts.length) throw new Error(`Изменения не накладываются на текущие файлы: ${conflicts.join('; ')}`);
  for (const step of plan) {
    if (step.remove) await fs.promises.rm(step.target, { force: true });
    else {
      await fs.promises.mkdir(path.dirname(step.target), { recursive: true });
      await fs.promises.writeFile(step.target, step.data);
    }
  }
  return { applied: plan.length };
}

/**
 * Убрать рабочую копию. `keepBranch` — сначала закоммитить изменения в ветку,
 * чтобы их можно было разобрать вручную; иначе ветка удаляется.
 */
export async function removeWorktree(wt, { keepBranch = false } = {}) {
  if (keepBranch) {
    await git(wt.dir, ['add', '-A'], { allowFail: true });
    await git(wt.dir, ['-c', 'user.name=MAI Code', '-c', 'user.email=mai@localhost', 'commit', '-q', '--no-verify', '-m', 'Изменения субагента (не слиты)'], { allowFail: true });
  }
  await git(wt.repo, ['worktree', 'remove', '--force', wt.dir], { allowFail: true });
  await removeTreeAsync(wt.dir);
  await git(wt.repo, ['worktree', 'prune'], { allowFail: true });
  if (!keepBranch) await git(wt.repo, ['branch', '-D', wt.branch], { allowFail: true });
}

/**
 * Рабочие копии репозитория (CC11.5): [{ dir, branch, head, main }].
 * `main` — основная папка репозитория.
 */
export async function listWorktrees(repo) {
  const out = (await git(repo, ['worktree', 'list', '--porcelain'])).stdout;
  const items = [];
  let cur = null;
  for (const line of out.split('\n')) {
    if (line.startsWith('worktree ')) {
      cur = { dir: realPath(line.slice(9).trim()), branch: '', head: '', main: items.length === 0 };
      items.push(cur);
    } else if (cur && line.startsWith('HEAD ')) cur.head = line.slice(5).trim();
    else if (cur && line.startsWith('branch ')) cur.branch = line.slice(7).trim().replace(/^refs\/heads\//, '');
  }
  return items;
}

/** Имя копии для `/worktree <имя>`: латиница, цифры и дефис. */
export function worktreeId(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}
