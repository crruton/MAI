/**
 * Доска: качество и самокоррекция (R4.3). Перенесено из renderer/board.js без изменения поведения.
 */
import { $, api, el, esc, fmtDate, openModal, render, state, statusBadge, toast } from '../board.js';
import { saveSection } from './delivery.js';

/* ---------- quality ---------- */

export function renderQuality() {
  const quality = state.boards.quality || { issues: [], corrections: [] };
  const issues = quality.issues || [];
  const open = issues.filter((issue) => issue.status !== 'ignored');
  const errors = state.errors || [];
  const selectedCount = [...state.selectedIssues].filter((id) => issues.some((issue) => issue.id === id)).length;

  $('#view').innerHTML = `
    <div class="page-head">
      <div>
        <h1>Качество и самокоррекция</h1>
        <p>Ошибки агента, дубли и конфликты артефактов, запуск цикла исправлений и diff'ы.</p>
      </div>
      <div class="head-actions">
        <button class="btn primary" data-act="scan">Сканировать</button>
        <button class="btn ghost" data-act="git-diff">Git diff</button>
      </div>
    </div>

    <div class="stats-row">
      <div class="stat"><div class="value">${open.length}</div><div class="label">открытых проблем</div></div>
      <div class="stat"><div class="value">${issues.filter((i) => i.severity === 'error' && i.status !== 'ignored').length}</div><div class="label">ошибок</div></div>
      <div class="stat"><div class="value">${issues.filter((i) => i.severity === 'warn' && i.status !== 'ignored').length}</div><div class="label">предупреждений</div></div>
      <div class="stat"><div class="value">${(quality.corrections || []).length}</div><div class="label">циклов исправления</div></div>
      <div class="stat"><div class="value">${errors.length}</div><div class="label">записей в журнале</div></div>
    </div>

    ${quality.lastScanAt ? `<p class="muted" style="margin:-4px 0 12px">Последний скан: ${fmtDate(quality.lastScanAt)}</p>` : ''}

    <div class="split wide">
      <div class="card">
        <div class="card-head">
          <h2>Проблемы</h2>
          <button class="btn tiny" data-act="select-all">Выбрать все</button>
        </div>
        ${
          issues.length
            ? `<div class="scroll-list">${issues
                .map(
                  (issue) => `<div class="list-item ${state.selectedIssues.has(issue.id) ? 'selected' : ''}">
                    <span class="severity-bar ${esc(issue.severity)}"></span>
                    <input type="checkbox" ${state.selectedIssues.has(issue.id) ? 'checked' : ''} data-act="issue-toggle" data-id="${esc(issue.id)}" />
                    <div class="grow">
                      <div class="title">${esc(issue.title)}</div>
                      <div class="sub">${esc(issue.type)} · ${issue.status === 'ignored' ? 'игнорируется' : 'открыта'}</div>
                      ${issue.detail ? `<div class="issue-detail">${esc(issue.detail)}</div>` : ''}
                    </div>
                    <div class="row-actions">
                      ${issue.artifactId ? `<button class="btn tiny" data-act="issue-open" data-id="${esc(issue.artifactId)}">Артефакт</button>` : ''}
                      <button class="btn tiny" data-act="issue-ignore" data-id="${esc(issue.id)}">${issue.status === 'ignored' ? 'Вернуть' : 'Игнор'}</button>
                    </div>
                  </div>`,
                )
                .join('')}</div>`
            : '<div class="empty-note">Проблем нет или скан ещё не запускался.</div>'
        }
      </div>

      <div>
        <div class="card">
          <div class="card-head">
            <h2>Самокоррекция</h2>
            <span class="hint">${state.settings?.activeModel ? esc(state.settings.activeModel) : 'активная модель'}</span>
          </div>
          <p class="muted" style="margin:0 0 10px">Агент получит выбранные проблемы, прочитает файлы, внесёт правки и запустит повторный скан. Каждое действие с файлами и shell требует подтверждения.</p>
          <div class="inline-form" style="margin-bottom:10px">
            <button class="btn primary" data-act="correction-start" ${selectedCount ? '' : 'disabled'}>Запустить (${selectedCount})</button>
            ${state.correctionLive ? '<button class="btn danger" data-act="correction-stop">Остановить</button>' : ''}
            <span class="muted">${state.correctionLive ? 'цикл выполняется…' : 'цикл не запущен'}</span>
          </div>
          <div class="stream" id="correction-stream">${correctionStreamHtml()}</div>
        </div>

        <div class="card">
          <div class="card-head">
            <h2>Журнал ошибок агента</h2>
            <button class="btn tiny" data-act="errors-clear">Очистить</button>
          </div>
          ${
            errors.length
              ? `<div class="scroll-list" style="max-height:280px">${errors
                  .slice()
                  .reverse()
                  .slice(0, 40)
                  .map(
                    (entry, index) => `<div class="list-item">
                      <div class="grow">
                        <div class="title">${esc(entry.source || 'agent')} · ${fmtDate(entry.at)}</div>
                        <div class="sub">${esc(entry.message || '')}</div>
                      </div>
                      <button class="btn tiny" data-act="error-detail" data-id="${esc(String(entry.at || index))}">Детали</button>
                    </div>`,
                  )
                  .join('')}</div>`
              : '<div class="empty-note">Журнал пуст.</div>'
          }
        </div>

        <div class="card">
          <div class="card-head"><h2>История исправлений</h2></div>
          ${
            (quality.corrections || []).length
              ? `<div class="list">${(quality.corrections || [])
                  .slice(0, 10)
                  .map(
                    (item) => `<div class="list-item">
                      <div class="grow">
                        <div class="title">${fmtDate(item.startedAt)} · ${item.issueIds?.length || 0} проблем</div>
                        <div class="sub">${esc(item.summary || item.status)}</div>
                      </div>
                      ${statusBadge(item.status)}
                    </div>`,
                  )
                  .join('')}</div>`
              : '<div class="empty-note">Исправлений ещё не было.</div>'
          }
        </div>
      </div>
    </div>
    ${skillUsageHtml()}`;
}

/** Использование навыков за 30 дней (E1.12, ADR 0133): загрузки агентом, вызовы /навык, «мёртвые». */
function skillUsageHtml() {
  const u = state.skillUsage;
  if (!u) return '<div class="card skill-usage"><div class="card-head"><h2>Навыки</h2></div><div class="empty-note">Считаю использование…</div></div>';
  if (!u.ok) return `<div class="card skill-usage"><div class="card-head"><h2>Навыки</h2></div><div class="empty-note">${esc(u.error || 'нет данных')}</div></div>`;
  const rows = u.used
    .slice(0, 15)
    .map(
      (s) => `<div class="list-item skill-used">
        <div class="grow">
          <div class="title">${esc(s.name)}${s.available ? '' : ' <span class="badge amber">нет в каталоге</span>'}</div>
          <div class="sub">агент: ${s.loads} · вручную: ${s.byUser} · чатов: ${s.sessions}${s.failedRuns ? ` · с ошибкой прогона: ${s.failedRuns}` : ''}${s.notFound ? ` · не найден: ${s.notFound}` : ''} · последний раз ${esc(fmtDate(s.lastAt))}</div>
        </div>
      </div>`,
    )
    .join('');
  return `<div class="card skill-usage">
      <div class="card-head"><h2>Навыки за ${u.days} дней</h2><span class="hint">чатов папки: ${u.sessions}</span></div>
      <div class="stats-row">
        <div class="stat"><div class="value">${u.used.filter((s) => s.available).length}</div><div class="label">использовались</div></div>
        <div class="stat"><div class="value">${u.dead.length}</div><div class="label">без использования</div></div>
        <div class="stat"><div class="value">${u.missing.length}</div><div class="label">вызваны, но не найдены</div></div>
      </div>
      ${rows ? `<div class="list">${rows}</div>` : '<div class="empty-note">Навыки за период не использовались.</div>'}
      ${u.dead.length ? `<p class="muted skill-dead">Без использования: ${u.dead.map((s) => esc(s.name)).join(', ')}</p>` : ''}
    </div>`;
}

function correctionStreamHtml() {
  const live = state.correctionLive;
  if (!live) return '<div class="empty-note">Здесь появится ход самокоррекции.</div>';
  const parts = [];
  const tail = (text) => (String(text || '').length > 20_000 ? `…${String(text).slice(-20_000)}` : String(text || ''));
  if (live.reasoning) parts.push(`<div class="stream-item reasoning">${esc(tail(live.reasoning))}</div>`);
  for (const tool of live.tools || []) {
    const result = live.results?.[tool.id];
    parts.push(`<div class="stream-item tool">
      <div class="name">${esc(tool.name)}</div>
      <pre>${esc(JSON.stringify(tool.args || {}, null, 2))}</pre>
      ${result ? `<pre>${esc(String(result.content || '').slice(0, 1200))}</pre>` : ''}
    </div>`);
  }
  if (live.content) parts.push(`<div class="stream-item">${esc(tail(live.content))}</div>`);
  return parts.join('') || '<div class="empty-note">Ожидаю ответ модели…</div>';
}

let streamPaintTimer = null;
export function paintStream() {
  // Поток приходит токенами: перерисовывать весь блок на каждый токен дорого.
  if (streamPaintTimer) return;
  streamPaintTimer = setTimeout(() => {
    streamPaintTimer = null;
    const node = $('#correction-stream');
    if (!node) return;
    node.innerHTML = correctionStreamHtml();
    node.scrollTop = node.scrollHeight;
  }, 120);
}

export async function scan() {
  toast('Сканирую артефакты…');
  try {
    const res = await api.boards.scan({ projectDir: state.projectDir });
    state.boards.quality.issues = res.issues;
    state.boards.quality.lastScanAt = res.scannedAt;
    toast(`Проблем: ${res.summary.open} из ${res.summary.total}`, res.summary.error ? 'err' : 'ok');
    render();
  } catch (err) {
    toast(err.message, 'err');
  }
}

export function toggleIssue(id) {
  if (state.selectedIssues.has(id)) state.selectedIssues.delete(id);
  else state.selectedIssues.add(id);
  render();
}

export function selectAllIssues() {
  const issues = (state.boards.quality.issues || []).filter((issue) => issue.status !== 'ignored');
  const allSelected = issues.every((issue) => state.selectedIssues.has(issue.id));
  state.selectedIssues.clear();
  if (!allSelected) for (const issue of issues) state.selectedIssues.add(issue.id);
  render();
}

export async function ignoreIssue(id) {
  const issue = (state.boards.quality.issues || []).find((item) => item.id === id);
  if (!issue) return;
  issue.status = issue.status === 'ignored' ? 'open' : 'ignored';
  await saveSection('quality');
  render();
}

export async function startCorrection() {
  const issueIds = [...state.selectedIssues];
  if (!issueIds.length) {
    toast('Выберите проблемы', 'err');
    return;
  }
  try {
    const res = await api.boards.correction({
      projectDir: state.projectDir,
      issueIds,
      model: state.settings?.activeModel || '',
    });
    if (!res.ok) {
      toast(res.error || 'Не удалось запустить', 'err');
      return;
    }
    state.correctionLive = { content: '', reasoning: '', tools: [], results: {}, running: true };
    render();
    toast(`Запущено исправление ${res.issues} проблем`, 'ok');
  } catch (err) {
    toast(err.message, 'err');
  }
}

export async function stopCorrection() {
  await api.boards.correctionStop();
  // Подтверждение могло висеть открытым: main закрывает его отказом.
  document.querySelector('.modal-backdrop')?.remove();
  toast('Останавливаю…');
}

export async function clearErrors() {
  await api.boards.clearErrors();
  state.errors = [];
  render();
  toast('Журнал очищен', 'ok');
}

export function showError(at) {
  const entry = (state.errors || []).find((item) => String(item.at) === at);
  if (!entry) return;
  openModal({
    title: 'Ошибка агента',
    body: [el('pre', { class: 'source', text: JSON.stringify(entry, null, 2) })],
    footer: [el('button', { class: 'btn', type: 'button', text: 'Закрыть', onclick: () => document.querySelector('.modal-backdrop')?.remove() })],
  });
}
