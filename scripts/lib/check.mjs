/**
 * Общая проверка тестовых скриптов (R1.5): `check(имя, условие, пояснение)` печатает OK или FAIL
 * и ведёт счёт. `pass` и `fail` — живые привязки ESM: скрипт читает их в итоге как свои переменные.
 *
 *   import { check, pass, fail } from './lib/check.mjs';
 *   check('файл создан', fs.existsSync(file), file);
 *   console.log(`\nИтог: ${pass} OK, ${fail} FAIL`);
 *   process.exit(fail ? 1 : 0);
 */

/** Сколько символов пояснения печатать при провале: длиннее — обрезается. */
const EXTRA_LIMIT = 2000;

export let pass = 0;
export let fail = 0;

export function check(name, cond, extra = '') {
  if (cond) {
    pass += 1;
    console.log(`  OK   ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${name} ${String(extra).slice(0, EXTRA_LIMIT)}`);
  }
}
