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
 * @property {(projectDir: string) => Promise<void>} syncMcp — синхронизация MCP папки; сбой — в журнал ошибок, не исключение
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
 * @property {() => object} managed — управляемые настройки организации
 * @property {(projectDir: string) => object[]} mcpSources — источники MCP-серверов папки
 * @property {(projectDir: string) => void} needTrust — исключение, если папка не доверена
 * @property {(projectDir: string, file?: string) => object} projectMcpConfig — MCP проекта
 * @property {() => object} teamProfile — профиль команды (E2.2, ADR 0118)
 * @property {(projectDir?: string) => object} multicaTarget — workspace и проект Multica (E2.3)
 */

// Состав полей проверяет scripts/test-ipc-domains.mjs: всё, что домен берёт из ctx, передаётся сюда.

/** @returns {AppContext} */
export function createAppContext(parts) {
  for (const [key, value] of Object.entries(parts || {})) if (value === undefined) throw new Error(`app-context: нет значения ${key}`);
  return Object.freeze({ ...parts });
}
