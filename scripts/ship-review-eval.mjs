#!/usr/bin/env node
/**
 * MAI Ship: прогон эталонного набора ревьюера (E3.D5, ADR 0132).
 *
 *   node scripts/ship-review-eval.mjs [--cases evals/ship-review/cases.json] [--limit N]
 *        [--level quick|standard|deep] [--tolerance 3] [--out report.md] [--json result.json]
 *        [--min-recall 0.3]
 *
 * Модель — как у ревьюера в CI: SHIP_REVIEWER_BASE_URL, SHIP_REVIEWER_API_KEY и
 * SHIP_REVIEWER_MODEL (или --model). Без них — пропуск с кодом 0: CI без ключа не краснеет.
 * Код 1 — recall ниже --min-recall или ошибка набора.
 */
import fs from 'node:fs';
import OpenAI from 'openai';
import { createReviewModel, lensesFor } from '../electron/lib/ship/review.js';
import { validateCases, runEval, formatEval } from '../electron/lib/ship/review-eval.js';

const args = process.argv.slice(2);
const opt = (n, d = '') => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const env = process.env;

async function main() {
  const data = JSON.parse(fs.readFileSync(opt('--cases', 'evals/ship-review/cases.json'), 'utf8'));
  const errors = validateCases(data);
  if (errors.length) {
    console.error(`Набор не прошёл проверку:\n- ${errors.join('\n- ')}`);
    return 1;
  }
  const model = opt('--model', env.SHIP_REVIEWER_MODEL || '');
  if (!env.SHIP_REVIEWER_BASE_URL || !env.SHIP_REVIEWER_API_KEY || !model) {
    console.log(`Эталонный набор ревьюера: ${data.cases.length} кейсов, набор корректен. Прогон пропущен: нужны SHIP_REVIEWER_BASE_URL, SHIP_REVIEWER_API_KEY и SHIP_REVIEWER_MODEL.`);
    return 0;
  }
  const client = new OpenAI({ baseURL: env.SHIP_REVIEWER_BASE_URL, apiKey: env.SHIP_REVIEWER_API_KEY, maxRetries: 2 });
  const ask = createReviewModel({ client, model });
  const cases = data.cases.slice(0, Number(opt('--limit', data.cases.length)));
  const lenses = lensesFor({ level: opt('--level', 'standard') });
  const summary = await runEval(cases, {
    ask,
    lenses,
    tolerance: Number(opt('--tolerance', 3)),
    onCase: (r) => console.log(`  ${r.error ? 'ОШИБКА' : r.hit ? 'попал ' : r.raw.hit ? 'отброс ' : 'мимо  '} ${r.id} (находок ${r.total})`),
  });
  const report = formatEval(summary, { model });
  console.log(`\n${report}`);
  if (opt('--out')) fs.writeFileSync(opt('--out'), `${report}\n`);
  if (opt('--json')) fs.writeFileSync(opt('--json'), `${JSON.stringify({ model, lenses, ...summary }, null, 2)}\n`);
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `${report}\n`);
  const min = Number(opt('--min-recall', 0));
  return summary.recall < min ? 1 : 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    console.error(`ship-review-eval: ${err.message}`);
    process.exitCode = 1;
  },
);
