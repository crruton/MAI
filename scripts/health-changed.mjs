#!/usr/bin/env node
/**
 * Здоровье изменённых файлов перед PR (R0.2): оценка repowise каждого изменённого JS-файла сейчас
 * и на базовой ревизии. Падение оценки больше порога — FAIL с файлом и цифрами.
 *
 *   node scripts/health-changed.mjs                 база origin/main
 *   node scripts/health-changed.mjs --base dev      другая база
 *   node scripts/health-changed.mjs --max-drop 0.3  порог падения (по умолчанию 0.5)
 *
 * Нужен repowise с индексом (`repowise init`, `repowise update`); история и покрытие — из индекса.
 * Вендорный skills/impeccable не оценивается (ADR 0101).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const base = arg('--base', 'origin/main');
const maxDrop = Number(arg('--max-drop', '0.5'));

const diff = spawnSync('git', ['diff', '--name-only', `${base}...HEAD`, '--', '*.js', '*.mjs', '*.cjs'], { encoding: 'utf8' });
if (diff.status !== 0) {
  console.error(`git diff с ${base} не удался: ${diff.stderr.trim()}`);
  process.exit(2);
}
const files = diff.stdout
  .split('\n')
  .map((f) => f.trim())
  .filter((f) => f && fs.existsSync(f) && !f.startsWith('skills/impeccable/'));
if (!files.length) {
  console.log(`изменённых JS-файлов относительно ${base} нет`);
  process.exit(0);
}

const res = spawnSync('repowise', ['health', ...files.flatMap((f) => ['--score', f]), '--against', base, '--format', 'json'], { encoding: 'utf8', shell: process.platform === 'win32', maxBuffer: 32 * 1024 * 1024 });
if (res.status !== 0) {
  console.error(`repowise не ответил (${res.status}): ${(res.stderr || res.error?.message || '').trim().slice(0, 400)}`);
  process.exit(2);
}
const report = JSON.parse(res.stdout.slice(res.stdout.indexOf('{')));
const rows = report.files.map((f) => ({ path: f.path, before: f.base_score, after: f.head_score, drop: f.base_score === null ? 0 : f.base_score - f.head_score }));
rows.sort((a, b) => b.drop - a.drop);

console.log(`база ${base}, файлов ${rows.length}, порог падения ${maxDrop}`);
for (const r of rows) {
  const before = r.before === null ? 'новый' : r.before.toFixed(2);
  const mark = r.drop > maxDrop ? 'FAIL' : 'OK  ';
  console.log(`  ${mark} ${r.path}: ${before} → ${r.after.toFixed(2)}`);
}
const worse = rows.filter((r) => r.drop > maxDrop);
console.log(`\nhealth-changed: ${rows.length - worse.length} OK, ${worse.length} FAIL`);
process.exit(worse.length ? 1 : 0);
