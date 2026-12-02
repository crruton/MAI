#!/usr/bin/env node
/** Метрика здоровья кода (ADR 0141): scripts/code-health.mjs. */
import { summarize } from './code-health.mjs';

let pass = 0;
let fail = 0;
function check(name, cond, extra = '') {
  if (cond) pass += 1;
  else fail += 1;
  console.log(`  ${cond ? 'OK  ' : 'FAIL'} ${name}${cond || !extra ? '' : ` — ${extra}`}`);
}

const health = {
  kpis: { average_health: 4.2 },
  metrics: [
    { file_path: 'electron/lib/a.js', nloc: 100, score: 3 },
    { file_path: 'electron/lib/b.js', nloc: 300, score: 9 },
    { file_path: 'skills/impeccable/scripts/x.js', nloc: 10000, score: 1 },
    { file_path: 'scripts/test-a.mjs', nloc: 100, score: 2 },
  ],
  findings: [
    { file_path: 'electron/lib/a.js', biomarker_type: 'complex_method', health_impact: 5, details: { ccn: 40 }, function_name: 'big' },
    { file_path: 'electron/lib/a.js', biomarker_type: 'change_entropy', health_impact: 2 },
    { file_path: 'electron/lib/b.js', biomarker_type: 'complex_method', health_impact: 1, details: { ccn: 12 }, function_name: 'ok' },
    { file_path: 'skills/impeccable/scripts/x.js', biomarker_type: 'complex_method', health_impact: 20, details: { ccn: 99 }, function_name: 'vendor' },
    { file_path: 'scripts/test-a.mjs', biomarker_type: 'complex_method', health_impact: 8, details: { ccn: 50 }, function_name: 'suite' },
  ],
};
const s = summarize(health);
console.log('[1] метрика');
check('общая оценка — из repowise', s.repowise === 4.2);
// форма: a = 10 − 5 = 5 (история не в счёт), b = 9, test-a = 2; по объёму (100·5 + 300·9 + 100·2) / 500 = 6.8
check('цель: форма по объёму, без вендорного и без истории', s.target === 6.8, String(s.target));
check('слабые продуктовые файлы: форма < 6, без тестов', s.weakFiles.length === 1 && s.weakFiles[0].path === 'electron/lib/a.js', JSON.stringify(s.weakFiles));
check('CCN > 30 вне вендорного кода, тесты тоже', s.complex.map((c) => c.fn).join() === 'suite,big', JSON.stringify(s.complex));
check('оценка формы не ниже 1', summarize({ metrics: [{ file_path: 'x.js', nloc: 1, score: 1 }], findings: [{ file_path: 'x.js', biomarker_type: 'large_method', health_impact: 50 }] }).target === 1);

console.log(`\ncode-health: ${pass} OK, ${fail} FAIL`);
process.exitCode = fail ? 1 : 0;
