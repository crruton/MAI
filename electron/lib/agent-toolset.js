/**
 * Инструменты агента на прогон и на шаг (R3.1). Встроенные и плагины собираются один раз за прогон;
 * на каждом шаге — MCP проекта, фильтры режима и субагента, отложенные схемы через tool_search
 * (CC1.12). Вынесено из runAgentInner (agent.js) без изменения поведения.
 */
import { fsTools } from './tools/fs.js';
import { notebookTools } from './tools/notebook.js';
import { diagnosticsTools } from './tools/diagnostics.js';
import { documentTools } from './tools/documents.js';
import { pdfTools } from './tools/pdf.js';
import { ocrTools } from './tools/ocr.js';
import { shellTools, backgroundTools } from './tools/shell.js';
import { webTools } from './tools/web.js';
import { browserTools } from './tools/browser.js';
import { skillTools } from './tools/skills.js';
import { memoryTools } from './tools/memory.js';
import { repowiseTools } from './tools/repowise.js';
import { interactiveTools } from './tools/interactive.js';
import { todoTools } from './tools/todo.js';
import { toolEntry } from './tool-runner.js';
import { NEVER_FOR_SUBAGENT } from './agent-defs.js';
import { connectorAllowed } from './projects.js';
import { splitTools, searchTools, TOOL_SEARCH_SCHEMA } from './tool-search.js';
import { CODE_ONLY_TOOLS } from './agent.js';

/**
 * @param {object} o
 * @param {object} o.settings
 * @param {object[]} o.pluginTools инструменты плагинов ({ schema, kind, run, precheck })
 * @param {object} o.mcp McpManager
 * @param {object|null} o.project проект Cowork: только его коннекторы
 * @param {object|null} o.subagent { def } — только инструменты своего типа
 * @param {'code'|'task'} o.kind
 * @param {Function|null} o.ask диалог с пользователем
 * @param {object|null} o.agentEntry инструмент agent
 * @param {object|null} o.agentResultEntry инструмент agent_result
 */
export function createToolset({ settings, pluginTools, mcp, project, subagent, kind, ask, agentEntry, agentResultEntry }) {
  const repoTools = settings.repowise?.enabled ? repowiseTools : [];
  const builtin = [...fsTools, ...notebookTools, ...diagnosticsTools, ...documentTools, ...pdfTools, ...ocrTools, ...shellTools, ...backgroundTools, ...(settings.webTools === false ? [] : webTools), ...(settings.browser ? browserTools : []), ...skillTools, ...memoryTools, ...repoTools, ...interactiveTools, ...todoTools].map((t) =>
    toolEntry(t.schema, { source: 'builtin', run: t.run, precheck: t.precheck, preview: t.preview, assess: t.assess }),
  );
  const builtinNames = new Set(builtin.map((t) => t.name));
  const fromPlugins = pluginTools
    // Плагин не может подменить встроенный инструмент: иначе он унаследует его класс.
    .filter((t) => !builtinNames.has(t.schema?.function?.name))
    .map((t) => toolEntry(t.schema, { source: 'plugin', kind: t.kind, run: t.run, precheck: t.precheck }));
  // Отложенные инструменты (CC1.12): какие схемы MCP/плагинов модель уже подгрузила.
  const loadedTools = new Set();

  // Субагент (CC8): только инструменты своего типа, без диалога и вложенных субагентов.
  const allowedForSub = (t) =>
    !NEVER_FOR_SUBAGENT.has(t.name) && (!subagent?.def?.tools || subagent.def.tools.includes(t.name) || (t.source === 'mcp' && subagent.def.tools.includes('mcp')));

  /** Всё, что можно выполнить в режиме mode. */
  const buildTools = (mode) => {
    // Проект (CW1.5): только его коннекторы.
    const fromMcp = mcp.toolSchemas().filter((schema) => connectorAllowed(project, schema.function.name)).map((schema) =>
      toolEntry(schema, {
        source: 'mcp',
        annotations: schema.annotations,
        run: (ctx, args) => mcp.call(schema.function.name, args, ctx?.signal),
      }),
    );
    const extra = !subagent && agentEntry ? [agentEntry, ...(agentResultEntry ? [agentResultEntry] : [])] : [];
    const all = [...builtin, ...fromPlugins, ...fromMcp, ...extra].filter((t) => {
      if (subagent && !allowedForSub(t)) return false;
      // «Задача» (CW1.1): инструменты про код и репозиторий не нужны.
      if (kind === 'task' && CODE_ONLY_TOOLS.has(t.name)) return false;
      // exit_plan нужен только в «Плане»; спросить пользователя в «Только разрешённое» некого.
      if (t.name === 'exit_plan') return mode === 'plan';
      if (t.name === 'ask_user') return mode !== 'dontAsk' && typeof ask === 'function';
      return true;
    });
    // В «Плане» модель видит только чтение: ей незачем пытаться писать.
    return mode === 'plan' ? all.filter((t) => t.cls === 'read') : all;
  };

  /**
   * Инструменты шага. tools — что видит модель; allTools — что можно выполнить (вызов
   * неподгруженного тоже сработает); deferred — схемы по запросу через tool_search.
   */
  const forStep = (mode) => {
    const allTools = buildTools(mode);
    // Много MCP и плагинов (CC1.12): их схемы — по запросу через tool_search.
    const { exposed, deferred } = splitTools(allTools, loadedTools, { over: settings.deferToolsOver ?? undefined });
    const searchEntry = deferred.length
      ? toolEntry(TOOL_SEARCH_SCHEMA, {
          source: 'builtin',
          run: (_ctx, a) => {
            const found = searchTools(deferred, a?.query);
            if (!found.length) return `Ничего не найдено по «${a?.query || ''}». Посмотри список «Инструменты по запросу» в системном промпте.`;
            for (const t of found) loadedTools.add(t.name);
            return `Загружено: ${found.map((t) => t.name).join(', ')}. Их можно вызывать со следующего шага.\n\n${found.map((t) => `${t.name}: ${t.schema.function.description || ''}\nПараметры: ${JSON.stringify(t.schema.function.parameters || {})}`).join('\n\n')}`;
          },
        })
      : null;
    const tools = searchEntry ? [...exposed, searchEntry] : exposed;
    return { allTools, tools, deferred };
  };

  return { forStep };
}
