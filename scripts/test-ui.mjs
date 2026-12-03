/**
 * UI-тест: загружает настоящий renderer/index.html в окно Electron и проверяет,
 * что селектор режимов отрисован и заполнен.
 *
 * IPC-каналы подменены заглушками: тест проверяет фронтенд, а не бэкенд.
 * Запуск: npx electron scripts/test-ui.mjs
 */
import { watchWindow, finishCoverage } from './lib/electron-test-coverage.mjs';
import { app, BrowserWindow, ipcMain, nativeTheme } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { titleBarOptions } from '../electron/lib/window.js';
import { loadBoards } from '../electron/lib/boards.js';
import { BUILTIN_COMMANDS } from '../electron/lib/commands.js';
import { run as suite1 } from './ui/suite-1.mjs';
import { run as suite2 } from './ui/suite-2.mjs';
import { run as suite3 } from './ui/suite-3.mjs';
import { run as suite4 } from './ui/suite-4.mjs';
import { run as suite5 } from './ui/suite-5.mjs';
import { run as suite6 } from './ui/suite-6.mjs';
import { captureScreens } from './ui/screenshots.mjs';

const GROUP_OF = Object.fromEntries(BUILTIN_COMMANDS.map((c) => [c.name, c.group]));

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0;
let fail = 0;
function check(name, cond, extra = '') {
  if (cond) {
    pass += 1;
    console.log(`  OK   ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${name} ${extra}`);
  }
}

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'mai-ui-'));
app.setPath('userData', sandbox);
app.disableHardwareAcceleration();

// Заглушки: фронтенд не должен падать из-за отсутствия бэкенда.
const MODES = [
  { id: 'manual', label: 'Вручную', description: 'Спрашивать всегда' },
  { id: 'acceptEdits', label: 'Принимать правки', description: 'Правки без вопросов' },
  { id: 'plan', label: 'План', description: 'Только чтение и план' },
  { id: 'dontAsk', label: 'Только разрешённое', description: 'Только по правилам' },
  { id: 'bypass', label: 'Без вопросов', description: 'Всё без подтверждения', warning: true, adminOnly: true, disabled: true },
];
// Доверие к папке (раздел [15]): выбранная папка не доверена, в ней плагин и MCP.
const trustCalls = [];
let trustStateValue = 'trusted';
const PICKED = path.join(os.tmpdir(), 'mai-ui-untrusted');
ipcMain.handle('trust:get', (_e, dir) => ({
  projectDir: dir,
  state: dir === PICKED ? trustStateValue : 'trusted',
  folder: dir,
  inherited: false,
  found: { plugins: 1, mcpServers: ['fs'], agents: true, memory: false, skills: 0, executable: true },
}));
ipcMain.handle('trust:set', (_e, payload) => {
  trustCalls.push(payload);
  trustStateValue = payload.state;
  return { ok: true, projectDir: payload.projectDir, state: payload.state };
});
ipcMain.handle('trust:list', () => []);
ipcMain.handle('project:pick', () => {
  trustStateValue = 'unknown';
  return PICKED;
});
// Ответы на запросы разрешения из окна (раздел [14]).
const approvals = [];
// Слэш-команды и @файл (раздел [19]).
const expandCalls = [];
ipcMain.handle('commands:list', () => [
  { name: 'help', description: 'Список команд', source: 'builtin', group: GROUP_OF.help },
  { name: 'clear', description: 'Новый чат', source: 'builtin', group: GROUP_OF.clear },
  { name: 'mode', description: 'Режим', argumentHint: '<режим>', source: 'builtin', group: GROUP_OF.mode },
  { name: 'init', description: 'AGENTS.md', source: 'builtin', group: GROUP_OF.init },
  { name: 'review', description: 'Ревью изменений', argumentHint: '<путь>', source: 'project' },
  { name: 'handoff', description: 'навык передачи', argumentHint: '<задача>', source: 'skill' },
  { name: 'mcp__db__review', description: 'Ревью кода', argumentHint: '<file> [focus]', source: 'mcp' },
]);
// Ресурсы MCP (раздел [42]).
ipcMain.handle('mcp:resources', () => [{ server: 'db', uri: 'db://schema', name: 'Схема', description: '', mimeType: 'text/plain' }]);
ipcMain.handle('commands:expand', (_e, payload) => {
  expandCalls.push(payload);
  return { ok: true, prompt: `Ревью ${payload.args}` };
});
ipcMain.handle('files:search', (_e, payload) => (String(payload.query).startsWith('sr') ? ['src/', 'src/app.js', 'scripts/sr.mjs'] : []));
// Контекст и компакция (раздел [20]).
const compactCalls = [];
ipcMain.handle('context:stats', () => ({
  window: 128000,
  used: 96000,
  exact: true,
  parts: [
    { key: 'system', label: 'Системный промпт, AGENTS.md, память', tokens: 8000 },
    { key: 'tool', label: 'Результаты инструментов', tokens: 70000 },
  ],
}));
ipcMain.handle('chat:compact', (_e, payload) => {
  compactCalls.push(payload);
  return { ok: true, marker: { role: 'compaction', content: 'сводка', messages: 12 }, messages: [{ role: 'compaction', content: '**сводка** работы', messages: 12 }] };
});
// Чекпоинты и откат (раздел [21]).
const rewindCalls = [];
ipcMain.handle('checkpoints:turns', () => [{ turn: 0, files: 2 }]);
ipcMain.handle('checkpoints:plan', () => ({
  ok: true,
  text: 'Покажи отчёт',
  later: 2,
  files: [
    { file: 'src/a.js', action: 'restore', changed: true },
    { file: 'src/new.js', action: 'delete', changed: true },
  ],
}));
ipcMain.handle('checkpoints:rewind', (_e, payload) => {
  rewindCalls.push(payload);
  return { ok: true, mode: payload.mode, text: 'Покажи отчёт', messages: [], restored: ['a', 'b'], failed: [] };
});
const memoryAppends = [];
ipcMain.handle('memory:append', (_e, payload) => {
  memoryAppends.push(payload);
  return { ok: true, changed: true, scope: payload.scope };
});
ipcMain.handle('hooks:list', () => ({
  rows: [{ event: 'PreToolUse', matcher: 'write_file', command: 'node check.js', timeout: 30, source: 'project' }],
  trusted: true,
  projectFile: '/p/.mai-code/hooks.json',
}));
ipcMain.handle('agents:defs', () => [
  { name: 'explore', description: 'Исследователь', tools: ['read_file'], source: 'builtin' },
  { name: 'reviewer', description: 'Ревьюер', tools: null, source: 'project' },
]);
// Пакеты (раздел [25]).
const packageCalls = [];
ipcMain.handle('packages:list', () => ({
  packages: [{ name: 'review-kit', version: '1.2.0', description: 'Ревью кода', source: 'global', enabled: true, executable: true, parts: { commands: 2, agents: 1, skills: 0, plugins: 1, hooks: true, mcp: 0 } }],
  trusted: true,
  globalDir: '/data/packages',
}));
ipcMain.handle('packages:install', (_e, payload) => {
  packageCalls.push({ type: 'install', ...payload });
  return { ok: true, package: { name: 'git-kit', parts: { commands: 1 } } };
});
ipcMain.handle('packages:toggle', (_e, payload) => {
  packageCalls.push({ type: 'toggle', ...payload });
  return { ok: true };
});
const answers = [];
ipcMain.handle('chat:answer', (_e, payload) => {
  answers.push(payload);
  return true;
});
ipcMain.handle('chat:approval', (_e, payload) => {
  approvals.push(payload);
  return true;
});

ipcMain.handle('settings:get', () => ({
  projectDir: root,
  activeModel: 'test-model',
  permissionMode: 'manual',
  // Провайдер «с ключом»: send() доходит до chat:start (мок ниже отвечает отказом).
  providers: { 'test-model': { name: 'Test', apiKeySet: true, models: [] } },
  models: [],
}));
ipcMain.handle('runtimes:list', () => ({}));
// MCP с OAuth (раздел [28]).
const mcpCalls = [];
let mcpLogged = false;
ipcMain.handle('mcp:status', () => [
  { name: 'remote', status: mcpLogged ? 'ready' : 'needs_auth', error: '', tools: mcpLogged ? ['whoami'] : [], loggedIn: mcpLogged },
  { name: 'local', status: 'ready', error: '', tools: ['ls'], loggedIn: false },
]);
ipcMain.handle('mcp:configs', () => ({ remote: { url: 'https://mcp.example.com/mcp' }, local: { command: 'node' } }));
ipcMain.handle('mcp:scopes', () => ({ remote: 'global', local: 'local' }));
ipcMain.handle('mcp:saveLocal', (_e, payload) => {
  mcpCalls.push({ type: 'saveLocal', ...payload });
  return { ok: true };
});
ipcMain.handle('mcp:login', (_e, name) => {
  mcpCalls.push({ type: 'login', name });
  mcpLogged = true;
  return { ok: true, tools: ['whoami'] };
});
ipcMain.handle('mcp:logout', (_e, name) => {
  mcpCalls.push({ type: 'logout', name });
  mcpLogged = false;
  return { ok: true };
});
// Каталоги пакетов (раздел [29]).
const marketCalls = [];
let marketState = [
  {
    name: 'team',
    url: 'https://git.example.com/catalog.git',
    description: 'Пакеты команды',
    error: '',
    packages: [
      { name: 'review-kit', version: '1.3.0', description: 'Ревью', installedVersion: '1.2.0', updateAvailable: true },
      { name: 'docs-kit', version: '0.1.0', description: 'Документация', installedVersion: null, updateAvailable: false },
      { name: 'git-kit', version: '0.4.0', description: '', installedVersion: '0.4.0', updateAvailable: false },
    ],
  },
];
ipcMain.handle('marketplace:list', () => ({ marketplaces: marketState }));
ipcMain.handle('marketplace:install', (_e, payload) => {
  marketCalls.push({ type: 'install', ...payload });
  const entry = marketState[0].packages.find((p) => p.name === payload.name);
  entry.installedVersion = entry.version;
  entry.updateAvailable = false;
  return { ok: true, package: { name: entry.name, version: entry.version, parts: { commands: 1 } }, marketplaces: marketState };
});
ipcMain.handle('marketplace:add', (_e, payload) => {
  marketCalls.push({ type: 'add', ...payload });
  return { ok: true, marketplaces: marketState };
});
// Корзина (раздел [30]).
const trashCalls = [];
let trashItems = [
  { id: '1700000000000-aaaaaaaa', name: 'old.js', original: '/p/src/old.js', deletedAt: '2026-11-21T10:00:00.000Z', bytes: 2048, files: 1, dir: false },
  { id: '1700000000001-bbbbbbbb', name: 'build', original: '/p/build', deletedAt: '2026-11-21T11:00:00.000Z', bytes: 9000, files: 12, dir: true },
];
ipcMain.handle('trash:list', () => ({ items: trashItems, dir: '/data/trash' }));
ipcMain.handle('trash:restore', (_e, payload) => {
  trashCalls.push({ type: 'restore', ...payload });
  trashItems = trashItems.filter((i) => i.id !== payload.id);
  return { ok: true };
});
// Рабочие папки чата (раздел [31]).
const dirCalls = [];
let extraDirs = [{ name: 'Документы', dir: '/home/u/Документы', primary: false }];
ipcMain.handle('session:dirs', (_e, sessionId) => {
  dirCalls.push({ type: 'dirs', sessionId });
  return { ok: true, roots: [{ name: 'proj', dir: '/p/proj', primary: true }, ...extraDirs], missing: ['/gone/old'] };
});
ipcMain.handle('session:addDir', (_e, sessionId) => {
  dirCalls.push({ type: 'add', sessionId });
  extraDirs = [...extraDirs, { name: 'Финансы', dir: '/home/u/Финансы', primary: false }];
  return { ok: true };
});
ipcMain.handle('session:removeDir', (_e, payload) => {
  dirCalls.push({ type: 'remove', ...payload });
  extraDirs = extraDirs.filter((d) => d.dir !== payload.dir);
  return { ok: true };
});
// «Код / Задача» (раздел [32]).
const kindCalls = [];
let kindNow = 'code';
ipcMain.handle('session:kind', (_e, sessionId) => ({ kind: kindNow, sessionId }));
ipcMain.handle('session:setKind', (_e, payload) => {
  kindCalls.push(payload);
  kindNow = payload.kind;
  return { ok: true, kind: payload.kind, scope: payload.sessionId ? 'session' : 'default' };
});
// Результаты задачи (раздел [33]).
const resultCalls = [];
ipcMain.handle('results:list', (_e, sessionId) =>
  sessionId === 's-dirs'
    ? [
        { file: '/p/отчёт.md', name: 'отчёт.md', status: 'created', size: 2048, turn: 2, openable: true, text: true },
        { file: '/p/run.bat', name: 'run.bat', status: 'created', size: 10, turn: 2, openable: false, text: false },
        { file: '/p/old.txt', name: 'old.txt', status: 'deleted', size: 0, turn: 1, openable: false, text: true },
      ]
    : [],
);
ipcMain.handle('results:preview', (_e, payload) => {
  resultCalls.push({ type: 'preview', ...payload });
  return { ok: true, preview: '# Отчёт за квартал' };
});
ipcMain.handle('results:open', (_e, payload) => {
  resultCalls.push({ type: 'open', ...payload });
  return { ok: true };
});
ipcMain.handle('results:show', (_e, payload) => {
  resultCalls.push({ type: 'show', ...payload });
  return { ok: true };
});
// Плановые задачи (раздел [35]).
const schedCalls = [];
let schedTasks = [{ id: 't1', title: 'Сводка', prompt: 'Собери сводку', projectDir: '/p', kind: 'task', enabled: true, description: 'по будням в 09:00', nextRun: '2026-11-23T06:00:00.000Z', lastRun: '2026-11-21T06:00:00.000Z', lastStatus: 'ok' }];
ipcMain.handle('schedule:list', () => ({ tasks: schedTasks }));
ipcMain.handle('schedule:save', (_e, payload) => {
  schedCalls.push({ type: 'save', ...payload });
  if (payload.id) schedTasks = schedTasks.map((t) => (t.id === payload.id ? { ...t, ...payload } : t));
  else schedTasks = [...schedTasks, { ...payload, id: 't2', enabled: true, description: 'каждый день в 07:30' }];
  return { ok: true, tasks: schedTasks };
});
ipcMain.handle('schedule:runNow', (_e, id) => {
  schedCalls.push({ type: 'run', id });
  return { ok: true, status: 'ok', sessionId: 's-sched' };
});
ipcMain.handle('schedule:runs', (_e, id) => [{ at: '2026-11-21T06:00:00.000Z', taskId: id, status: 'ok', reason: 'schedule', summary: 'Сводка готова', sessionId: 's-sched' }]);
// Каталог коннекторов (раздел [37]).
const connCalls = [];
let connInstalled = new Set(['notion']);
ipcMain.handle('connectors:list', () => [
  { id: 'linear', name: 'Linear', category: 'Задачи', description: 'Задачи', url: 'https://mcp.linear.app/mcp', auth: 'oauth', docs: 'https://linear.app/docs/mcp', source: 'builtin', installed: connInstalled.has('linear'), status: connInstalled.has('linear') ? 'ready' : '' },
  { id: 'github', name: 'GitHub', category: 'Код', description: 'Репозитории', url: 'https://api.githubcopilot.com/mcp/', auth: 'token', tokenHint: 'github_pat_…', tokenUrl: 'https://github.com/settings/tokens', source: 'builtin', installed: connInstalled.has('github'), status: '' },
  { id: 'notion', name: 'Notion', category: 'Вики', description: 'Страницы', url: 'https://mcp.notion.com/mcp', auth: 'oauth', source: 'builtin', installed: connInstalled.has('notion'), status: 'needs_auth' },
  { id: '1c', name: '1С', category: 'Учёт', description: 'Наш 1С', url: 'https://1c.corp/mcp', auth: 'token', source: 'managed', installed: false, status: '' },
]);
// Онбординг и наборы ролей (раздел [41]).
const roleCalls = [];
ipcMain.handle('roles:list', () => ({
  roles: [
    { id: 'developer', title: 'Разработчик', icon: '💻', summary: 'Код и тесты', connectors: ['github', 'linear'], examples: ['Напиши тесты'], package: 'role-developer', installed: false },
    { id: 'finance', title: 'Финансы', icon: '💰', summary: 'Бюджеты', connectors: [], examples: ['Сверь выписку банка с реестром', 'Построй бюджет'], package: 'role-finance', installed: true },
  ],
  onboarding: null,
}));
ipcMain.handle('roles:install', (_e, id) => {
  roleCalls.push(id);
  return { ok: true, role: { id }, package: { name: `role-${id}`, parts: { skills: 1, commands: 1 } }, catalogSkills: { installed: ['code-review', 'tdd'], updated: [], skipped: [], errors: [] } };
});
const localCalls = [];
const boardOpens = [];
ipcMain.handle('boards:open', (_e, payload) => {
  boardOpens.push(payload);
  return 1;
});
let rwOn = false;
ipcMain.handle('connectors:local', () => [
  { id: 'repowise', name: 'Repowise', description: 'Индекс кода', status: rwOn ? 'ready' : 'off', detail: '', action: { kind: 'toggle', enabled: rwOn, label: rwOn ? 'Выключить' : 'Включить' }, category: 'Локальные', local: true },
  { id: 'multica', name: 'Multica', description: 'Задачи', status: 'missing', detail: 'CLI не найден', action: { kind: 'open', target: 'panel:multica', label: 'Установить' }, category: 'Локальные', local: true },
  { id: 'postgres', name: 'Postgres', description: 'Артефакты', status: 'ready', detail: 'PostgreSQL 16', action: { kind: 'open', target: 'storage:infra', label: 'Настроить' }, category: 'Локальные', local: true },
]);
ipcMain.handle('connectors:localToggle', (_e, payload) => {
  localCalls.push(`${payload.id}:${payload.enabled}`);
  rwOn = payload.enabled;
  return { ok: true };
});
ipcMain.handle('connectors:add', (_e, payload) => {
  connCalls.push({ type: 'add', ...payload });
  connInstalled.add(payload.id);
  return { ok: true, tools: ['a', 'b'] };
});
ipcMain.handle('connectors:remove', (_e, id) => {
  connCalls.push({ type: 'remove', id });
  connInstalled.delete(id);
  return { ok: true };
});
// Глубина рассуждений (раздел [38]).
ipcMain.handle('models:caps', (_e, key) => ({ id: key, tools: true, vision: false, reasoning: true, effort: ['low', 'medium', 'high'], temperature: false, transport: 'auto', context: null }));
// Проекты (раздел [40]).
const projCalls = [];
let projects = [{ id: 'pr1', name: 'Отчётность', primaryDir: '/p/reports', extraDirs: ['/p/exports'], instructions: 'для финдиректора', connectors: ['gmail'], kind: 'task' }];
let activeProject = null;
let picks = ['/p/new-main', '/p/new-extra'];
ipcMain.handle('projects:list', () => ({ projects, active: activeProject }));
ipcMain.handle('projects:pickDir', () => picks.shift() || null);
ipcMain.handle('projects:save', (_e, payload) => {
  projCalls.push({ type: 'save', ...payload });
  const project = { ...payload, id: payload.id || 'pr2', extraDirs: payload.extraDirs || [], connectors: payload.connectors || [] };
  projects = [...projects.filter((p) => p.id !== project.id), project];
  return { ok: true, project };
});
ipcMain.handle('projects:activate', (_e, id) => {
  projCalls.push({ type: 'activate', id });
  activeProject = id;
  return { ok: true, project: projects.find((p) => p.id === id) || null };
});
const savedSettings = [];
ipcMain.handle('settings:save', (_e, patch) => {
  savedSettings.push(patch);
  return { projectDir: root, activeModel: 'test-model', permissionMode: 'manual', providers: { 'test-model': { name: 'Test', apiKeySet: true, models: [] } }, models: [], ...patch };
});
// Корпоративный режим (раздел [55], F21): флаг включает «только вход».
let corporate = false;
let corporateLoggedIn = false;
const loginCalls = [];
ipcMain.handle('auth:status', () => (corporate ? { required: true, loggedIn: corporateLoggedIn, role: corporateLoggedIn ? 'admin' : 'none', mode: 'keycloak', issuer: 'https://sso.example/realms/mai' } : { authenticated: false, role: 'admin', mode: 'local' }));
ipcMain.handle('auth:login', () => {
  loginCalls.push(Date.now());
  if (loginCalls.length === 1) return { ok: false, error: 'Keycloak не подтвердил вход за отведённое время' };
  corporateLoggedIn = true;
  return { ok: true, loggedIn: true, role: 'admin', user: { name: 'Иван' } };
});
ipcMain.handle('models:list', () => []);
// Сессия с ответом агента: нужна для проверки меню «Скачать» у сообщения.
const TEST_SESSION = {
  id: 'test-session',
  title: 'Тестовый диалог',
  model: 'test-model',
  messages: [
    { role: 'user', content: 'Покажи отчёт', display: 'Покажи отчёт' },
    { role: 'assistant', content: '# Отчёт\n\nТекст ответа с **разметкой**.' },
  ],
};
const sessionListCalls = [];
ipcMain.handle('sessions:list', (_e, options) => {
  sessionListCalls.push(options || {});
  return [{ ...TEST_SESSION, projectDir: root, updatedAt: '2026-11-20T10:00:00Z', count: 1, ...(options?.query ? { match: 'фрагмент с отчётом' } : {}) }];
});
// chat:start записывает запрос и отвечает отказом: прогон не начинается.
const chatStarts = [];
ipcMain.handle('chat:start', (_e, payload) => {
  chatStarts.push(payload);
  return { ok: false, error: 'тест: без прогона' };
});
// Прерванная работа (раздел [36]).
const INTERRUPTED = {
  id: 's-int',
  title: 'Сводка за неделю',
  model: 'test-model',
  run: { status: 'interrupted', startedAt: '2026-11-21T08:00:00.000Z', endedAt: '2026-11-21T08:05:00.000Z' },
  messages: [
    { role: 'user', content: 'Сделай сводку', display: 'Сделай сводку' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'td1', type: 'function', function: { name: 'todo_write', arguments: JSON.stringify({ todos: [{ content: 'Прочитать', status: 'completed' }, { content: 'Свести', status: 'in_progress' }, { content: 'Сохранить', status: 'pending' }] }) } }] },
    { role: 'tool', tool_call_id: 'td1', content: 'ok' },
  ],
};
ipcMain.handle('sessions:get', (_e, id) => (id === TEST_SESSION.id ? TEST_SESSION : id === INTERRUPTED.id ? INTERRUPTED : null));

// Git: /pr, /security-review, /worktree (раздел [46]).
const wtCalls = [];
ipcMain.handle('worktree:list', () => ({ ok: true, repo: '/repo', items: [{ dir: '/repo', branch: 'main', main: true }, { dir: '/data/wt/fix', branch: 'mai/wt-fix', main: false }] }));
ipcMain.handle('worktree:create', (_e, payload) => {
  wtCalls.push({ type: 'create', ...payload });
  return { ok: true, dir: '/data/wt/new-task', branch: 'mai/wt-new-task', repo: '/repo' };
});
ipcMain.handle('worktree:open', (_e, dir) => {
  wtCalls.push({ type: 'open', dir });
  return { ok: true, dir };
});
ipcMain.handle('worktree:remove', (_e, payload) => {
  wtCalls.push({ type: 'remove', ...payload });
  return { ok: true, branch: 'mai/wt-fix' };
});
// Статусная строка и `!команда` (раздел [45]).
ipcMain.handle('git:branch', () => 'dev');
const directCalls = [];
ipcMain.handle('shell:direct', (_e, payload) => {
  directCalls.push(payload);
  return { ok: true, output: '$ npm test\n\nok\n\n[код 0, 5 мс]' };
});
// Чаты: имя, копия, файл (раздел [43]).
const sessCalls = [];
ipcMain.handle('sessions:rename', (_e, payload) => {
  sessCalls.push({ type: 'rename', ...payload });
  return { ok: true, title: payload.title };
});
ipcMain.handle('sessions:fork', (_e, payload) => {
  sessCalls.push({ type: 'fork', ...payload });
  return { ok: true, id: TEST_SESSION.id, title: `${TEST_SESSION.title} (копия)` };
});
ipcMain.handle('sessions:exportFile', (_e, id) => {
  sessCalls.push({ type: 'export', id });
  return { ok: true, path: '/tmp/x.mai-chat.json' };
});
ipcMain.handle('sessions:importFile', () => {
  sessCalls.push({ type: 'import' });
  return { ok: false, canceled: true };
});
// Экспорт: записываем вызовы, файл не пишем.
const exportCalls = [];
ipcMain.handle('export:message', (_e, payload) => {
  exportCalls.push({ channel: 'message', format: payload?.format, markdown: payload?.markdown });
  return { ok: true, file: 'C:/tmp/test.' + (payload?.format || 'md'), format: payload?.format };
});
ipcMain.handle('export:chat', (_e, payload) => {
  exportCalls.push({ channel: 'chat', format: payload?.format, messages: payload?.messages });
  return { ok: true, file: 'C:/tmp/chat.' + (payload?.format || 'md'), format: payload?.format };
});
// Уровни правил (раздел [26]).
const permCalls = [];
const permRules = {
  managed: { allow: [], ask: [], deny: ['run_shell(curl *)'] },
  global: { allow: ['run_shell(npm test)'], ask: [], deny: [] },
  project: { allow: ['run_shell(npm run lint)'], ask: [], deny: [] },
  local: { allow: ['run_shell(make)'], ask: [], deny: [] },
  session: { allow: [], ask: [], deny: [] },
};
ipcMain.handle('permissions:modes', () => ({
  current: 'manual',
  fallback: 'manual',
  sessionId: null,
  role: 'admin',
  trusted: true,
  modes: MODES,
  rules: permRules,
  managed: { present: true, file: '/etc/mai-code/managed-settings.json', disableBypassMode: true },
  files: { project: '/p/.mai-code/settings.json', local: '/p/.mai-code/settings.local.json' },
}));
ipcMain.handle('permissions:rules', (_e, payload) => {
  permCalls.push({ type: 'rules', ...payload });
  if (payload?.scope === 'local') permRules.local.allow = permRules.local.allow.filter((r) => !(payload.remove || []).includes(r));
  return { ok: true };
});
ipcMain.handle('permissions:explain', (_e, payload) => {
  permCalls.push({ type: 'explain', ...payload });
  return { action: 'deny', rule: 'run_shell(curl *)', levels: ['managed'], reason: 'Запрещено правилом run_shell(curl *)' };
});
ipcMain.handle('permissions:set', (_e, payload) => ({ ok: true, mode: payload?.mode, scope: 'default' }));
ipcMain.handle('attachments:list', () => []);
ipcMain.handle('chat:onEvent', () => {});

// Память: заглушка с историей версий. Вызовы пишем, чтобы проверить действия панели.
const memoryCalls = [];
const memoryVersions = {
  project: [
    { version: 1, at: '2026-11-14T10:00:00.000Z', size: 12, note: 'первая запись', current: false },
    { version: 2, at: '2026-11-15T10:00:00.000Z', size: 20, note: 'сохранение из панели', current: true },
  ],
  global: [],
};
ipcMain.handle('memory:read', () => ({
  project: 'память проекта',
  global: 'глобальная память',
  projectFile: path.join(root, '.mai-code', 'memory.md'),
  globalFile: path.join(sandbox, 'memory.md'),
  versions: memoryVersions,
}));
ipcMain.handle('memory:save', (_e, payload) => {
  memoryCalls.push({ channel: 'save', ...payload });
  return { scope: payload.scope, changed: true, version: 3, versions: memoryVersions[payload.scope] || [] };
});
ipcMain.handle('memory:version', (_e, payload) => {
  memoryCalls.push({ channel: 'version', ...payload });
  return `текст версии ${payload.version}`;
});
ipcMain.handle('memory:restore', (_e, payload) => {
  memoryCalls.push({ channel: 'restore', ...payload });
  return { scope: payload.scope, changed: true, version: 3, versions: [] };
});
// Окно досок грузится в разделе [9]: без заглушки Electron пишет в лог
// «No handler registered for 'boards:load'», и это выглядит как дефект.
// Раздел [16]: доска с задачей из «чужого» boards.json — приоритет с разметкой.
let craftedBoards = null;
const clipboardCalls = [];
ipcMain.handle('app:clipboard', (_e, text) => {
  clipboardCalls.push(text);
  return true;
});
// Агент схем: предложение и «Применить» (раздел [48], F10).
const diagramApplies = [];
// Раздел [48]: схема PlantUML рисуется в main (ADR 0127) — заглушка отдаёт SVG со скриптом, окно его не исполняет.
const renderCalls = [];
ipcMain.handle('boards:renderDiagram', (_e, payload) => {
  renderCalls.push(payload);
  return { ok: true, svg: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40"><text x="4" y="20">PUML-OK</text></svg>', engine: 'local' };
});
ipcMain.handle('boards:views', () => ({ views: Object.fromEntries(['c1', 'c2', 'c3', 'c4', 'sequence', 'er', 'deployment', 'openapi'].map((k) => [k, { title: k.toUpperCase(), puml: '@startuml\nA -> B\n@enduml' }])), drift: {} }));
ipcMain.handle('boards:diagramChat', () => ({ ok: true, reply: 'Добавил Redis между API и Postgres', changed: true, proposal: { containers: [{ id: 'redis' }] }, baseHash: 'h1', diff: { added: 1, removed: 0, truncated: false, lines: [{ type: '@', text: '@@ строка 3 @@' }, { type: '+', text: '  { "id": "redis" }' }] } }));
ipcMain.handle('boards:diagramApply', (_e, payload) => {
  diagramApplies.push(payload);
  return { ok: true, views: { views: {}, drift: {} } };
});
// Автосинхронизация хранилища (раздел [49], F12).
const syncNowCalls = [];
ipcMain.handle('artifacts:list', () => []);
ipcMain.handle('artifacts:stats', () => ({ total: 0, byKind: {} }));
ipcMain.handle('infra:status', () => ({ postgres: { ok: true, version: 'PostgreSQL 16' }, vault: { ok: false, error: 'Адрес не задан' }, seaweed: { ok: false, error: 'Адрес не задан' }, config: {} }));
ipcMain.handle('infra:syncStatus', () => ({ enabled: true, state: 'retry', changes: 2, attempts: 1, nextAt: new Date(Date.now() + 30000).toISOString(), lastOkAt: '', lastError: 'Postgres: connection refused', lastReport: null }));
ipcMain.handle('infra:syncNow', (_e, payload) => {
  syncNowCalls.push(payload);
  return { enabled: true, state: 'ok', changes: 0, attempts: 0, nextAt: '', lastOkAt: new Date().toISOString(), lastError: '', lastReport: {} };
});
// Repowise: состояние MCP и перезапуск (раздел [50], F13).
let rwRestarts = 1;
ipcMain.handle('repowise:status', () => ({ installed: true, version: 'repowise 1.2', indexed: true, indexPath: '/p/.repowise', mcp: { name: 'repowise', status: 'ready', restarts: rwRestarts, lastRestartAt: '2026-11-23T10:00:00.000Z', lastTimeout: '2026-11-23T10:00:00.000Z · таймаут ask', error: '' } }));
ipcMain.handle('repowise:restartMcp', () => {
  rwRestarts += 1;
  return { ok: true };
});
// Multica → tasks.md (раздел [51], F14).
const multicaPulls = [];
ipcMain.handle('multica:status', () => ({ available: true, version: 'multica 0.4', config: {} }));
ipcMain.handle('multica:issues', () => ({ ok: true, issues: [] }));
// Профиль команды (E2.2, ADR 0118).
ipcMain.handle('team:status', () => ({ configured: true, from: 'managed', url: 'https://git.example/profile.git', name: 'acme-team', ok: true, error: '', marketplaces: ['mai-team'], mcpServers: ['docs'], agents: true, workspaceId: 'ws-team' }));
// Workspace и проект Multica для папки (E2.3, ADR 0112).
const multicaTargets = [];
const multicaProjectCalls = [];
ipcMain.handle('multica:target', () => ({ workspaceId: 'ws-team', projectId: '', source: { workspaceId: 'project', projectId: '' } }));
// Ссылка на проект в Web UI (ADR 0143): первый вызов — успех, второй — ошибка без slug.
const multicaLinks = [];
const externalOpens = [];
ipcMain.handle('multica:projectLink', (_e, projectDir) => {
  multicaLinks.push(projectDir);
  if (multicaLinks.length > 1) return { ok: false, error: 'не задан slug workspace: укажите его в настройках Multica (поле «Slug workspace»)' };
  return { ok: true, url: 'http://127.0.0.1:13000/mai-code/projects/pr-mai' };
});
ipcMain.handle('app:openExternal', (_e, url) => {
  externalOpens.push(url);
  return true;
});
ipcMain.handle('multica:workspaces', () => ({ ok: true, workspaces: [{ id: 'ws-team', name: 'Команда', slug: 'team' }, { id: 'ws-own', name: 'Личный', slug: 'own' }] }));
ipcMain.handle('multica:projects', (_e, workspaceId) => {
  multicaProjectCalls.push(workspaceId);
  return { ok: true, projects: workspaceId === 'ws-team' ? [{ id: 'pr-mai', name: 'MAI Code', status: 'in_progress' }] : [] };
});
ipcMain.handle('multica:setTarget', (_e, payload) => {
  multicaTargets.push(payload);
  return { ok: true, file: 'settings.json', multica: { workspaceId: payload.workspaceId, projectId: payload.projectId } };
});
ipcMain.handle('multica:pullStatuses', (_e, projectDir) => {
  multicaPulls.push(projectDir);
  return { ok: true, marked: ['auth: Вход (MAI-1)'], already: [], missing: [], cancelled: ['auth:roles (MAI-3)'], message: 'Multica → OpenSpec: отмечено 1, уже отмечено 0, отменено в Multica 1' };
});
// Калибратор (раздел [52], F15).
let calibrateRuns = 0;
ipcMain.handle('artifacts:get', () => ({ id: 'calibration:architecture', current: 1, meta: { report: { summary: 'Прошлый отчёт', findings: [{ type: 'gap', severity: 'high', title: 'Нет SSO', detail: '', refs: ['PRD'], suggestion: '' }] }, at: '2026-11-22T10:00:00Z' } }));
ipcMain.handle('boards:calibrate', () => {
  calibrateRuns += 1;
  if (calibrateRuns === 1) return { ok: false, error: 'Калибратор не ответил за 180 с', log: ['Контекст собран: 1200 симв.'] };
  return { ok: true, at: '2026-11-23T10:00:00Z', report: { summary: 'Две находки', findings: [{ type: 'gap', severity: 'high', title: 'Нет SSO', detail: 'PRD требует SSO', refs: ['PRD', 'C2'], suggestion: 'Keycloak' }, { type: 'risk', severity: 'low', title: 'Один экземпляр БД', detail: '', refs: [], suggestion: '' }] }, diff: { added: [{ type: 'risk', title: 'Один экземпляр БД' }], resolved: [{ type: 'question', title: 'Кто админ' }], kept: [{ type: 'gap', title: 'Нет SSO' }] }, sameBaseline: false, artifact: { id: 'calibration:architecture', current: 2 }, log: ['Контекст собран', 'Находок: 2'] };
});
// Голос: ошибка на кнопке и повтор (раздел [54], F18).
let voiceUp = false;
const voiceSends = [];
ipcMain.handle('voice:status', () => (voiceUp ? { ok: true, engine: 'mas' } : { ok: false, engine: 'mas', error: 'MAS не запущен. Откройте приложение MAS' }));
ipcMain.handle('voice:transcribe', (_e, payload) => {
  voiceSends.push(payload.wav.byteLength);
  if (voiceSends.length === 1) throw new Error('MAS: HTTP 500');
  return { text: 'надиктованный текст', engine: 'mas', elapsedMs: 900 };
});
// Signoff (раздел [56], N1).
const signoffCalls = [];
ipcMain.handle('signoff:run', (_e, payload) => {
  signoffCalls.push(payload);
  return payload.fail
    ? { ok: true, state: 'failure', context: 'signoff/lint', sha: 'abcdef1234', repo: 'acme/demo', log: ['HEAD abcdef1 (origin/dev)', 'Статус signoff/lint = failure'] }
    : { ok: false, sha: 'abcdef1234', testsFailed: true, output: 'FAIL test-x.mjs', error: 'Тесты не прошли (код 1) — signoff не поставлен', log: ['HEAD abcdef1 (origin/dev)', 'Тесты: npm test'] };
});
// Границы данных (раздел [57], N2).
ipcMain.handle('privacy:report', () => ({ strictLocal: false, counts: { fail: 1, warn: 1, info: 1 }, findings: [{ level: 'fail', area: 'Модели', title: 'Модель чата — облако: OpenAI', detail: 'Запросы уходят на api.openai.com', fix: 'Выберите локальную модель' }, { level: 'warn', area: 'Веб', title: 'Веб-инструменты включены', detail: '…' }, { level: 'info', area: 'MCP', title: 'Локальные MCP-серверы: 1', detail: 'repowise' }], checklist: [{ label: 'модели — локальные', ok: false, detail: 'чата: openai/gpt-5' }, { label: 'телеметрия выключена или локальная', ok: true }] }));
// Локальные модели (раздел [58], N4).
const localAdds = [];
ipcMain.handle('providers:list', () => ({ mai: { name: 'MAI', baseURL: 'https://api-ai.mai.ru/v1', apiKeySet: true, models: [] } }));
ipcMain.handle('localModels:detect', () => [
  { id: 'ollama', name: 'Ollama', baseURL: 'http://127.0.0.1:11434/v1', port: 11434, hint: 'ollama serve', models: ['qwen3:8b', 'llama3.2'], empty: false, added: false },
  { id: 'lmstudio', name: 'LM Studio', baseURL: 'http://127.0.0.1:1234/v1', port: 1234, hint: 'Start Server', models: [], empty: true, added: false },
]);
ipcMain.handle('localModels:add', (_e, payload) => {
  localAdds.push(payload);
  return { ok: true, id: 'ollama', models: 2 };
});
// Обновления (раздел [59], N6).
const updateApplies = [];
const updateReport = { at: '2026-11-23T10:00:00Z', npmChecked: true, counts: { high: 1, medium: 1, low: 0, info: 0 }, errors: [], items: [
  { source: 'npm', kind: 'security', name: 'tar', risk: 'high', note: 'Arbitrary file overwrite — есть исправление (npm audit fix)' },
  { source: 'npm', kind: 'update', name: 'openai', current: '6.49.0', latest: '6.50.0', bump: 'minor', risk: 'medium', note: '' },
] };
ipcMain.handle('updates:last', () => null);
ipcMain.handle('updates:scan', () => ({ ok: true, report: updateReport }));
ipcMain.handle('updates:apply', (_e, payload) => {
  updateApplies.push(payload);
  return { ok: true, branch: 'mai/update-deps-202611231000', dir: '/wt/deps', installOk: true, testsRun: true, testsOk: true, command: 'npm test', output: 'Итог: 10 OK' };
});
// Чистильщик (раздел [60], N7).
const cleanupCalls = [];
ipcMain.handle('cleanup:plan', () => ({ stable: true, version: '0.3.0', since: '2026-11-15T10:00:00Z', bytes: 3 * 1024 * 1024, items: [
  { id: 'навык:/d/skills/.previous/impeccable-4.8.1', kind: 'навык', path: '/d/skills/.previous/impeccable-4.8.1', bytes: 2 * 1024 * 1024, ageDays: 20, reason: 'старая копия навыка', removable: true },
  { id: 'временное:/tmp/mai-previews', kind: 'временное', path: '/tmp/mai-previews', bytes: 1024 * 1024, ageDays: 3, reason: 'временная папка MAI', removable: true },
  { id: 'worktree:/d/worktrees/r/wt', kind: 'рабочая копия', path: '/d/worktrees/r/wt', bytes: 10, ageDays: 30, reason: 'удалите через /worktree', removable: false },
] }));
ipcMain.handle('cleanup:apply', (_e, payload) => {
  cleanupCalls.push(payload.ids);
  return { ok: true, removed: payload.ids, skipped: [], bytes: 2 * 1024 * 1024, freed: '2,0 МБ' };
});
ipcMain.handle('boards:load', () => ({
  boards: craftedBoards || loadBoards(root),
  projectDir: root,
  settings: { projectDir: root, activeModel: 'test-model' },
}));

// Раздел [9]: «Задачи Multica» — MR → статусы задач (E3.C4).
const issueSyncCalls = [];
ipcMain.handle('ship:syncIssues', (_e, payload) => {
  issueSyncCalls.push(payload);
  return { ok: true, plan: [], applied: [{ key: 'MAI-1', to: 'done' }], skipped: [], errors: [], message: 'MR → Multica: изменено 1' };
});
// Раздел [49a]: использование навыков на доске «Качество» (E1.12).
const skillUsageCalls = [];
ipcMain.handle('skills:usage', (_e, payload) => {
  skillUsageCalls.push(payload);
  return {
    ok: true,
    days: 30,
    sessions: 12,
    used: [
      { name: 'tdd', loads: 5, byUser: 2, sessions: 4, notFound: 0, failedRuns: 1, lastAt: '2026-11-30T10:00:00Z', available: true },
      { name: 'old-skill', loads: 1, byUser: 0, sessions: 1, notFound: 1, failedRuns: 0, lastAt: '2026-11-29T10:00:00Z', available: false },
    ],
    dead: [{ name: 'grilling', scope: 'global' }, { name: 'to-mr', scope: 'project' }],
    missing: ['old-skill'],
  };
});
// Раздел [23a]: локальный steward (E3.C3) — задача агенту по красному MR.
const localFixCalls = [];
ipcMain.handle('ship:localFix', (_e, payload) => {
  localFixCalls.push(payload);
  return { ok: true, prompt: 'Почини MR !7 локально (тест)', mr: { iid: 7, title: 'Миграция', url: '', branch: 'ship/db' }, jobs: [{ name: 'test', kind: 'code' }], findings: 1 };
});
// Раздел [9]: карточки MR MAI Ship на доске «Доставка» (E3.C2).
ipcMain.handle('ship:status', () => ({
  ok: true,
  at: '2026-11-27T12:00:00Z',
  items: [
    { iid: 7, title: 'Миграция', url: 'https://gitlab.example/g/app/-/merge_requests/7', branch: 'ship/db', draft: true, author: 'dev', pipeline: 'failed', review: { findings: 3, open: 1, blocking: true }, steward: { rounds: 2 }, approver: { decision: 'require_human', mode: 'enforce', stale: false }, cost: { usd: 0.42 }, status: 'needs-human' },
    { iid: 8, title: 'Docs', url: 'https://gitlab.example/g/app/-/merge_requests/8', branch: 'ship/docs', draft: false, author: 'dev', pipeline: 'success', review: { findings: 0, open: 0, blocking: false }, steward: { rounds: 0 }, approver: null, cost: null, status: 'in-progress' },
    { iid: 9, title: 'Пауза', url: 'https://gitlab.example/g/app/-/merge_requests/9', branch: 'ship/p', draft: false, author: 'dev', pipeline: 'failed', review: { findings: 1, open: 1, blocking: true }, steward: { rounds: 1 }, approver: null, cost: null, status: 'paused' },
  ],
}));

app.whenReady().then(async () => {
  // Как в приложении: тема по умолчанию — тёмная (ADR 0074), а не системная.
  nativeTheme.themeSource = 'dark';
  const win = new BrowserWindow({
    show: false,
    width: Number(process.env.MAI_UI_WIDTH) || 1200,
    height: 800,
    ...titleBarOptions(),
    webPreferences: {
      preload: path.join(root, 'electron', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      // Как в приложении (A2.5): preload работает в песочнице.
      sandbox: true,
    },
  });

  await watchWindow(win);
  const errors = [];
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 2) errors.push(message);
  });
  win.webContents.on('preload-error', (_e, p, err) => errors.push(`preload: ${err?.message}`));

  try {
    await win.loadFile(path.join(root, 'renderer', 'index.html'));
    // Даём app.js время выполнить init().
    await new Promise((r) => setTimeout(r, 2500));
    // Снимок окна для ручной проверки вида: MAI_UI_SHOT=папка (не входит в проверки).
    if (process.env.MAI_UI_SHOT) {
      await captureScreens(win);
    }

    // Наборы разделов (R5.4): scripts/ui/suite-*.mjs, по порядку, в этом же окне.
    const shared = {
      win,
      errors,
      BrowserWindow, answers, approvals, boardOpens, chatStarts, check, cleanupCalls, clipboardCalls, connCalls, diagramApplies, dirCalls, directCalls, expandCalls, exportCalls, externalOpens, fs, issueSyncCalls, kindCalls, loadBoards, localAdds, localCalls, localFixCalls, loginCalls, marketCalls, mcpCalls, memoryAppends, memoryCalls, multicaLinks, multicaProjectCalls, multicaPulls, multicaTargets, nativeTheme, packageCalls, path, permCalls, projCalls, renderCalls, resultCalls, rewindCalls, roleCalls, root, savedSettings, schedCalls, sessCalls, sessionListCalls, signoffCalls, skillUsageCalls, syncNowCalls, trashCalls, trustCalls, updateApplies, voiceSends, wtCalls,
      // Состояние заглушек, которое меняют и разделы, и обработчики IPC: читается вживую.
      get corporate() {
        return corporate;
      },
      set corporate(value) {
        corporate = value;
      },
      get craftedBoards() {
        return craftedBoards;
      },
      set craftedBoards(value) {
        craftedBoards = value;
      },
      get rwRestarts() {
        return rwRestarts;
      },
      set rwRestarts(value) {
        rwRestarts = value;
      },
      get voiceUp() {
        return voiceUp;
      },
      set voiceUp(value) {
        voiceUp = value;
      },
    };
    for (const suite of [suite1, suite2, suite3, suite4, suite5, suite6]) await suite(shared);
  } catch (err) {
    fail += 1;
    console.log(`  FAIL исключение: ${err?.message || err}`);
    console.log(err?.stack || '');
  }

  console.log(`\nИтог: ${pass} OK, ${fail} FAIL`);
  await finishCoverage();
  win.destroy();
  // Electron держит файлы кеша: удаляем после выхода, ошибку не считаем провалом.
  try {
    fs.rmSync(sandbox, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  } catch {
    /* временная папка останется, это не влияет на результат */
  }
  app.exit(fail ? 1 : 0);
});
