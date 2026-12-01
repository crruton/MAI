/**
 * Снятие с публикации (E4.7, ADR 0140): просроченный манифест выключается, близкий срок и
 * пропавший владелец — предупреждение, опубликованное в обход шаблона — предупреждение.
 */
import { appsFromDeployments, planExpiry, formatExpiry } from '../electron/lib/marketplace-expire.js';
import { parseAllDocuments } from 'yaml';
import { renderK8s } from '../electron/lib/marketplace-publish.js';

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

const dep = (name, annotations = {}, replicas = 1, part = 'mai-marketplace') => ({ metadata: { name, namespace: 'mai-apps', labels: { 'app.kubernetes.io/part-of': part }, annotations }, spec: { replicas } });
const json = { items: [dep('old', { 'mai.dev/owner': 'a@x.io', 'mai.dev/expires': '2026-11-30' }), dep('soon', { 'mai.dev/owner': 'b@x.io', 'mai.dev/expires': '2026-12-10' }), dep('fine', { 'mai.dev/owner': 'gone@x.io', 'mai.dev/expires': '2027-05-01' }), dep('bypass'), dep('other', {}, 1, 'something-else')] };
const apps = appsFromDeployments(json);
check('только деплойменты витрины', apps.map((a) => a.name).join() === 'old,soon,fine,bypass');
const plan = planExpiry(apps, { today: '2026-12-01', activeOwners: new Set(['a@x.io', 'b@x.io']) });
const by = Object.fromEntries(plan.map((p) => [p.name, p]));
check('просроченный манифест — выключить', by.old.action === 'disable' && /истёк/.test(by.old.reason));
check('срок через 9 дней — предупреждение с подсказкой продления', by.soon.action === 'warn' && /через 9 дн/.test(by.soon.reason) && /новым expires/.test(by.soon.reason));
check('владельца нет среди активных — предупреждение, не выключение', by.fine.action === 'warn-owner');
check('без аннотаций — в обход шаблона', by.bypass.action === 'warn' && /в обход шаблона/.test(by.bypass.reason));
check('без списка пользователей владелец не проверяется', planExpiry([apps[2]], { today: '2026-12-01' })[0].action === 'ok');
check('сегодняшний срок ещё действует', planExpiry([{ name: 'x', owner: 'a@x.io', expires: '2026-12-01' }], { today: '2026-12-01', warnDays: 0 })[0].action === 'warn');
check('сводка', formatExpiry(plan) === 'Витрина: выключить 1, предупредить 3, в порядке 0', formatExpiry(plan));
// Аннотации ставит рендер публикации — реестр и снятие согласованы.
const rendered = parseAllDocuments(renderK8s({ name: 'r', title: 't', owner: { email: 'o@x.io' }, image: 'h.io/a/r:1', dataClass: 'internal', access: { groups: ['g'] }, expires: '2027-01-01', health: { path: '/', port: 80 } }, { domain: 'd.io' }))[0].toJS();
check('рендер k8s ставит то, что читает снятие', appsFromDeployments({ items: [rendered] })[0]?.expires === '2027-01-01' && appsFromDeployments({ items: [rendered] })[0]?.owner === 'o@x.io');

console.log(`\nmarketplace-expire: ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
