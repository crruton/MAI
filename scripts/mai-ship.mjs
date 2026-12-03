#!/usr/bin/env node
/**
 * MAI Ship без окна (ADR 0108): роли агентов для GitLab CI.
 *
 *   node scripts/mai-ship.mjs review  [--project <id|путь>] [--mr <iid>] [--dry-run]
 *   mai ship review --mr https://gitlab.example/group/app/-/merge_requests/7   (то же без Electron; E3.A5)
 *   node scripts/mai-ship.mjs approve [--project <id|путь>] [--mr <iid>] [--dry-run] [--gate] [--journal <файл.jsonl>]
 *   node scripts/mai-ship.mjs report  [--project <id|путь>] [--days 30] [--json]
 *   node scripts/mai-ship.mjs steward [--project <id|путь>] [--mr <iid>] [--dry-run]
 *   node scripts/mai-ship.mjs trace   [--project <id|путь>] [--sha <merge-коммит> | --mr <iid>] [--print-id]
 *     корень trace MR `ship.mr` (создание → merge) в OTLP; --print-id — только напечатать traceId (E3.G3).
 *     MAI_SHIP_STEWARD_TOKEN — токен бота mai-ship-steward (push в ветки MR, без апрува);
 *     SHIP_STEWARD_BASE_URL, SHIP_STEWARD_API_KEY — шлюз модели providers.steward;
 *     рабочая копия — CI_PROJECT_DIR (ветка MR), push — в source branch MR.
 *
 * В CI проект и MR берутся из CI_PROJECT_ID и CI_MERGE_REQUEST_IID, адрес — из CI_SERVER_URL.
 * Переменные:
 *   GITLAB_TOKEN             токен бот-учётки mai-ship-approver (право апрува, без push)
 *   MAI_SHIP_GITLAB_TOKEN    то же, если GITLAB_TOKEN проекта занят другим; важнее GITLAB_TOKEN
 *   SHIP_APPROVER_BASE_URL   OpenAI-совместимый шлюз для классификаторов
 *   SHIP_APPROVER_API_KEY    ключ шлюза
 *   SHIP_REVIEWER_BASE_URL   шлюз модели ревьюера (providers.reviewer), SHIP_REVIEWER_API_KEY — ключ
 *   MAI_SHIP_DISABLED=true   выключить Ship (true/1/yes/on; kill-switch E3.B5)
 *   MAI_SHIP_BOT_USERNAME    логин бота approver'а (по умолчанию mai-ship-approver)
 *   OTEL_EXPORTER_OTLP_ENDPOINT  OTLP/HTTP (Tempo): спан роли в trace MR (E3.G3, ADR 0130), сервис mai-ship
 * Модель approver'а — providers.approver в .mai-code/ship.yaml target branch.
 * Код выхода: 0 — можно вливать или Ship только советует (observe), 1 — ошибка, 2 — заблокировано,
 * 3 — с --gate: нужен апрув человека (GitLab Free: джоба красная, пока человек не апрувнет и не
 * перезапустит её).
 */
import OpenAI from 'openai';
import { createGitlab, parseMrUrl } from '../electron/lib/ship/gitlab.js';
import { runApprove, createClassifier, gateExitCode } from '../electron/lib/ship/approve.js';
import { runReview, createReviewModel } from '../electron/lib/ship/review.js';
import { collectDecisions, agreementReport, formatReport, flowMetrics, formatFlow, mrEntry } from '../electron/lib/ship/report.js';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { runSteward, createAgentRunner } from '../electron/lib/ship/steward.js';
import { ciTraceKey, apiTraceKey, mrTraceIds, newSpanId, rootSpan } from '../electron/lib/ship/trace.js';
import { createTracer } from '../electron/lib/tracer.js';
import { vmstat, jobResources } from '../electron/lib/ship/job-resources.js';

const args = process.argv.slice(2);
const role = args[0];
const option = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] || '' : '';
};
const env = process.env;
// Свой токен Ship, если у проекта уже есть GITLAB_TOKEN для других задач: переменная проекта
// важнее переменных .gitlab-ci.yml, поэтому переопределить GITLAB_TOKEN в джобе нельзя.
if (env.MAI_SHIP_GITLAB_TOKEN) env.GITLAB_TOKEN = env.MAI_SHIP_GITLAB_TOKEN;
// Спаны CLI — отдельный сервис в Tempo (E3.G3); задан явно — не трогаем.
env.OTEL_SERVICE_NAME ||= 'mai-ship';
const telemetry = await import('../electron/lib/telemetry.js');

async function main() {
  if (!role || role === '--help' || role === '-h') {
    console.log('mai ship <review|approve|steward|report|trace> [--mr <iid|ссылка на MR>] [--project <id|путь>] [--dry-run] [--gate] [--journal <файл>] [--days N] [--json]\nПеременные: GITLAB_TOKEN, SHIP_*_BASE_URL, SHIP_*_API_KEY — см. docs/SHIP.md.');
    return 0;
  }
  if (!['approve', 'review', 'report', 'steward', 'trace'].includes(role)) throw new Error('роль: review, approve, steward, report или trace');
  // --mr <ссылка>: адрес GitLab, проект и номер — из ссылки (E3.A5). Явные GITLAB_URL и --project главнее.
  const fromUrl = parseMrUrl(option('--mr'));
  if (fromUrl && !env.GITLAB_URL && !env.CI_SERVER_URL) env.GITLAB_URL = fromUrl.server;
  const project = option('--project') || fromUrl?.project || env.CI_PROJECT_ID;
  if (role === 'report') {
    if (!project) throw new Error('нужен --project (или CI_PROJECT_ID)');
    const gitlab = createGitlab({ url: env.GITLAB_URL || env.CI_SERVER_URL, token: env.GITLAB_TOKEN });
    const days = Number(option('--days') || 30);
    const entries = await collectDecisions(gitlab, project, { days, botUsername: env.MAI_SHIP_BOT_USERNAME || 'mai-ship-approver' });
    const report = agreementReport(entries);
    const flow = flowMetrics(entries);
    console.log(args.includes('--json') ? JSON.stringify({ ...report, flow }, null, 2) : `${formatReport(report, { days })}

${formatFlow(flow)}`);
    return 0;
  }
  if (role === 'trace') return traceRole(project, fromUrl?.iid || option('--mr'));
  const iid = fromUrl?.iid || option('--mr') || env.CI_MERGE_REQUEST_IID;
  if (!project || !iid) throw new Error('нужны --project и --mr (или CI_PROJECT_ID и CI_MERGE_REQUEST_IID)');
  const gitlab = createGitlab({ url: env.GITLAB_URL || env.CI_SERVER_URL, token: env.GITLAB_TOKEN });
  const trace = await openTrace(gitlab, project, iid);
  // Ресурсы джобы (формат job-resources: agentic-runners, ADR-0003): только в CI.
  const vmStart = env.CI || env.MAI_SHIP_JOB_RESOURCES ? vmstat() : null; // не Linux — null
  const resources = () => {
    if (!vmStart) return;
    const { lines, attrs } = jobResources(vmStart);
    for (const line of lines) console.log(line);
    if (trace) trace.attrs = { ...trace.attrs, ...attrs };
  };
  try {
    const code = await runRole({ gitlab, project, iid, trace });
    resources();
    await closeTrace(trace, code === 1 ? 'роль завершилась с ошибкой' : '');
    return code;
  } catch (err) {
    resources();
    await closeTrace(trace, err.message);
    throw err;
  }
}

/**
 * Trace MR (E3.G3, ADR 0130): ключ — из CI_* джобы этого MR или из API; телеметрия выключена
 * или ключ не определился — null, роль работает как раньше.
 */
async function openTrace(gitlab, project, iid) {
  if (!telemetry.telemetryStatus().enabled) return null;
  try {
    const sameMr = env.CI_MERGE_REQUEST_IID && String(env.CI_MERGE_REQUEST_IID) === String(iid);
    const key = (sameMr && ciTraceKey(env)) || (await apiTraceKey(gitlab, await gitlab.getMr(project, iid), env.GITLAB_URL || env.CI_SERVER_URL));
    const ids = mrTraceIds(key);
    return ids ? { key, ids, spanId: newSpanId(), startMs: Date.now(), iid: Number(iid), attrs: {} } : null;
  } catch {
    return null;
  }
}

async function closeTrace(trace, error = '') {
  if (!trace) return;
  telemetry.emitSpan(`ship.${role}`, {
    traceId: trace.ids.traceId,
    spanId: trace.spanId,
    parentSpanId: trace.ids.rootSpanId,
    startMs: trace.startMs,
    endMs: Date.now(),
    attributes: { 'ship.role': role, 'ship.mr.iid': trace.iid, 'ship.trace_key': trace.key, 'ci.pipeline.id': env.CI_PIPELINE_ID, 'ci.job.url': env.CI_JOB_URL, ...trace.attrs },
    error,
  });
  await telemetry.flushMetrics({ force: true });
  await telemetry.flushTelemetry();
}

/** Корень `ship.mr`: по merge-коммиту (CI на target branch) или по номеру MR. */
async function traceRole(project, iidArg) {
  if (!project) throw new Error('нужен --project (или CI_PROJECT_ID)');
  const server = env.GITLAB_URL || env.CI_SERVER_URL;
  const gitlab = createGitlab({ url: server, token: env.GITLAB_TOKEN });
  const sha = option('--sha') || (iidArg ? '' : env.CI_COMMIT_SHA);
  const isMergeOf = (m) => [m.merge_commit_sha, m.squash_commit_sha].filter(Boolean).includes(sha) || (!m.merge_commit_sha && !m.squash_commit_sha && m.sha === sha);
  const mrs = iidArg ? [await gitlab.getMr(project, iidArg)] : sha ? (await gitlab.getCommitMrs(project, sha)).filter((m) => m.state === 'merged' && isMergeOf(m)) : [];
  if (!mrs.length) {
    console.log(`MAI Ship trace: ${sha ? `коммит ${sha.slice(0, 12)} не merge-коммит MR` : 'нужен --mr или --sha'} — пропуск`);
    return 0;
  }
  const on = telemetry.telemetryStatus().enabled;
  for (const mr of mrs) {
    const key = await apiTraceKey(gitlab, mr, server);
    const ids = mrTraceIds(key);
    if (!ids) continue;
    if (args.includes('--print-id') || !on) {
      console.log(`MAI Ship trace: !${mr.iid} ${key} → traceId ${ids.traceId}${on ? '' : ' (OTEL_EXPORTER_OTLP_ENDPOINT не задан — не отправлено)'}`);
      continue;
    }
    // Факты MR для метрик потока (E3.G1): решение, апрувы людей, расход. Сбой — корень без них.
    let entry = null;
    try {
      entry = await mrEntry(gitlab, project, mr, { botUsername: env.MAI_SHIP_BOT_USERNAME || 'mai-ship-approver' });
    } catch {
      entry = null;
    }
    const span = rootSpan(mr, ids, entry);
    const ok = await telemetry.emitSpan(span.name, { ...span, attributes: { ...span.attributes, 'ship.trace_key': key } });
    console.log(`MAI Ship trace: !${mr.iid} → traceId ${ids.traceId}${ok ? '' : ' (коллектор не ответил)'}`);
  }
  await telemetry.flushMetrics({ force: true });
  await telemetry.flushTelemetry();
  return 0;
}

/** «провайдер/модель» → «модель». */
const modelId = (value) => (String(value || '').includes('/') ? String(value).slice(String(value).indexOf('/') + 1) : String(value || ''));
const dryRunFlag = () => args.includes('--dry-run');

/** Настройки Ship из target-ветки MR. */
async function shipConfigOf(gitlab, project, iid) {
  const mr = await gitlab.getMr(project, iid);
  return (await import('yaml')).parse((await gitlab.getFile(project, '.mai-code/ship.yaml', mr.target_branch)) || '') || {};
}

/**
 * push ветки MR от имени steward. Токен — через credential helper из переменной окружения:
 * в аргументах git и в тексте ошибки его нет, поэтому он не попадёт в лог CI.
 */
function stewardPush({ cwd, token }) {
  return (branch) => {
    const server = new URL(env.CI_SERVER_URL || env.GITLAB_URL);
    const repoPath = env.CI_MERGE_REQUEST_SOURCE_PROJECT_PATH || env.CI_PROJECT_PATH;
    if (!repoPath) throw new Error('не известен путь проекта (CI_PROJECT_PATH)');
    const remote = `${server.protocol}//${server.host}/${repoPath}.git`;
    const helper = '!f() { echo username=oauth2; echo "password=$MAI_SHIP_PUSH_TOKEN"; }; f';
    try {
      execFileSync('git', ['-c', 'credential.helper=', '-c', `credential.helper=${helper}`, 'push', remote, `HEAD:refs/heads/${branch}`], {
        cwd,
        stdio: ['ignore', 'ignore', 'pipe'],
        env: { ...process.env, MAI_SHIP_PUSH_TOKEN: token, GIT_TERMINAL_PROMPT: '0' },
      });
    } catch (err) {
      throw new Error(`git push в ${branch} не удался: ${String(err.stderr || '').trim().slice(0, 300)}`);
    }
  };
}

/** Агент steward: модель из providers.steward (или executor), ключ — из переменных CI. */
function stewardAgent({ gitlab, project, iid, cwd, trace }) {
  return async (task, { rules }) => {
    const { runAgent } = await import('../electron/lib/agent.js');
    const shipCfg = await shipConfigOf(gitlab, project, iid);
    const model = modelId(shipCfg.providers?.steward || shipCfg.providers?.executor);
    if (!env.SHIP_STEWARD_BASE_URL || !env.SHIP_STEWARD_API_KEY || !model) throw new Error('модель steward не настроена: providers.steward, SHIP_STEWARD_BASE_URL, SHIP_STEWARD_API_KEY');
    const runner = createAgentRunner({
      runAgent,
      provider: { baseURL: env.SHIP_STEWARD_BASE_URL, apiKey: env.SHIP_STEWARD_API_KEY, name: 'steward' },
      model,
      projectDir: cwd,
      maxIterations: Number(shipCfg.steward?.max_iterations || 30),
      // Агент steward — внутри спана роли в trace MR (E3.G3).
      tracer: trace ? createTracer(telemetry.emitSpan, { traceId: trace.ids.traceId }) : undefined,
      parentSpan: trace ? { id: trace.spanId } : null,
      log: (name) => console.log(`  · ${name}`),
    });
    return runner(task, { rules });
  };
}

async function runStewardRole({ project, iid, trace }) {
  const token = env.MAI_SHIP_STEWARD_TOKEN || env.GITLAB_TOKEN;
  const stewardGitlab = createGitlab({ url: env.GITLAB_URL || env.CI_SERVER_URL, token });
  const cwd = env.CI_PROJECT_DIR || process.cwd();
  const git = (gitArgs) => execFileSync('git', gitArgs, { cwd, encoding: 'utf8' });
  const cfg = await shipConfigOf(stewardGitlab, project, iid);
  const out = await runSteward({
    gitlab: stewardGitlab,
    project,
    iid,
    git,
    runAgentTask: stewardAgent({ gitlab: stewardGitlab, project, iid, cwd, trace }),
    push: stewardPush({ cwd, token }),
    model: String(cfg.providers?.steward || cfg.providers?.executor || ''),
    env,
    dryRun: dryRunFlag(),
  });
  if (trace) trace.attrs = { 'ship.status': out.status, 'ship.reason': out.reason, 'ship.commit': out.sha };
  for (const r of out.replies || []) console.log(`MAI Ship steward: ${r}`);
  console.log(`MAI Ship steward: ${out.status}${out.reason ? ` — ${out.reason}` : ''}${out.sha ? ` — коммит ${out.sha.slice(0, 12)}` : ''}`);
  if (out.task && dryRunFlag()) console.log(`\n${out.task}`);
  return 0;
}

/** Клиент модели роли: без адреса, ключа или модели — null (роль решает, что делать). */
function roleClient(prefix, model, meter) {
  const baseURL = env[`SHIP_${prefix}_BASE_URL`];
  const apiKey = env[`SHIP_${prefix}_API_KEY`];
  if (!baseURL || !apiKey || !model) return null;
  const client = new OpenAI({ baseURL, apiKey, maxRetries: 2 });
  return meter ? meter.wrap(client, model) : client;
}

async function runReviewRole({ gitlab, project, iid, trace }) {
  const makeModel = (shipCfg, meter) => {
    const model = modelId(shipCfg.providers?.reviewer);
    const client = roleClient('REVIEWER', model, meter);
    return client ? createReviewModel({ client, model }) : null;
  };
  const out = await runReview({ gitlab, project, iid, makeModel, env, dryRun: dryRunFlag() });
  const blocking = out.findings?.filter((f) => f.severity === 'blocking').length;
  if (trace) trace.attrs = { 'ship.status': out.status, 'ship.reason': out.reason, 'ship.findings': out.findings?.length, 'ship.findings.blocking': blocking };
  if (out.status !== 'done' && out.status !== 'planned') {
    console.log(`MAI Ship ревью: ${out.status === 'error' ? 'ошибка' : 'пропуск'} — ${out.reason}`);
    return out.status === 'error' ? 1 : 0;
  }
  console.log(`MAI Ship ревью: находок ${out.findings.length} (blocking: ${blocking}), отброшено проверкой ${out.dropped}`);
  if (out.summary) console.log(`\n${out.summary}`);
  return 0;
}

async function runApproverRole({ gitlab, project, iid, trace }) {
  const makeClassifier = (shipCfg, meter) => {
    const model = modelId(shipCfg.providers?.approver);
    const client = roleClient('APPROVER', model, meter);
    return client ? createClassifier({ client, model }) : null; // без модели классификаторы «не посчитаны» → человек
  };
  const out = await runApprove({ gitlab, project, iid, makeClassifier, env, dryRun: dryRunFlag() });
  if (trace) trace.attrs = { 'ship.status': out.status, 'ship.reason': out.reason, 'ship.decision': out.result?.decision, 'ship.action': out.result?.action, 'ship.rule': out.result?.rule };
  if (out.status === 'skipped') {
    console.log(`MAI Ship approver: пропуск — ${out.reason}`);
    return 0;
  }
  const r = out.result;
  console.log(`MAI Ship approver: ${r.decision} (${r.action}) — правило ${r.rule}${r.reason && r.reason !== `правило ${r.rule}` ? `: ${r.reason}` : ''}`);
  // JSONL-журнал для артефакта CI (E3.F6).
  const journal = option('--journal');
  if (journal && out.record) fs.appendFileSync(journal, `${JSON.stringify(out.record)}\n`);
  if (out.note && dryRunFlag()) console.log(`\n${out.note}`);
  if (out.status === 'stale') console.log(`Апрув не поставлен: ${out.reason}`);
  if (args.includes('--gate')) {
    const code = await gateExitCode(out, { gitlab, project, iid, botUsername: env.MAI_SHIP_BOT_USERNAME || 'mai-ship-approver', policyMode: out.policyMode });
    if (code === 3) console.log('Нужен апрув человека: апрувните MR и перезапустите джобу ship:approval.');
    return code;
  }
  return r.action === 'block' ? 2 : 0;
}

const ROLE_RUNNERS = { steward: runStewardRole, review: runReviewRole };

/** Роль MAI Ship: steward, review или approver (по умолчанию). */
async function runRole(options) {
  return (Object.hasOwn(ROLE_RUNNERS, role) ? ROLE_RUNNERS[role] : runApproverRole)(options);
}

// Без process.exit(): на Windows (Node 24) выход сразу после fetch OTLP роняет процесс
// (UV_HANDLE_CLOSING) — даём циклу событий закрыть сокеты; запасной таймер не держит процесс.
const finish = (code) => {
  process.exitCode = code;
  setTimeout(() => process.exit(code), 10_000).unref();
};
main().then(finish, (err) => {
  console.error(`MAI Ship ${role || ""}: ${err.message}`);
  finish(1);
});
