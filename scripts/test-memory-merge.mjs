/**
 * Общая память проекта в git (E2.9, ADR 0134): слияние веток не теряет записей — с правилом
 * union конфликта нет, без него MAI разбирает маркеры при чтении.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

process.env.MAI_DATA_DIR ||= fs.mkdtempSync(path.join(os.tmpdir(), 'mai-memmerge-data-'));
const { resolveConflicts, dedupeEntries, hasConflict, ensureMergeRule, cleanMemory, MERGE_RULE } = await import('../electron/lib/memory-merge.js');
const { readMemory } = await import('../electron/lib/skills.js');
const { saveMemory } = await import('../electron/lib/memory.js');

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

console.log('[1] разбор маркеров');
const conflict = ['# Память', '- общая', '<<<<<<< HEAD', '- запись A', '- общая поздняя', '=======', '- запись B', '- общая поздняя', '>>>>>>> feature', '- хвост'].join('\n');
const r = resolveConflicts(conflict);
check('обе стороны, без маркеров, повтор один раз', r.resolved === 1 && !hasConflict(r.text) && r.text === ['# Память', '- общая', '- запись A', '- общая поздняя', '- запись B', '- хвост'].join('\n'), r.text);
const diff3 = ['<<<<<<< ours', '- A', '||||||| base', '- старое', '=======', '- B', '>>>>>>> theirs'].join('\r\n');
check('diff3: база отброшена, CRLF понят', resolveConflicts(diff3).text === '- A\n- B', JSON.stringify(resolveConflicts(diff3).text));
check('незакрытый блок — строки не теряются', /- A/.test(resolveConflicts('<<<<<<< x\n- A\n=======\n- B').text) && /- B/.test(resolveConflicts('<<<<<<< x\n- A\n=======\n- B').text));
check('дубли записей списка — один раз, прочие строки как есть', dedupeEntries('- a\n\n- a\nтекст\nтекст') === '- a\n\nтекст\nтекст');
check('без конфликта — текст как есть', cleanMemory('- a\n- a') === '- a\n- a');

console.log('[2] правило в .gitattributes');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mai-memmerge-'));
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } });
check('не git-папка — правило не пишется', ensureMergeRule(tmp) === false && !fs.existsSync(path.join(tmp, '.gitattributes')));
const repo = (name, withRule) => {
  const dir = path.join(tmp, name);
  fs.mkdirSync(path.join(dir, '.mai-code'), { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(dir, '.gitattributes'), '*.sh text eol=lf\r\n');
  if (withRule) ensureMergeRule(dir);
  fs.writeFileSync(path.join(dir, '.mai-code', 'memory.md'), '# Память проекта\n\n- тесты через npm.cmd\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  git(dir, 'checkout', '-q', '-b', 'feature');
  fs.appendFileSync(path.join(dir, '.mai-code', 'memory.md'), '- миграции только через flyway\n');
  git(dir, 'commit', '-q', '-am', 'B');
  git(dir, 'checkout', '-q', 'main');
  fs.appendFileSync(path.join(dir, '.mai-code', 'memory.md'), '- ветки dev и main\n');
  git(dir, 'commit', '-q', '-am', 'A');
  return dir;
};
const a = repo('with-rule', true);
const attrs = fs.readFileSync(path.join(a, '.gitattributes'), 'utf8');
check('правило добавлено, старые строки и CRLF сохранены', attrs.includes(MERGE_RULE) && attrs.startsWith('*.sh text eol=lf\r\n') && /\r\n/.test(attrs.split(MERGE_RULE)[1] || ''), JSON.stringify(attrs));
check('повторно не дублируется', ensureMergeRule(a) === false && fs.readFileSync(path.join(a, '.gitattributes'), 'utf8').split(MERGE_RULE).length === 2);

console.log('[3] слияние веток');
const m1 = git(a, 'merge', '--no-edit', 'feature');
const mem1 = fs.readFileSync(path.join(a, '.mai-code', 'memory.md'), 'utf8');
check('с правилом union: без конфликта, обе записи', m1.status === 0 && /dev и main/.test(mem1) && /flyway/.test(mem1) && !hasConflict(mem1), m1.stdout + m1.stderr + mem1);
const b = repo('no-rule', false);
const m2 = git(b, 'merge', '--no-edit', 'feature');
const raw2 = fs.readFileSync(path.join(b, '.mai-code', 'memory.md'), 'utf8');
check('без правила git даёт конфликт', m2.status !== 0 && hasConflict(raw2), raw2);
const mem2 = readMemory(b);
check('MAI читает память без маркеров: обе записи, флаг конфликта', mem2.projectConflict === true && !hasConflict(mem2.project) && /dev и main/.test(mem2.project) && /flyway/.test(mem2.project) && /npm\.cmd/.test(mem2.project), mem2.project);

console.log('[4] сохранение памяти ставит правило');
const c = path.join(tmp, 'save');
fs.mkdirSync(c);
git(c, 'init', '-q');
saveMemory(c, { scope: 'project', content: '- запись\n' });
check('saveMemory(project) → правило union в .gitattributes', fs.readFileSync(path.join(c, '.gitattributes'), 'utf8').includes(MERGE_RULE));
saveMemory(c, { scope: 'global', content: '- глобальная\n' });
check('глобальная память правило не трогает', fs.readFileSync(path.join(c, '.gitattributes'), 'utf8').split(MERGE_RULE).length === 2);
fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\nmemory-merge: ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
