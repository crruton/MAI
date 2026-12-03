#!/usr/bin/env node
/**
 * Модули доменов IPC (ADR 0142) и main.js: каждый именованный импорт из локального файла
 * существует среди его экспортов. Ошибка импорта в main-процессе Electron всплывает модальным
 * окном только при запуске приложения — эта проверка ловит её раньше, без Electron.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0;
let fail = 0;
function check(name, cond, extra = '') {
  if (cond) pass += 1;
  else fail += 1;
  console.log(`  ${cond ? 'OK  ' : 'FAIL'} ${name}${cond || !extra ? '' : ` — ${extra}`}`);
}

/** Имена, которые экспортирует файл. */
export function exportedNames(source) {
  const names = new Set();
  for (const m of source.matchAll(/^export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm)) names.add(m[1]);
  for (const m of source.matchAll(/^export\s*\{([^}]+)\}/gm)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop();
      if (name) names.add(name);
    }
  }
  return names;
}

/** Именованные импорты из относительных путей: [{ from, name }]. */
export function namedImports(source) {
  const out = [];
  for (const m of source.matchAll(/^import\s*\{([^}]+)\}\s*from\s*'(\.[^']+)';/gm)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/)[0];
      if (name) out.push({ from: m[2], name });
    }
  }
  return out;
}

const ipcDir = path.join(root, 'electron', 'ipc');
// Все модули main-процесса: перенос кода между ними (эпик R) ломает импорты, а Electron
// показывает это модальным окном только при запуске.
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : /\.(m?js)$/.test(e.name) ? [path.join(dir, e.name)] : []));
const files = [...walk(path.join(root, 'electron')), ...walk(path.join(root, 'renderer'))];
console.log(`[1] именованные импорты ${files.length} файлов существуют`);
for (const file of files) {
  const missing = [];
  for (const { from, name } of namedImports(fs.readFileSync(file, 'utf8'))) {
    const target = path.resolve(path.dirname(file), from);
    if (!fs.existsSync(target)) {
      missing.push(`${from} (нет файла)`);
      continue;
    }
    if (!exportedNames(fs.readFileSync(target, 'utf8')).has(name)) missing.push(`${name} из ${from}`);
  }
  check(path.relative(root, file).split(path.sep).join('/'), missing.length === 0, missing.join(', '));
}

// Имя импортировано и объявлено ещё раз на верхнем уровне — SyntaxError, модуль не загрузится
// (окно пустое, Electron — модальное окно). Ловится здесь, без запуска.
console.log(`\n[1б] импортированные имена не объявлены повторно (${files.length} файлов)`);
for (const file of files) {
  const source = fs.readFileSync(file, 'utf8');
  const local = new Set();
  for (const m of source.matchAll(/^import\s*\{([^}]+)\}\s*from\s*'[^']+';/gm)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop();
      if (name) local.add(name);
    }
  }
  const twice = [...source.matchAll(/^(?:export\s+)?(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm)].map((m) => m[1]).filter((n) => local.has(n));
  if (twice.length) check(`${path.relative(root, file).split(path.sep).join('/')}: повторно объявлены`, false, twice.join(', '));
  else pass += 1;
}

console.log('\n[2] поля контекста: всё, что домен берёт из ctx, main.js передаёт в createAppContext');
const mainSource = fs.readFileSync(path.join(root, 'electron', 'main.js'), 'utf8');
const given = new Set((mainSource.match(/createAppContext\(\{([^}]+)\}\)/)?.[1] || '').split(',').map((s) => s.trim()).filter(Boolean));
for (const file of files.filter((f) => f.includes(`${path.sep}ipc${path.sep}`))) {
  const taken = (fs.readFileSync(file, 'utf8').match(/\(\{([^}]+)\} = ctx\);/)?.[1] || '').split(',').map((s) => s.trim()).filter(Boolean);
  const lost = taken.filter((k) => !given.has(k));
  check(`${path.basename(file)}: ${taken.length} полей`, lost.length === 0, `нет в createAppContext: ${lost.join(', ')}`);
}

console.log('\n[3] разбор');
check('export { a as b } — экспортируется b', exportedNames('export { a as b };').has('b'));
check('import { a as b } — ищется a', namedImports("import { a as b } from './x.js';")[0].name === 'a');

console.log(`\nipc-domains: ${pass} OK, ${fail} FAIL`);
process.exitCode = fail ? 1 : 0;
