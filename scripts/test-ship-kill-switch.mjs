/**
 * MAI Ship: kill-switch (E3.B5) — переменная MAI_SHIP_DISABLED, enabled: false в ship.yaml,
 * метка ship::paused; одинаковые значения флага в JS и в правиле CI-шаблона.
 */
import fs from 'node:fs';
import { flagOn, shipOff, PAUSED_LABEL } from '../electron/lib/ship/kill-switch.js';
import { LABELS } from '../electron/lib/ship/approve.js';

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

console.log('[1] флаг MAI_SHIP_DISABLED');
for (const v of ['true', 'TRUE', ' True ', '1', 'yes', 'on', 'ON']) check(`«${v}» — выключено`, flagOn(v));
for (const v of ['', 'false', '0', 'no', 'off', 'disabled', undefined, null]) check(`«${v}» — не выключено`, !flagOn(v));

console.log('[2] источник и порядок');
let r = shipOff({ env: { MAI_SHIP_DISABLED: '1' }, shipCfg: { enabled: false }, labels: [PAUSED_LABEL] });
check('переменная важнее ship.yaml и метки', r.off && r.source === 'variable' && /MAI_SHIP_DISABLED/.test(r.reason), JSON.stringify(r));
r = shipOff({ shipCfg: { enabled: false }, labels: [PAUSED_LABEL] });
check('enabled: false в ship.yaml', r.off && r.source === 'config', JSON.stringify(r));
r = shipOff({ shipCfg: { enabled: true }, labels: ['bug', PAUSED_LABEL] });
check('метка ship::paused', r.off && r.source === 'label' && /ship::paused/.test(r.reason), JSON.stringify(r));
check('label: false — метку не смотрим (steward разбирает @mai stop/resume сам)', !shipOff({ labels: [PAUSED_LABEL], label: false }).off);
check('всё включено', !shipOff({ env: {}, shipCfg: {}, labels: ['bug'] }).off);
check('без аргументов — включено', !shipOff().off);
check('enabled не задан — включено', !shipOff({ shipCfg: { review: { level: 'quick' } } }).off);
check('причина начинается с «Ship выключен» (spec mai-ship-gitlab)', ['variable', 'config', 'label'].every((s) => /^Ship выключен/.test(shipOff({ env: { MAI_SHIP_DISABLED: s === 'variable' ? 'true' : '' }, shipCfg: { enabled: s !== 'config' }, labels: [PAUSED_LABEL] }).reason)));
check('метка та же, что LABELS.paused', LABELS.paused === PAUSED_LABEL);

console.log('[3] правило CI-шаблона');
const ci = fs.readFileSync(new URL('../ci/mai-ship.gitlab-ci.yml', import.meta.url), 'utf8');
const m = /if: \$MAI_SHIP_DISABLED =~ \/(.+)\/(i?)\s*\n\s*when: never/.exec(ci);
check('правило when: never по MAI_SHIP_DISABLED есть', Boolean(m), ci.slice(0, 200));
if (m) {
  const re = new RegExp(m[1], m[2]);
  const values = ['true', 'TRUE', 'True', '1', 'yes', 'on', 'ON', '', 'false', '0', 'no', 'off', 'disabled', 'truely'];
  const diff = values.filter((v) => re.test(v) !== flagOn(v));
  check('CI и JS выключают по одним и тем же значениям', diff.length === 0, diff.join(','));
}
// Джоба со своими rules не наследует правило .mai-ship — проверка должна быть в каждой.
const blocks = ci.split(/\r?\n(?=[\w.:-]+:\r?\n)/).filter((b) => /^\s*rules:/m.test(b));
const missing = blocks.filter((b) => !/MAI_SHIP_DISABLED =~ \/\^\(true\|1\|yes\|on\)\$\/i\s*\r?\n\s*when: never/.test(b)).map((b) => b.split(':')[0].trim());
check('каждая джоба со своими rules выключается kill-switch', blocks.length >= 3 && missing.length === 0, `${blocks.length} блоков, без правила: ${missing.join(',')}`);

console.log(`\nship-kill-switch: ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
