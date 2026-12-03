/**
 * Аргументы командной строки скриптов (R1.5): один разбор вместо копии в каждом скрипте.
 *
 *   import { args, option, takeFlag } from './lib/args.mjs';
 *   const out = option('--out', 'reports');   // значение после --out или по умолчанию
 *   const dry = takeFlag('--dry-run');          // есть ли флаг; убирается из args
 *   const names = args.filter((a) => !a.startsWith('-'));
 *
 * `args` — общий изменяемый список аргументов процесса: take* убирают из него разобранное, чтобы
 * остались позиционные аргументы.
 */
export const args = process.argv.slice(2);

/** Значение после `name` или `fallback`, если флага нет или значения после него нет. */
export function option(name, fallback = '') {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback;
}

/** Все значения повторяемого флага: `--allow a --allow b` → ['a', 'b']. */
export function options(name) {
  return args.flatMap((a, i) => (a === name && args[i + 1] ? [args[i + 1]] : []));
}

/** Есть ли флаг; флаг убирается из `args`. */
export function takeFlag(name) {
  const i = args.indexOf(name);
  if (i < 0) return false;
  args.splice(i, 1);
  return true;
}

/** Значение флага ('' — нет); флаг и значение убираются из `args`. */
export function takeOption(name) {
  const i = args.indexOf(name);
  if (i < 0) return '';
  const value = args[i + 1] || '';
  args.splice(i, 2);
  return value;
}
