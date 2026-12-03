/**
 * Метрики агента (F23, ADR 0094): счётчики из спанов, цены, OTLP-пакет и
 * согласованность с дашбордом Grafana.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMetrics, priceOf, METRIC_NAMES } from '../electron/lib/metrics.js';
import { check, pass, fail } from './lib/check.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

console.log('[1] цены');
const pricing = { 'gpt-5': { input: 1.25, output: 10 }, 'mai/glm-4.6': { input: 0.6, output: 2.2 }, bad: { input: 'x' } };
check('точное имя и «провайдер/модель» → модель', priceOf(pricing, 'gpt-5')?.output === 10 && priceOf(pricing, 'openai/gpt-5')?.input === 1.25 && priceOf(pricing, 'mai/glm-4.6')?.input === 0.6);
check('нет цены или неверная — null', priceOf(pricing, 'other') === null && priceOf(pricing, 'bad') === null && priceOf(undefined, 'x') === null);

console.log('[2] спаны → счётчики');
let t = 1_700_000_000_000;
const m = createMetrics({ pricing: () => pricing, now: () => t });
m.fromSpan('agent.step', { attributes: { 'agent.model': 'openai/gpt-5', 'gen_ai.usage.input_tokens': 2000, 'gen_ai.usage.output_tokens': 300, 'agent.step.duration_ms': 4000, 'gen_ai.server.time_to_first_token': 0.8 } });
m.fromSpan('agent.step', { attributes: { 'agent.model': 'openai/gpt-5', 'gen_ai.usage.input_tokens': 1000, 'agent.step.duration_ms': 2000 } });
m.fromSpan('agent.step', { attributes: { 'agent.model': 'local/qwen' , 'gen_ai.usage.input_tokens': 50, 'gen_ai.usage.output_tokens': 5 } });
m.fromSpan('agent.step', { attributes: { 'agent.model': 'openai/gpt-5' }, error: 'HTTP 500' });
m.fromSpan('agent.step', { attributes: { 'agent.model': 'openai/gpt-5' }, error: 'остановлено' });
m.fromSpan('agent.tool', { attributes: { 'agent.tool': 'read_file', 'agent.tool.class': 'read', 'agent.decision': 'allow', 'agent.tool.ok': true } });
m.fromSpan('agent.tool', { attributes: { 'agent.tool': 'run_shell', 'agent.tool.class': 'exec', 'agent.decision': 'ask', 'agent.approved': false, 'agent.tool.ok': false } });
m.fromSpan('agent.tool', { attributes: { 'agent.tool': 'write_file', 'agent.tool.class': 'write', 'agent.decision': 'deny' } , error: 'запрещено' });
m.fromSpan('agent.tool', { attributes: { 'agent.tool': 'glob' } });
m.fromSpan('agent.run', { attributes: {} });
m.fromSpan('agent.run', { attributes: { 'agent.stopped': true } });
m.fromSpan('agent.run', { attributes: {}, error: 'Модель не отвечала' });
m.fromSpan('runtime.run', { attributes: {} });
const get = (name, labels) => m.series().filter((s) => s.name === name && Object.entries(labels).every(([k, v]) => s.labels[k] === v)).reduce((a, s) => a + s.value, 0);
check('токены суммируются по модели и виду', get('mai_tokens', { model: 'openai/gpt-5', kind: 'input' }) === 3000 && get('mai_tokens', { model: 'openai/gpt-5', kind: 'output' }) === 300);
check('стоимость: (3000×1,25 + 300×10) / 1e6', Math.abs(get('mai_cost_usd', { model: 'openai/gpt-5' }) - 0.00675) < 1e-12, get('mai_cost_usd', { model: 'openai/gpt-5' }));
check('модель без цены — токены есть, стоимости нет', get('mai_tokens', { model: 'local/qwen' }) === 55 && get('mai_cost_usd', { model: 'local/qwen' }) === 0);
check('ошибка модели считается, остановка — нет', get('mai_model_errors', { model: 'openai/gpt-5' }) === 1);
check('инструменты: ok и ошибки (по флагу и по error)', get('mai_tool_calls', { ok: 'true' }) === 2 && get('mai_tool_calls', { tool: 'run_shell', ok: 'false' }) === 1 && get('mai_tool_calls', { tool: 'write_file', ok: 'false' }) === 1);
check('решения: allow, ask+отклонено, deny; без решения — нет записи', get('mai_permission_decisions', { decision: 'allow', approved: 'true' }) === 1 && get('mai_permission_decisions', { decision: 'ask', approved: 'false', cls: 'exec' }) === 1 && get('mai_permission_decisions', { decision: 'deny' }) === 1 && get('mai_permission_decisions', {}) === 3);
check('прогоны: ok, stopped, error', get('mai_agent_runs', { outcome: 'ok' }) === 1 && get('mai_agent_runs', { outcome: 'stopped' }) === 1 && get('mai_agent_runs', { outcome: 'error' }) === 1);
const hist = (name) => m.series().find((s) => s.name === name && s.labels.model === 'openai/gpt-5');
const ttft = hist('mai_model_ttft_seconds');
check('TTFT — гистограмма: одно наблюдение 0,8 с в корзине ≤ 1 с; шаг без чанка не входит', ttft?.count === 1 && Math.abs(ttft.value - 0.8) < 1e-12 && ttft.buckets[2] === 1 && ttft.buckets.reduce((a, b) => a + b, 0) === 1, JSON.stringify(ttft));
const step = hist('mai_model_step_seconds');
check('длительность шагов — гистограмма: 4 с и 2 с; ошибки и остановки не считаются', step?.count === 2 && step.value === 6 && step.buckets[1] === 1 && step.buckets[2] === 1, JSON.stringify(step));
check('чужие спаны не считаются', !m.series().some((s) => /runtime/.test(s.name)));

console.log('[3] OTLP');
t += 15_000;
const res = { attributes: [{ key: 'service.name', value: { stringValue: 'mai-code' } }] };
const otlp = m.toOtlp(res);
const ms = otlp.resourceMetrics[0].scopeMetrics[0].metrics;
const sums = ms.filter((x) => x.sum);
const hists = ms.filter((x) => x.histogram);
check('шесть сумм — монотонные кумулятивные', sums.length === 6 && sums.every((x) => x.sum.isMonotonic && x.sum.aggregationTemporality === 2) && ms.every((x) => METRIC_NAMES.includes(x.name)), ms.map((x) => x.name).join());
const hp = hists.find((x) => x.name === 'mai_model_ttft_seconds')?.histogram.dataPoints[0];
check('две гистограммы: кумулятивные, корзин на одну больше границ, count строкой', hists.length === 2 && hists.every((x) => x.histogram.aggregationTemporality === 2) && hp.bucketCounts.length === hp.explicitBounds.length + 1 && hp.count === '1' && typeof hp.sum === 'number', JSON.stringify(hp));
const cost = ms.find((x) => x.name === 'mai_cost_usd').sum.dataPoints[0];
const tokens = ms.find((x) => x.name === 'mai_tokens').sum.dataPoints[0];
check('стоимость — asDouble, счётчики — asInt строкой', typeof cost.asDouble === 'number' && typeof tokens.asInt === 'string');
check('начало ряда — старт процесса, время — сейчас', tokens.startTimeUnixNano === String(1_700_000_000_000n * 1_000_000n) && tokens.timeUnixNano === String(BigInt(t) * 1_000_000n));
check('повтор без изменений — null; force — пакет', m.toOtlp(res) === null && m.toOtlp(res, { force: true }) !== null);
check('пустые метрики — null даже с force', createMetrics().toOtlp(res, { force: true }) === null);

console.log('[4] дашборд Grafana');
const dash = JSON.parse(fs.readFileSync(path.join(root, 'infra/observability/grafana/dashboards/mai-code-overview.json'), 'utf8'));
const exprs = dash.panels.flatMap((p) => (p.targets || []).map((x) => x.expr));
const used = new Set(exprs.flatMap((e) => [...e.matchAll(/\b(mai_[a-z_]+?)_(?:total|bucket|sum|count)\b/g)].map((x) => x[1])));
check('дашборд ссылается только на метрики из metrics.js', [...used].every((n) => METRIC_NAMES.includes(n)), [...used].join());
check('каждая метрика агента — хотя бы на одной панели', METRIC_NAMES.every((n) => used.has(n)), METRIC_NAMES.filter((n) => !used.has(n)).join());
const titles = dash.panels.map((p) => p.title);
check('панели: токены, стоимость, ошибки инструментов, отказы разрешений', ['Токены по моделям', 'Стоимость по моделям', 'Ошибки инструментов', 'Отказы разрешений, час'].every((x) => titles.includes(x)));
check('панели не перекрываются', (() => {
  const boxes = dash.panels.map((p) => p.gridPos);
  return boxes.every((a, i) => boxes.every((b, j) => i === j || a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y));
})());
check('id панелей уникальны', new Set(dash.panels.map((p) => p.id)).size === dash.panels.length);
check('строка MAI Ship: короткие серии джоб — last_over_time, не increase', dash.panels.filter((p) => (p.targets || []).some((x) => /mai_ship_/.test(x.expr))).every((p) => p.targets.every((x) => !/increase\(mai_ship/.test(x.expr) && /last_over_time\(mai_ship/.test(x.expr))));

console.log('[4a] навыки (E1.12)');
{
  const k = createMetrics();
  k.fromSpan('agent.tool', { attributes: { 'agent.tool': 'load_skill', 'agent.tool.class': 'read', 'agent.skill': 'tdd', 'agent.tool.ok': true } });
  k.fromSpan('agent.tool', { attributes: { 'agent.tool': 'load_skill', 'agent.tool.class': 'read', 'agent.skill': 'old', 'agent.tool.ok': false } });
  k.fromSpan('agent.tool', { attributes: { 'agent.tool': 'read_file', 'agent.tool.class': 'read' } });
  const loads = k.series().filter((x) => x.name === 'mai_skill_loads');
  check('загрузки навыков по имени и исходу; прочие инструменты — нет', loads.length === 2 && loads.some((x) => x.labels.skill === 'tdd' && x.labels.ok === 'true') && loads.some((x) => x.labels.skill === 'old' && x.labels.ok === 'false'), JSON.stringify(loads));
}

console.log('[5] MAI Ship (E3.G1)');
{
  const s = createMetrics();
  s.fromSpan('ship.mr', { attributes: { 'ship.mr.state': 'merged', 'ship.lead_time_s': 7200, 'ship.without_human': true, 'ship.cost_usd': '0.42', 'ship.revert': false, 'ship.escalated': false } });
  s.fromSpan('ship.mr', { attributes: { 'ship.mr.state': 'merged', 'ship.lead_time_s': 3600, 'ship.without_human': false, 'ship.revert': true, 'ship.escalated': true } });
  s.fromSpan('ship.mr', { attributes: { 'ship.mr.state': 'closed', 'ship.escalated': false } });
  s.fromSpan('ship.approve', { attributes: { 'ship.decision': 'require_human', 'ship.action': 'needs_human' } });
  s.fromSpan('ship.approve', { attributes: { 'ship.status': 'skipped' } });
  s.fromSpan('ship.review', { attributes: { 'ship.status': 'done', 'ship.findings': 5, 'ship.findings.blocking': 2 } });
  s.fromSpan('ship.steward', { attributes: { 'ship.status': 'fixed' } });
  const g = (name, labels = {}) => s.series().filter((x) => x.name === name && Object.entries(labels).every(([k, v]) => x.labels[k] === v)).reduce((n, x) => n + x.value, 0);
  check('MR: влито без человека и с человеком, закрыт', g('mai_ship_mrs', { outcome: 'merged', human: 'false' }) === 1 && g('mai_ship_mrs', { outcome: 'merged', human: 'true' }) === 1 && g('mai_ship_mrs', { outcome: 'closed', human: 'unknown' }) === 1);
  check('lead time — сумма влитых, стоимость, revert, эскалации', g('mai_ship_lead_time_seconds') === 10800 && g('mai_ship_cost_usd') === 0.42 && g('mai_ship_reverts') === 1 && g('mai_ship_escalations') === 1);
  check('решения approver\'а; пропуск без решения не считается', g('mai_ship_decisions', { decision: 'require_human', action: 'needs_human' }) === 1 && g('mai_ship_decisions') === 1);
  check('ревью: прогон и находки по уровню; steward', g('mai_ship_review_runs', { status: 'done' }) === 1 && g('mai_ship_review_findings', { severity: 'blocking' }) === 2 && g('mai_ship_review_findings', { severity: 'other' }) === 3 && g('mai_ship_steward_runs', { status: 'fixed' }) === 1);
  const otlp2 = s.toOtlp({ attributes: [] });
  const point = (n) => otlp2.resourceMetrics[0].scopeMetrics[0].metrics.find((x) => x.name === n).sum.dataPoints[0];
  check('lead time и стоимость Ship — asDouble', typeof point('mai_ship_lead_time_seconds').asDouble === 'number' && typeof point('mai_ship_cost_usd').asDouble === 'number');
}

console.log(`\nИтог: ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
