/**
 * Статусы и комментарии Multica ↔ OpenSpec в обе стороны (E2.5, ADR 0135): пометки «в работе»,
 * «на ревью», «переоткрыта» в tasks.md без смены id задач, файл комментариев, отправка
 * `> @multica:` комментарием. CLI Multica подменяется.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.MAI_DATA_DIR ||= fs.mkdtempSync(path.join(os.tmpdir(), 'mai-os2way-data-'));
const { listChanges, taskMarker, splitStatusNote, plannedState, applyTaskStates, taskStatesFromIssues, renderCommentsFile, markSent } = await import('../electron/lib/openspec.js');
const { issueCommentListArgs, issueCommentAddArgs } = await import('../electron/lib/multica-target.js');
const { pullStatuses, syncOpenSpec } = await import('../electron/lib/multica.js');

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

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mai-os2way-'));
const tasksFile = path.join(dir, 'openspec', 'changes', 'auth', 'tasks.md');
fs.mkdirSync(path.dirname(tasksFile), { recursive: true });
fs.writeFileSync(tasksFile, '# Задачи\r\n\r\n- [ ] 1.1 Вход через Keycloak\r\n- [ ] 1.2 Роли из токена\r\n  > @multica: нужен тестовый realm\r\n- [x] 1.3 Выход\r\n- [ ] 1.4 Аудит входа\r\n', 'utf8');
const tasks = () => listChanges(dir)[0].tasks;
const ids = Object.fromEntries(tasks().map((t) => [t.text.slice(0, 3), t.id]));

console.log('[1] пометка не меняет id задачи');
check('отрезается при разборе', JSON.stringify(splitStatusNote('1.1 Вход · _Multica: в работе (MAI-1)_')) === JSON.stringify({ text: '1.1 Вход', note: 'в работе (MAI-1)' }));
check('без пометки — как есть', splitStatusNote('1.1 Вход').note === '');
check('исходящий комментарий найден под задачей', JSON.stringify(tasks()[1].outgoing) === JSON.stringify([{ line: 5, text: 'нужен тестовый realm' }]), JSON.stringify(tasks()[1]));

console.log('[2] что показать');
const t = (done = false) => ({ done, note: '' });
check('in_progress → «в работе»', plannedState(t(), { status: 'in_progress', issue: 'MAI-1' }).note === 'в работе (MAI-1)');
check('in_review → «на ревью», blocked → «заблокирована»', plannedState(t(), { status: 'in_review', issue: 'K' }).note === 'на ревью (K)' && plannedState(t(), { status: 'blocked', issue: 'K' }).note === 'заблокирована (K)');
check('done → галочка, без пометки', JSON.stringify(plannedState(t(), { status: 'Done' })) === JSON.stringify({ done: true, note: '' }));
check('todo — без пометки', plannedState(t(), { status: 'todo' }).note === '');
check('локально [x], в Multica снова в работе → «переоткрыта», галочка не снимается (ADR 0089)', JSON.stringify(plannedState(t(true), { status: 'in_progress', issue: 'MAI-3' })) === JSON.stringify({ done: true, note: 'переоткрыта в Multica: в работе (MAI-3)' }));
check('отменена', plannedState(t(), { status: 'cancelled', issue: 'K' }).note === 'отменена (K)');
check('комментарии — счётчиком', plannedState(t(), { status: 'todo', issue: 'K', comments: 2 }).note === 'открыта (K), комментариев 2' && plannedState(t(), { status: 'in_progress', issue: 'K', comments: 1 }).note === 'в работе (K), комментариев 1');

console.log('[3] запись в tasks.md');
const issue = (key, status, id) => ({ id: key.toLowerCase(), key, status, description: `…\n${taskMarker('auth', id)}` });
const states = taskStatesFromIssues([issue('MAI-1', 'in_progress', ids['1.1']), issue('MAI-2', 'in_review', ids['1.2']), issue('MAI-3', 'todo', ids['1.3']), issue('MAI-4', 'done', ids['1.4'])], new Map([['mai-2', [{}, {}]]]));
const r1 = applyTaskStates(dir, states);
const after = fs.readFileSync(tasksFile, 'utf8');
check('пометки и галочка записаны', /1\.1 Вход через Keycloak · _Multica: в работе \(MAI-1\)_\r\n/.test(after) && /1\.2 Роли из токена · _Multica: на ревью \(MAI-2\), комментариев 2_/.test(after) && /- \[x\] 1\.4 Аудит входа\r\n/.test(after), after);
check('переоткрытие видно, [x] на месте', /- \[x\] 1\.3 Выход · _Multica: переоткрыта в Multica: todo \(MAI-3\)_/.test(after) && r1.reopened.length === 1, after);
check('CRLF сохранён, исходящий комментарий не тронут', !/[^\r]\n/.test(after) && /> @multica: нужен тестовый realm/.test(after));
check('id задач не изменились', JSON.stringify(tasks().map((x) => x.id)) === JSON.stringify(Object.values(ids)), JSON.stringify(tasks().map((x) => x.id)));
const r2 = applyTaskStates(dir, states);
check('повторный запуск ничего не меняет', r2.marked.length === 0 && r2.noted.length === 0 && r2.already.length === 4 && fs.readFileSync(tasksFile, 'utf8') === after);
applyTaskStates(dir, taskStatesFromIssues([issue('MAI-1', 'todo', ids['1.1'])]));
check('статус вернулся в todo — пометка снята', /- \[ \] 1\.1 Вход через Keycloak\r\n/.test(fs.readFileSync(tasksFile, 'utf8')));

console.log('[4] комментарии');
const md = renderCommentsFile('auth', [{ task: '1.2 Роли из токена', issue: 'MAI-2', comments: [{ author: 'Анна', created_at: '2026-12-01T10:15:00Z', content: 'Realm поднят\nпроверь' }] }, { task: 'пусто', issue: 'X', comments: [] }]);
check('файл: раздел на задачу, автор и время, многострочный текст', /## 1\.2 Роли из токена \(MAI-2\)/.test(md) && /\*\*Анна\*\*, 2026-12-01 10:15: Realm поднят\n {2}проверь/.test(md) && !/## пусто/.test(md), md);
check('отправленный помечен ✓, CRLF цел', markSent('a\r\n  > @multica: текст\r\n', [2]) === 'a\r\n  > @multica ✓ текст\r\n');
check('CLI: comment list/add с workspace; обратный слэш удвоен', issueCommentListArgs('u1', { workspaceId: 'ws' }).join(' ') === '--workspace-id ws issue comment list u1 --output json --compact' && issueCommentAddArgs('u1', 'C:\\path').at(-1) === 'C:\\\\path');
let threw = false;
try {
  issueCommentAddArgs('u1', '   ');
} catch {
  threw = true;
}
check('пустой комментарий не отправляется', threw);

console.log('[5] сквозной прогон с подменённым CLI');
const calls = [];
const remote = [issue('MAI-1', 'in_progress', ids['1.1']), issue('MAI-2', 'in_review', ids['1.2'])].map((i) => ({ ...i, title: 't', identifier: i.key }));
const cli = {
  run: (args) => {
    calls.push(args.join(' '));
    if (args.includes('list') && args.includes('comment')) return JSON.stringify(args.includes('mai-2') ? [{ author_name: 'Анна', created_at: '2026-12-01T10:15:00Z', content: 'Realm поднят' }] : []);
    if (args.includes('list')) return JSON.stringify(remote);
    return '{}';
  },
};
const pull = pullStatuses(dir, { cli });
const cfile = path.join(path.dirname(tasksFile), 'multica-comments.md');
check('pull: пометки и файл комментариев', pull.ok && pull.commentFiles.length === 1 && /Realm поднят/.test(fs.readFileSync(cfile, 'utf8')) && /пометок/.test(pull.message), JSON.stringify(pull));
check('pull: комментарии запрошены только у открытых задач с маркером', calls.filter((c) => c.includes('comment list')).length === 2);
calls.length = 0;
const push = syncOpenSpec(dir, {}, { cli });
const finalText = fs.readFileSync(tasksFile, 'utf8');
check('sync: комментарий ушёл в задачу MAI-2 и помечен ✓', push.commented === 1 && calls.some((c) => c === 'issue comment add mai-2 --content нужен тестовый realm') && /> @multica ✓ нужен тестовый realm/.test(finalText), JSON.stringify({ push, calls }));
check('sync: заголовки задач без пометок статуса', calls.filter((c) => c.startsWith('issue update')).every((c) => !/Multica:/.test(c)), calls.join('\n'));
calls.length = 0;
syncOpenSpec(dir, {}, { cli });
check('повторный sync не шлёт комментарий второй раз', !calls.some((c) => c.includes('comment add')));
fs.rmSync(dir, { recursive: true, force: true });

console.log(`\nopenspec-multica-sync: ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
