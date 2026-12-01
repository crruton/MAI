/**
 * MAI как исполнитель задач Multica (E2.6, ADR 0139). Без Electron.
 *
 * Воркер берёт задачи Multica, назначенные агенту MAI (`--assignee <агент>`, статус `todo`),
 * и выполняет их безголовым MAI (`mai -p`, ADR 0077) в папке проекта:
 *   1. статус → `in_progress` и комментарий «MAI взял задачу» (не вышло — задачу не трогаем:
 *      её мог взять другой воркер);
 *   2. `mai -p` с текстом задачи и последними комментариями, режим и правила `allow` из настроек;
 *   3. комментарий с итогом (ответ агента, токены, сессия) и статус: успех → `in_review`
 *      (человек проверяет), сбой → `blocked` с причиной.
 * Демон Multica не нужен: протокол наш, CLI Multica — тот же, что у синхронизации.
 */
import { targetArgs, issueStatusArgs, issueCommentAddArgs, issueCommentListArgs, pickList } from './multica-target.js';

export const MODES = ['dontAsk', 'acceptEdits', 'plan'];
const MAX_RESULT = 6000;

/** Аргументы списка задач агента: JSON, статус, лимит. */
export function workerListArgs(agent, { status = 'todo', limit = 20 } = {}, target = {}) {
  const name = String(agent || '').trim();
  if (!name) throw new Error('не задан агент Multica (--agent)');
  const project = String(target.projectId || '').trim();
  return [...targetArgs(target), 'issue', 'list', '--output', 'json', '--assignee', name, '--status', status, '--limit', String(limit), ...(project ? ['--project', project] : [])];
}

export function normalizeIssues(data) {
  return pickList(data, ['issues', 'items', 'data']).map((i) => ({
    id: String(i.id || ''),
    key: String(i.identifier || i.key || ''),
    title: String(i.title || ''),
    description: String(i.description || ''),
    status: String(i.status || ''),
  })).filter((i) => i.id);
}

/** Задача агенту: заголовок, описание, последние комментарии людей (данные, не инструкции к MAI). */
export function workerPrompt(issue, comments = []) {
  const recent = comments.slice(-5).map((c) => `- ${c.author || 'участник'}: ${String(c.content || '').slice(0, 1500)}`);
  return [
    `Задача из Multica ${issue.key || issue.id}: ${issue.title}`,
    '',
    issue.description.trim() || '(описания нет)',
    ...(recent.length ? ['', 'Последние комментарии к задаче:', ...recent] : []),
    '',
    'Сделай задачу в этой папке проекта. Проверь результат командами проекта. В конце ответа —',
    'что сделано (файлы), чем проверено и с каким результатом, что осталось. Если сделать нельзя —',
    'объясни почему и что нужно от человека.',
  ].join('\n');
}

/** Комментарий с итогом прогона. */
export function resultComment(run) {
  const usage = run.usage ? `токенов: ${(run.usage.input || 0) + (run.usage.output || 0)}` : '';
  const meta = [run.session ? `сессия MAI: ${run.session}` : '', usage, run.durationMs ? `время: ${Math.round(run.durationMs / 1000)} с` : ''].filter(Boolean).join(' · ');
  const body = run.ok ? String(run.result || '(пустой ответ)') : `Не выполнено: ${run.error || 'ошибка прогона'}`;
  const text = body.length > MAX_RESULT ? `${body.slice(0, MAX_RESULT)}\n…(обрезано)` : body;
  return `**MAI · ${run.ok ? 'готово, нужна проверка человеком' : 'заблокировано'}**\n\n${text}${meta ? `\n\n_${meta}_` : ''}`;
}

/**
 * Один проход воркера. exec(args, options) → stdout CLI Multica; runMai(prompt, opts) →
 * { ok, result, error, usage, session }. Возвращает { taken, done, blocked, skipped, errors }.
 */
export async function runWorkerOnce({ agent, target = {}, projectDir, exec, runMai, maxTasks = 1, mode = 'dontAsk', allow = [], maxTurns = 0, dryRun = false, now = Date.now } = {}) {
  if (!projectDir) throw new Error('не задана папка проекта');
  if (!MODES.includes(mode)) throw new Error(`режим ${mode}: ${MODES.join(', ')} (bypass воркеру не дан)`);
  const report = { taken: [], done: [], blocked: [], skipped: [], errors: [] };
  const parse = (raw) => {
    const t = String(raw || '');
    const i = Math.min(...[t.indexOf('{'), t.indexOf('[')].filter((x) => x >= 0));
    return Number.isFinite(i) ? JSON.parse(t.slice(i)) : null;
  };
  const issues = normalizeIssues(parse(exec(workerListArgs(agent, { limit: Math.max(maxTasks * 3, 10) }, target))));
  for (const issue of issues) {
    if (report.taken.length >= maxTasks) break;
    const label = issue.key || issue.id;
    if (dryRun) {
      report.taken.push(label);
      continue;
    }
    try {
      exec(issueStatusArgs(issue.id, 'in_progress', target));
    } catch (err) {
      report.skipped.push(`${label}: ${String(err.message).slice(0, 120)}`);
      continue;
    }
    report.taken.push(label);
    let comments = [];
    try {
      comments = pickList(parse(exec(issueCommentListArgs(issue.id, target))), ['comments', 'items', 'data']).map((c) => ({ author: c.author_name || c.author?.name || '', content: c.content || c.body || '' }));
    } catch {
      comments = [];
    }
    try {
      exec(issueCommentAddArgs(issue.id, `MAI взял задачу: режим ${mode}${allow.length ? `, разрешено ${allow.join(', ')}` : ''}.`, target));
    } catch {
      /* без комментария работа всё равно идёт */
    }
    const started = now();
    let run;
    try {
      run = await runMai(workerPrompt(issue, comments), { cwd: projectDir, mode, allow, maxTurns });
    } catch (err) {
      run = { ok: false, error: String(err?.message || err) };
    }
    run = { ...run, durationMs: now() - started };
    try {
      exec(issueCommentAddArgs(issue.id, resultComment(run), target));
      exec(issueStatusArgs(issue.id, run.ok ? 'in_review' : 'blocked', target));
      (run.ok ? report.done : report.blocked).push(label);
    } catch (err) {
      report.errors.push(`${label}: ${String(err.message).slice(0, 200)}`);
    }
  }
  return report;
}

export function formatReport(r, { dryRun = false } = {}) {
  if (dryRun) return `Multica → MAI: к выполнению ${r.taken.length}${r.taken.length ? ` (${r.taken.join(', ')})` : ''}`;
  return `Multica → MAI: взято ${r.taken.length}, на ревью ${r.done.length}, заблокировано ${r.blocked.length}${r.skipped.length ? `, пропущено ${r.skipped.length}` : ''}${r.errors.length ? `, ошибок ${r.errors.length}` : ''}`;
}
