/**
 * MAI Ship: один trace на MR (E3.G3, ADR 0130) — ключ MR из remote, CI и API совпадает,
 * детерминированные id, буферизующий трассировщик, сквозной прогон `mai ship` с фейковыми
 * GitLab и OTLP-коллектором: спан роли и корень ship.mr в одном trace.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseRemote, mrTraceKey, mrTraceIds, ciTraceKey, apiTraceKey, localTraceKey, rootSpan, createBufferedTracer } from '../electron/lib/ship/trace.js';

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

console.log('[1] remote и ключ');
const remotes = ['https://gitlab.example.com/Group/App.git', 'https://oauth2:tok@gitlab.example.com/group/app', 'git@gitlab.example.com:group/app.git', 'ssh://git@GitLab.example.com:2222/group/app.git', 'https://gitlab.example.com/group/app/'];
const keys = remotes.map((r) => {
  const x = parseRemote(r);
  return x ? mrTraceKey({ ...x, branch: 'ship/fix' }) : '';
});
check('https, токен в адресе, scp-вид, ssh с портом — один ключ', keys.every((k) => k === 'gitlab.example.com/group/app#ship/fix'), keys.join(' | '));
check('вложенные группы', parseRemote('git@gl.local:a/b/c.git').path === 'a/b/c');
check('мусор — null', parseRemote('') === null && parseRemote('не адрес') === null);
check('без ветки — ключа нет', mrTraceKey({ host: 'h', path: 'p' }) === '' && mrTraceIds('') === null);
check('ветка с регистром сохраняется', mrTraceKey({ host: 'h', path: 'p', branch: 'Feat/X' }).endsWith('#Feat/X'));

console.log('[2] id');
const ids = mrTraceIds('gitlab.example.com/group/app#ship/fix');
check('traceId 32 hex, spanId корня 16 hex', /^[0-9a-f]{32}$/.test(ids.traceId) && /^[0-9a-f]{16}$/.test(ids.rootSpanId), JSON.stringify(ids));
check('детерминированно', JSON.stringify(mrTraceIds('gitlab.example.com/group/app#ship/fix')) === JSON.stringify(ids));
check('другая ветка — другой trace', mrTraceIds('gitlab.example.com/group/app#ship/other').traceId !== ids.traceId);

console.log('[3] CI, API и папка дают один ключ');
const ciEnv = { CI_SERVER_URL: 'https://gitlab.example.com', CI_MERGE_REQUEST_SOURCE_PROJECT_PATH: 'group/app', CI_MERGE_REQUEST_SOURCE_BRANCH_NAME: 'ship/fix' };
check('ciTraceKey', ciTraceKey(ciEnv) === 'gitlab.example.com/group/app#ship/fix', ciTraceKey(ciEnv));
check('ciTraceKey вне MR-pipeline — пусто', ciTraceKey({ CI_SERVER_HOST: 'gitlab.example.com', CI_PROJECT_PATH: 'group/app' }) === '');
const fakeGl = { getProject: async (id) => ({ 5: { path_with_namespace: 'dev/app-fork' }, 1: { path_with_namespace: 'group/app' } })[id] };
check('API: тот же проект — по references.full', (await apiTraceKey(fakeGl, { source_branch: 'ship/fix', source_project_id: 1, target_project_id: 1, references: { full: 'group/app!7' } }, 'https://gitlab.example.com')) === ciTraceKey(ciEnv));
check('API: без references — по проекту', (await apiTraceKey(fakeGl, { source_branch: 'ship/fix', project_id: 1, source_project_id: 1, target_project_id: 1, web_url: 'https://gitlab.example.com/group/app/-/merge_requests/7' })) === ciTraceKey(ciEnv));
check('API: форк — путь проекта-источника', (await apiTraceKey(fakeGl, { source_branch: 'f', source_project_id: 5, target_project_id: 1 }, 'https://gitlab.example.com')) === 'gitlab.example.com/dev/app-fork#f');
const fakeGit = async (a) => (a[0] === 'remote' ? 'git@gitlab.example.com:group/app.git' : 'ship/fix');
check('папка: origin + ветка = ключ CI', (await localTraceKey('.', { exec: fakeGit })) === ciTraceKey(ciEnv));
check('папка: detached HEAD — пусто', (await localTraceKey('.', { exec: async (a) => (a[0] === 'remote' ? 'git@h:g/a.git' : 'HEAD') })) === '');

console.log('[4] корень и буфер');
const root = rootSpan({ iid: 7, state: 'merged', created_at: '2026-12-01T10:00:00Z', merged_at: '2026-12-01T12:00:00Z', web_url: 'u', source_branch: 'ship/fix', target_branch: 'main', merged_by: { username: 'lead' }, labels: ['ship::approved', 'bug'] }, ids);
check('ship.mr: от создания до merge, id из ключа', root.name === 'ship.mr' && root.spanId === ids.rootSpanId && root.endMs - root.startMs === 7_200_000 && !root.error, JSON.stringify(root));
check('ship.mr: только метки ship::', root.attributes['ship.mr.labels'] === 'ship::approved');
check('закрытый без merge — ошибка спана', /без merge/.test(rootSpan({ state: 'closed', created_at: '2026-12-01T10:00:00Z', closed_at: '2026-12-01T11:00:00Z' }, ids).error));
const buf = createBufferedTracer();
const run = buf.tracer.start('agent.run', { 'agent.model': 'm' });
const tool = buf.tracer.start('agent.tool', { 'agent.tool': 'shell' }, run);
tool.end();
run.end();
check('до flush ничего не отправлено', buf.size() === 2);
const sent = [];
buf.flush(ids, (name, s) => sent.push({ name, ...s }), { 'ship.command': 'ship' });
const sr = sent.find((s) => s.name === 'agent.run');
const st = sent.find((s) => s.name === 'agent.tool');
check('все спаны — в trace MR', sent.length === 2 && sent.every((s) => s.traceId === ids.traceId), JSON.stringify(sent));
check('верхний спан — ребёнок ship.mr, вложенный — своего родителя', sr.parentSpanId === ids.rootSpanId && st.parentSpanId === sr.spanId);
check('атрибуты команды — только у верхнего', sr.attributes['ship.command'] === 'ship' && !st.attributes['ship.command']);
const buf2 = createBufferedTracer();
buf2.tracer.start('agent.run').end();
const sent2 = [];
buf2.flush(null, (name, s) => sent2.push(s));
check('ключа нет — свой trace без родителя', sent2.length === 1 && sent2[0].traceId === buf2.tracer.traceId && !sent2[0].parentSpanId);

console.log('[5] сквозной прогон mai ship: review и trace в одном trace');
const spans = [];
const metricBatches = [];
const mr = { iid: 7, project_id: 1, source_project_id: 1, target_project_id: 1, state: 'opened', source_branch: 'ship/fix', target_branch: 'main', references: { full: 'group/app!7' }, web_url: 'http://gl/group/app/-/merge_requests/7', created_at: '2026-12-01T10:00:00Z', labels: [], sha: 'abc' };
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const u = decodeURIComponent(req.url);
    const json = (x, code = 200) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(x));
    };
    if (u.startsWith('/v1/traces')) {
      for (const rs of JSON.parse(body).resourceSpans || []) {
        const service = rs.resource.attributes.find((a) => a.key === 'service.name')?.value.stringValue;
        for (const ss of rs.scopeSpans) for (const s of ss.spans) spans.push({ ...s, service });
      }
      return json({});
    }
    if (u.startsWith('/v1/metrics')) {
      metricBatches.push(JSON.parse(body));
      return json({});
    }
    if (u.startsWith('/v1/')) return json({});
    if (/\/merge_requests\/7\/notes/.test(u)) return json(/page=1/.test(u) ? [{ body: '<!-- mai-ship:decision {"v":1,"sha":"abc","decision":"approve","mode":"enforce","at":"2026-12-01T11:00:00Z"} -->' }] : []);
    if (/\/merge_requests\/7\/approvals/.test(u)) return json({ approved_by: [{ user: { username: 'mai-ship-approver' } }] });
    if (/\/repository\/commits\/merge123\/merge_requests/.test(u)) return json([{ ...mr, state: 'merged', merged_at: '2026-12-01T12:00:00Z', merge_commit_sha: 'merge123' }, { ...mr, iid: 3, state: 'merged', merge_commit_sha: 'other' }]);
    if (/\/repository\/commits\/[^/]+\/merge_requests/.test(u)) return json([]);
    if (/\/merge_requests\/7(\?|$)/.test(u)) return json(mr);
    if (/\/repository\/files\//.test(u)) return json({ message: '404' }, 404);
    return json({ message: `нет ${u}` }, 404);
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mai-trace-data-'));
const cli = fileURLToPath(new URL('./mai-ship.mjs', import.meta.url));
const runCli = (argv, extraEnv = {}) =>
  new Promise((resolve) => {
    const env = { ...process.env, MAI_DATA_DIR: dataDir, GITLAB_URL: base, GITLAB_TOKEN: 't', OTEL_EXPORTER_OTLP_ENDPOINT: base, OTEL_SERVICE_NAME: '', MAI_METRICS_INTERVAL_MS: '600000', ...extraEnv };
    for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k];
    const child = spawn(process.execPath, [cli, ...argv], { env });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => resolve({ code, out }));
  });
let r = await runCli(['review', '--project', '1', '--mr', '7'], { CI_MERGE_REQUEST_IID: '7', CI_SERVER_URL: 'http://gl', CI_MERGE_REQUEST_SOURCE_PROJECT_PATH: 'group/app', CI_MERGE_REQUEST_SOURCE_BRANCH_NAME: 'ship/fix', CI_PIPELINE_ID: '99' });
const want = mrTraceIds('gl/group/app#ship/fix');
const review = spans.find((s) => s.name === 'ship.review');
check('review: спан роли отправлен до выхода процесса', r.code === 0 && Boolean(review), r.out);
check('review: trace MR, родитель — корень, сервис mai-ship', review && review.traceId === want.traceId && review.parentSpanId === want.rootSpanId && review.service === 'mai-ship', JSON.stringify(review));
check('review: статус и pipeline в атрибутах', review && review.attributes.some((a) => a.key === 'ship.status' && a.value.stringValue === 'skipped') && review.attributes.some((a) => a.key === 'ci.pipeline.id'));
r = await runCli(['trace', '--project', '1'], { CI_COMMIT_SHA: 'not-a-merge' });
check('trace: обычный коммит — пропуск без спанов', r.code === 0 && /не merge-коммит/.test(r.out) && !spans.some((s) => s.name === 'ship.mr'), r.out);
r = await runCli(['trace', '--project', '1'], { CI_COMMIT_SHA: 'merge123', CI_JOB_ID: '555' });
const roots = spans.filter((s) => s.name === 'ship.mr');
const hostKey = mrTraceIds(`127.0.0.1/group/app#ship/fix`);
check('trace: корень только у MR этого merge-коммита', r.code === 0 && roots.length === 1 && /!7/.test(r.out) && !/!3/.test(r.out), r.out);
check('trace: корень с id из ключа MR', roots[0] && roots[0].traceId === hostKey.traceId && roots[0].spanId === hostKey.rootSpanId && !roots[0].parentSpanId, JSON.stringify(roots[0]));
const rattr = (k) => roots[0]?.attributes.find((a) => a.key === k)?.value;
check('корень: lead time и факты MR (E3.G1)', rattr('ship.lead_time_s')?.intValue === '7200' && rattr('ship.mr.state')?.stringValue === 'merged', JSON.stringify(roots[0]?.attributes));
const shipMetric = metricBatches.flatMap((b) => b.resourceMetrics.map((rm) => ({ res: rm.resource.attributes, ms: rm.scopeMetrics.flatMap((s) => s.metrics) }))).find((x) => x.ms.some((m) => m.name === 'mai_ship_mrs'));
check('метрики Ship ушли до выхода, экземпляр — джоба CI', shipMetric && shipMetric.res.some((a) => a.key === 'service.instance.id' && a.value.stringValue === 'ci-job-555'), JSON.stringify(metricBatches).slice(0, 300));
const mrsPoint = shipMetric?.ms.find((m) => m.name === 'mai_ship_mrs')?.sum.dataPoints[0];
check('влит без человека: approve в enforce, апрув только бота', mrsPoint && mrsPoint.attributes.some((a) => a.key === 'human' && a.value.stringValue === 'false'), JSON.stringify(mrsPoint));
r = await runCli(['trace', '--project', '1', '--mr', '7', '--print-id']);
check('--print-id: печатает traceId и не отправляет', r.code === 0 && r.out.includes(hostKey.traceId) && spans.filter((s) => s.name === 'ship.mr').length === 1, r.out);
const before = spans.length;
r = await runCli(['review', '--project', '1', '--mr', '7'], { OTEL_EXPORTER_OTLP_ENDPOINT: '' });
check('телеметрия выключена — спанов нет, роль работает', r.code === 0 && spans.length === before, r.out);
server.close();
fs.rmSync(dataDir, { recursive: true, force: true });

console.log(`\nship-trace: ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
