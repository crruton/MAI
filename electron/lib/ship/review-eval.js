/**
 * MAI Ship: эталонный набор ревьюера — подсчёт recall и precision (E3.D5, ADR 0132). Без Electron.
 *
 * Кейс — diff одного файла из коммита, который внёс дефект (SZZ по истории, см.
 * scripts/ship-review-eval-mine.mjs), и строки дефекта `expected`. Находка попадает, если она в
 * том же файле и не дальше `tolerance` строк от строки дефекта.
 *
 *   recall    — доля кейсов, где хоть одна подтверждённая находка попала в дефект;
 *   precision — доля подтверждённых находок, попавших в дефект (нижняя оценка: находка мимо
 *               эталона может быть настоящей проблемой, которую история не исправляла);
 *   recall до проверки — то же по находкам до состязательной проверки: сколько теряет проверка.
 */
import { reviewDiff, lensesFor } from './review.js';

export function validateCases(data) {
  const errors = [];
  if (!data || !Array.isArray(data.cases)) return ['нет массива cases'];
  const ids = new Set();
  for (const c of data.cases) {
    if (!c.id || ids.has(c.id)) errors.push(`id: ${c.id || '—'} пустой или повторяется`);
    ids.add(c.id);
    if (!c.file || !String(c.diff || '').startsWith('@@')) errors.push(`${c.id}: нет file или diff`);
    if (!Array.isArray(c.expected) || !c.expected.length) errors.push(`${c.id}: нет expected`);
  }
  return errors;
}

/** Попадание находок в дефект кейса. */
export function scoreCase(c, findings = [], { tolerance = 3 } = {}) {
  const hits = findings.filter((f) => f.file === c.file && c.expected.some((l) => Math.abs(Number(f.line) - l) <= tolerance));
  return { hit: hits.length > 0, matched: hits.length, total: findings.length };
}

/** Прогон набора: ask(system, user) → текст. onCase — прогресс. */
export async function runEval(cases, { ask, lenses = lensesFor({}), tolerance = 3, agents = '', onCase = () => {} } = {}) {
  const results = [];
  for (const c of cases) {
    const diffs = [{ old_path: c.file, new_path: c.file, diff: c.diff }];
    let r;
    try {
      const { found, confirmed } = await reviewDiff({ ask, diffs, agents, lenses });
      r = { id: c.id, file: c.file, confidence: c.confidence, ...scoreCase(c, confirmed, { tolerance }), raw: scoreCase(c, found, { tolerance }), findings: confirmed.map((f) => ({ line: f.line, severity: f.severity, title: f.title })) };
    } catch (err) {
      r = { id: c.id, file: c.file, confidence: c.confidence, error: String(err?.message || err).slice(0, 200), hit: false, matched: 0, total: 0, raw: { hit: false, matched: 0, total: 0 }, findings: [] };
    }
    results.push(r);
    onCase(r);
  }
  return summarize(results);
}

export function summarize(results) {
  const ok = results.filter((r) => !r.error);
  const share = (a, b) => (b ? Math.round((a / b) * 1000) / 1000 : 0);
  const findings = ok.reduce((n, r) => n + r.total, 0);
  const matched = ok.reduce((n, r) => n + r.matched, 0);
  return {
    cases: results.length,
    errors: results.length - ok.length,
    recall: share(ok.filter((r) => r.hit).length, ok.length),
    recallHigh: share(ok.filter((r) => r.hit && r.confidence === 'high').length, ok.filter((r) => r.confidence === 'high').length),
    rawRecall: share(ok.filter((r) => r.raw.hit).length, ok.length),
    precision: share(matched, findings),
    findingsPerCase: share(findings, ok.length),
    results,
  };
}

/** Отчёт Markdown для лога CI и артефакта. */
export function formatEval(s, { model = '' } = {}) {
  const pct = (x) => `${Math.round(x * 1000) / 10}%`;
  const lines = [
    `# Эталонный набор ревьюера MAI Ship${model ? ` — ${model}` : ''}`,
    '',
    `| Показатель | Значение |`,
    `|---|---|`,
    `| Кейсов | ${s.cases}${s.errors ? ` (ошибок прогона: ${s.errors})` : ''} |`,
    `| Recall | ${pct(s.recall)} (по пунктам CHANGELOG Fixed: ${pct(s.recallHigh)}) |`,
    `| Recall до состязательной проверки | ${pct(s.rawRecall)} |`,
    `| Precision (нижняя оценка) | ${pct(s.precision)} |`,
    `| Находок на кейс | ${s.findingsPerCase} |`,
    '',
    '| Кейс | Файл | Попал | Находок |',
    '|---|---|---|---|',
    ...s.results.map((r) => `| ${r.id} | \`${r.file}\` | ${r.error ? `ошибка: ${r.error}` : r.hit ? 'да' : r.raw.hit ? 'отброшен проверкой' : 'нет'} | ${r.total} |`),
  ];
  return lines.join('\n');
}
