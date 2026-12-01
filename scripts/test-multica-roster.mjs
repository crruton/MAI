/**
 * Состав workspace Multica из профиля команды (E2.4, ADR 0136): проверка профиля, план
 * «текущее → профиль», аргументы CLI, применение с подменённым CLI.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.MAI_DATA_DIR ||= fs.mkdtempSync(path.join(os.tmpdir(), 'mai-roster-data-'));
const { validateRoster, planRoster, normalizeMembers, normalizeSquadMembers, inviteArgs, projectCreateArgs, squadCreateArgs, squadMemberAddArgs, squadMemberRemoveArgs, hasRoster } = await import('../electron/lib/multica-roster.js');
const { validateProfile } = await import('../electron/lib/team-profile.js');
const { applyRoster } = await import('../electron/lib/multica.js');

let pass = 0;
let fail = 0;
function check(name, cond, extra = '') {
  if (cond) {
    pass += 1;
    console.log(`  OK   ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${name} ${String(extra).slice(0, 300)}`);
  }
}

const desired = {
  workspaceId: 'ws1',
  members: [{ email: 'Anna@Example.com', role: 'admin' }, { email: 'bob@example.com' }, { email: 'new@example.com' }],
  projects: [{ title: 'MAI', description: 'код', lead: 'anna', repos: ['https://github.com/org/mai'] }, { title: 'Docs' }],
  squads: [
    { name: 'backend', leader: 'mai-dev', members: [{ agent: 'mai-dev' }, { member: 'anna@example.com', role: 'lead' }, { member: 'new@example.com' }] },
    { name: 'qa', leader: 'mai-qa', description: 'тесты', members: [{ agent: 'mai-qa' }] },
  ],
};

console.log('[1] профиль');
check('корректный состав — без ошибок', validateRoster(desired).length === 0 && validateProfile({ name: 't', multica: desired }).length === 0, JSON.stringify(validateProfile({ name: 't', multica: desired })));
const bad = validateRoster({ members: [{ email: 'не-почта', role: 'owner' }], projects: [{ repos: ['http://x'] }], squads: [{ name: 's', members: [{ agent: 'a', member: 'b@c.d' }] }], prune: 'да' });
check('ошибки: email, роль, title, repos, лидер, agent или member, prune', bad.length === 7, bad.join('; '));
check('лишнее поле multica отклоняется', validateProfile({ name: 't', multica: { token: 'x' } }).some((e) => /multica\.token/.test(e)));
check('hasRoster', hasRoster(desired) && !hasRoster({ workspaceId: 'ws1' }));

console.log('[2] план');
const current = {
  members: normalizeMembers({ members: [{ user_id: 'u-anna', email: 'anna@example.com', role: 'admin' }, { id: 'u-bob', user: { email: 'BOB@example.com' } }, { id: 'u-old', email: 'old@example.com' }] }),
  agents: [{ id: 'a-dev', name: 'mai-dev' }, { id: 'a-qa', name: 'MAI-QA' }],
  projects: [{ id: 'p1', name: 'MAI' }, { id: 'p9', name: 'Архив' }],
  squads: [{ id: 's-be', name: 'backend', members: normalizeSquadMembers([{ agent_id: 'a-dev' }, { member_id: 'u-old', type: 'member' }]) }],
};
const plan = planRoster(desired, current);
const kinds = plan.steps.map((s) => `${s.kind}:${s.email || s.title || s.name || s.memberId}`);
check('пригласить только нового; регистр email не важен', kinds.filter((k) => k.startsWith('invite')).join() === 'invite:new@example.com', kinds.join());
check('создать только недостающий проект', kinds.filter((k) => k.startsWith('project')).join() === 'project:Docs');
check('создать squad qa (лидер найден без учёта регистра)', kinds.includes('squad:qa'));
check('добавить anna в backend и агента в новый qa', plan.steps.some((s) => s.kind === 'squad-add' && s.squad === 'backend' && s.memberId === 'u-anna' && s.role === 'lead' && s.squadId === 's-be') && plan.steps.some((s) => s.kind === 'squad-add' && s.squad === 'qa' && s.memberId === 'a-qa' && s.squadId === ''));
check('приглашённый, но не вступивший — в unresolved', plan.unresolved.some((u) => /new@example\.com/.test(u) && /приглашение/.test(u)), plan.unresolved.join());
check('без prune лишний участник squad не удаляется', !plan.steps.some((s) => s.kind === 'squad-remove'));
check('лишние: участник, проект — в отчёте', plan.extra.members.join() === 'old@example.com' && plan.extra.projects.join() === 'Архив' && plan.extra.squads.length === 0, JSON.stringify(plan.extra));
const pruned = planRoster({ ...desired, prune: true }, current);
check('prune: лишний участник squad убирается', pruned.steps.some((s) => s.kind === 'squad-remove' && s.memberId === 'u-old' && s.type === 'member'));
check('нет агента-лидера — squad не создаётся, причина в unresolved', planRoster({ squads: [{ name: 'x', leader: 'nobody' }] }, current).unresolved.some((u) => /лидера «nobody»/.test(u)));
check('совпадает с профилем — шагов нет', planRoster({ members: [{ email: 'anna@example.com' }], projects: [{ title: 'mai' }] }, current).steps.length === 0);

console.log('[3] аргументы CLI');
const t = { workspaceId: 'ws1' };
check('invite с workspace и ролью', inviteArgs({ email: 'a@b.c', role: 'admin' }, t).join(' ') === '--workspace-id ws1 workspace member invite a@b.c ws1 --role admin');
check('project create с repo', projectCreateArgs({ title: 'MAI', repos: ['https://github.com/org/mai'] }, {}).join(' ') === 'project create --title MAI --output json --repo https://github.com/org/mai');
check('squad create с лидером', squadCreateArgs({ name: 'qa', leader: 'mai-qa' }, {}).join(' ') === 'squad create --name qa --leader mai-qa --output json');
check('squad member add/remove', squadMemberAddArgs({ squadId: 's1', memberId: 'u1', type: 'member', role: 'lead' }, {}).join(' ') === 'squad member add s1 --member-id u1 --type member --role lead --output json' && squadMemberRemoveArgs({ squadId: 's1', memberId: 'u1', type: 'agent' }, {}).join(' ') === 'squad member remove s1 --member-id u1 --type agent');

console.log('[4] применение с подменённым CLI');
const calls = [];
const cli = {
  run: (args) => {
    const line = args.join(' ');
    calls.push(line);
    if (/workspace member list/.test(line)) return JSON.stringify({ members: [{ user_id: 'u-anna', email: 'anna@example.com' }, { id: 'u-bob', email: 'bob@example.com' }] });
    if (/agent list/.test(line)) return JSON.stringify([{ id: 'a-dev', name: 'mai-dev' }, { id: 'a-qa', name: 'mai-qa' }]);
    if (/project list/.test(line)) return JSON.stringify([{ id: 'p1', title: 'MAI' }]);
    if (/squad list/.test(line)) return JSON.stringify([{ id: 's-be', name: 'backend' }]);
    if (/squad member list/.test(line)) return JSON.stringify([{ agent_id: 'a-dev' }]);
    if (/squad create/.test(line)) return JSON.stringify({ id: 's-qa-new' });
    return '{}';
  },
};
const dry = applyRoster(desired, { target: t, cli });
check('dryRun: только чтение', dry.ok && dry.steps.length > 0 && !calls.some((c) => / (invite|create|add) /.test(c)), calls.join('\n'));
calls.length = 0;
const res = applyRoster(desired, { target: t, cli, dryRun: false });
check('применено: приглашение, проект, squad, участники', res.ok && res.applied.length === res.steps.length && calls.some((c) => c.includes('workspace member invite new@example.com')) && calls.some((c) => c.includes('project create --title Docs')) && calls.some((c) => c.includes('squad create --name qa')), JSON.stringify(res));
check('участник нового squad — по id из ответа create', calls.some((c) => c.includes('squad member add s-qa-new --member-id a-qa --type agent')), calls.join('\n'));
check('сообщение: выполнено и не найдено', /выполнено \d+ из \d+/.test(res.message) && /не найдено 1/.test(res.message), res.message);
const broken = applyRoster(desired, { cli: { run: () => { throw new Error('сервер недоступен'); } } });
check('CLI недоступен — понятная ошибка, без шагов', !broken.ok && /состав workspace не прочитан: сервер недоступен/.test(broken.error));

console.log(`\nmultica-roster: ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
