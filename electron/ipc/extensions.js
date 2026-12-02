/**
 * IPC: субагенты и AGENTS.md, хуки (CC3.3), навыки (CC10.5, E1.12), плагины (ADR 0030).
 * Перенесено из main.js без изменения поведения (ADR 0142).
 */
import fs from 'node:fs';
import path from 'node:path';
import { shell } from 'electron';
import { loadSettings, dataDir } from '../lib/config.js';
import { requireRole } from '../lib/auth.js';
import { listAgentDefs } from '../lib/agent-defs.js';
import { collectHooks, HOOK_EVENTS } from '../lib/hooks.js';
import { packageDirs, packageHooks } from '../lib/packages.js';
import { createSkill, deleteSkill, listSkills, readAgents, writeAgents, agentsFile, globalAgentsFile, uniqueSkills } from '../lib/skills.js';
import { listSessions, getSession } from '../lib/sessions.js';
import { pluginDirs } from '../lib/plugins.js';

// Каналы домена: объявляются при загрузке, регистрируются в register() через guardIpc.
const handlers = [];
const handle = (channel, fn) => handlers.push([channel, fn]);
// Контекст main-процесса (ADR 0142): задаётся в register() до регистрации каналов.
let isTrusted, packagesFor, managedHooks, loadPluginsFor;

/** Типы субагентов для `/agents` (CC8.2). */
handle('agents:defs', (_e, projectDir) => {
  const dir = projectDir || loadSettings().projectDir;
  return listAgentDefs(dir, dataDir(), { includeProject: isTrusted(dir), extraDirs: packageDirs(packagesFor(dir), 'agents') }).map(({ name, description, tools, source }) => ({ name, description, tools, source }));
});

/** Хуки для `/hooks`: события, matcher, команда, источник (CC3.3). */
handle('hooks:list', (_e, projectDir) => {
  const dir = projectDir || loadSettings().projectDir;
  const trusted = isTrusted(dir);
  const config = collectHooks({ settingsHooks: loadSettings().hooks, projectDir: dir, trusted, packageHooks: [...managedHooks(), ...packageHooks(packagesFor(dir))] });
  const rows = [];
  for (const event of HOOK_EVENTS) {
    for (const group of config[event] || []) {
      for (const hook of group.hooks) rows.push({ event, matcher: group.matcher || '*', command: hook.command, timeout: hook.timeout, source: hook.source });
    }
  }
  return { rows, trusted, projectFile: path.join(dir || '', '.mai-code', 'hooks.json') };
});

// ---------- AGENTS.md ----------

handle('agents:read', (_e, projectDir) => {
  const data = readAgents(projectDir);
  return { ...data, projectFile: agentsFile(projectDir), globalFile: globalAgentsFile() };
});

handle('agents:write', (_e, { file, content }) => {
  requireRole('lead');
  return writeAgents(file, content);
});

// ---------- навыки ----------

// Дубли (CC10.5): у второго и дальше с тем же именем — кто его перекрывает.
handle('skills:list', (_e, projectDir) => {
  const seen = new Map();
  return listSkills(projectDir).map(({ name, description, scope, file }) => {
    const key = String(name).toLowerCase();
    const overriddenBy = seen.get(key) || '';
    if (!overriddenBy) seen.set(key, scope);
    return { name, description, scope, file, ...(overriddenBy ? { overriddenBy } : {}) };
  });
});
handle('skills:create', (_e, { projectDir, ...data }) => {
  requireRole('lead');
  return createSkill(projectDir, data);
});
handle('skills:delete', (_e, file) => {
  requireRole('lead');
  return deleteSkill(file);
});
// Использование навыков (E1.12, ADR 0133): только чтение локальных сессий папки.
handle('skills:usage', async (_e, payload = {}) => {
  const dir = payload.projectDir || loadSettings().projectDir;
  if (!dir) return { ok: false, error: 'проект не выбран' };
  const { skillUsage } = await import('../lib/skill-usage.js');
  const days = Math.max(1, Math.min(365, Number(payload.days) || 30));
  const skills = listSkills(dir, { includeProject: isTrusted(dir), extraDirs: packageDirs(packagesFor(dir), 'skills') });
  const since = Date.now() - days * 86_400_000;
  // Последние 300 чатов папки за период: чтение сессий не должно подвешивать окно.
  const metas = listSessions({ projectDir: dir }).filter((m) => (Date.parse(m.updatedAt || '') || 0) >= since).slice(0, 300);
  const sessions = metas.map((m) => getSession(m.id)).filter(Boolean);
  return { ok: true, ...skillUsage({ sessions, skills: uniqueSkills(skills), days }) };
});

// ---------- плагины ----------

handle('plugins:list', async (_e, projectDir) => {
  const { loaded } = await loadPluginsFor(projectDir);
  return { plugins: loaded, dirs: pluginDirs(projectDir) };
});
handle('plugins:openFolder', async (_e, projectDir) => {
  const dir = pluginDirs(projectDir)[0];
  fs.mkdirSync(dir, { recursive: true });
  await shell.openPath(dir);
  return dir;
});
handle('plugins:createExample', async (_e, projectDir) => {
  const dir = pluginDirs(projectDir)[0];
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'example-plugin.js');
  if (!fs.existsSync(file)) {
    fs.writeFileSync(
      file,
      `// Пример плагина MAI Code. Файл лежит в <проект>/.mai-code/plugins/.
// Плагин может добавить инструмент агенту и/или переписать историю сообщений.
// Плагин исполняется в отдельном процессе (ADR 0030): без доступа к Electron,
// окнам и переменным окружения с ключами. Файлы проекта доступны.

export default {
  name: 'example-plugin',

  tools: [
    {
      // Класс действия (ADR 0027): read | write | exec | network | external.
      // Без поля инструмент считается внешним, и пользователя спросят.
      kind: 'read',
      schema: {
        type: 'function',
        function: {
          name: 'project_time',
          description: 'Показать текущие дату и время на машине пользователя',
          parameters: { type: 'object', properties: {} },
        },
      },
      async run() {
        return new Date().toLocaleString('ru-RU');
      },
    },
  ],

  // Необязательный хук: можно дописать контекст в историю перед запросом.
  // Хук может быть async и должен вернуть массив сообщений.
  // transformMessages(messages) { return messages; },
};
`,
      'utf8',
    );
  }
  await shell.openPath(dir);
  return file;
});

/** @param {import('electron').IpcMain} ipc @param {import('../app-context.js').AppContext} ctx */
export function register(ipc, ctx) {
  ({ isTrusted, packagesFor, managedHooks, loadPluginsFor } = ctx);
  for (const [channel, fn] of handlers) ipc.handle(channel, fn);
}
