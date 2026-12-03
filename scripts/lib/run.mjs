/**
 * Запуск внешней команды из скрипта (R1.5): вывод или понятная ошибка.
 *
 *   import { runChecked } from './lib/run.mjs';
 *   const out = runChecked('multica', ['skill', 'list'], { cwd, timeout: 60_000 });
 */
import { spawnSync } from 'node:child_process';

/**
 * Синхронно запустить команду и вернуть stdout. Ошибка запуска или ненулевой код — исключение
 * с stderr (или stdout) команды. `env` дополняет окружение процесса.
 */
export function runChecked(command, commandArgs, { cwd, timeout = 60_000, shell = false, env } = {}) {
  const result = spawnSync(command, commandArgs, { cwd, encoding: 'utf8', timeout, shell, windowsHide: true, env: env ? { ...process.env, ...env } : process.env });
  if (result.error) throw new Error(`${command}: ${result.error.message}`);
  if (result.status !== 0) throw new Error((result.stderr || result.stdout || '').trim() || `код ${result.status}`);
  return result.stdout || '';
}
