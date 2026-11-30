#!/usr/bin/env node
/**
 * MAI Ship: сбор эталонного набора ревьюера из истории git (E3.D5, ADR 0132). SZZ:
 *
 *   1. коммит-исправление F — по словам «fix», «исправ», «падал», «терял», «Revert»… в сообщении;
 *   2. строки кода, которые F удалил или изменил, через `git blame F^` ведут к коммиту I, который
 *      их добавил;
 *   3. кейс — diff файла в коммите I (как его увидел бы ревьюер), ожидаемая находка — эти строки.
 *
 *   node scripts/ship-review-eval-mine.mjs [--ref dev] [--max 30] [--out evals/ship-review/cases.json]
 *
 * Нужна полная история (не shallow-клон). Набор самодостаточен: diff лежит в JSON, прогон
 * (`ship-review-eval.mjs`) git не трогает. SZZ шумит — набор стоит просмотреть глазами.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { addedLines } from '../electron/lib/ship/review.js';

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const ref = opt('--ref', 'HEAD');
const max = Number(opt('--max', 30));
const out = opt('--out', 'evals/ship-review/cases.json');
const MAX_ADDED = 400;
const FIX_RE = 'fix|исправ|падал|терял|не работал|ломал|баг|regress|Revert';

const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const isCode = (f) => /\.(m?js|cjs)$/.test(f) && !/(^|\/)(test-|tests?\/)/.test(f) && !/node_modules|vendor|\.min\./.test(f);
const trivial = (l) => /^\s*$|^\s*(\/\/|\*|\/\*)|^\s*[})\];,]+\s*$/.test(l);

/** Удалённые нетривиальные строки (номера в старой версии) из `git diff -U0`. */
export function removedLines(patch) {
  const out = [];
  let n = 0;
  for (const line of patch.split('\n')) {
    const h = /^@@ -(\d+)(?:,\d+)? \+\d+(?:,\d+)? @@/.exec(line);
    if (h) {
      n = Number(h[1]);
      continue;
    }
    if (line.startsWith('-') && !line.startsWith('---')) {
      if (!trivial(line.slice(1))) out.push(n);
      n += 1;
    }
  }
  return out;
}

/** Hunk'и без заголовков `diff --git`/`---`/`+++` — формат поля `diff` в API GitLab. */
export function gitlabDiff(patch) {
  const i = patch.indexOf('\n@@');
  return i >= 0 ? patch.slice(i + 1) : patch.startsWith('@@') ? patch : '';
}

/**
 * Коммиты, добавившие пункты в раздел `### Fixed` CHANGELOG (правило проекта: каждое исправление
 * там записано) → { sha: [текст пункта] }. Самый надёжный сигнал «здесь чинили дефект».
 */
function changelogFixes(ref) {
  const out = new Map();
  const shas = git('log', '--no-merges', '--format=%H', ref, '--', 'CHANGELOG.md').trim().split('\n').filter(Boolean);
  for (const sha of shas) {
    let text;
    let patch;
    try {
      text = git('show', `${sha}:CHANGELOG.md`).split('\n');
      patch = git('diff', '-U0', `${sha}^`, sha, '--', 'CHANGELOG.md');
    } catch {
      continue;
    }
    const inFixed = new Set();
    let on = false;
    text.forEach((l, i) => {
      if (/^#{2,3} /.test(l)) on = /^### Fixed/.test(l);
      else if (on) inFixed.add(i + 1);
    });
    const bullets = [];
    let n = 0;
    for (const line of patch.split('\n')) {
      const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (h) {
        n = Number(h[1]);
        continue;
      }
      if (line.startsWith('+') && !line.startsWith('+++')) {
        if (inFixed.has(n) && /^\+- /.test(line)) bullets.push(line.slice(3).trim());
        n += 1;
      }
    }
    if (bullets.length) out.set(sha, bullets);
  }
  return out;
}

function blameOrigins(fix, file, lines) {
  const found = new Map(); // sha → Set(строка в версии sha)
  for (const l of lines) {
    let text;
    try {
      text = git('blame', '-l', '-p', '-L', `${l},${l}`, `${fix}^`, '--', file);
    } catch {
      continue;
    }
    const m = /^([0-9a-f]{40}) (\d+) \d+/m.exec(text);
    if (!m || /^0+$/.test(m[1]) || /^boundary$/m.test(text)) continue;
    if (!found.has(m[1])) found.set(m[1], new Set());
    found.get(m[1]).add(Number(m[2]));
  }
  return found;
}

function main() {
  const fromChangelog = changelogFixes(ref);
  const bySubject = git('log', '--no-merges', '--format=%H%x09%s', '-i', '-E', `--grep=${FIX_RE}`, ref)
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => l.split('\t'))
    .filter(([, s]) => new RegExp(`^(fix|${FIX_RE})`, 'i').test(s) || /исправ|падал|терял|не работал|ломал/i.test(s));
  const fixes = new Map();
  for (const sha of fromChangelog.keys()) fixes.set(sha, { confidence: 'high', defects: fromChangelog.get(sha) });
  for (const [sha] of bySubject) if (!fixes.has(sha)) fixes.set(sha, { confidence: 'medium', defects: [] });
  const cases = [];
  const seen = new Set();
  for (const [fix, meta] of fixes) {
    const subject = git('log', '-1', '--format=%s', fix).trim();
    let perFix = 0;
    let files;
    try {
      files = git('diff', '--name-only', `${fix}^`, fix).trim().split('\n').filter(isCode);
    } catch {
      continue; // первый коммит
    }
    for (const file of files) {
      if (perFix >= 2) break;
      const lines = removedLines(git('diff', '-U0', `${fix}^`, fix, '--', file)).slice(0, 40);
      if (!lines.length) continue;
      for (const [sha, expected] of blameOrigins(fix, file, lines)) {
        const key = `${sha}:${file}`;
        if (seen.has(key) || sha === fix) continue;
        seen.add(key);
        let patch;
        try {
          patch = git('diff', `${sha}^`, sha, '--', file);
        } catch {
          continue;
        }
        const diff = gitlabDiff(patch);
        const added = addedLines([{ new_path: file, diff }]).get(file) || new Set();
        if (!added.size || added.size > MAX_ADDED) continue;
        const hit = [...expected].filter((l) => added.has(l)).sort((a, b) => a - b);
        if (!hit.length) continue;
        cases.push({
          id: `${sha.slice(0, 8)}-${path.basename(file).replace(/\W+/g, '-')}`,
          introduced: sha.slice(0, 12),
          introduced_subject: git('log', '-1', '--format=%s', sha).trim(),
          fixed_by: fix.slice(0, 12),
          fix_subject: subject,
          confidence: meta.confidence,
          defects: meta.defects.slice(0, 3).map((d) => d.slice(0, 300)),
          file,
          expected: hit,
          added: added.size,
          diff,
        });
        perFix += 1;
      }
    }
  }
  // Сначала пункты из Fixed, затем маленькие diff; по одному кейсу на коммит-исправление вперёд.
  const rank = (c) => (c.confidence === 'high' ? 0 : 1);
  const byFix = new Map();
  for (const c of cases.sort((a, b) => rank(a) - rank(b) || a.added - b.added)) {
    if (!byFix.has(c.fixed_by)) byFix.set(c.fixed_by, []);
    byFix.get(c.fixed_by).push(c);
  }
  const picked = [];
  for (let round = 0; picked.length < max && round < 3; round += 1) {
    for (const list of byFix.values()) if (list[round] && picked.length < max) picked.push(list[round]);
  }
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const data = { version: 1, generated: new Date().toISOString().slice(0, 10), ref, method: 'SZZ: fix-коммит (пункт в CHANGELOG ### Fixed — high, слова в заголовке — medium) → git blame удалённых строк → коммит, добавивший их', fix_regex: FIX_RE, cases: picked };
  fs.writeFileSync(out, `${JSON.stringify(data, null, 1)}\n`);
  const high = picked.filter((c) => c.confidence === 'high').length;
  console.log(`кейсов: ${picked.length} (из CHANGELOG Fixed: ${high}) из ${cases.length} найденных; коммитов-исправлений: ${byFix.size} → ${out}`);
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/').replace(/^\//, '')}` || process.argv[1]?.endsWith('ship-review-eval-mine.mjs')) main();
