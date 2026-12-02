#!/usr/bin/env node
/**
 * Метрика здоровья кода MAI (ADR 0141) поверх repowise:
 *   repowise health --recompute --format json > health.json
 *   node scripts/code-health.mjs health.json [--json]
 *
 * Считает:
 *   - общую оценку repowise (по объёму, с историей) — как в `repowise health`;
 *   - цель ADR 0141: оценку формы кода по объёму, без вендорного кода и без штрафов истории;
 *   - продуктовые файлы с оценкой формы < 6 и функции с CCN > 30 вне вендорного кода.
 * Оценка файла в repowise: max(1, 10 − Σ health_impact находок).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const HISTORY = new Set(['change_entropy', 'churn_risk', 'prior_defect', 'co_change_scatter', 'hidden_coupling', 'ungoverned_hotspot', 'function_hotspot']);
export const VENDORED = [/^skills\/impeccable\//];
const isVendored = (p) => VENDORED.some((re) => re.test(p));
const isTest = (p) => /(^|\/)test\//.test(p) || /^scripts\/(test-|smoke-)/.test(p);

/** Сводка по выводу `repowise health --format json`. */
export function summarize(health) {
  const impact = new Map();
  for (const f of health.findings || []) {
    const per = impact.get(f.file_path) || { shape: 0, history: 0 };
    per[HISTORY.has(f.biomarker_type) ? 'history' : 'shape'] += Number(f.health_impact) || 0;
    impact.set(f.file_path, per);
  }
  const files = (health.metrics || []).map((m) => {
    const per = impact.get(m.file_path) || { shape: 0, history: 0 };
    return { path: m.file_path, nloc: m.nloc || 0, score: m.score, shape: Math.max(1, 10 - per.shape) };
  });
  const weighted = (list, key) => {
    const total = list.reduce((s, f) => s + f.nloc, 0);
    return total ? Math.round((list.reduce((s, f) => s + f[key] * f.nloc, 0) / total) * 100) / 100 : null;
  };
  const own = files.filter((f) => !isVendored(f.path));
  const complex = (health.findings || [])
    .filter((f) => f.biomarker_type === 'complex_method' && !isVendored(f.file_path) && Number(f.details?.ccn) > 30)
    .map((f) => ({ path: f.file_path, fn: f.function_name, ccn: Number(f.details.ccn) }))
    .sort((a, b) => b.ccn - a.ccn);
  return {
    repowise: health.kpis?.average_health ?? weighted(files, 'score'),
    target: weighted(own, 'shape'),
    weakFiles: own.filter((f) => !isTest(f.path) && f.shape < 6).sort((a, b) => a.shape - b.shape).map((f) => ({ path: f.path, shape: Math.round(f.shape * 10) / 10, nloc: f.nloc })),
    complex,
  };
}

function main() {
  const file = process.argv[2];
  if (!file) {
    console.error('node scripts/code-health.mjs <health.json> [--json]  (repowise health --recompute --format json)');
    return 1;
  }
  const raw = fs.readFileSync(file, 'utf8');
  const s = summarize(JSON.parse(raw.slice(raw.indexOf('{'))));
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(s, null, 2));
    return 0;
  }
  console.log(`repowise (по объёму, с историей): ${s.repowise}`);
  console.log(`цель ADR 0141 (форма кода, без вендорного): ${s.target} — нужно ≥ 8`);
  console.log(`продуктовых файлов с формой < 6: ${s.weakFiles.length}`);
  for (const f of s.weakFiles.slice(0, 20)) console.log(`  ${f.shape.toFixed(1)}  ${f.path} (${f.nloc} строк)`);
  console.log(`функций с CCN > 30: ${s.complex.length}`);
  for (const c of s.complex.slice(0, 20)) console.log(`  ${c.ccn}  ${c.path}::${c.fn}`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
