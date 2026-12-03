import fs from 'node:fs';

/**
 * Чтение каталогов навыков, команд и типов субагентов (R1.4).
 *
 * Списки строятся при каждом показе палитры и каждом прогоне агента. Раньше каждый раз
 * читался каждый файл; теперь содержимое файла и список папки кэшируются по mtime и размеру:
 * повторный список без правок читает только метаданные. Правка файла или папки меняет mtime —
 * кэш перечитывает только её.
 */

const files = new Map(); // путь → { stamp, value }
const dirs = new Map(); // путь → { stamp, entries }

const stampOf = (stat) => `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;

/** Frontmatter `key: value` между `---` и тело. Значения без кавычек; BOM в начале убирается. */
export function parseFrontmatter(raw) {
  const text = String(raw || '').replace(/^﻿/, '');
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!match) return { meta: {}, body: text };
  const meta = {};
  for (const line of match[1].split(/\r?\n/)) {
    const m = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line.trim());
    if (m) meta[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return { meta, body: text.slice(match[0].length) };
}

/** { meta, body } файла Markdown; бросает, если файла нет или он не читается. */
export function readMarkdown(file) {
  const stamp = stampOf(fs.statSync(file));
  const hit = files.get(file);
  if (hit?.stamp === stamp) return hit.value;
  const value = parseFrontmatter(fs.readFileSync(file, 'utf8'));
  files.set(file, { stamp, value });
  return value;
}

/** Записи папки (Dirent); бросает, если папки нет. */
export function readDirCached(dir) {
  const stamp = stampOf(fs.statSync(dir));
  const hit = dirs.get(dir);
  if (hit?.stamp === stamp) return hit.entries;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  dirs.set(dir, { stamp, entries });
  return entries;
}

/** Сбросить кэш (тесты). */
export function clearCatalogCache() {
  files.clear();
  dirs.clear();
}
