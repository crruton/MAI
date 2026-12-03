/**
 * Профиль команды (E2.2, ADR 0118).
 *
 * Профиль — git-репозиторий или папка с `mai-team.json`:
 *
 *   {
 *     "name": "team",
 *     "marketplaces": [{ "name": "mai-team", "url": "https://github.com/org/catalog.git" }],
 *     "mcpServers": { "docs": { "type": "http", "url": "https://mcp.example.com/mcp" } },
 *     "agents": "AGENTS.md",
 *     "multica": { "workspaceId": "…", "members": […], "projects": […], "squads": […] }  (ADR 0136)
 *   }
 *
 * Адрес профиля задаёт организация (`managed-settings.json` → `teamProfile`) или admin в
 * настройках. Профиль — нижний слой: личные настройки и настройки проекта сильнее. Секретов
 * в профиле нет: значения с токенами и ключами отклоняются, заголовки — только `${ПЕРЕМЕННАЯ}`.
 * Без Electron.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { scanText } from './catalog-check.js';
import { removeTreeAsync } from './remove-tree.js';
import { validateRoster } from './multica-roster.js';

export const PROFILE_FILE = 'mai-team.json';
const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const GIT_RE = /^(https:\/\/|ssh:\/\/|git@)[^\s]+$/;
const MAX_AGENTS = 64 * 1024;

export function profileCacheDir(dataDir) {
  return path.join(dataDir, 'team-profile');
}

/** Откуда профиль: настройки организации сильнее настроек пользователя. */
export function profileSource({ managed = {}, settings = {} } = {}) {
  const raw = managed.teamProfile || settings.teamProfile || null;
  if (!raw) return null;
  const url = String(typeof raw === 'string' ? raw : raw.url || '').trim();
  if (!url) return null;
  const ref = String(raw.ref || '').trim();
  if (ref && !/^[A-Za-z0-9._/-]{1,100}$/.test(ref)) throw new Error(`teamProfile.ref: недопустимое значение «${ref}»`);
  return { url, ref, git: GIT_RE.test(url), from: managed.teamProfile ? 'managed' : 'settings' };
}

/** Папка, из которой читается профиль: кэш git-клона или локальная папка. */
export function profileDir(source, dataDir) {
  if (!source) return '';
  return source.git ? profileCacheDir(dataDir) : path.resolve(source.url);
}

/** Скачивает профиль из git во временную папку и заменяет кэш только при успехе. */
/** git без блокировки main-процесса (R5.3): { status, stderr }; ошибка запуска — в stderr. */
function runGit(git, args, timeoutMs = 120_000) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(git, args, { windowsHide: true });
    } catch (err) {
      resolve({ status: null, stderr: err.message });
      return;
    }
    let stderr = '';
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stderr.on('data', (d) => (stderr += d));
    child.stdout.resume();
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ status: null, stderr: err.message });
    });
    child.on('close', (status) => {
      clearTimeout(timer);
      resolve({ status, stderr });
    });
  });
}

/** Скачать профиль (git clone во временную папку, затем замена кэша). Асинхронно: клон — секунды. */
export async function refreshProfile(source, dataDir, { git = 'git' } = {}) {
  if (!source) return { ok: false, error: 'Профиль команды не настроен' };
  if (!source.git) return { ok: fs.existsSync(path.join(profileDir(source, dataDir), PROFILE_FILE)) };
  const dir = profileCacheDir(dataDir);
  const temp = `${dir}.${process.pid}.tmp`;
  await removeTreeAsync(temp);
  await fs.promises.mkdir(path.dirname(dir), { recursive: true });
  const args = ['clone', '--depth', '1', ...(source.ref ? ['--branch', source.ref] : []), '--', source.url, temp];
  const r = await runGit(git, args);
  if (r.status !== 0) {
    await removeTreeAsync(temp);
    return { ok: false, error: `git clone профиля не удался: ${(r.stderr || '').trim().slice(0, 300)}` };
  }
  await removeTreeAsync(dir);
  await fs.promises.rename(temp, dir);
  return { ok: true };
}

function isPlaceholder(value) {
  return /^\$\{[A-Z_][A-Z0-9_]*\}$/.test(String(value));
}

function marketplaceErrors(list) {
  if (!Array.isArray(list)) return ['marketplaces — список'];
  return list.flatMap((m, i) => [
    ...(NAME_RE.test(String(m?.name || '')) ? [] : [`marketplaces[${i}].name`]),
    ...(GIT_RE.test(String(m?.url || '')) ? [] : [`marketplaces[${i}].url: git-адрес https, ssh или git@`]),
  ]);
}

/** MCP-серверы профиля: имя, command или url; env и заголовки — только ${ПЕРЕМЕННАЯ}. */
function mcpServerErrors(servers) {
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) return ['mcpServers — объект'];
  const errors = [];
  for (const [name, server] of Object.entries(servers)) {
    if (!NAME_RE.test(name)) errors.push(`mcpServers: имя «${name}»`);
    if (!server || typeof server !== 'object' || !(server.command || server.url)) errors.push(`mcpServers.${name}: нужен command или url`);
    for (const [key, value] of Object.entries({ ...(server?.env || {}), ...(server?.headers || {}) })) {
      if (!isPlaceholder(value)) errors.push(`mcpServers.${name}: ${key} — только \${ПЕРЕМЕННАЯ}, секретов в профиле нет`);
    }
  }
  return errors;
}

function agentsPathError(value) {
  const agents = String(value);
  return !/^[A-Za-z0-9._/-]+\.md$/.test(agents) || agents.startsWith('/') || agents.split('/').includes('..') ? ['agents: путь к .md внутри профиля'] : [];
}

/** Состав workspace Multica (E2.4, ADR 0136): участники, проекты, squads. */
function multicaErrors(m) {
  if (!m || typeof m !== 'object') return ['multica — объект'];
  const allowed = ['workspaceId', 'members', 'projects', 'squads', 'prune'];
  return [
    ...Object.keys(m).filter((key) => !allowed.includes(key)).map((key) => `multica.${key}: в профиле — ${allowed.join(', ')}`),
    ...validateRoster(m),
    ...(m.workspaceId !== undefined && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(String(m.workspaceId)) ? ['multica.workspaceId: id или slug'] : []),
  ];
}

/** Ошибки профиля. Пустой список — профиль можно применять. */
export function validateProfile(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return [`${PROFILE_FILE}: не объект`];
  const section = (key, check) => (data[key] !== undefined ? check(data[key]) : []);
  return [
    ...(NAME_RE.test(String(data.name || '')) ? [] : ['name: латиница, цифры, . _ -']),
    ...section('marketplaces', marketplaceErrors),
    ...section('mcpServers', mcpServerErrors),
    ...section('agents', agentsPathError),
    ...section('multica', multicaErrors),
    ...scanText(JSON.stringify(data), {})
      .filter((p) => !p.startsWith('email'))
      .map((s) => `похоже на секрет: ${s}`),
  ];
}

/**
 * Профиль из папки: данные, текст AGENTS.md команды и ошибки. Битый профиль не применяется
 * целиком — ни одна его часть.
 */
export function readProfile(dir) {
  const empty = { ok: false, name: '', marketplaces: [], mcpServers: {}, agents: '', multica: {}, errors: [] };
  if (!dir) return { ...empty, errors: ['профиль не настроен'] };
  let data;
  try {
    data = JSON.parse(fs.readFileSync(path.join(dir, PROFILE_FILE), 'utf8'));
  } catch (err) {
    return { ...empty, errors: [`${PROFILE_FILE}: ${err.code === 'ENOENT' ? 'нет файла' : 'не JSON'}`] };
  }
  const errors = validateProfile(data);
  let agents = '';
  if (!errors.length && data.agents) {
    const file = path.resolve(dir, data.agents);
    const rel = path.relative(dir, file);
    if (rel.startsWith('..') || path.isAbsolute(rel)) errors.push('agents: путь вне профиля');
    else {
      try {
        agents = fs.readFileSync(file, 'utf8').slice(0, MAX_AGENTS);
        const leak = scanText(agents, {}).filter((p) => !p.startsWith('email'));
        if (leak.length) errors.push(`${data.agents}: похоже на секрет (${leak.join(', ')})`);
      } catch {
        errors.push(`${data.agents}: нет файла`);
      }
    }
  }
  if (errors.length) return { ...empty, name: String(data.name || ''), errors };
  return {
    ok: true,
    name: data.name,
    marketplaces: data.marketplaces || [],
    mcpServers: data.mcpServers || {},
    agents,
    multica: data.multica || {},
    errors: [],
  };
}

/** Каталоги: личные сильнее профиля, совпадение по имени — личный. */
export function mergeMarketplaces(own = [], team = []) {
  const names = new Set(own.map((m) => m.name));
  return [...own, ...team.filter((m) => !names.has(m.name)).map((m) => ({ ...m, source: 'team' }))];
}
