import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadSettings } from './config.js';
import { listChanges, taskMarker, statusUpdatesFromIssues, taskStatesFromIssues, applyTaskStates, renderCommentsFile, markSent } from './openspec.js';
import { targetArgs, issueListArgs, issueCreateArgs, issueUpdateArgs, issueStatusArgs, issueCommentListArgs, issueCommentAddArgs, normalizeWorkspaces, normalizeProjects, pickList, projectUrl } from './multica-target.js';
import { planIssueSync } from './ship/mr-issue.js';
import { planRoster, normalizeMembers, normalizeAgents, normalizeSquads, normalizeSquadMembers, memberListArgs, agentListArgs, squadListArgs, squadMemberListArgs, inviteArgs, projectCreateArgs, squadCreateArgs, squadMemberAddArgs, squadMemberRemoveArgs } from './multica-roster.js';

export { resolveTarget, saveProjectTarget } from './multica-target.js';
import { pushSkills } from './multica-skills.js';

/** Навыки каталога → Multica (E1.8, ADR 0113). `root` — корень каталога. */
export function pushCatalogSkills(root, target = {}, { names = [], prune = false, dryRun = false } = {}) {
  return pushSkills({ root, target, names, prune, dryRun, run: (args, options = {}) => run(args, { timeout: 60_000, ...options }) });
}

/**
 * Синхронизация OpenSpec → Multica через официальный CLI.
 *
 * Почему CLI, а не REST: CLI — документированный интерфейс Multica
 * (`multica issue create/list/update`). Внутренний REST API не гарантирует
 * стабильность между версиями, поэтому прямые HTTP-вызовы не используются.
 *
 * Идемпотентность: в описание задачи добавляется маркер
 * `<!-- openspec:<change>:<task> -->`. Повторный sync находит задачу по
 * маркеру и обновляет её, а не создаёт дубль.
 */

function command() {
  const settings = loadSettings();
  return String(settings.multica?.command || 'multica').trim() || 'multica';
}

/**
 * Официальный установщик добавляет `%USERPROFILE%\.multica\bin` в PATH, но
 * уже запущенный процесс (и Explorer до перезапуска) этого PATH не видит.
 * Поэтому ищем CLI и по стандартным местам установки, а не только в PATH.
 */
function resolveCommand(name = command()) {
  const raw = String(name || '').trim();
  if (!raw) return '';
  if (path.isAbsolute(raw) || raw.includes('\\') || raw.includes('/')) {
    return fs.existsSync(raw) ? raw : '';
  }
  const probe = spawnSync(process.platform === 'win32' ? 'where' : 'which', [raw], {
    encoding: 'utf8',
    timeout: 10_000,
    windowsHide: true,
  });
  const first = String(probe.stdout || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  if (probe.status === 0 && first) return first;

  const candidates = [
    path.join(os.homedir(), '.multica', 'bin', process.platform === 'win32' ? `${raw}.exe` : raw),
    path.join(os.homedir(), '.multica', 'bin', raw),
  ];
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    candidates.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'multica', `${raw}.exe`));
  }
  return candidates.find((candidate) => fs.existsSync(candidate)) || '';
}

/**
 * cmd.exe на Windows печатает системные ошибки в OEM-кодировке (cp866),
 * а сам multica — в UTF-8. Поэтому декодируем буфер: сначала строгий UTF-8,
 * затем cp866/cp1251. Иначе в интерфейсе появляются «кракозябры».
 */
function decodeOutput(buffer) {
  if (!Buffer.isBuffer(buffer)) return String(buffer ?? '');
  const attempts = ['utf-8', 'cp866', 'windows-1251'];
  for (const encoding of attempts) {
    try {
      return new TextDecoder(encoding, { fatal: true }).decode(buffer);
    } catch {
      /* пробуем следующую кодировку */
    }
  }
  return buffer.toString('utf8');
}

function runRaw(executable, args, options = {}) {
  return spawnSync(executable, args, {
    cwd: options.cwd,
    encoding: 'buffer',
    timeout: options.timeout ?? 45_000,
    input: options.input,
    // shell:false обязателен: описания задач содержат переводы строк и
    // кириллицу, а cmd.exe искажает их и ломает аргументы.
    shell: false,
    windowsHide: true,
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
  });
}

function run(args, { timeout = 45_000, cwd } = {}) {
  const executable = resolveCommand() || command();
  const result = runRaw(executable, args, { timeout, cwd });
  if (result.error) throw new Error(decodeOutput(result.error.message));
  const stdout = decodeOutput(result.stdout).trim();
  const stderr = decodeOutput(result.stderr).trim();
  if (result.status !== 0) {
    throw new Error(stderr || stdout || `multica завершился с кодом ${result.status}`);
  }
  return stdout;
}

function json(args, options, exec = run) {
  const raw = exec(args, options);
  if (!raw) return null;
  const start = Math.min(...[raw.indexOf('{'), raw.indexOf('[')].filter((i) => i >= 0));
  const text = Number.isFinite(start) ? raw.slice(start) : raw;
  return JSON.parse(text);
}

function probeCommand(name = command()) {
  const resolved = resolveCommand(name);
  return { available: Boolean(resolved), path: resolved, output: resolved };
}

export function status() {
  const settings = loadSettings();
  const config = settings.multica || {};
  const probe = probeCommand();
  if (!probe.available) {
    return {
      available: false,
      version: '',
      error: `CLI «${command()}» не найден в PATH`,
      hint: 'Установите официальный CLI кнопкой «Установить CLI» в этой панели или командой: irm https://raw.githubusercontent.com/multica-ai/multica/main/scripts/install.ps1 | iex',
      config: {
        url: config.url || 'http://localhost:8080',
        appUrl: config.appUrl || 'http://localhost:3000',
        workspaceId: config.workspaceId || '',
        workspaceSlug: config.workspaceSlug || '',
        command: command(),
      },
    };
  }
  let version = '';
  let error = '';
  try {
    version = run(['version'], { timeout: 15_000 }).split(/\r?\n/)[0];
  } catch (err) {
    try {
      version = run(['--version'], { timeout: 15_000 }).split(/\r?\n/)[0];
    } catch {
      error = err.message;
    }
  }
  return {
    available: true,
    version,
    path: probe.path,
    error,
    config: {
      url: config.url || 'http://localhost:8080',
      appUrl: config.appUrl || 'http://localhost:3000',
      workspaceId: config.workspaceId || '',
      workspaceSlug: config.workspaceSlug || '',
      command: command(),
    },
  };
}

/** Устанавливает официальный CLI через скрипт multica (только Windows). */
export function installCli() {
  if (process.platform !== 'win32') {
    return { ok: false, error: 'Автоустановка реализована для Windows. Используйте brew install multica-ai/tap/multica.' };
  }
  const script = [
    '$ErrorActionPreference = "Stop";',
    'irm https://raw.githubusercontent.com/multica-ai/multica/main/scripts/install.ps1 | iex',
  ].join(' ');
  const result = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], {
    encoding: 'buffer',
    timeout: 10 * 60 * 1000,
    windowsHide: true,
    env: { ...process.env, NO_COLOR: '1' },
  });
  const output = `${decodeOutput(result.stdout || Buffer.alloc(0))}${decodeOutput(result.stderr || Buffer.alloc(0))}`.trim();
  if (result.error) return { ok: false, error: decodeOutput(result.error.message), output };
  if (result.status !== 0) return { ok: false, error: `Установщик завершился с кодом ${result.status}`, output };
  return { ok: true, output: output.slice(-8000), note: 'CLI установлен в %USERPROFILE%\\.multica\\bin. Перезапустите приложение, если PATH ещё не обновился.' };
}

export function authStatus(target = {}) {
  try {
    return { ok: true, output: run([...targetArgs(target), 'auth', 'status'], { timeout: 20_000 }) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

export function listWorkspaces() {
  try {
    return { ok: true, workspaces: normalizeWorkspaces(json(['workspace', 'list', '--output', 'json'], { timeout: 20_000 })) };
  } catch (err) {
    return { ok: false, error: err.message, workspaces: [] };
  }
}

export function listProjects(target = {}) {
  try {
    return { ok: true, projects: normalizeProjects(json([...targetArgs(target), 'project', 'list', '--output', 'json'], { timeout: 20_000 })) };
  } catch (err) {
    return { ok: false, error: err.message, projects: [] };
  }
}

/**
 * Ссылка на проект в Web UI для папки проекта (ADR 0143).
 * Адрес и slug — из настроек MAI, проект — из цели папки (ADR 0112).
 */
export function projectLink(target = {}) {
  const config = loadSettings().multica || {};
  return projectUrl({ appUrl: config.appUrl, workspaceSlug: config.workspaceSlug, projectId: target.projectId });
}

export function listIssues(limit = 30, target = {}, exec = run) {
  try {
    const data = json(issueListArgs(limit, target), undefined, exec);
    const issues = Array.isArray(data) ? data : data?.issues || [];
    return {
      ok: true,
      issues: issues.map((issue) => ({
        id: issue.id,
        key: issue.identifier || issue.key || '',
        title: issue.title || '',
        status: issue.status || '',
        priority: issue.priority || '',
        description: issue.description || '',
      })),
    };
  } catch (err) {
    return { ok: false, error: err.message, issues: [] };
  }
}

/**
 * MR → задачи Multica MAI (E3.C4, ADR 0128): слитый MR закрывает задачу, открытый — «на ревью».
 * `mrs` — MR проекта (glab), задачи — из Multica цели проекта. Только шаги статуса вперёд.
 */
export function syncMrIssues(mrs, { target = {}, dryRun = false } = {}) {
  const listing = listIssues(200, target);
  if (!listing.ok) return { ok: false, error: listing.error, plan: [], applied: [], skipped: [] };
  const { plan, skipped } = planIssueSync(mrs, listing.issues);
  const applied = [];
  const errors = [];
  if (!dryRun) {
    for (const step of plan) {
      try {
        run(issueStatusArgs(step.id, step.to, target), { timeout: 20_000 });
        applied.push(step);
      } catch (err) {
        errors.push(`${step.key}: ${err.message}`);
      }
    }
  }
  return { ok: !errors.length, plan, applied, skipped, errors, message: `MR → Multica: ${dryRun ? `к смене ${plan.length}` : `изменено ${applied.length}`}${skipped.length ? `, пропущено ${skipped.length}` : ''}${errors.length ? `, ошибок ${errors.length}` : ''}` };
}

/** multica-comments.md по изменениям с комментариями (E2.5). Возвращает пути записанных файлов. */
function writeCommentFiles(projectDir, states, comments) {
  const changes = new Map(listChanges(projectDir).map((c) => [c.name, c]));
  const byChange = new Map();
  for (const s of states) {
    const list = comments.get(s.id) || [];
    const change = changes.get(s.change);
    if (!change) continue;
    const task = change.tasks.find((t) => t.id === s.taskId);
    if (!byChange.has(s.change)) byChange.set(s.change, []);
    byChange.get(s.change).push({ task: task?.text || s.taskId, issue: s.issue, comments: list });
  }
  const written = [];
  for (const [name, byTask] of byChange) {
    const file = path.join(changes.get(name).dir, 'multica-comments.md');
    if (!byTask.some((t) => t.comments.length)) {
      if (fs.existsSync(file)) fs.rmSync(file, { force: true });
      continue;
    }
    fs.writeFileSync(file, `${renderCommentsFile(name, byTask)}\n`, 'utf8');
    written.push(file);
  }
  return written;
}

function findIssue(issues, marker) {
  return issues.find((issue) => String(issue.description || '').includes(marker));
}

/** `cli.run(args, options)` — подмена CLI в тестах (E2.5); по умолчанию настоящий multica. */
export function syncOpenSpec(projectDir, target = {}, { cli = {} } = {}) {
  const exec = cli.run || run;
  if (!projectDir) throw new Error('Не выбрана папка проекта');
  const changes = listChanges(projectDir);
  if (!changes.length) {
    return { ok: true, created: 0, updated: 0, skipped: 0, changes: 0, message: 'В openspec/changes нет изменений' };
  }

  const listing = listIssues(100, target, exec);
  if (!listing.ok) throw new Error(listing.error);
  const issues = [...listing.issues];

  let created = 0;
  let updated = 0;
  let skipped = 0;
  const details = [];

  let commented = 0;
  const commentErrors = [];
  for (const change of changes) {
    // Комментарии из tasks.md (`> @multica: …`) — в уже созданные задачи (E2.5).
    const sentLines = [];
    for (const task of change.tasks) {
      if (!task.outgoing?.length) continue;
      const existing = findIssue(issues, taskMarker(change.name, task.id));
      if (!existing) continue; // задача ещё не создана — комментарий уйдёт со следующей синхронизацией
      for (const note of task.outgoing) {
        try {
          exec(issueCommentAddArgs(existing.id, note.text, target), { timeout: 20_000 });
          sentLines.push(note.line);
          commented += 1;
        } catch (err) {
          commentErrors.push(`${existing.key || existing.id}: ${err.message}`.slice(0, 200));
        }
      }
    }
    if (sentLines.length) {
      const file = path.join(change.dir, 'tasks.md');
      fs.writeFileSync(file, markSent(fs.readFileSync(file, 'utf8'), sentLines), 'utf8');
    }
    for (const task of change.tasks) {
      if (task.done) {
        skipped += 1;
        continue;
      }
      const marker = taskMarker(change.name, task.id);
      const title = `[OpenSpec] ${change.name}: ${task.text}`.slice(0, 180);
      const description = [
        `Изменение OpenSpec: \`${change.name}\``,
        '',
        change.summary || change.title,
        '',
        `Задача: ${task.text}`,
        '',
        `Файл: \`openspec/changes/${change.name}/tasks.md\` (строка ${task.line})`,
        '',
        marker,
      ].join('\n');

      const existing = findIssue(issues, marker);
      try {
        if (existing) {
          exec(issueUpdateArgs(existing.id, { title, description }, target));
          updated += 1;
          details.push({ action: 'updated', id: existing.id, title });
        } else {
          const output = exec(issueCreateArgs({ title, description }, target));
          created += 1;
          details.push({ action: 'created', title, output: output.slice(0, 200) });
          // Добавляем в локальный список, чтобы не создать дубль внутри одного запуска.
          issues.push({ id: `local-${created}`, title, description });
        }
      } catch (err) {
        throw new Error(`Задача «${task.text}»: ${err.message}`);
      }
    }
  }

  return {
    ok: true,
    created,
    updated,
    skipped,
    changes: changes.length,
    details,
    commented,
    commentErrors,
    message: `OpenSpec → Multica: создано ${created}, обновлено ${updated}, пропущено ${skipped}${commented ? `, комментариев ${commented}` : ''}${commentErrors.length ? `, ошибок комментариев ${commentErrors.length}` : ''}`,
  };
}

/**
 * Multica → OpenSpec (F14, ADR 0089): задачи «готово» в Multica ставят [x] в
 * tasks.md. Обратно галочку не снимаем: локальная отметка важнее.
 */
export function pullStatuses(projectDir, { dryRun = false, target = {}, cli = {} } = {}) {
  const exec = cli.run || run;
  if (!projectDir) throw new Error('Не выбрана папка проекта');
  const listing = listIssues(200, target, exec);
  if (!listing.ok) throw new Error(listing.error);
  const { cancelled } = statusUpdatesFromIssues(listing.issues);
  // Комментарии (E2.5): только у задач с маркером и не закрытых — не больше 50 вызовов CLI.
  const comments = new Map();
  const commentErrors = [];
  const open = listing.issues.filter((i) => /openspec:/.test(i.description) && !/^(done|completed|closed|resolved|cancel+ed|canceled)$/i.test(i.status)).slice(0, 50);
  for (const issue of open) {
    try {
      const list = pickList(json(issueCommentListArgs(issue.id, target), { timeout: 20_000 }, exec), ['comments', 'items', 'data']);
      comments.set(issue.id, list.map((c) => ({ author: c.author_name || c.author?.name || c.author || '', created_at: c.created_at || '', content: String(c.content || c.body || '') })));
    } catch (err) {
      commentErrors.push(`${issue.key || issue.id}: ${err.message}`.slice(0, 200));
    }
  }
  const states = taskStatesFromIssues(listing.issues, comments);
  const report = applyTaskStates(projectDir, states, { dryRun });
  const files = dryRun ? [] : writeCommentFiles(projectDir, states, comments);
  return {
    ok: true,
    ...report,
    cancelled: cancelled.map((c) => `${c.change}:${c.taskId}${c.issue ? ` (${c.issue})` : ''}`),
    commentFiles: files,
    commentErrors,
    message: `Multica → OpenSpec: отмечено ${report.marked.length}, пометок ${report.noted.length}${report.reopened.length ? `, переоткрыто ${report.reopened.length}` : ''}, уже актуально ${report.already.length}${cancelled.length ? `, отменено в Multica ${cancelled.length}` : ''}${report.missing.length ? `, не найдено ${report.missing.length}` : ''}${files.length ? `, файлов комментариев ${files.length}` : ''}`,
  };
}

/**
 * Состав workspace из профиля команды (E2.4, ADR 0136): текущие участники, агенты, проекты и
 * squads → план → шаги по порядку (приглашения, проекты, squads, участники squads).
 * dryRun — только план. `cli.run` — подмена CLI в тестах.
 */
export function applyRoster(desired = {}, { target = {}, dryRun = true, cli = {} } = {}) {
  const exec = cli.run || run;
  const read = (args) => json(args, { timeout: 30_000 }, exec);
  let current;
  try {
    const squads = normalizeSquads(read(squadListArgs(target)));
    for (const s of squads) s.members = normalizeSquadMembers(read(squadMemberListArgs(s.id, target)));
    current = {
      members: normalizeMembers(read(memberListArgs(target))),
      agents: normalizeAgents(read(agentListArgs(target))),
      projects: normalizeProjects(read([...targetArgs(target), 'project', 'list', '--output', 'json'])),
      squads,
    };
  } catch (err) {
    return { ok: false, error: `состав workspace не прочитан: ${err.message}`, steps: [], applied: [], errors: [], unresolved: [], extra: {} };
  }
  const plan = planRoster(desired, current);
  const applied = [];
  const errors = [];
  if (!dryRun) {
    const created = new Map();
    for (const step of plan.steps) {
      try {
        if (step.kind === 'invite') exec(inviteArgs(step, target), { timeout: 20_000 });
        else if (step.kind === 'project') exec(projectCreateArgs(step, target), { timeout: 20_000 });
        else if (step.kind === 'squad') {
          const out = json(squadCreateArgs(step, target), { timeout: 20_000 }, exec);
          const id = String(out?.id || out?.squad?.id || '');
          if (id) created.set(step.name.toLowerCase(), id);
        } else {
          const squadId = step.squadId || created.get(step.squad.toLowerCase());
          if (!squadId) throw new Error(`squad «${step.squad}» не создан`);
          exec((step.kind === 'squad-add' ? squadMemberAddArgs : squadMemberRemoveArgs)({ ...step, squadId }, target), { timeout: 20_000 });
        }
        applied.push(step.label);
      } catch (err) {
        errors.push(`${step.label}: ${err.message}`.slice(0, 300));
      }
    }
  }
  const extra = plan.extra;
  const extraText = [extra.members.length ? `лишних участников ${extra.members.length}` : '', extra.projects.length ? `лишних проектов ${extra.projects.length}` : '', extra.squads.length ? `лишних squads ${extra.squads.length}` : ''].filter(Boolean).join(', ');
  return {
    ok: !errors.length,
    steps: plan.steps.map((s) => s.label),
    applied,
    errors,
    unresolved: plan.unresolved,
    extra,
    message: `Профиль → Multica: ${dryRun ? `к выполнению ${plan.steps.length}` : `выполнено ${applied.length} из ${plan.steps.length}`}${plan.unresolved.length ? `, не найдено ${plan.unresolved.length}` : ''}${errors.length ? `, ошибок ${errors.length}` : ''}${extraText ? `; ${extraText} (удаляются вручную)` : ''}`,
  };
}

/** Вызов CLI Multica для скриптов (воркер E2.6): stdout или исключение с текстом ошибки. */
export const runCli = (args, options) => run(args, options);
