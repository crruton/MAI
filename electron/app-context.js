/**
 * Общий контекст main-процесса для обработчиков IPC по доменам (ADR 0142).
 *
 * main.js создаёт контекст один раз и передаёт его в `register(ipc, ctx)` каждого домена из
 * electron/ipc/. Здесь — только то, что делят несколько доменов; помощники одного домена живут
 * в его модуле. Поля добавляются по мере переноса доменов из main.js.
 *
 * @typedef {object} AppContext
 * @property {(record: object) => void} audit — запись в журнал аудита (ADR 0027)
 */

/** @returns {AppContext} */
export function createAppContext({ audit }) {
  if (typeof audit !== 'function') throw new Error('app-context: нужен audit');
  return { audit };
}
