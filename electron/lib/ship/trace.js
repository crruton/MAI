/**
 * MAI Ship: один trace на MR (E3.G3, ADR 0130). Без Electron.
 *
 * Шаги MR идут в разных процессах: `/ship` и `/fix-ci` в MAI на машине разработчика, роли
 * review / approve / steward в джобах CI, merge — в GitLab. Общего контекста у них нет, поэтому
 * traceId не передаётся, а вычисляется одинаково везде из ключа MR:
 *
 *   <хост GitLab>/<путь проекта-источника>#<ветка-источник>
 *
 * Ключ известен до появления MR (на `/ship` — из `origin` и текущей ветки), в CI — из
 * переменных `CI_*` или из API. Корневой спан `ship.mr` (создание MR → merge) с детерминированным
 * spanId отправляет `mai ship trace` на merge-коммите; шаги ссылаются на него как на родителя
 * и видны в Tempo до того, как корень придёт.
 *
 * Ограничение: новый MR из той же ветки после merge попадёт в тот же trace (ветки после merge
 * обычно удаляются).
 */
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

/** Хост и путь проекта из адреса remote: https, ssh://, scp-вид git@host:path. */
export function parseRemote(url = '') {
  const u = String(url).trim();
  if (!u) return null;
  let m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+?)(?:\.git)?\/?$/i.exec(u);
  if (!m) m = /^(?:[^@/]+@)?([^/:]+):(?!\/)(.+?)(?:\.git)?\/?$/.exec(u);
  return m ? { host: m[1].toLowerCase(), path: m[2].replace(/^\/+/, '') } : null;
}

/** Ключ MR; без хоста, пути или ветки — пустая строка (trace не строится). */
export function mrTraceKey({ host = '', path = '', branch = '' } = {}) {
  const h = String(host).trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/[:/].*$/, '');
  const p = String(path).trim().toLowerCase().replace(/^\/+|\/+$/g, '').replace(/\.git$/, '');
  const b = String(branch).trim();
  return h && p && b ? `${h}/${p}#${b}` : '';
}

/** traceId (32 hex) и spanId корня `ship.mr` (16 hex) из ключа. */
export function mrTraceIds(key) {
  if (!key) return null;
  return { traceId: sha(`mai-ship:trace:${key}`).slice(0, 32), rootSpanId: sha(`mai-ship:root:${key}`).slice(0, 16) };
}

/** Ключ из переменных джобы MR-pipeline; не MR-pipeline — пустая строка. */
export function ciTraceKey(env = {}) {
  const host = env.CI_SERVER_HOST || (env.CI_SERVER_URL ? new URL(env.CI_SERVER_URL).hostname : '');
  return mrTraceKey({ host, path: env.CI_MERGE_REQUEST_SOURCE_PROJECT_PATH || '', branch: env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME || '' });
}

/** Ключ по MR из API: путь проекта-источника (форк — свой проект). */
export async function apiTraceKey(gitlab, mr, serverUrl) {
  if (!mr?.source_branch) return '';
  let path = '';
  if (mr.source_project_id && mr.source_project_id !== mr.target_project_id) {
    path = (await gitlab.getProject(mr.source_project_id))?.path_with_namespace || '';
  } else {
    path = String(mr.references?.full || '').replace(/!\d+$/, '') || (await gitlab.getProject(mr.project_id || mr.target_project_id))?.path_with_namespace || '';
  }
  const host = serverUrl ? new URL(serverUrl).hostname : mr.web_url ? new URL(mr.web_url).hostname : '';
  return mrTraceKey({ host, path, branch: mr.source_branch });
}

/** Ключ папки на машине разработчика: `origin` и текущая ветка (для `/ship` и `/fix-ci`). */
export async function localTraceKey(cwd, { exec = gitOut } = {}) {
  const [remote, branch] = await Promise.all([exec(['remote', 'get-url', 'origin'], cwd), exec(['rev-parse', '--abbrev-ref', 'HEAD'], cwd)]);
  const r = parseRemote(remote);
  return r && branch && branch !== 'HEAD' ? mrTraceKey({ host: r.host, path: r.path, branch }) : '';
}

function gitOut(args, cwd) {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 10_000 }, (err, stdout) => resolve(err ? '' : String(stdout).trim()));
  });
}

/** Новый случайный spanId (спан роли создаётся заранее: агент steward вкладывается в него). */
export const newSpanId = () => crypto.randomBytes(8).toString('hex');

/**
 * Корневой спан MR: от создания до merge (или закрытия). `entry` — факты MR из report.mrEntry
 * (решение approver'а, апрувы людей, расход) → атрибуты для метрик потока E3.G1.
 */
export function rootSpan(mr, ids, entry = null) {
  const labels = Array.isArray(mr.labels) ? mr.labels : [];
  const facts = entry
    ? {
        'ship.decision': entry.decision?.decision || '',
        'ship.policy_mode': entry.decision?.mode || '',
        'ship.human_approvals': entry.humanApprovals == null ? undefined : entry.humanApprovals,
        // Без человека — как в report.flowMetrics: approve в enforce и ни одного апрува человека.
        'ship.without_human': entry.humanApprovals == null ? undefined : entry.decision?.decision === 'approve' && entry.decision?.mode === 'enforce' && entry.humanApprovals === 0,
        'ship.cost_usd': entry.cost?.usd ? String(entry.cost.usd) : undefined,
      }
    : {};
  const span = rootSpanBase(mr, ids);
  span.attributes = {
    ...span.attributes,
    ...facts,
    'ship.revert': /^Revert "/.test(String(mr.title || '')),
    'ship.escalated': labels.includes('ship::needs-human') || entry?.decision?.decision === 'require_human',
  };
  return span;
}

function rootSpanBase(mr, ids) {
  const startMs = Date.parse(mr.created_at || '') || Date.now();
  const endMs = Date.parse(mr.merged_at || mr.closed_at || '') || Date.now();
  return {
    name: 'ship.mr',
    traceId: ids.traceId,
    spanId: ids.rootSpanId,
    startMs,
    endMs: Math.max(endMs, startMs + 1),
    attributes: {
      'ship.mr.iid': Number(mr.iid) || undefined,
      'ship.mr.url': mr.web_url || '',
      'ship.mr.state': mr.state || '',
      'ship.lead_time_s': mr.state === 'merged' && mr.merged_at ? Math.max(0, Math.round((endMs - startMs) / 1000)) : undefined,
      'ship.mr.source_branch': mr.source_branch || '',
      'ship.mr.target_branch': mr.target_branch || '',
      'ship.mr.merged_by': mr.merged_by?.username || '',
      'ship.mr.labels': Array.isArray(mr.labels) ? mr.labels.filter((l) => String(l).startsWith('ship::')).join(',') : '',
    },
    error: mr.state === 'closed' ? 'MR закрыт без merge' : '',
  };
}

/**
 * Трассировщик с отложенной отправкой (для `/ship` и `/fix-ci` в MAI): спаны копятся в памяти,
 * `flush(ids, emit)` отправляет их с traceId MR, спаны верхнего уровня — детьми `ship.mr`.
 * Без ids (ключ не определился) — отправляет как обычный прогон со своим traceId.
 */
export function createBufferedTracer({ limit = 2000 } = {}) {
  const spans = [];
  const localTrace = crypto.randomBytes(16).toString('hex');
  const tracer = {
    traceId: localTrace,
    start(name, attributes = {}, parent = null) {
      const spanId = newSpanId();
      const startMs = Date.now();
      let ended = false;
      return {
        id: spanId,
        traceId: localTrace,
        end(extra = {}, error = '') {
          if (ended || spans.length >= limit) return;
          ended = true;
          spans.push({ name, spanId, parentSpanId: parent?.id || undefined, startMs, endMs: Date.now(), attributes: { ...attributes, ...extra }, error: error ? String(error).slice(0, 500) : '' });
        },
      };
    },
  };
  const flush = (ids, emit, extra = {}) => {
    const out = spans.splice(0);
    for (const s of out) {
      const top = !s.parentSpanId;
      try {
        emit(s.name, {
          ...s,
          traceId: ids?.traceId || localTrace,
          parentSpanId: top ? ids?.rootSpanId || undefined : s.parentSpanId,
          attributes: top ? { ...s.attributes, ...extra } : s.attributes,
        });
      } catch {
        /* телеметрия не ломает прогон */
      }
    }
    return out.length;
  };
  return { tracer, flush, size: () => spans.length };
}
