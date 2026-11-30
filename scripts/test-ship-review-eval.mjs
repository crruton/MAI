/**
 * MAI Ship: эталонный набор ревьюера (E3.D5, ADR 0132) — набор корректен, подсчёт recall и
 * precision, прогон с фейковой моделью, скрипт без ключа не краснеет.
 */
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { addedLines } from '../electron/lib/ship/review.js';
import { validateCases, scoreCase, runEval, summarize, formatEval } from '../electron/lib/ship/review-eval.js';
import { removedLines, gitlabDiff } from './ship-review-eval-mine.mjs';

let pass = 0;
let fail = 0;
function check(name, cond, extra = '') {
  if (cond) {
    pass += 1;
    console.log(`  OK   ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${name} ${String(extra).slice(0, 300)}`);
  }
}

console.log('[1] набор');
const data = JSON.parse(fs.readFileSync(new URL('../evals/ship-review/cases.json', import.meta.url), 'utf8'));
check('30 кейсов, формат верный', data.cases.length === 30 && validateCases(data).length === 0, validateCases(data).join('; '));
const unreachable = data.cases.filter((c) => !c.expected.every((l) => addedLines([{ new_path: c.file, diff: c.diff }]).get(c.file)?.has(l)));
check('строки дефекта — среди добавленных строк diff (ревьюер может на них попасть)', unreachable.length === 0, unreachable.map((c) => c.id).join());
check('большинство кейсов подтверждены пунктом CHANGELOG Fixed', data.cases.filter((c) => c.confidence === 'high').length >= 25 && data.cases.every((c) => c.confidence !== 'high' || c.defects.length));
check('diff не больше 400 добавленных строк', data.cases.every((c) => c.added <= 400));
check('без секретов и внутренних адресов', !/sk-[A-Za-z0-9]{20}|ghp_[A-Za-z0-9]{20}|raftds/i.test(JSON.stringify(data)));
check('проверка набора ловит ошибки', validateCases({ cases: [{ id: 'a', file: 'x', diff: 'нет', expected: [] }, { id: 'a' }] }).length >= 3);

console.log('[2] сбор (SZZ)');
check('удалённые нетривиальные строки — номера старой версии', JSON.stringify(removedLines('@@ -10,3 +10,2 @@\n-  return a;\n-\n-  }\n@@ -40 +39 @@\n-x = 1')) === '[10,40]');
check('diff в формате GitLab — без заголовков', gitlabDiff('diff --git a/x b/x\nindex 1..2\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b').startsWith('@@ -1 +1 @@'));

console.log('[3] подсчёт');
const c = { id: 'k', file: 'src/a.js', expected: [10, 20] };
check('попадание в пределах допуска', scoreCase(c, [{ file: 'src/a.js', line: 13 }]).hit && !scoreCase(c, [{ file: 'src/a.js', line: 14 }]).hit);
check('другой файл — мимо', !scoreCase(c, [{ file: 'src/b.js', line: 10 }]).hit);
const s = summarize([
  { id: '1', confidence: 'high', hit: true, matched: 1, total: 2, raw: { hit: true } },
  { id: '2', confidence: 'high', hit: false, matched: 0, total: 0, raw: { hit: true } },
  { id: '3', confidence: 'medium', hit: false, matched: 0, total: 2, raw: { hit: false } },
  { id: '4', error: 'таймаут', hit: false, matched: 0, total: 0, raw: { hit: false } },
]);
check('recall, recall до проверки, precision, ошибки отдельно', s.recall === 0.333 && s.rawRecall === 0.667 && s.precision === 0.25 && s.recallHigh === 0.5 && s.errors === 1, JSON.stringify(s));
check('отчёт: таблица и «отброшен проверкой»', /Recall \| 33\.3%/.test(formatEval(s)) && /отброшен проверкой/.test(formatEval(s)) && /ошибка: таймаут/.test(formatEval(s)));

console.log('[4] прогон с фейковой моделью');
const cases = data.cases.slice(0, 4);
// Находит дефект в чётных кейсах, в нечётных — промахивается; проверка подтверждает всё, кроме nit.
const ask = async (system, user) => {
  if (system.includes('второй, независимый')) {
    const f = JSON.parse(/Находка: (\{.*\})/.exec(user)[1]);
    return JSON.stringify({ valid: f.severity !== 'nit' });
  }
  if (!system.includes('корректность')) return '[]';
  const k = cases.find((x) => user.includes(x.diff.slice(0, 200)));
  const i = cases.indexOf(k);
  return JSON.stringify([
    { file: i % 2 === 0 ? k.file : 'другой/файл.js', line: k.expected[0], severity: 'blocking', title: 'дефект', detail: '' },
    { file: k.file, line: k.expected[0], severity: 'nit', title: 'мелочь', detail: '' },
  ]);
};
const seen = [];
const out = await runEval(cases, { ask, onCase: (r) => seen.push(r.id) });
check('все кейсы прогнаны по порядку', seen.join() === cases.map((x) => x.id).join());
check('recall 50%: попал в чётные', out.recall === 0.5, JSON.stringify(out.results.map((r) => r.hit)));
check('recall до проверки выше: nit на строке дефекта отброшен проверкой', out.rawRecall === 1, String(out.rawRecall));
check('сбой модели — ошибка кейса, а не всего прогона', (await runEval(cases.slice(0, 1), { ask: async () => { throw new Error('502'); } })).errors === 1);

console.log('[5] скрипт без ключа');
const r = spawnSync(process.execPath, ['scripts/ship-review-eval.mjs'], { encoding: 'utf8', env: { ...process.env, SHIP_REVIEWER_BASE_URL: '', SHIP_REVIEWER_API_KEY: '', SHIP_REVIEWER_MODEL: '' } });
check('пропуск с кодом 0 и проверкой набора', r.status === 0 && /30 кейсов, набор корректен/.test(r.stdout), r.stdout + r.stderr);

console.log(`\nship-review-eval: ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
