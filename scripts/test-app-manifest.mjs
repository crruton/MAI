/**
 * Манифест приложения витрины (E4.4): схема и проверка согласованы, пример верный, правила
 * (владелец-человек, Harbor и запрет latest, класс данных, группы, срок не дальше года, health).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { validateManifest, REQUIRED, DATA_CLASSES } from '../electron/lib/app-manifest.js';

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
const schema = JSON.parse(fs.readFileSync(path.join(root, 'infra/marketplace/app-manifest.schema.json'), 'utf8'));
const example = parseYaml(fs.readFileSync(path.join(root, 'infra/marketplace/mai-app.example.yaml'), 'utf8'));
const today = '2026-12-01';
const v = (patch, opts = {}) => validateManifest({ ...structuredClone(example), ...patch }, { today, ...opts });
const has = (errors, re) => errors.some((e) => re.test(e));

console.log('[1] схема и проверка согласованы');
check('обязательные поля совпадают', JSON.stringify([...schema.required].sort()) === JSON.stringify([...REQUIRED].sort()), `${schema.required} / ${REQUIRED}`);
check('классы данных совпадают', JSON.stringify(schema.properties.dataClass.enum) === JSON.stringify(DATA_CLASSES));
check('пример верный', validateManifest(example, { today }).length === 0, validateManifest(example, { today }).join('; '));

console.log('[2] правила');
const noOwner = structuredClone(example);
delete noOwner.owner;
check('нет владельца — ошибка', has(validateManifest(noOwner, { today }), /нет поля owner/));
check('владелец — адрес человека; замена — не он же', has(v({ owner: { email: 'бот' } }), /owner\.email/) && has(v({ owner: { email: 'a@b.cd', backup: 'a@b.cd' } }), /backup: не тот же/));
check('тег latest запрещён', has(v({ image: 'harbor.example.com/apps/x:latest' }), /latest запрещён/));
check('digest разрешён', v({ image: `harbor.example.com/apps/x@sha256:${'a'.repeat(64)}` }).length === 0);
check('образ не из Harbor организации — ошибка', has(v({}, { harbor: ['harbor.corp.example'] }), /не Harbor организации/) && v({}, { harbor: ['harbor.example.com'] }).length === 0);
check('образ без тега — ошибка', has(v({ image: 'harbor.example.com/apps/x' }), /image:/));
check('неизвестный класс данных', has(v({ dataClass: 'secret' }), /dataClass/));
check('restricted нельзя группе «для всех»', has(v({ dataClass: 'restricted' }), /restricted нельзя/) && v({ dataClass: 'restricted', access: { groups: ['finance'] } }).length === 0);
check('без групп — ошибка', has(v({ access: { groups: [] } }), /хотя бы одна группа/));
check('срок прошёл — ошибка', has(v({ expires: '2026-11-30' }), /уже прошёл/));
check('срок дальше года — ошибка', has(v({ expires: '2028-01-01' }), /не дальше года/));
check('health: путь и порт', has(v({ health: { path: 'healthz', port: 70000 } }), /health\.path/) && has(v({ health: { path: 'healthz', port: 70000 } }), /health\.port/));
check('лишнее поле — ошибка', has(v({ replicas: 3 }), /лишнее поле replicas/));
check('имя — для адреса и k8s', has(v({ name: 'Report_Builder' }), /name:/));

console.log('[3] CLI');
const ok = spawnSync(process.execPath, [path.join(root, 'scripts/app-manifest-check.mjs'), path.join(root, 'infra/marketplace/mai-app.example.yaml')], { encoding: 'utf8', env: { ...process.env, MAI_MANIFEST_TODAY: today } });
check('пример — код 0', ok.status === 0 && /верный/.test(ok.stdout), ok.stdout + ok.stderr);

console.log(`\napp-manifest: ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
