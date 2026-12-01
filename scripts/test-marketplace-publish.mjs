/**
 * Публикация в витрину (E4.5, ADR 0140): манифесты k8s и шаги в Authentik на подменённом API —
 * создание, повторная публикация, смена групп без окна «видно всем», dry-run.
 * Живая проверка — infra/authentik/check-login.mjs после scripts/marketplace-publish.mjs.
 */
import { parseAllDocuments } from 'yaml';
import { renderK8s, publishToAuthentik, appHost } from '../electron/lib/marketplace-publish.js';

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

const m = { version: 1, name: 'report-builder', title: 'Отчёты', description: 'Сводки', owner: { email: 'anna@example.com', name: 'Анна' }, image: 'harbor.example.com/apps/report-builder:1.4.2', dataClass: 'internal', access: { groups: ['finance', 'guest'] }, expires: '2027-06-30', health: { path: '/healthz', port: 8080 }, resources: { memory: '512Mi', cpu: '200m' } };

console.log('[1] k8s');
const docs = parseAllDocuments(renderK8s(m, { domain: 'apps.example.com' })).map((d) => d.toJS());
const [dep, svc, ing] = docs;
check('три документа: Deployment, Service, Ingress', docs.map((d) => d.kind).join() === 'Deployment,Service,Ingress');
const c = dep.spec.template.spec.containers[0];
check('образ, лимит памяти = запрос, CPU-запрос', c.image === m.image && c.resources.limits.memory === '512Mi' && c.resources.requests.memory === '512Mi' && c.resources.requests.cpu === '200m');
check('пробы из health', c.readinessProbe.httpGet.path === '/healthz' && c.livenessProbe.httpGet.port === 8080);
check('без root, без эскалации, только чтение ФС', dep.spec.template.spec.securityContext.runAsNonRoot === true && c.securityContext.allowPrivilegeEscalation === false && c.securityContext.readOnlyRootFilesystem === true);
check('владелец, срок и класс данных — в метаданных', dep.metadata.annotations['mai.dev/owner'] === 'anna@example.com' && dep.metadata.annotations['mai.dev/expires'] === '2027-06-30' && dep.metadata.labels['mai.dev/data-class'] === 'internal');
check('Ingress на <name>.<domain>, Service на порт health', ing.spec.rules[0].host === 'report-builder.apps.example.com' && svc.spec.ports[0].targetPort === 8080);
check('без домена — ошибка', (() => { try { renderK8s(m, {}); return false; } catch { return true; } })());
check('appHost', appHost(m, '.apps.example.com') === 'report-builder.apps.example.com');

console.log('[2] Authentik на подменённом API');
function fakeApi() {
  const db = { flows: [{ pk: 'f-auth', slug: 'default-provider-authorization-implicit-consent' }, { pk: 'f-inv', slug: 'default-provider-invalidation-flow' }], providers: [], apps: [], groups: [{ pk: 'g-guest', name: 'guest' }, { pk: 'g-admin', name: 'admin' }], bindings: [] };
  const log = [];
  let id = 0;
  const fetch = async (url, { method, body }) => {
    const u = new URL(url);
    const p = u.pathname.replace('/api/v3', '');
    const q = Object.fromEntries(u.searchParams);
    const b = body ? JSON.parse(body) : null;
    log.push(`${method} ${p}`);
    const ok = (x, s = 200) => ({ ok: true, status: s, text: async () => (x === null ? '' : JSON.stringify(x)) });
    const list = (r) => ok({ results: r });
    if (p === '/flows/instances/') return list(db.flows.filter((f) => f.slug === q.slug));
    if (p === '/providers/proxy/' && method === 'GET') return list(db.providers.filter((x) => x.name === q.name));
    if (p === '/providers/proxy/' && method === 'POST') return ok(db.providers[db.providers.push({ pk: ++id, ...b }) - 1], 201);
    if (/^\/providers\/proxy\/\d+\/$/.test(p)) return ok(Object.assign(db.providers.find((x) => `/providers/proxy/${x.pk}/` === p), b));
    const appSlug = /^\/core\/applications\/([^/]+)\/$/.exec(p)?.[1];
    if (appSlug && method === 'GET') {
      const a = db.apps.find((x) => x.slug === appSlug);
      return a ? ok(a) : { ok: false, status: 404, text: async () => '{"detail":"Not found."}' };
    }
    if (appSlug && method === 'PATCH') return ok(Object.assign(db.apps.find((x) => x.slug === appSlug), b));
    if (p === '/core/applications/' && method === 'POST') return ok(db.apps[db.apps.push({ pk: `app-${++id}`, ...b }) - 1], 201);
    if (p === '/core/groups/' && method === 'GET') return list(db.groups.filter((g) => g.name === q.name));
    if (p === '/core/groups/' && method === 'POST') return ok(db.groups[db.groups.push({ pk: `g-${b.name}`, ...b }) - 1], 201);
    // Как настоящий API: фильтр group= не применяется — отдаём все привязки цели.
    if (p === '/policies/bindings/' && method === 'GET') return list(db.bindings.filter((x) => x.target === q.target).map((x) => ({ ...x, group_obj: db.groups.find((g) => g.pk === x.group) })));
    if (p === '/policies/bindings/' && method === 'POST') return ok(db.bindings[db.bindings.push({ pk: `b-${++id}`, ...b }) - 1], 201);
    if (/^\/policies\/bindings\/[^/]+\/$/.test(p) && method === 'DELETE') {
      db.bindings = db.bindings.filter((x) => `/policies/bindings/${x.pk}/` !== p);
      return ok(null, 204);
    }
    throw new Error(`нет маршрута ${method} ${p}`);
  };
  return { db, log, fetch };
}
let f = fakeApi();
const opts = (extra = {}) => ({ url: 'http://ak', token: 't', domain: 'apps.example.com', fetch: f.fetch, ...extra });
let r = await publishToAuthentik(m, opts());
check('создано: провайдер forward auth, приложение, группа finance, привязки', f.db.providers[0].mode === 'forward_single' && f.db.providers[0].external_host === 'https://report-builder.apps.example.com' && f.db.apps[0].slug === 'report-builder' && f.db.apps[0].provider === f.db.providers[0].pk && f.db.groups.some((g) => g.name === 'finance') && f.db.bindings.length === 2, JSON.stringify(f.db));
check('описание — владелец и срок', /владелец anna@example\.com, до 2027-06-30/.test(f.db.apps[0].meta_description));
const before = JSON.stringify(f.db);
r = await publishToAuthentik(m, opts());
check('повторная публикация: ничего не создаёт и не дублирует', f.db.providers.length === 1 && f.db.apps.length === 1 && f.db.bindings.length === 2 && r.steps.every((s) => /^обновить/.test(s)), r.steps.join('; '));
f.log.length = 0;
await publishToAuthentik({ ...m, access: { groups: ['admin'] } }, opts());
const firstDelete = f.log.findIndex((l) => l.startsWith('DELETE'));
const lastPost = f.log.map((l) => l.startsWith('POST /policies/bindings/')).lastIndexOf(true);
check('смена групп: сначала открыть новой, потом закрыть старым (нет окна «видно всем»)', lastPost >= 0 && firstDelete > lastPost, f.log.join('\n'));
check('после смены — только admin', f.db.bindings.length === 1 && f.db.bindings[0].group === 'g-admin', JSON.stringify(f.db.bindings));
f = fakeApi();
r = await publishToAuthentik(m, opts({ dryRun: true }));
check('dry-run: план без записей', r.steps.length >= 3 && f.log.every((l) => l.startsWith('GET')), f.log.join(' '));
check('без токена — ошибка', await publishToAuthentik(m, { domain: 'x' }).then(() => false, () => true));
void before;

console.log(`\nmarketplace-publish: ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
