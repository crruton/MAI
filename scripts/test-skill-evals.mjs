/**
 * Сценарии навыков каталога (E1.10, ADR 0137) — гейт слияния без модели:
 *   - у каждого навыка из наборов ролей не меньше 3 сценариев, формат верный;
 *   - проверки каждого сценария проходят на эталоне (reference) и НЕ проходят на пустом ответе —
 *     иначе сценарий ничего не проверяет;
 *   - раннер eval в режиме --catalog собирает задачу с текстом навыка.
 * Прогон на модели — workflow skill-eval (при изменении каталога и наличии ключа).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCatalogEvals, roleSkills, gradeTask, writeFiles, skillPrompt, MIN_SCENARIOS } from './eval-lib.mjs';

let pass = 0;
let fail = 0;
function check(name, cond, extra = '') {
  if (cond) {
    pass += 1;
    console.log(`  OK   ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${name} ${String(extra).slice(0, 400)}`);
  }
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { tasks, errors, coverage } = loadCatalogEvals(root);
const skills = roleSkills(root);

console.log('[1] покрытие и формат');
check('формат сценариев без ошибок', errors.length === 0, errors.join('; '));
const short = skills.filter((s) => (coverage[s] || 0) < MIN_SCENARIOS);
check(`у каждого из ${skills.length} навыков ролей — не меньше ${MIN_SCENARIOS} сценариев`, short.length === 0, short.join(', '));
check('id сценариев уникальны', new Set(tasks.map((t) => t.id)).size === tasks.length);

console.log('[2] эталон проходит, пустой ответ — нет');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mai-skill-evals-'));
const badRef = [];
const trivial = [];
for (const t of tasks) {
  const ok = path.join(tmp, `${t.id}-ok`);
  fs.mkdirSync(ok);
  writeFiles(ok, t.files || {});
  writeFiles(ok, t.reference.files || {});
  const g = gradeTask(t, { dir: ok, answer: t.reference.answer || '', original: t.files || {} });
  if (!g.ok) badRef.push(`${t.id}: ${g.checks.find((c) => !c.ok)?.detail}`);
  const empty = path.join(tmp, `${t.id}-empty`);
  fs.mkdirSync(empty);
  writeFiles(empty, t.files || {});
  if (gradeTask(t, { dir: empty, answer: '', original: t.files || {} }).ok) trivial.push(t.id);
}
check(`эталон проходит проверки во всех ${tasks.length} сценариях`, badRef.length === 0, badRef.slice(0, 8).join('\n'));
check('пустой ответ не проходит ни один сценарий', trivial.length === 0, trivial.join(', '));
fs.rmSync(tmp, { recursive: true, force: true });

console.log('[3] задача агенту');
const sample = tasks.find((t) => t.skill === 'tdd');
const prompt = skillPrompt(sample);
check('в задаче — текст навыка и сама задача', /<skill>/.test(prompt) && prompt.includes(fs.readFileSync(path.join(sample.skillDir, 'SKILL.md'), 'utf8').slice(0, 80)) && prompt.endsWith(sample.prompt));
check('фильтр по навыкам', loadCatalogEvals(root, { skills: ['tdd'] }).tasks.every((t) => t.skill === 'tdd') && loadCatalogEvals(root, { skills: ['tdd'] }).tasks.length >= MIN_SCENARIOS);

console.log(`\nskill-evals: ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
