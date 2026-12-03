/**
 * Скан качества доски (electron/lib/boards.js → scanQuality): дубли артефактов и навыков,
 * повторы и противоречия AGENTS.md, коллизии инструментов плагинов, повторяющиеся ошибки,
 * битые ссылки задач, сохранение «игнорировано» между сканами.
 * Запуск: npx electron scripts/test-boards-quality.mjs (dataDir — app.getPath('userData')).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import { finishCoverage } from './lib/electron-test-coverage.mjs';

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'mai-quality-'));
app.setPath('userData', path.join(sandbox, 'data'));
const project = path.join(sandbox, 'project');
fs.mkdirSync(project, { recursive: true });

const { scanQuality, loadBoards, saveBoards } = await import('../electron/lib/boards.js');
const { writeArtifact } = await import('../electron/lib/artifacts.js');

let pass = 0;
let fail = 0;
function check(name, cond, extra = '') {
  if (cond) pass += 1;
  else fail += 1;
  console.log(`  ${cond ? 'OK  ' : 'FAIL'} ${name}${cond || !extra ? '' : ` — ${extra}`}`);
}

const long = (topic) => `${topic} `.repeat(4) + 'Документ описывает модуль оплаты, очередь событий, повторные попытки, журнал аудита и права доступа к отчётам.';
writeArtifact(project, { kind: 'note', name: 'Оплата', content: long('оплата') });
writeArtifact(project, { id: 'note:oplata-2', kind: 'note', name: 'оплата ', content: long('оплата') });
writeArtifact(project, { kind: 'adr', name: 'Оплата', content: long('оплата') });
writeArtifact(project, { kind: 'note', name: 'Короткая', content: 'коротко' });
writeArtifact(project, { id: 'agents:project', kind: 'agents', name: 'AGENTS.md проекта', content: '# Правила\nВсегда пиши тесты к новому коду.\nКоммить только в ветку dev.\nAlways run lint before commit.\nNever push to the main branch.\n' });
writeArtifact(project, { id: 'agents:global', kind: 'agents', name: 'AGENTS.md глобальный', content: 'Никогда пиши тесты к новому коду.\nКоммить только в ветку dev!\nNever run lint before commit.\nNever push to the main branch.\n' });

const skill = (root, name, body) => {
  fs.mkdirSync(path.join(root, name), { recursive: true });
  fs.writeFileSync(path.join(root, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name}\n---\n${body}\n`);
};
const projectSkills = path.join(project, '.mai-code', 'skills');
const globalSkills = path.join(app.getPath('userData'), 'skills');
const skillText = 'Собери отчёт по задачам спринта: статусы, блокеры, риски, следующие шаги и ответственные.';
skill(projectSkills, 'report', skillText);
skill(globalSkills, 'report', 'Другой текст навыка без совпадений.');
skill(projectSkills, 'sprint-report', skillText);

fs.writeFileSync(path.join(app.getPath('userData'), 'errors.json'), JSON.stringify([
  { at: '1', message: 'ECONNRESET провайдера' },
  { at: '2', message: 'ECONNRESET провайдера' },
  { at: '3', message: 'единичная ошибка' },
  { at: '4', message: '' },
]));

const boards = loadBoards(project);
boards.delivery.tasks = [{ id: 't1', title: 'Задача', links: { artifacts: ['note:net-takogo', 'note:oplata'] } }];
saveBoards(project, boards);

const tool = (name) => ({ schema: { function: { name } } });
const loadPlugins = async () => ({ tools: [tool('lint'), tool('lint'), tool('format'), { schema: {} }] });

console.log('[1] Скан находит проблемы');
const first = await scanQuality(project, { loadPlugins });
const types = (type) => first.issues.filter((i) => i.type === type);
check('дубль имени в одном типе (регистр и пробелы не важны), не между типами', types('duplicate-name').length === 1 && types('duplicate-name')[0].related.length === 2, JSON.stringify(types('duplicate-name')));
check('похожее содержимое — только в одном типе', types('duplicate-content').length === 1 && types('duplicate-content')[0].score >= 0.82, JSON.stringify(types('duplicate-content').map((i) => i.title)));
check('навык с одним именем в проекте и глобально — конфликт', types('skill-conflict').some((i) => i.artifactId === 'skill:report'));
check('навыки с разными именами и одним текстом — дубль', types('skill-duplicate').length === 1, JSON.stringify(types('skill-duplicate').map((i) => i.title)));
check('AGENTS.md: одинаковая строка (без точки в конце) — повтор', types('agents-duplicate')[0]?.detail === 'коммить только в ветку dev\nnever push to the main branch');
check('AGENTS.md: «всегда» ↔ «никогда» — противоречие', types('agents-conflict')[0]?.detail.includes('↔ никогда пиши тесты к новому коду'));
check('AGENTS.md: always ↔ never — противоречие; совпадающий запрет — не противоречие', types('agents-conflict')[0]?.detail.includes('↔ never run lint before commit') && !types('agents-conflict')[0]?.detail.includes('always push'));
check('инструмент двух плагинов — коллизия', types('plugin-conflict').length === 1 && types('plugin-conflict')[0].title.includes('lint'));
check('повторяющаяся ошибка — одна находка, единичная и пустая — нет', types('agent-error').length === 1 && types('agent-error')[0].related.length === 2);
check('битая ссылка задачи — только на отсутствующий артефакт', types('broken-link').length === 1 && types('broken-link')[0].detail === 'note:net-takogo');
check('сводка по важности', first.summary.total === first.issues.length && first.summary.error >= 4 && first.summary.warn >= 4 && first.summary.open === first.issues.length);
check('результат сохранён в доске', loadBoards(project).quality.issues.length === first.issues.length && Boolean(first.scannedAt));

console.log('\n[2] «Игнорировано» переживает повторный скан');
const saved = loadBoards(project);
const ignoredId = saved.quality.issues.find((i) => i.type === 'agent-error').id;
saved.quality.issues = saved.quality.issues.map((i) => (i.id === ignoredId ? { ...i, status: 'ignored' } : i));
saveBoards(project, saved);
const second = await scanQuality(project, { loadPlugins });
check('та же находка снова «ignored»', second.issues.find((i) => i.id === ignoredId)?.status === 'ignored');
check('открытых на одну меньше', second.summary.open === second.summary.total - 1);

console.log('\n[3] Плагины не загрузились — скан не падает');
const third = await scanQuality(project, { loadPlugins: async () => { throw new Error('нет плагинов'); } });
check('без находок о плагинах, остальное на месте', !third.issues.some((i) => i.type === 'plugin-conflict') && third.issues.some((i) => i.type === 'broken-link'));

console.log('\n[4] Связи C2/C3: компонент поднимается до контейнера, повторы и петли схлопываются');
const arch = loadBoards(project);
arch.architecture.model = {
  system: { name: 'Магазин' },
  containers: [
    { id: 'web', name: 'Web', tech: 'React' },
    { id: 'api', name: 'API', tech: 'Node' },
    { id: 'db', name: 'База', tech: 'PostgreSQL' },
  ],
  components: [
    { id: 'cart', name: 'Корзина', container: 'web' },
    { id: 'orders', name: 'Заказы', container: 'api' },
    { id: 'pay', name: 'Оплата', container: 'api' },
  ],
  relations: [
    { from: 'cart', to: 'orders', label: 'создаёт заказ', tech: 'HTTP' },
    { from: 'cart', to: 'pay', label: 'создаёт заказ', tech: 'HTTP' },
    { from: 'web', to: 'api', label: 'читает каталог', tech: 'HTTP' },
    { from: 'orders', to: 'pay', label: 'списывает' },
    { from: 'api', to: 'db', label: 'пишет "заказы"', tech: 'SQL' },
    { from: 'ghost', to: 'api', label: 'неизвестный' },
  ],
};
saveBoards(project, arch);
const { generateViews } = await import('../electron/lib/boards.js');
const views = generateViews(project).views;
const rels = (puml) => puml.split('\n').filter((l) => l.startsWith('Rel('));
const c2 = rels(views.c2.puml);
check('C2: связи компонентов подняты и слиты с контейнерными, подписи без повторов', c2.some((l) => l.includes('"создаёт заказ, читает каталог", "HTTP"')), c2.join(' | '));
check('C2: связь внутри контейнера и с неизвестным элементом не рисуется', c2.length === 2, c2.join(' | '));
check('C2: кавычки в подписи заменены', c2.some((l) => l.includes("пишет 'заказы'") && l.endsWith('"SQL")')), c2.join(' | '));
const c3 = rels(views.c3.puml);
check('C3: связи между компонентами без подъёма, без технологии — без четвёртого поля', c3.length === 3 && c3.some((l) => l.endsWith('"списывает")')), c3.join(' | '));

console.log(`\nboards-quality: ${pass} OK, ${fail} FAIL`);
await finishCoverage();
try {
  fs.rmSync(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
} catch {
  /* временная папка останется — на результат не влияет */
}
app.exit(fail ? 1 : 0);
