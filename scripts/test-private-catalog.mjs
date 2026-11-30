/**
 * Приватный каталог (E1.13): шаблон проходит проверку каталога, а MAI подключает репозиторий,
 * созданный из шаблона, по адресу git — видит пакет и ставит навык.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkCatalog } from '../electron/lib/catalog-check.js';
import { normalizeMarketplace, refreshMarketplace, readCatalog, installFromMarketplace, isGitSource } from '../electron/lib/marketplace.js';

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

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const template = path.join(root, 'templates', 'private-catalog');

console.log('[1] шаблон');
const res = checkCatalog(template, { env: {} });
check('проверка каталога: 1 пакет, 1 навык, без ошибок', res.errors.length === 0 && res.packages === 1 && res.skills === 1, res.errors.join('; '));
for (const f of ['README.md', '.gitlab-ci.yml', '.github/workflows/catalog-check.yml', 'catalog/catalog-policy.json']) check(`есть ${f}`, fs.existsSync(path.join(template, f)));
check('CI проверяет тем же скриптом MAI', /scripts\/catalog-check\.mjs \./.test(fs.readFileSync(path.join(template, '.gitlab-ci.yml'), 'utf8')) && /scripts\/catalog-check\.mjs \./.test(fs.readFileSync(path.join(template, '.github/workflows/catalog-check.yml'), 'utf8')));
const cli = spawnSync(process.execPath, [path.join(root, 'scripts', 'catalog-check.mjs'), template], { encoding: 'utf8' });
check('CLI catalog-check: код 0 и итог', cli.status === 0 && /пакетов 1, навыков 1, ошибок 0/.test(cli.stdout), cli.stdout + cli.stderr);

console.log('[2] секрет в приватном каталоге не проходит');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mai-private-catalog-'));
const work = path.join(tmp, 'work');
fs.cpSync(template, work, { recursive: true });
const skill = path.join(work, 'catalog', 'org-example', 'skills', 'org-example', 'SKILL.md');
const clean = fs.readFileSync(skill, 'utf8');
fs.writeFileSync(skill, `${clean}\nТокен: ghp_${'a'.repeat(36)}\n`);
const bad = spawnSync(process.execPath, [path.join(root, 'scripts', 'catalog-check.mjs'), work], { encoding: 'utf8' });
check('токен → ошибка и код 1', bad.status === 1 && /ошибка/.test(bad.stdout), bad.stdout);
fs.writeFileSync(skill, clean);

console.log('[3] MAI подключает каталог по адресу git');
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } });
git(work, 'init', '-q', '-b', 'main');
git(work, 'add', '-A');
git(work, 'commit', '-q', '-m', 'init');
const bare = path.join(tmp, 'mai-skills.git');
git(tmp, 'clone', '-q', '--bare', work, bare);
const market = normalizeMarketplace({ url: bare });
check('адрес репозитория — источник git', isGitSource(market.url) && market.name === 'mai-skills', JSON.stringify(market));
const dataDir = path.join(tmp, 'data');
let ok = false;
try {
  ok = refreshMarketplace(market, dataDir).ok;
} catch (err) {
  console.log(err.message);
}
check('каталог склонирован', ok);
const cat = readCatalog(market, dataDir);
check('пакет org-example виден в каталоге', cat.packages.length === 1 && cat.packages[0].name === 'org-example' && cat.packages[0].version === '1.0.0', JSON.stringify(cat));
let installed = null;
try {
  installed = installFromMarketplace({ market, name: 'org-example', dataDir });
} catch (err) {
  console.log(err.message);
}
check('навык установлен из приватного каталога', installed?.package?.name === 'org-example' && installed.origin.marketplace === 'mai-skills', JSON.stringify(installed));
fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\nprivate-catalog: ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
