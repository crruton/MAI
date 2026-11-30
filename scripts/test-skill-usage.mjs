/**
 * Использование навыков (E1.12, ADR 0133): загрузки агентом, вызовы /навык, исход, «мёртвые»
 * и вызванные, но не найденные навыки.
 */
import { sessionUsage, skillUsage } from '../electron/lib/skill-usage.js';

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

const load = (id, name, extra = {}) => ({ id, type: 'function', function: { name: 'load_skill', arguments: JSON.stringify({ name, ...extra }) } });
const now = Date.parse('2026-12-01T12:00:00Z');
const day = (n) => new Date(now - n * 86_400_000).toISOString();
const skills = [{ name: 'tdd', scope: 'global' }, { name: 'to-mr', scope: 'project' }, { name: 'grilling', scope: 'global' }, { name: 'Diagnosing-Bugs', scope: 'package' }];

const s1 = {
  id: 'a',
  updatedAt: day(1),
  run: { status: 'ok' },
  messages: [
    { role: 'user', content: '/tdd добавь тест', display: '/tdd добавь тест' },
    { role: 'assistant', tool_calls: [load('c1', 'TDD'), load('c2', 'tdd', { file: 'references/x.md' })] },
    { role: 'tool', tool_call_id: 'c1', content: '# tdd\n...' },
    { role: 'tool', tool_call_id: 'c2', content: 'файл' },
    { role: 'assistant', tool_calls: [load('c3', 'old-skill')] },
    { role: 'tool', tool_call_id: 'c3', content: 'Навык «old-skill» не найден. Доступны: tdd' },
    { role: 'user', content: '/compact' },
  ],
};
const s2 = { id: 'b', updatedAt: day(3), run: { status: 'error' }, messages: [{ role: 'assistant', tool_calls: [load('d1', 'tdd'), load('d2', 'diagnosing-bugs')] }, { role: 'tool', tool_call_id: 'd1', content: 'ok' }] };
const old = { id: 'c', updatedAt: day(60), messages: [{ role: 'assistant', tool_calls: [load('e1', 'grilling')] }] };

console.log('[1] одна сессия');
const known = new Set(skills.map((s) => s.name.toLowerCase()));
const u1 = sessionUsage(s1, known);
check('загрузка агентом и вызов /навык; файл навыка — не загрузка; /compact — не навык', u1.length === 3 && u1.filter((u) => u.skill === 'tdd').length === 2 && u1.some((u) => u.by === 'user'), JSON.stringify(u1));
check('«не найден» — неуспешная загрузка', u1.find((u) => u.skill === 'old-skill').ok === false);
check('аргументы-объект тоже читаются', sessionUsage({ messages: [{ role: 'assistant', tool_calls: [{ id: 'x', function: { name: 'load_skill', arguments: { name: 'tdd' } } }] }] }).length === 1);
check('битые аргументы не роняют подсчёт', sessionUsage({ messages: [{ role: 'assistant', tool_calls: [{ id: 'x', function: { name: 'load_skill', arguments: '{битый' } }] }] }).length === 0);

console.log('[2] сводка за 30 дней');
const r = skillUsage({ sessions: [s1, s2, old], skills, days: 30, now });
const tdd = r.used.find((s) => s.name === 'tdd');
check('tdd: агент 2, вручную 1, чатов 2, один прогон с ошибкой', tdd.loads === 2 && tdd.byUser === 1 && tdd.sessions === 2 && tdd.failedRuns === 1, JSON.stringify(tdd));
check('регистр имени не важен (Diagnosing-Bugs)', r.used.some((s) => s.name === 'diagnosing-bugs' && s.available));
check('мёртвые: доступны, но не использовались за период (grilling — только 60 дней назад)', r.dead.map((s) => s.name).join() === 'grilling,to-mr', JSON.stringify(r.dead));
check('вызван, но не найден: old-skill', r.missing.join() === 'old-skill' && r.used.find((s) => s.name === 'old-skill').notFound === 1);
check('сортировка — по числу использований', r.used[0].name === 'tdd');
check('последнее использование — дата свежей сессии', tdd.lastAt === day(1));
check('без сессий — все навыки мёртвые', skillUsage({ skills, now }).dead.length === 4);

console.log(`\nskill-usage: ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
