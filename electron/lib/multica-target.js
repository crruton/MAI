/**
 * Куда синхронизировать задачи Multica: workspace и проект для папки проекта
 * (E2.3, ADR 0112). Без Electron и без CLI — чистые функции и запись настроек.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ignoreLocal } from './settings-levels.js';

/** UUID или slug. Значение с `-` в начале CLI принял бы за флаг — отказ. */
export const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

function cleanId(value, label) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  if (!ID_RE.test(text)) throw new Error(`${label}: ожидается id или slug (латиница, цифры, - и _), получено «${text.slice(0, 40)}»`);
  return text;
}

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function projectFiles(projectDir) {
  return {
    project: path.join(projectDir, '.mai-code', 'settings.json'),
    local: path.join(projectDir, '.mai-code', 'settings.local.json'),
  };
}

/**
 * Куда синхронизировать: личный `settings.local.json` проекта → `settings.json` проекта
 * (общий для команды, в git) → личные настройки MAI. Файлы проекта читаются только
 * в доверенной папке (ADR 0028).
 * @returns {{ workspaceId: string, projectId: string, source: { workspaceId: string, projectId: string } }}
 */
export function resolveTarget({ projectDir = '', trusted = false, user = {} } = {}) {
  const levels = [];
  if (projectDir && trusted) {
    const files = projectFiles(projectDir);
    levels.push(['local', readJsonFile(files.local)?.multica || {}]);
    levels.push(['project', readJsonFile(files.project)?.multica || {}]);
  }
  levels.push(['user', user || {}]);
  const target = { workspaceId: '', projectId: '', source: { workspaceId: '', projectId: '' } };
  for (const key of ['workspaceId', 'projectId']) {
    for (const [level, data] of levels) {
      const value = String(data?.[key] ?? '').trim();
      if (!value) continue;
      target[key] = cleanId(value, key);
      target.source[key] = level;
      break;
    }
  }
  return target;
}

/** Глобальный флаг CLI: workspace на один вызов, без смены workspace по умолчанию. */
export function targetArgs(target = {}) {
  const id = cleanId(target.workspaceId, 'workspaceId');
  return id ? ['--workspace-id', id] : [];
}

export function issueListArgs(limit, target = {}) {
  const project = cleanId(target.projectId, 'projectId');
  return [...targetArgs(target), 'issue', 'list', '--output', 'json', '--limit', String(limit), ...(project ? ['--project', project] : [])];
}

export function issueCreateArgs({ title, description }, target = {}) {
  const project = cleanId(target.projectId, 'projectId');
  return [...targetArgs(target), 'issue', 'create', '--title', title, '--description', description, ...(project ? ['--project', project] : [])];
}

export function issueUpdateArgs(id, { title, description }, target = {}) {
  return [...targetArgs(target), 'issue', 'update', String(id), '--title', title, '--description', description];
}

/** Комментарии задачи (E2.5): JSON без лишних полей. */
export function issueCommentListArgs(id, target = {}) {
  const clean = cleanId(id, 'id');
  if (!clean) throw new Error('нет id задачи Multica');
  return [...targetArgs(target), 'issue', 'comment', 'list', clean, '--output', 'json', '--compact'];
}

/** Комментарий в задачу (E2.5). CLI раскрывает \n и \\ в --content — обратные слэши удваиваем. */
export function issueCommentAddArgs(id, content, target = {}) {
  const clean = cleanId(id, 'id');
  if (!clean) throw new Error('нет id задачи Multica');
  const text = String(content || '').trim();
  if (!text) throw new Error('пустой комментарий');
  return [...targetArgs(target), 'issue', 'comment', 'add', clean, '--content', text.replace(/\\/g, '\\\\')];
}

const ISSUE_STATUSES =['backlog', 'todo', 'in_progress', 'in_review', 'done', 'blocked', 'cancelled'];

/** Смена статуса задачи (E3.C4): `multica issue status <id> <status>`. */
export function issueStatusArgs(id, status, target = {}) {
  if (!ISSUE_STATUSES.includes(status)) throw new Error(`неизвестный статус Multica: ${status}`);
  const clean = cleanId(id, 'id');
  if (!clean) throw new Error('нет id задачи Multica');
  return [...targetArgs(target), 'issue', 'status', clean, status];
}

/** Ответ CLI: массив или объект со списком под одним из ключей. */
export function pickList(data, keys) {
  if (Array.isArray(data)) return data;
  for (const key of keys) if (Array.isArray(data?.[key])) return data[key];
  return [];
}

export function normalizeWorkspaces(data) {
  return pickList(data, ['workspaces', 'items', 'data'])
    .map((w) => ({ id: String(w.id || w.workspace_id || ''), name: String(w.name || w.title || w.slug || ''), slug: String(w.slug || '') }))
    .filter((w) => w.id);
}

export function normalizeProjects(data) {
  return pickList(data, ['projects', 'items', 'data'])
    .map((p) => ({ id: String(p.id || p.project_id || ''), name: String(p.title || p.name || ''), status: String(p.status || '') }))
    .filter((p) => p.id);
}

/**
 * Ссылка на проект в Web UI Multica (ADR 0143): `<appUrl>/<slug>/projects/<id>`.
 *
 * Почему slug, а не UUID: маршрут фронтенда — `[workspaceSlug]`, и UUID в этом
 * сегменте даёт страницу «Рабочее пространство недоступно» (проверено на
 * Multica 0.14.0). Поэтому без slug ссылка не собирается — лучше понятная
 * ошибка, чем битая страница.
 *
 * @returns {{ ok: boolean, url?: string, error?: string }}
 */
export function projectUrl({ appUrl = '', workspaceSlug = '', projectId = '' } = {}) {
  const base = String(appUrl ?? '').trim().replace(/\/+$/, '');
  if (!base) return { ok: false, error: 'не задан адрес Web UI (appUrl)' };
  if (!/^https?:\/\/[^\s]+$/i.test(base)) return { ok: false, error: `адрес Web UI должен начинаться с http:// или https://, получено «${base.slice(0, 60)}»` };
  const slug = String(workspaceSlug ?? '').trim().replace(/^\/+|\/+$/g, '');
  if (!slug) return { ok: false, error: 'не задан slug workspace: укажите его в настройках Multica (поле «Slug workspace»)' };
  if (!ID_RE.test(slug)) return { ok: false, error: `slug workspace: ожидается латиница, цифры, - и _, получено «${slug.slice(0, 40)}»` };
  const project = String(projectId ?? '').trim();
  if (!project) return { ok: false, error: 'не выбран проект Multica для этой папки' };
  if (!ID_RE.test(project)) return { ok: false, error: `projectId: ожидается id или slug, получено «${project.slice(0, 40)}»` };
  return { ok: true, url: `${base}/${slug}/projects/${project}` };
}

/**
 * Записывает workspace и проект в настройки проекта. `scope: 'project'` — общий
 * `settings.json` (в git, для команды), `scope: 'local'` — личный `settings.local.json`.
 * Остальные ключи файла не трогаются. Пустое значение убирает ключ.
 */
export function saveProjectTarget(projectDir, { workspaceId = '', projectId = '' } = {}, { scope = 'project' } = {}) {
  if (!projectDir) throw new Error('Не выбрана папка проекта');
  if (!['project', 'local'].includes(scope)) throw new Error('scope: project или local');
  const file = projectFiles(projectDir)[scope];
  const data = readJsonFile(file) || {};
  const next = { ...(data.multica || {}) };
  for (const [key, value] of [['workspaceId', workspaceId], ['projectId', projectId]]) {
    const id = cleanId(value, key);
    if (id) next[key] = id;
    else delete next[key];
  }
  if (Object.keys(next).length) data.multica = next;
  else delete data.multica;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
  // Личный файл не должен попасть в git (CC9.5).
  if (scope === 'local') ignoreLocal(path.dirname(file));
  return { ok: true, file, multica: data.multica || {} };
}
