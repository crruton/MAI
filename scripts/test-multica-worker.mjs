/**
 * MAI как исполнитель задач Multica (E2.6, ADR 0139): выбор задач агента, статусы и комментарии,
 * задача агенту, итог, сбой → blocked, гонка воркеров, dry-run. CLI Multica и `mai -p` подменены.
 */
import { workerListArgs, normalizeIssues, workerPrompt, resultComment, runWorkerOnce, formatReport } from '../electron/lib/multica-worker.js';

let pass = 0;
let fail = 0;
function check(name, cond, extra = '') {
  if (cond) {
    pass += 1;
    console.log(`  OK   ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${name} ${String(extra).slice(0, 400)}`);
  }
}

console.log('[1] разбор и тексты');
check('список: агент, статус todo, JSON, workspace и проект', workerListArgs('mai-dev', { limit: 5 }, { workspaceId: 'ws', projectId: 'p1' }).join(' ') === '--workspace-id ws issue list --output json --assignee mai-dev --status todo --limit 5 --project p1');
let threw = '';
try {
  workerListArgs('');
} catch (err) {
  threw = err.message;
}
check('без агента — ошибка', /агент/.test(threw));
check('задачи: id, ключ, описание', JSON.stringify(normalizeIssues({ issues: [{ id: 'u1', identifier: 'MAI-7', title: 't', description: 'd', status: 'todo' }, { title: 'без id' }] })) === JSON.stringify([{ id: 'u1', key: 'MAI-7', title: 't', description: 'd', status: 'todo' }]));
const prompt = workerPrompt({ id: 'u1', key: 'MAI-7', title: 'Починить экспорт', description: 'CSV ломается на запятых' }, [{ author: 'Анна', content: 'кавычки тоже' }]);
check('задача агенту: ключ, описание, комментарии, требование отчёта', /MAI-7: Починить экспорт/.test(prompt) && /CSV ломается/.test(prompt) && /Анна: кавычки тоже/.test(prompt) && /чем проверено/.test(prompt));
check('итог: готово с сессией и токенами', /готово, нужна проверка человеком/.test(resultComment({ ok: true, result: 'сделано', session: 's1', usage: { input: 10, output: 5 }, durationMs: 4200 })) && /сессия MAI: s1 · токенов: 15 · время: 4 с/.test(resultComment({ ok: true, result: 'x', session: 's1', usage: { input: 10, output: 5 }, durationMs: 4200 })));
check('итог: сбой с причиной, длинный ответ обрезан', /заблокировано[\s\S]*Не выполнено: нет ключа/.test(resultComment({ ok: false, error: 'нет ключа' })) && /…\(обрезано\)/.test(resultComment({ ok: true, result: 'я'.repeat(7000) })));

console.log('[2] проход воркера');
const remote = [
  { id: 'u1', identifier: 'MAI-1', title: 'Задача 1', description: 'сделай A', status: 'todo' },
  { id: 'u2', identifier: 'MAI-2', title: 'Задача 2', description: 'сделай B', status: 'todo' },
  { id: 'u3', identifier: 'MAI-3', title: 'Задача 3', description: 'сделай C', status: 'todo' },
];
function fakeCli({ busy = [] } = {}) {
  const calls = [];
  const exec = (args) => {
    const line = args.join(' ');
    calls.push(line);
    if (/issue list/.test(line)) return `Fetched\n${JSON.stringify({ issues: remote })}`;
    if (/comment list u1/.test(line)) return JSON.stringify([{ author_name: 'Анна', content: 'учти кодировку' }]);
    if (/comment list/.test(line)) return '[]';
    if (/issue status (u\d) in_progress/.test(line) && busy.includes(/issue status (u\d)/.exec(line)[1])) throw new Error('409 conflict: уже в работе');
    return '{}';
  };
  return { exec, calls };
}
const prompts = [];
const okMai = async (p, opts) => {
  prompts.push({ p, opts });
  return { ok: true, result: 'Сделано: export.js; npm test — ok', session: 's-1', usage: { input: 100, output: 20 } };
};
let cli = fakeCli();
let r = await runWorkerOnce({ agent: 'mai-dev', projectDir: '/proj', exec: cli.exec, runMai: okMai, maxTasks: 2, allow: ['run_shell(npm test*)'] });
check('взято 2 из 3 (max), обе на ревью', r.taken.join() === 'MAI-1,MAI-2' && r.done.join() === 'MAI-1,MAI-2' && !r.blocked.length, JSON.stringify(r));
const order = cli.calls.filter((c) => /u1/.test(c)).map((c) => c.replace(/--content [\s\S]*/, '--content …'));
check('порядок для задачи: in_progress → комментарии → «взял» → итог → in_review', /issue status u1 in_progress/.test(order[0]) && /comment list u1/.test(order[1]) && /comment add u1/.test(order[2]) && /comment add u1/.test(order[3]) && /issue status u1 in_review/.test(order[4]), order.join('\n'));
check('mai получил задачу с комментарием, папку, режим dontAsk и allow', /учти кодировку/.test(prompts[0].p) && prompts[0].opts.cwd === '/proj' && prompts[0].opts.mode === 'dontAsk' && prompts[0].opts.allow.join() === 'run_shell(npm test*)');
check('итог в комментарии', cli.calls.some((c) => /comment add u1 --content \*\*MAI · готово[\s\S]*npm test — ok/.test(c)));
check('отчёт', formatReport(r) === 'Multica → MAI: взято 2, на ревью 2, заблокировано 0');

cli = fakeCli();
r = await runWorkerOnce({ agent: 'mai-dev', projectDir: '/proj', exec: cli.exec, runMai: async () => ({ ok: false, error: 'модель недоступна' }) });
check('сбой mai → blocked с причиной', r.blocked.join() === 'MAI-1' && cli.calls.some((c) => /issue status u1 blocked/.test(c)) && cli.calls.some((c) => /Не выполнено: модель недоступна/.test(c)));
cli = fakeCli();
r = await runWorkerOnce({ agent: 'mai-dev', projectDir: '/proj', exec: cli.exec, runMai: async () => { throw new Error('spawn ENOENT'); } });
check('исключение запуска → blocked', r.blocked.join() === 'MAI-1' && cli.calls.some((c) => /spawn ENOENT/.test(c)));

cli = fakeCli({ busy: ['u1'] });
r = await runWorkerOnce({ agent: 'mai-dev', projectDir: '/proj', exec: cli.exec, runMai: okMai });
check('задачу взял другой воркер — пропуск, берётся следующая', r.skipped.length === 1 && /MAI-1/.test(r.skipped[0]) && r.taken.join() === 'MAI-2' && !cli.calls.some((c) => /comment add u1/.test(c)));

cli = fakeCli();
r = await runWorkerOnce({ agent: 'mai-dev', projectDir: '/proj', exec: cli.exec, runMai: okMai, dryRun: true, maxTasks: 3 });
check('dry-run: только список, без статусов и комментариев', r.taken.length === 3 && cli.calls.length === 1 && /к выполнению 3/.test(formatReport(r, { dryRun: true })));

let bypass = '';
try {
  await runWorkerOnce({ agent: 'a', projectDir: '/p', exec: () => '[]', runMai: okMai, mode: 'bypass' });
} catch (err) {
  bypass = err.message;
}
check('режим bypass воркеру не дан', /bypass воркеру не дан/.test(bypass));

console.log(`\nmultica-worker: ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
