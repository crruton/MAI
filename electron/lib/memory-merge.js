/**
 * Общая память проекта в git (E2.9, ADR 0134): слияние без потери записей.
 *
 * `.mai-code/memory.md` правят несколько людей и агентов в разных ветках, а записи только
 * дописываются. Поэтому:
 *   1. `.gitattributes` получает `.mai-code/memory.md merge=union` — встроенный драйвер git
 *      оставляет строки обеих сторон, конфликта нет;
 *   2. если конфликт всё же случился (правила ещё не было, правка другим инструментом), MAI при
 *      чтении разбирает маркеры: строки обеих сторон, без базы diff3;
 *   3. повторяющиеся записи списка (union даёт их, если обе стороны добавили одно и то же)
 *      оставляются один раз.
 * Модуль не зависит от Electron.
 */
import fs from 'node:fs';
import path from 'node:path';

export const MEMORY_PATH = '.mai-code/memory.md';
export const MERGE_RULE = `${MEMORY_PATH} merge=union`;

const START = /^<{7}(?: .*)?$/;
const BASE = /^\|{7}(?: .*)?$/;
const MID = /^={7}$/;
const END = /^>{7}(?: .*)?$/;

/** Есть ли в тексте маркеры конфликта git. */
export function hasConflict(text) {
  return String(text || '')
    .split(/\r?\n/)
    .some((l) => START.test(l));
}

/** Повторы записей списка (`- …`) — только первая; прочие строки как есть. */
export function dedupeEntries(text) {
  const seen = new Set();
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const key = /^\s*[-*] /.test(line) ? line.trim() : '';
    if (key) {
      if (seen.has(key)) continue;
      seen.add(key);
    }
    out.push(line);
  }
  return out.join('\n');
}

/**
 * Разбирает маркеры конфликта: наши строки, затем их строки, которых у нас нет. Блок базы
 * (diff3, `|||||||`) отбрасывается — в нём старое состояние. Возвращает { text, resolved }.
 */
export function resolveConflicts(text) {
  const lines = String(text || '').split(/\r?\n/);
  const out = [];
  let resolved = 0;
  let mode = '';
  let ours = [];
  let theirs = [];
  for (const line of lines) {
    if (!mode && START.test(line)) {
      mode = 'ours';
      ours = [];
      theirs = [];
    } else if (mode === 'ours' && BASE.test(line)) mode = 'base';
    else if ((mode === 'ours' || mode === 'base') && MID.test(line)) mode = 'theirs';
    else if (mode === 'theirs' && END.test(line)) {
      const have = new Set(ours.map((l) => l.trim()).filter(Boolean));
      out.push(...ours, ...theirs.filter((l) => !l.trim() || !have.has(l.trim())));
      resolved += 1;
      mode = '';
    } else if (mode === 'ours') ours.push(line);
    else if (mode === 'theirs') theirs.push(line);
    else if (mode !== 'base') out.push(line);
  }
  // Незакрытый блок (обрезанный файл) — ничего не теряем: строки как есть.
  if (mode) out.push(...ours, ...theirs);
  return { text: dedupeEntries(out.join('\n')), resolved };
}

/** Текст памяти для промпта и панели: без маркеров конфликта. */
export function cleanMemory(text) {
  return hasConflict(text) ? resolveConflicts(text).text : String(text ?? '');
}

/**
 * Правило слияния в `.gitattributes` проекта — только в git-репозитории и если его ещё нет.
 * Возвращает true, если файл изменён.
 */
export function ensureMergeRule(projectDir) {
  if (!projectDir || !fs.existsSync(path.join(projectDir, '.git'))) return false;
  const file = path.join(projectDir, '.gitattributes');
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    text = '';
  }
  const rule = new RegExp(`^\\s*${MEMORY_PATH.replace(/[.]/g, '\\.')}\\s+.*\\bmerge=`, 'm');
  if (rule.test(text)) return false;
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const add = `# Память проекта MAI: записи обеих веток при слиянии сохраняются (ADR 0134).${nl}${MERGE_RULE}${nl}`;
  fs.writeFileSync(file, `${text}${text && !text.endsWith('\n') ? nl : ''}${text ? nl : ''}${add}`, 'utf8');
  return true;
}
