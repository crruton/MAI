import crypto from 'node:crypto';
import { loadSettings } from './config.js';
import { redactSecrets } from './guardrails.js';
import { createMetrics } from './metrics.js';

/**
 * Минимальный OTLP/HTTP-экспортёр без внешних зависимостей.
 *
 * Включается настройкой telemetry.enabled или переменной
 * OTEL_EXPORTER_OTLP_ENDPOINT. Отправка не блокирует UI: ошибки сети
 * игнорируются. Секреты маскируются перед отправкой.
 */

function config() {
  let settings = {};
  try {
    settings = loadSettings();
  } catch {
    settings = {};
  }
  const telemetry = settings.telemetry || {};
  // Включено в настройках — адрес и имя сервиса из настроек. Иначе (CLI, CI) главнее переменные
  // OTEL_*: адрес по умолчанию 127.0.0.1:4318 из настроек не должен перекрывать коллектор CI (E3.G3).
  const envEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT || '';
  const fromSettings = Boolean(telemetry.enabled);
  const endpoint = String(
    (fromSettings ? telemetry.endpoint || envEndpoint : envEndpoint || telemetry.endpoint) || '',
  ).replace(/\/$/, '');
  return {
    enabled: Boolean(telemetry.enabled || envEndpoint),
    endpoint,
    serviceName: (fromSettings ? telemetry.serviceName || process.env.OTEL_SERVICE_NAME : process.env.OTEL_SERVICE_NAME || telemetry.serviceName) || 'mai-code',
  };
}

export function telemetryStatus() {
  const cfg = config();
  return { enabled: cfg.enabled, endpoint: cfg.endpoint, serviceName: cfg.serviceName };
}

function hex(bytes) {
  return crypto.randomBytes(bytes).toString('hex');
}

function attrs(attributes = {}) {
  return Object.entries(attributes)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) => {
      if (typeof value === 'boolean') return { key, value: { boolValue: value } };
      if (typeof value === 'number') return { key, value: { intValue: String(value) } };
      return { key, value: { stringValue: redactSecrets(String(value)).slice(0, 2000) } };
    });
}

function resource(cfg) {
  return {
    attributes: [
      { key: 'service.name', value: { stringValue: cfg.serviceName } },
      { key: 'service.version', value: { stringValue: '0.1.0' } },
      { key: 'deployment.environment', value: { stringValue: process.env.NODE_ENV || 'local' } },
      // Джоба CI — отдельный экземпляр: кумулятивные счётчики разных джоб не сливаются в одну серию (E3.G1).
      ...(process.env.CI_JOB_ID ? [{ key: 'service.instance.id', value: { stringValue: `ci-job-${process.env.CI_JOB_ID}` } }, { key: 'ci.project.path', value: { stringValue: process.env.CI_PROJECT_PATH || '' } }] : []),
    ],
  };
}

// Отправки в полёте: CLI (`mai ship`) дожидается их перед выходом — flushTelemetry().
const inflight = new Set();

/** Дождаться отправленных спанов и логов (не дольше timeoutMs). */
export async function flushTelemetry({ timeoutMs = 6000 } = {}) {
  if (!inflight.size) return;
  await Promise.race([Promise.allSettled([...inflight]), new Promise((r) => setTimeout(r, timeoutMs).unref?.())]);
}

function post(cfg, path, body) {
  const p = postNow(cfg, path, body);
  inflight.add(p);
  p.finally(() => inflight.delete(p));
  return p;
}

async function postNow(cfg, path, body) {
  if (!cfg.enabled || !cfg.endpoint) return false;
  try {
    const response = await fetch(`${cfg.endpoint}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export function emitLog(message, { severity = 'INFO', attributes = {} } = {}) {
  const cfg = config();
  if (!cfg.enabled) return;
  const now = String(BigInt(Date.now()) * 1_000_000n);
  const payload = {
    resourceLogs: [
      {
        resource: resource(cfg),
        scopeLogs: [
          {
            scope: { name: 'mai-code.app' },
            logRecords: [
              {
                timeUnixNano: now,
                severityNumber: severity === 'ERROR' ? 17 : severity === 'WARN' ? 13 : 9,
                severityText: severity,
                body: { stringValue: redactSecrets(String(message)).slice(0, 8000) },
                attributes: attrs(attributes),
              },
            ],
          },
        ],
      },
    ],
  };
  void post(cfg, '/v1/logs', payload);
}

// Метрики агента (F23, ADR 0094): счётчики из спанов, отправка раз в 15 с.
const metrics = createMetrics({
  pricing: () => {
    try {
      return loadSettings().telemetry?.pricing || {};
    } catch {
      return {};
    }
  },
});
let metricsTimer = null;

/** Отправить накопленные метрики сейчас (таймер и выход из приложения). */
export function flushMetrics({ force = false } = {}) {
  const cfg = config();
  if (!cfg.enabled) return Promise.resolve(false);
  const payload = metrics.toOtlp(resource(cfg), { force });
  return payload ? post(cfg, '/v1/metrics', payload) : Promise.resolve(false);
}

/** Для проверки: текущие счётчики. */
export const metricsSnapshot = () => metrics.series();

export function emitSpan(name, { startMs, endMs, attributes = {}, error = '', traceId = hex(16), spanId = hex(8), parentSpanId } = {}) {
  const cfg = config();
  if (!cfg.enabled) return Promise.resolve(false);
  metrics.fromSpan(name, { attributes, error });
  if (!metricsTimer) {
    metricsTimer = setInterval(() => void flushMetrics(), Number(process.env.MAI_METRICS_INTERVAL_MS || 15_000));
    metricsTimer.unref?.();
  }
  const start = BigInt(Math.round(startMs || Date.now())) * 1_000_000n;
  const end = BigInt(Math.round(endMs || Date.now())) * 1_000_000n;
  const payload = {
    resourceSpans: [
      {
        resource: resource(cfg),
        scopeSpans: [
          {
            scope: { name: 'mai-code.app' },
            spans: [
              {
                traceId,
                spanId,
                ...(parentSpanId ? { parentSpanId } : {}),
                name,
                kind: 1,
                startTimeUnixNano: String(start),
                endTimeUnixNano: String(end > start ? end : start + 1_000_000n),
                attributes: attrs(attributes),
                status: { code: error ? 2 : 1, message: error || undefined },
              },
            ],
          },
        ],
      },
    ],
  };
  return post(cfg, '/v1/traces', payload);
}
