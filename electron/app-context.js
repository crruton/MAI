/**
 * Общий контекст main-процесса для обработчиков IPC по доменам (ADR 0142).
 *
 * main.js создаёт контекст один раз и передаёт его в `register(ipc, ctx)` каждого домена из
 * electron/ipc/. Здесь — только то, что делят несколько доменов; помощники одного домена живут
 * в его модуле. Поля добавляются по мере переноса доменов из main.js.
 *
 * @typedef {object} AppContext
 * @property {(record: object) => void} audit — запись в журнал аудита (ADR 0027)
 * @property {(projectDir: string) => boolean} isTrusted — доверена ли папка проекта (ADR 0028)
 * @property {(projectDir: string) => object[]} packagesFor — включённые пакеты для папки
 * @property {object} mcp — менеджер MCP-серверов (McpManager)
 * @property {(projectDir: string) => object} mcpConfigs — конфигурации MCP для папки
 * @property {() => object[]} marketplaces — каталоги пакетов с учётом профиля команды (ADR 0118)
 * @property {() => object[]} managedHooks — хуки организации из managed-settings
 * @property {(projectDir: string) => Promise<object>} loadPluginsFor — плагины папки (ADR 0030)
 * @property {(projectDir: string) => object} projectTrust — состояние доверия папки (ADR 0028)
 * @property {() => object} projectStore — хранилище проектов (CW1.5, ADR 0065)
 * @property {() => object} scheduleStore — хранилище плановых задач (CW5.1, ADR 0050)
 * @property {Set<string>} scheduledRunning — id плановых задач, которые идут сейчас
 * @property {(task: object, opts?: object) => Promise<object>} runScheduled — запуск плановой задачи
 * @property {(kind: string, msg: object) => Promise<void>} notify — уведомления (CW5.4, ADR 0081)
 * @property {(payload: object) => string} projectOf — папка проекта из запроса окна
 */

const REQUIRED = ['audit', 'isTrusted', 'packagesFor', 'mcp', 'mcpConfigs', 'marketplaces', 'managedHooks', 'loadPluginsFor', 'projectTrust', 'projectStore', 'scheduleStore', 'scheduledRunning', 'runScheduled', 'notify', 'projectOf'];

/** @returns {AppContext} */
export function createAppContext(parts) {
  for (const key of REQUIRED) if (!parts?.[key]) throw new Error(`app-context: нужен ${key}`);
  return Object.freeze({ ...parts });
}
