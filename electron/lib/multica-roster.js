/**
 * Состав workspace Multica из профиля команды (E2.4, ADR 0136). Без Electron.
 *
 * В `mai-team.json` → `multica`:
 *   "members":  [{ "email": "anna@example.com", "role": "admin" }],
 *   "projects": [{ "title": "MAI", "description": "…", "lead": "anna", "repos": ["https://github.com/org/app"] }],
 *   "squads":   [{ "name": "backend", "leader": "mai-dev", "description": "…",
 *                  "members": [{ "agent": "mai-dev" }, { "member": "anna@example.com", "role": "lead" }] }],
 *   "prune": false
 *
 * `planRoster(desired, current)` — шаги, которые приводят workspace к профилю: пригласить, создать
 * проект и squad, добавить участника squad; убрать лишнего из squad — только при `prune: true`.
 * Удалять участников workspace и проекты CLI не умеет — они попадают в отчёт `extra`.
 */
import { targetArgs, pickList } from './multica-target.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ROLES = ['member', 'admin'];
const low = (s) => String(s ?? '').trim().toLowerCase();

export function validateRoster(m = {}) {
  const errors = [];
  if (m.members !== undefined) {
    if (!Array.isArray(m.members)) errors.push('multica.members — список');
    else
      m.members.forEach((x, i) => {
        if (!EMAIL_RE.test(String(x?.email || ''))) errors.push(`multica.members[${i}].email`);
        if (x?.role !== undefined && !ROLES.includes(x.role)) errors.push(`multica.members[${i}].role: member или admin`);
      });
  }
  if (m.projects !== undefined) {
    if (!Array.isArray(m.projects)) errors.push('multica.projects — список');
    else
      m.projects.forEach((p, i) => {
        if (!String(p?.title || '').trim()) errors.push(`multica.projects[${i}].title`);
        if (p?.repos !== undefined && (!Array.isArray(p.repos) || p.repos.some((r) => !/^https:\/\/\S+$/.test(String(r))))) errors.push(`multica.projects[${i}].repos: адреса https`);
      });
  }
  if (m.squads !== undefined) {
    if (!Array.isArray(m.squads)) errors.push('multica.squads — список');
    else
      m.squads.forEach((s, i) => {
        if (!String(s?.name || '').trim()) errors.push(`multica.squads[${i}].name`);
        if (!String(s?.leader || '').trim()) errors.push(`multica.squads[${i}].leader: агент-лидер обязателен`);
        if (s?.members !== undefined && (!Array.isArray(s.members) || s.members.some((x) => !x?.agent === !x?.member))) errors.push(`multica.squads[${i}].members: у каждого agent или member`);
      });
  }
  if (m.prune !== undefined && typeof m.prune !== 'boolean') errors.push('multica.prune — true или false');
  return errors;
}

/* ---------- разбор ответов CLI ---------- */

export function normalizeMembers(data) {
  return pickList(data, ['members', 'items', 'data']).map((m) => ({
    id: String(m.id || m.user_id || m.member_id || m.user?.id || ''),
    email: low(m.email || m.user?.email),
    name: String(m.name || m.user?.name || m.username || ''),
    role: String(m.role || ''),
  }));
}

export function normalizeAgents(data) {
  return pickList(data, ['agents', 'items', 'data']).map((a) => ({ id: String(a.id || a.agent_id || ''), name: String(a.name || a.title || '') })).filter((a) => a.id);
}

export function normalizeSquads(data) {
  return pickList(data, ['squads', 'items', 'data']).map((s) => ({ id: String(s.id || s.squad_id || ''), name: String(s.name || ''), leader: String(s.leader_name || s.leader?.name || s.leader || '') })).filter((s) => s.id);
}

export function normalizeSquadMembers(data) {
  return pickList(data, ['members', 'items', 'data']).map((m) => ({ id: String(m.member_id || m.agent_id || m.id || ''), type: String(m.type || m.member_type || (m.agent_id ? 'agent' : 'member')), role: String(m.role || '') }));
}

/* ---------- аргументы CLI ---------- */

export const memberListArgs = (target = {}) => [...targetArgs(target), 'workspace', 'member', 'list', '--output', 'json'];
export const agentListArgs = (target = {}) => [...targetArgs(target), 'agent', 'list', '--output', 'json'];
export const squadListArgs = (target = {}) => [...targetArgs(target), 'squad', 'list', '--output', 'json'];
export const squadMemberListArgs = (id, target = {}) => [...targetArgs(target), 'squad', 'member', 'list', String(id), '--output', 'json'];
export const inviteArgs = (step, target = {}) => [...targetArgs(target), 'workspace', 'member', 'invite', step.email, ...(target.workspaceId ? [target.workspaceId] : []), '--role', step.role || 'member'];
export const projectCreateArgs = (step, target = {}) => [
  ...targetArgs(target),
  'project',
  'create',
  '--title',
  step.title,
  '--output',
  'json',
  ...(step.description ? ['--description', step.description] : []),
  ...(step.lead ? ['--lead', step.lead] : []),
  ...(step.repos || []).flatMap((r) => ['--repo', r]),
];
export const squadCreateArgs = (step, target = {}) => [...targetArgs(target), 'squad', 'create', '--name', step.name, '--leader', step.leader, '--output', 'json', ...(step.description ? ['--description', step.description] : [])];
export const squadMemberAddArgs = (step, target = {}) => [...targetArgs(target), 'squad', 'member', 'add', step.squadId, '--member-id', step.memberId, '--type', step.type, '--role', step.role || 'member', '--output', 'json'];
export const squadMemberRemoveArgs = (step, target = {}) => [...targetArgs(target), 'squad', 'member', 'remove', step.squadId, '--member-id', step.memberId, '--type', step.type];

/* ---------- план ---------- */

/** Приглашения участникам профиля, которых нет в workspace. */
function inviteSteps(desired, byEmail) {
  return (desired.members || [])
    .filter((m) => !byEmail.has(low(m.email)))
    .map((m) => ({ kind: 'invite', email: low(m.email), role: m.role || 'member', label: `пригласить ${low(m.email)} (${m.role || 'member'})` }));
}

/** Проекты профиля, которых нет в workspace. */
function projectSteps(desired, current) {
  const projects = new Set((current.projects || []).map((p) => low(p.name || p.title)));
  return (desired.projects || [])
    .filter((p) => !projects.has(low(p.title)))
    .map((p) => ({ kind: 'project', title: p.title, description: p.description || '', lead: p.lead || '', repos: p.repos || [], label: `создать проект «${p.title}»` }));
}

/** Участники squad из профиля с id в workspace; ненайденные — в unresolved. */
function squadMembers(s, { byEmail, agentByName }, unresolved) {
  const want = [];
  for (const x of s.members || []) {
    const ref = x.agent ? agentByName.get(low(x.agent)) : byEmail.get(low(x.member));
    if (!ref?.id) {
      unresolved.push(`squad «${s.name}»: ${x.agent ? `агента «${x.agent}»` : `участника ${x.member}`} нет в workspace${x.member ? ' (приглашение не принято?)' : ''}`);
      continue;
    }
    want.push({ id: ref.id, type: x.agent ? 'agent' : 'member', role: x.role || 'member', name: x.agent || x.member });
  }
  return want;
}

/** Шаги одного squad: создать (если лидер есть), добавить недостающих, убрать лишних при prune. */
function squadSteps(s, have, lookup, { prune }, unresolved) {
  const steps = [];
  if (!have) {
    if (!lookup.agentByName.has(low(s.leader))) unresolved.push(`squad «${s.name}»: агента-лидера «${s.leader}» нет в workspace`);
    else steps.push({ kind: 'squad', name: s.name, leader: s.leader, description: s.description || '', label: `создать squad «${s.name}» (лидер ${s.leader})` });
  }
  const want = squadMembers(s, lookup, unresolved);
  const existing = have?.members || [];
  for (const w of want.filter((x) => !existing.some((e) => e.id === x.id))) {
    steps.push({ kind: 'squad-add', squad: s.name, squadId: have?.id || '', memberId: w.id, type: w.type, role: w.role, label: `squad «${s.name}»: добавить ${w.name}` });
  }
  if (prune && have) {
    for (const e of existing.filter((x) => !want.some((w) => w.id === x.id))) {
      steps.push({ kind: 'squad-remove', squad: s.name, squadId: have.id, memberId: e.id, type: e.type || 'agent', label: `squad «${s.name}»: убрать ${e.id}` });
    }
  }
  return steps;
}

/** Что есть в workspace, но не в профиле (для отчёта; без prune не удаляется). */
function extraOf(desired, current, members) {
  const wantEmails = new Set((desired.members || []).map((m) => low(m.email)));
  const wantProjects = new Set((desired.projects || []).map((p) => low(p.title)));
  const wantSquads = new Set((desired.squads || []).map((s) => low(s.name)));
  return {
    members: desired.members ? members.filter((m) => m.email && !wantEmails.has(m.email)).map((m) => m.email) : [],
    projects: desired.projects ? (current.projects || []).map((p) => p.name || p.title).filter((t) => !wantProjects.has(low(t))) : [],
    squads: desired.squads ? (current.squads || []).map((s) => s.name).filter((n) => !wantSquads.has(low(n))) : [],
  };
}

/**
 * desired — `multica` профиля; current — { members, agents, projects: [{ id, name }], squads:
 * [{ id, name, members: [{ id, type }] }] }. Возвращает { steps, extra, unresolved }.
 * Участник squad без id в workspace (ещё не принял приглашение, агента нет) — в unresolved.
 */
export function planRoster(desired = {}, current = {}) {
  const unresolved = [];
  const members = current.members || [];
  const lookup = {
    byEmail: new Map(members.filter((m) => m.email).map((m) => [m.email, m])),
    agentByName: new Map((current.agents || []).map((a) => [low(a.name), a])),
  };
  const squads = new Map((current.squads || []).map((s) => [low(s.name), s]));
  const steps = [
    ...inviteSteps(desired, lookup.byEmail),
    ...projectSteps(desired, current),
    ...(desired.squads || []).flatMap((s) => squadSteps(s, squads.get(low(s.name)), lookup, desired, unresolved)),
  ];
  return { steps, unresolved, extra: extraOf(desired, current, members) };
}

/** Есть ли в профиле что приводить. */
export const hasRoster = (m = {}) => Boolean(m.members?.length || m.projects?.length || m.squads?.length);
