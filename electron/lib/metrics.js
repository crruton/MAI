/**
 * Метрики агента для Grafana (F23, ADR 0094): счётчики из спанов прогона
 * (ADR 0063) → OTLP/HTTP `/v1/metrics` → otel-collector → Prometheus.
 *
 * Имена в Prometheus (экспортёр коллектора добавляет `_total` монотонным суммам):
 *   mai_agent_runs_total{outcome}                       прогоны: ok / error / stopped
 *   mai_tokens_total{model, kind}                       токены: input / output
 *   mai_cost_usd_total{model}                           стоимость по ценам из telemetry.pricing
 *   mai_model_errors_total{model}                       ошибки запроса к модели
 *   mai_model_steps_total{model}                        успешные шаги модели (запросы с ответом)
 *   mai_model_ttft_seconds_total{model}                 сумма TTFT: средний = / mai_model_ttft_steps
 *   mai_model_ttft_steps_total{model}                   шаги, где TTFT известен (был хотя бы один чанк)
 *   mai_model_step_seconds_total{model}                 сумма длительности шагов: средняя = / mai_model_steps
 *   mai_tool_calls_total{tool, cls, ok}                 вызовы инструментов
 *   mai_permission_decisions_total{cls, decision, approved}  решения PolicyEngine
 *   mai_skill_loads_total{skill, ok}                    загрузки навыков агентом (E1.12, ADR 0133)
 *
 * MAI Ship (E3.G1) — из спанов trace MR (ADR 0130); каждая джоба CI — свой service_instance_id:
 *   mai_ship_mrs_total{outcome, human}                  MR: merged / closed; human=false — влит без человека
 *   mai_ship_lead_time_seconds_total                    сумма lead time влитых MR (среднее = / mai_ship_mrs)
 *   mai_ship_cost_usd_total                             расход моделей на MR
 *   mai_ship_reverts_total, mai_ship_escalations_total  revert и эскалации к человеку
 *   mai_ship_decisions_total{decision, action}          решения approver'а
 *   mai_ship_review_runs_total{status}, mai_ship_review_findings_total{severity}, mai_ship_steward_runs_total{status}
 *
 * Модуль не зависит от Electron.
 */

export const METRIC_NAMES = ['mai_agent_runs', 'mai_tokens', 'mai_cost_usd', 'mai_model_errors', 'mai_model_steps', 'mai_model_ttft_seconds', 'mai_model_ttft_steps', 'mai_model_step_seconds', 'mai_tool_calls', 'mai_permission_decisions', 'mai_skill_loads', 'mai_ship_mrs', 'mai_ship_lead_time_seconds', 'mai_ship_cost_usd', 'mai_ship_reverts', 'mai_ship_escalations', 'mai_ship_decisions', 'mai_ship_review_runs', 'mai_ship_review_findings', 'mai_ship_steward_runs'];

const DOUBLE = new Set(['mai_model_ttft_seconds', 'mai_model_step_seconds', 'mai_cost_usd', 'mai_ship_cost_usd', 'mai_ship_lead_time_seconds']);

/** Цена модели за 1 млн токенов: точное имя или «провайдер/модель» → { input, output }. */
export function priceOf(pricing = {}, model = '') {
  const key = String(model || '');
  const p = pricing[key] || pricing[key.split('/').pop()];
  if (!p || typeof p !== 'object') return null;
  const input = Number(p.input);
  const output = Number(p.output);
  return Number.isFinite(input) && Number.isFinite(output) ? { input, output } : null;
}

const okLabel = (a, error) => (error || a['agent.tool.ok'] === false ? 'false' : 'true');
const statusLabel = (a, error) => a['ship.status'] || (error ? 'error' : 'unknown');

function agentStepMetrics(add, a, error, pricing) {
  const model = a['agent.model'] || 'unknown';
  if (error) {
    if (error !== 'остановлено') add('mai_model_errors', { model });
    return;
  }
  const input = Number(a['gen_ai.usage.input_tokens']) || 0;
  const output = Number(a['gen_ai.usage.output_tokens']) || 0;
  add('mai_tokens', { model, kind: 'input' }, input);
  add('mai_tokens', { model, kind: 'output' }, output);
  const price = priceOf(pricing() || {}, model);
  if (price) add('mai_cost_usd', { model }, (input * price.input + output * price.output) / 1_000_000);
  stepTimeMetrics(add, model, a);
}

/** Время шага: число шагов, их длительность и TTFT (шаг без чанка в TTFT не входит). */
function stepTimeMetrics(add, model, a) {
  add('mai_model_steps', { model });
  add('mai_model_step_seconds', { model }, (Number(a['agent.step.duration_ms']) || 0) / 1000);
  const ttft = Number(a['gen_ai.server.time_to_first_token']) || 0;
  add('mai_model_ttft_seconds', { model }, ttft);
  add('mai_model_ttft_steps', { model }, ttft > 0 ? 1 : 0);
}

/** Метрики потока MAI Ship (E3.G1): корень trace MR приходит один раз — на merge. */
function shipMrMetrics(add, a) {
  const outcome = a['ship.mr.state'] === 'merged' ? 'merged' : 'closed';
  const without = a['ship.without_human'];
  const human = without === true ? 'false' : without === false ? 'true' : 'unknown';
  add('mai_ship_mrs', { outcome, human });
  if (outcome === 'merged' && Number.isFinite(a['ship.lead_time_s'])) add('mai_ship_lead_time_seconds', {}, a['ship.lead_time_s']);
  if (Number(a['ship.cost_usd']) > 0) add('mai_ship_cost_usd', {}, Number(a['ship.cost_usd']));
  if (a['ship.revert'] === true) add('mai_ship_reverts', {});
  if (a['ship.escalated'] === true) add('mai_ship_escalations', {});
}

function shipReviewMetrics(add, a, error) {
  const blocking = Number(a['ship.findings.blocking']) || 0;
  add('mai_ship_review_runs', { status: statusLabel(a, error) });
  add('mai_ship_review_findings', { severity: 'blocking' }, blocking);
  add('mai_ship_review_findings', { severity: 'other' }, (Number(a['ship.findings']) || 0) - blocking);
}

function agentToolMetrics(add, a, error) {
  const cls = a['agent.tool.class'] || '';
  const ok = okLabel(a, error);
  add('mai_tool_calls', { tool: a['agent.tool'] || 'unknown', cls, ok });
  if (a['agent.skill']) add('mai_skill_loads', { skill: a['agent.skill'], ok });
  if (a['agent.decision']) add('mai_permission_decisions', { cls, decision: a['agent.decision'], approved: a['agent.approved'] === false ? 'false' : 'true' });
}

/** Спан → счётчики, по имени спана. */
const SPAN_METRICS = {
  'agent.run': (add, a, error) => add('mai_agent_runs', { outcome: a['agent.stopped'] || error === 'остановлено' ? 'stopped' : error ? 'error' : 'ok' }),
  'agent.step': agentStepMetrics,
  'ship.mr': shipMrMetrics,
  'ship.approve': (add, a) => {
    if (a['ship.decision']) add('mai_ship_decisions', { decision: a['ship.decision'], action: a['ship.action'] || '' });
  },
  'ship.steward': (add, a, error) => add('mai_ship_steward_runs', { status: statusLabel(a, error) }),
  'ship.review': shipReviewMetrics,
  'agent.tool': agentToolMetrics,
};

/** OTLP-точка суммы: метки, начало и момент, значение (double или int по имени метрики). */
function dataPoint(s, startNano, time) {
  return {
    attributes: Object.entries(s.labels).map(([key, value]) => ({ key, value: { stringValue: value } })),
    startTimeUnixNano: startNano,
    timeUnixNano: time,
    ...(DOUBLE.has(s.name) ? { asDouble: s.value } : { asInt: String(Math.round(s.value)) }),
  };
}

export function createMetrics({ pricing = () => ({}), now = () => Date.now() } = {}) {
  const startNano = String(BigInt(now()) * 1_000_000n);
  const series = new Map(); // name|labels → { name, labels, value }
  let dirty = false;

  const add = (name, labels, value = 1) => {
    if (!value || !Number.isFinite(value)) return;
    const clean = Object.fromEntries(Object.entries(labels).map(([k, v]) => [k, String(v ?? '').slice(0, 120)]));
    const key = `${name}|${JSON.stringify(clean)}`;
    const item = series.get(key) || { name, labels: clean, value: 0 };
    item.value += value;
    series.set(key, item);
    dirty = true;
  };

  /** Спан закончился → счётчики. `attributes` — как у tracer.end. */
  const fromSpan = (name, { attributes = {}, error = '' } = {}) => {
    if (Object.hasOwn(SPAN_METRICS, name)) SPAN_METRICS[name](add, attributes, error, pricing);
  };

  /** OTLP-пакет: кумулятивные монотонные суммы с начала процесса. null — нечего слать. */
  const toOtlp = (resource, { force = false } = {}) => {
    if (!dirty && !force) return null;
    dirty = false;
    const time = String(BigInt(now()) * 1_000_000n);
    const byName = new Map();
    for (const s of series.values()) {
      if (!byName.has(s.name)) byName.set(s.name, []);
      byName.get(s.name).push(dataPoint(s, startNano, time));
    }
    if (!byName.size) return null;
    // aggregationTemporality 2 — CUMULATIVE.
    const metrics = [...byName].map(([metric, dataPoints]) => ({ name: metric, sum: { dataPoints, aggregationTemporality: 2, isMonotonic: true } }));
    return { resourceMetrics: [{ resource, scopeMetrics: [{ scope: { name: 'mai-code.agent' }, metrics }] }] };
  };

  return { add, fromSpan, toOtlp, series: () => [...series.values()].map((s) => ({ ...s })) };
}
