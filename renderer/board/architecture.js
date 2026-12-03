/**
 * Доска: архитектура и PlantUML (ADR 0127) (R4.3). Перенесено из renderer/board.js без изменения поведения.
 */
import { $, BOARD, VIEW_NAMES, VIEW_ORDER, api, el, esc, field, fmtDate, loadArtifacts, loadViews, openModal, render, state, statusBadge, toast } from '../board.js';
import { saveSection } from './delivery.js';

/* ---------- architecture ---------- */

export function renderArchitecture() {
  const tab = state.archTab;
  const adrs = state.boards.architecture.adrs || [];
  $('#view').innerHTML = `
    <div class="page-head">
      <div>
        <h1>Архитектура</h1>
        <p>C1–C4, sequence, ER, deployment с sizing и OpenAPI. Схемы — PlantUML (C4-PlantUML): рисуются локально через Java или сервером PlantUML команды.</p>
      </div>
      <div class="head-actions">
        <button class="btn" data-act="calibrate" ${state.calibration?.busy ? 'disabled' : ''}>${state.calibration?.busy ? 'Калибровка…' : 'Откалибровать'}</button>
        <button class="btn" data-act="baseline">Зафиксировать baseline</button>
        <button class="btn ghost" data-act="open-board" data-board="quality">Проверить качество</button>
      </div>
    </div>
    <div class="subtabs">
      <button class="subtab ${tab === 'diagrams' ? 'active' : ''}" data-act="arch-tab" data-tab="diagrams">Диаграммы</button>
      <button class="subtab ${tab === 'adr' ? 'active' : ''}" data-act="arch-tab" data-tab="adr">ADR · ${adrs.length}</button>
      <button class="subtab ${tab === 'model' ? 'active' : ''}" data-act="arch-tab" data-tab="model">Модель</button>
      <button class="subtab ${tab === 'calibration' ? 'active' : ''}" data-act="arch-tab" data-tab="calibration">Калибровка${state.calibration?.report ? ` · ${state.calibration.report.findings.length}` : ''}</button>
    </div>
    ${tab === 'diagrams' ? architectureDiagrams() : ''}
    ${tab === 'adr' ? architectureAdr() : ''}
    ${tab === 'model' ? architectureModel() : ''}
    ${tab === 'calibration' ? architectureCalibration() : ''}`;

  if (tab === 'diagrams') paintDiagram();
}

function architectureDiagrams() {
  const data = state.viewsData;
  if (!data) {
    if (!state.loadingViews) loadViews();
    return '<div class="empty-note">Строю представления…</div>';
  }
  const view = data.views?.[state.openView];
  const driftViews = Object.entries(data.drift || {})
    .filter(([, value]) => value)
    .map(([key]) => VIEW_NAMES[key] || key);
  const banner =
    driftViews.length || data.gitDrift
      ? `<div class="banner"><span>Архитектурный дрейф после baseline${driftViews.length ? `: ${esc(driftViews.join(', '))}` : ''}${data.gitDrift ? ' · git HEAD изменился' : ''}</span><button class="btn small ghost" data-act="baseline">Обновить baseline</button></div>`
      : '';

  return `${banner}
    <div class="split">
      <div>
        <div class="card">
          <div class="card-head"><h2>Представления</h2><span class="hint">${data.baseline ? `baseline ${fmtDate(data.baseline.at)}` : 'baseline не задан'}</span></div>
          <div class="view-list">
            ${VIEW_ORDER.map((key) => {
              const item = data.views[key];
              const drift = data.drift?.[key];
              return `<button class="view-item ${state.openView === key ? 'active' : ''}" data-act="view-select" data-view="${esc(key)}">
                <span>${esc(VIEW_NAMES[key])}</span>
                ${drift ? '<span class="drift-dot" title="дрейф"></span>' : ''}
              </button>`;
            }).join('')}
          </div>
        </div>
        <div class="card">
          <div class="card-head"><h2>Как это устроено</h2></div>
          <p class="muted" style="margin:0">
            Модель архитектуры хранится в <span class="mono">.mai-code/boards.json</span>.
            Из неё генерируется PlantUML. Baseline фиксирует хеши представлений и git HEAD — расхождение показывает дрейф.
            PlantUML не рендерится без Java-рантайма, поэтому экспортируется файлом.
          </p>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <h2>${esc(view?.title || VIEW_NAMES[state.openView])}</h2>
          <div class="diagram-toolbar">
            <button class="btn small ghost" data-act="toggle-source">${state.showSource ? 'Показать диаграмму' : 'Исходник'}</button>
            <button class="btn small ghost" data-act="copy-puml">Копировать</button>
            <button class="btn small" data-act="save-view">В артефакты</button>
            <select class="input diagram-export" data-change="export-format" title="Скачать схему">
              <option value="">Скачать…</option>
              ${state.openView === 'openapi'
                ? '<option value="json">OpenAPI (.json)</option>'
                : '<option value="svg">SVG</option><option value="png">PNG</option><option value="puml">PlantUML (.puml)</option><option value="json">JSON (модель)</option>'}
            </select>
          </div>
        </div>
        <div class="diagram" id="diagram"></div>
        ${state.showSource ? `<pre class="source" style="margin-top:12px">${esc(view?.puml || '')}</pre>` : ''}
        ${diagramAgentPanel(view)}
      </div>
    </div>`;
}

/** Предложение агента схем (F10): diff модели и «Применить» / «Отклонить». */
function proposalBlock(p, index) {
  const lines = (p.diff?.lines || [])
    .map((l) => `<div class="diff-line diff-${l.type === '+' ? 'add' : l.type === '-' ? 'del' : l.type === '@' ? 'hunk' : 'ctx'}">${esc(`${l.type === '@' ? '' : l.type} ${l.text}`)}</div>`)
    .join('');
  const status = p.status === 'applied' ? '<span class="badge ok">применено</span>' : p.status === 'rejected' ? '<span class="badge">отклонено</span>' : '';
  return `<div class="diagram-proposal">
    <div class="hint">Изменения модели: +${p.diff?.added || 0} −${p.diff?.removed || 0}${p.diff?.truncated ? ' (показана часть)' : ''} ${status}</div>
    <div class="diff-box">${lines}</div>
    ${p.status === 'pending' ? `<div class="row"><button class="btn primary" data-act="diagram-apply" data-index="${index}">Применить</button><button class="btn ghost" data-act="diagram-reject" data-index="${index}">Отклонить</button></div>` : ''}
  </div>`;
}

function diagramAgentPanel(view) {
  const history = state.diagramChat[state.openView] || [];
  const messages = history.length
    ? history
        .map(
          (item, i) => `<div class="agent-msg ${item.role === 'user' ? 'user' : 'assistant'}">
            <div class="agent-role">${item.role === 'user' ? 'Вы' : 'Агент схем'}</div>
            <div class="agent-text">${esc(item.content)}</div>
            ${item.proposal ? proposalBlock(item.proposal, i) : ''}
          </div>`,
        )
        .join('')
    : `<div class="empty-note" style="padding:10px 0">Напишите, что поправить: «добавь Redis между API и Postgres», «раздели монолит на два контейнера», «покажи таймаут в sequence».</div>`;
  return `<div class="diagram-agent">
    <div class="card-head">
      <h2>Агент схем</h2>
      <span class="hint">${state.diagramBusy ? 'правлю модель…' : `контекст: ${esc(view?.title || VIEW_NAMES[state.openView])}`}</span>
    </div>
    <div class="agent-log" id="diagram-agent-log">${messages}</div>
    <div class="inline-form">
      <input class="input" id="diagram-agent-input" placeholder="Что поправить на схеме?" ${state.diagramBusy ? 'disabled' : ''} />
      <button class="btn primary" data-act="diagram-agent-send" ${state.diagramBusy ? 'disabled' : ''}>Отправить</button>
      <button class="btn ghost" data-act="diagram-agent-clear" title="Очистить историю">Очистить</button>
    </div>
  </div>`;
}

function paintDiagram() {
  const node = $('#diagram');
  if (!node) return;
  const view = state.viewsData?.views?.[state.openView];
  if (!view) {
    node.innerHTML = '<div class="empty-note">Нет данных представления</div>';
    return;
  }
  if (state.openView === 'openapi') {
    node.innerHTML = openapiTable(view);
    return;
  }
  if (state.showSource) {
    node.innerHTML = `<pre class="source">${esc(view.puml)}</pre>`;
    return;
  }
  renderPumlInto(node, view.puml);
}

function openapiTable(view) {
  const endpoints = view.endpoints || [];
  if (!endpoints.length) return '<div class="empty-note">В OpenAPI нет эндпоинтов</div>';
  return `<table class="grid" style="width:100%">
    <thead><tr><th>Метод</th><th>Путь</th><th>Описание</th><th>Теги</th></tr></thead>
    <tbody>${endpoints
      .map(
        (item) => `<tr>
          <td><span class="badge accent">${esc(item.method)}</span></td>
          <td class="mono">${esc(item.path)}</td>
          <td>${esc(item.summary)}</td>
          <td class="muted">${esc((item.tags || []).join(', '))}</td>
        </tr>`,
      )
      .join('')}</tbody>
  </table>`;
}

const CAL_TYPES = { contradiction: 'Противоречие', gap: 'Пробел', risk: 'Риск', question: 'Вопрос' };
const CAL_SEVERITY = { high: ['red', 'высокая'], medium: ['amber', 'средняя'], low: ['', 'низкая'] };
const calKey = (f) => `${f.type}:${String(f.title).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()}`;

/** Последний отчёт калибратора из артефакта (F15). */
export async function loadCalibration() {
  try {
    const a = await api.artifacts.get({ projectDir: state.projectDir, id: 'calibration:architecture' });
    state.calibration = { ...(state.calibration || {}), report: a?.meta?.report || null, at: a?.meta?.at || '', model: a?.meta?.model || '', version: a?.current || 0 };
  } catch {
    state.calibration = { ...(state.calibration || {}), report: null };
  }
  if (BOARD === 'architecture') render();
}

export async function runCalibration() {
  if (state.calibration?.busy) return;
  state.archTab = 'calibration';
  state.calibration = { ...(state.calibration || {}), busy: true, error: '', log: ['Собираю PRD, модель, ADR и OpenSpec…'] };
  render();
  const res = await api.boards.calibrate({ projectDir: state.projectDir }).catch((err) => ({ ok: false, error: err.message }));
  state.calibration = res.ok
    ? { report: res.report, diff: res.diff, sameBaseline: res.sameBaseline, at: res.at, version: res.artifact?.current, log: res.log || [], busy: false, error: '' }
    : { ...(state.calibration || {}), busy: false, error: res.error || 'Калибратор не ответил', log: res.log || [] };
  render();
  toast(res.ok ? `Калибровка: находок ${res.report.findings.length}` : `Калибровка: ${res.error}`, res.ok ? 'ok' : 'err');
}

/** Вкладка «Калибровка» (F15): итог, находки, сравнение с прошлым, журнал. */
function architectureCalibration() {
  const c = state.calibration || {};
  const r = c.report;
  const added = new Set((c.diff?.added || []).map(calKey));
  const head = `<div class="card-head"><h2>Калибровка архитектуры и PRD</h2><span class="hint">${c.at ? `${fmtDate(c.at)} · v${esc(c.version || '')}` : 'ещё не запускалась'}</span></div>`;
  const intro = '<p class="muted" style="margin:0 0 10px">Второй взгляд на PRD, модель C1–C3, ADR и OpenSpec: противоречия, пробелы, риски и вопросы к продукту. Советник, а не гейт — отчёт хранится как артефакт с версиями.</p>';
  const error = c.error ? `<div class="calibration-error"><span class="err-text">${esc(c.error)}</span> <button class="btn small" data-act="calibrate">Повторить</button></div>` : '';
  const log = c.log?.length ? `<details class="calibration-log" ${c.busy || c.error ? 'open' : ''}><summary>Журнал</summary><pre class="output">${esc(c.log.join('\n'))}</pre></details>` : '';
  if (!r) return `<div class="card calibration">${head}${intro}${error}${c.busy ? '<p class="muted">Калибровка идёт, до 3 минут…</p>' : '<p class="muted">Нажмите «Откалибровать».</p>'}${log}</div>`;
  const diff = c.diff
    ? `<p class="calibration-diff">${c.sameBaseline ? 'Вход не менялся с прошлого раза. ' : ''}Сравнение с прошлым: <span class="badge red">новых ${c.diff.added.length}</span> <span class="badge green">ушло ${c.diff.resolved.length}</span> <span class="badge">осталось ${c.diff.kept.length}</span></p>${c.diff.resolved.length ? `<div class="hint">Ушли: ${c.diff.resolved.map((f) => esc(f.title)).join('; ')}</div>` : ''}`
    : '';
  const rows = r.findings
    .map((f) => {
      const [color, sev] = CAL_SEVERITY[f.severity] || CAL_SEVERITY.medium;
      return `<tr class="calibration-row">
        <td>${esc(CAL_TYPES[f.type] || f.type)}</td>
        <td><span class="badge ${color}">${sev}</span></td>
        <td><div class="title">${esc(f.title)}${added.has(calKey(f)) ? ' <span class="badge blue">новое</span>' : ''}</div><div class="sub">${esc(f.detail)}</div>${f.suggestion ? `<div class="sub">→ ${esc(f.suggestion)}</div>` : ''}</td>
        <td class="mono">${esc(f.refs.join(', '))}</td>
      </tr>`;
    })
    .join('');
  return `<div class="card calibration">${head}${intro}${error}
    <p class="calibration-summary">${esc(r.summary || '')}</p>${diff}
    ${r.findings.length ? `<table class="grid calibration-table"><thead><tr><th>Тип</th><th>Важность</th><th>Находка</th><th>Источники</th></tr></thead><tbody>${rows}</tbody></table>` : '<div class="empty-note">Находок нет: документы согласованы.</div>'}
    <div class="head-actions" style="margin-top:10px"><button class="btn ghost small" data-act="open-board" data-board="storage" data-focus="artifact:calibration:architecture">Версии отчёта в хранилище</button></div>
    ${log}</div>`;
}

function architectureAdr() {
  const adrs = state.boards.architecture.adrs || [];
  return `<div class="card">
    <div class="card-head">
      <h2>Architecture Decision Records</h2>
      <button class="btn small primary" data-act="adr-new">＋ ADR</button>
    </div>
    ${adrs.length
      ? `<div class="list">${adrs
          .slice()
          .reverse()
          .map(
            (adr) => `<div class="list-item">
              <div class="grow">
                <div class="title">${esc(adr.title)}</div>
                <div class="sub">${fmtDate(adr.updatedAt || adr.createdAt)} · ${esc(adr.artifactId || '')}</div>
              </div>
              ${statusBadge(adr.status)}
              <div class="row-actions">
                <button class="btn tiny" data-act="adr-edit" data-id="${esc(adr.id)}">Открыть</button>
                <button class="btn tiny" data-act="adr-delete" data-id="${esc(adr.id)}">Удалить</button>
              </div>
            </div>`,
          )
          .join('')}</div>`
      : '<div class="empty-note">ADR пока нет. Начните с решения о хранилище или границах сервисов.</div>'}
  </div>`;
}

function architectureModel() {
  const model = state.boards.architecture.model || {};
  return `<div class="card">
    <div class="card-head">
      <h2>Модель архитектуры</h2>
      <button class="btn small primary" data-act="model-save">Сохранить модель</button>
    </div>
    <p class="muted" style="margin:0 0 10px">JSON описывает систему, контейнеры, компоненты, связи, sequence, ER, deployment и OpenAPI. Из него генерируются все представления.</p>
    <textarea class="input mono" id="model-json" rows="26" style="min-height:440px">${esc(JSON.stringify(model, null, 2))}</textarea>
  </div>`;
}

export async function saveBaseline() {
  try {
    const baseline = await api.boards.baseline({ projectDir: state.projectDir });
    toast(`Baseline зафиксирован: ${fmtDate(baseline.at)}`, 'ok');
    await loadViews();
  } catch (err) {
    toast(err.message, 'err');
  }
}

export async function saveView() {
  try {
    const res = await api.boards.saveView({ projectDir: state.projectDir, view: state.openView });
    toast(`Сохранено: ${res.artifact?.id || 'артефакт'}`, 'ok');
    if (BOARD === 'storage') loadArtifacts();
  } catch (err) {
    toast(err.message, 'err');
  }
}

export async function exportView() {
  try {
    const res = await api.boards.exportView({ projectDir: state.projectDir, view: state.openView });
    if (res.ok) toast(`Экспортировано: ${res.file}`, 'ok');
    else toast(res.error || 'Не удалось экспортировать', 'err');
  } catch (err) {
    toast(err.message, 'err');
  }
}

export async function exportDiagram(format) {
  const view = state.viewsData?.views?.[state.openView];
  if (!view) {
    toast('Схема ещё не построена', 'err');
    return;
  }
  try {
    let data = '';
    if ((format === 'svg' || format === 'png') && state.openView === 'openapi') {
      toast('Для OpenAPI доступен формат JSON', 'err');
      return;
    }
    // SVG и PNG рисует main из PlantUML (ADR 0127): та же схема, без растеризации окна.
    const res = await api.boards.exportDiagram({
      projectDir: state.projectDir,
      view: state.openView,
      format,
      data,
    });
    if (res.canceled) return;
    if (res.ok) toast(`Сохранено: ${res.file}`, 'ok');
    else toast(res.error || 'Не удалось сохранить', 'err');
  } catch (err) {
    toast(`Экспорт: ${err.message}`, 'err');
  }
}

export async function sendDiagramAgent() {
  if (state.diagramBusy) return;
  const input = $('#diagram-agent-input');
  const message = input?.value.trim();
  if (!message) return;
  const view = state.openView;
  const history = state.diagramChat[view] || [];
  history.push({ role: 'user', content: message });
  state.diagramChat[view] = history;
  state.diagramBusy = true;
  render();
  try {
    const res = await api.boards.diagramChat({
      projectDir: state.projectDir,
      view,
      message,
      history: history.slice(0, -1),
      model: state.settings?.activeModel,
    });
    if (!res.ok) throw new Error(res.error || 'Агент не ответил');
    // F10: предложение с diff — модель меняется только по «Применить».
    state.diagramChat[view].push({ role: 'assistant', content: res.reply || 'Готово', proposal: res.changed ? { model: res.proposal, baseHash: res.baseHash, diff: res.diff, status: 'pending' } : null });
    state.diagramBusy = false;
    render();
    if (!res.changed) toast('Агент не предложил изменений', 'ok');
  } catch (err) {
    state.diagramChat[view].push({ role: 'assistant', content: `Ошибка: ${err.message}` });
    state.diagramBusy = false;
    render();
    toast(`Агент схем: ${err.message}`, 'err');
  }
}

export async function saveModel() {
  const textarea = $('#model-json');
  if (!textarea) return;
  let model;
  try {
    model = JSON.parse(textarea.value);
  } catch (err) {
    toast(`Некорректный JSON: ${err.message}`, 'err');
    return;
  }
  state.boards.architecture.model = model;
  if (await saveSection('architecture')) {
    toast('Модель сохранена', 'ok');
    state.viewsData = null;
    await loadViews();
  }
}

export function adrModal(existing) {
  const title = el('input', { class: 'input', value: existing?.title || '' });
  const status = el(
    'select',
    { class: 'input' },
    ['proposed', 'accepted', 'rejected', 'superseded'].map((value) =>
      el('option', { value, text: value, selected: (existing?.status || 'proposed') === value ? true : null }),
    ),
  );
  const content = el('textarea', { class: 'input', rows: '14' });
  content.value =
    existing?.content ||
    `# ${existing?.title || 'Новое решение'}\n\n## Контекст\n\n## Решение\n\n## Последствия\n\n## Альтернативы\n`;

  const modal = openModal({
    title: existing ? 'ADR' : 'Новый ADR',
    size: 'large',
    body: [
      field('Название', title),
      field('Статус', status),
      field('Содержимое (Markdown)', content),
    ],
    footer: [
      el('button', { class: 'btn', type: 'button', text: 'Отмена', onclick: () => modal.close() }),
      el('button', {
        class: 'btn primary',
        type: 'button',
        text: 'Сохранить',
        onclick: async () => {
          if (!title.value.trim()) {
            toast('Нужно название', 'err');
            return;
          }
          try {
            const artifact = await api.artifacts.save({
              projectDir: state.projectDir,
              artifact: {
                id: existing?.artifactId,
                kind: 'adr',
                name: title.value.trim(),
                title: title.value.trim(),
                content: content.value,
                meta: { status: status.value },
                note: `ADR · ${status.value}`,
              },
            });
            const adrs = state.boards.architecture.adrs || [];
            const entry = {
              id: existing?.id || artifact.artifact.id,
              artifactId: artifact.artifact.id,
              title: title.value.trim(),
              status: status.value,
              content: content.value,
              createdAt: existing?.createdAt || new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            };
            if (existing) {
              const at = adrs.findIndex((item) => item.id === existing.id);
              if (at !== -1) adrs[at] = entry;
            } else {
              adrs.push(entry);
            }
            state.boards.architecture.adrs = adrs;
            modal.close();
            await saveSection('architecture');
            render();
            toast('ADR сохранён', 'ok');
          } catch (err) {
            toast(err.message, 'err');
          }
        },
      }),
    ],
  });
}

export async function deleteAdr(id) {
  state.boards.architecture.adrs = (state.boards.architecture.adrs || []).filter((adr) => adr.id !== id);
  await saveSection('architecture');
  render();
}

/* ---------- PlantUML (ADR 0127) ---------- */

let pumlSeq = 0;

/**
 * Схема рисуется в main: PlantUML (Java + plantuml.jar) или сервер команды. В окне — готовый SVG
 * (main убирает скрипты и обработчики). Без Java и сервера — исходник и подсказка, как настроить.
 */
async function renderPumlInto(node, text) {
  if (!text) {
    node.innerHTML = '<div class="empty-note">Пустая диаграмма</div>';
    return;
  }
  const seq = ++pumlSeq;
  node.innerHTML = '<div class="empty-note">Рисую схему…</div>';
  let res;
  try {
    res = await api.boards.renderDiagram({ text, format: 'svg' });
  } catch (err) {
    res = { ok: false, error: err?.message || String(err) };
  }
  // Пока рисовали, открыли другое представление — старый ответ не показываем.
  if (seq !== pumlSeq || !node.isConnected) return;
  if (res.ok && res.svg) {
    node.innerHTML = `<div class="puml-svg">${res.svg}</div>`;
    return;
  }
  node.innerHTML = `<div class="fallback">
    <div class="diagram-error">${esc(res.error || 'PlantUML не отрисовал схему')}</div>
    ${res.svg ? `<div class="puml-svg">${res.svg}</div>` : ''}
    <pre class="source">${esc(text)}</pre>
  </div>`;
}
