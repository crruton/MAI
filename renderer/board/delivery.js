/**
 * Доска: доставка (R4.3). Перенесено из renderer/board.js без изменения поведения.
 */
import { $, api, el, esc, field, openModal, priorityBadge, render, shortId, state, toast, uid } from '../board.js';

/* ---------- delivery ---------- */

/* MR MAI Ship (E3.C2, ADR 0125): статус по опросу glab, раз в минуту, пока доска открыта. */
const SHIP_STATUS = {
  'needs-human': ['amber', 'нужен человек'],
  blocked: ['red', 'заблокирован'],
  paused: ['', 'пауза'],
  'red-ci': ['red', 'CI красный'],
  approved: ['green', 'одобрен'],
  'in-progress': ['blue', 'в работе'],
};
const PIPELINE = { success: ['green', 'pipeline ✓'], failed: ['red', 'pipeline ✗'], running: ['blue', 'pipeline …'], pending: ['blue', 'pipeline ожидает'], canceled: ['', 'pipeline отменён'] };
let shipTimer = null;

export function startShipPolling() {
  loadShip(false);
  if (!shipTimer) shipTimer = setInterval(() => loadShip(false), 60_000);
}

export async function loadShip(manual) {
  if (!api.boards.shipStatus) return;
  state.shipLoading = true;
  paintShip();
  try {
    state.ship = await api.boards.shipStatus({ projectDir: state.projectDir });
  } catch (err) {
    state.ship = { ok: false, error: err.message };
  }
  state.shipLoading = false;
  paintShip();
  if (manual) toast(state.ship?.ok ? 'MR обновлены' : 'MR не загружены', state.ship?.ok ? 'ok' : 'err');
  // Автосвязь с Multica (E3.C4) — только если включена: "multica": { "mrSync": "auto" }.
  if (state.ship?.ok && state.settings?.multica?.mrSync === 'auto') syncShipIssues(false);
}

/** MR → задачи Multica MAI (E3.C4, ADR 0128). */
export async function syncShipIssues(manual) {
  if (!api.boards.shipSyncIssues) return;
  let res;
  try {
    res = await api.boards.shipSyncIssues({ projectDir: state.projectDir });
  } catch (err) {
    res = { ok: false, error: err.message, applied: [] };
  }
  if (manual || res.applied?.length) {
    const steps = (res.applied || []).map((s) => `${s.key} → ${s.to}`).join(', ');
    toast(res.ok ? `${res.message || 'MR → Multica'}${steps ? `: ${steps}` : ''}` : `Multica: ${res.error || (res.errors || []).join('; ')}`, res.ok ? 'ok' : 'err');
  }
}

function paintShip() {
  const box = document.getElementById('ship-mrs');
  if (box) box.innerHTML = shipSection();
}

function shipSection() {
  const s = state.ship;
  const head = `<div class="ship-head"><h2>Merge requests · MAI Ship</h2>
    <span class="muted">${state.shipLoading ? 'обновление…' : s?.at ? `обновлено ${esc(new Date(s.at).toLocaleTimeString())}` : ''}</span>
    <button class="btn small ghost" data-act="ship-sync-issues" title="Слитый MR закрывает задачу Multica, открытый — «на ревью» (ключ [MAI-42] в заголовке MR)">Задачи Multica</button>
    <button class="btn small ghost" data-act="ship-refresh">Обновить</button></div>`;
  if (!s) return `<section class="ship-mrs">${head}<p class="muted">Загрузка…</p></section>`;
  if (!s.ok) return `<section class="ship-mrs">${head}<p class="muted">Статус MR недоступен: ${esc(s.error || 'ошибка')}. Нужен glab с входом в GitLab проекта (glab auth login).</p></section>`;
  if (!s.items.length) return `<section class="ship-mrs">${head}<p class="muted">Открытых MR нет. Создайте Draft MR командой /ship в чате.</p></section>`;
  return `<section class="ship-mrs">${head}<div class="ship-grid">${s.items.map(shipCard).join('')}</div></section>`;
}

function shipCard(mr) {
  const [tone, label] = SHIP_STATUS[mr.status] || ['', mr.status];
  const [ptone, plabel] = PIPELINE[mr.pipeline] || ['', mr.pipeline ? `pipeline ${mr.pipeline}` : 'pipeline нет'];
  const a = mr.approver;
  const approver = a ? `approver: ${esc(a.decision)}${a.mode === 'observe' ? ' (observe)' : ''}${a.stale ? ' · старый SHA' : ''}` : 'approver: ещё не оценил';
  return `<article class="ship-card">
    <div class="ship-title"><button class="link-chip" data-act="open-url" data-url="${esc(mr.url)}">!${esc(mr.iid)}</button> ${esc(mr.title)}</div>
    <div class="task-meta">
      <span class="badge ${tone}">${esc(label)}</span>
      <span class="badge ${ptone}">${esc(plabel)}</span>
      ${mr.draft ? '<span class="badge">Draft</span>' : ''}
      ${mr.review.blocking ? '<span class="badge red">blocking</span>' : ''}
    </div>
    <div class="ship-lines">
      <div>ревью: находок ${mr.review.findings}, открыто ${mr.review.open}</div>
      <div>steward: раундов ${mr.steward.rounds}</div>
      <div>${approver}</div>
      ${mr.cost ? `<div>расход моделей: $${esc(mr.cost.usd)}${mr.cost.unpriced ? ' (без цены части моделей)' : ''}</div>` : ''}
      <div class="muted">${esc(mr.branch)}${mr.author ? ` · @${esc(mr.author)}` : ''}</div>
    </div>
  </article>`;
}


export function findTask(id) {
  return (state.boards.delivery.tasks || []).find((task) => task.id === id);
}

export function renderDelivery() {
  const delivery = state.boards.delivery || { columns: [], tasks: [] };
  const tasks = delivery.tasks || [];
  const columns = delivery.columns || [];
  const done = tasks.filter((task) => task.status === 'done').length;
  const percent = tasks.length ? Math.round((done / tasks.length) * 100) : 0;
  const multica = delivery.multica || {};

  $('#view').innerHTML = `
    <div class="page-head">
      <div>
        <h1>Доставка</h1>
        <p>Прогресс по задачам проекта. Задачи связаны с артефактами хранилища.</p>
      </div>
      <div class="head-actions">
        <button class="btn" data-act="task-new">＋ Задача</button>
        <button class="btn ghost" data-act="multica-config">Multica</button>
        ${multica.url ? '<button class="btn primary" data-act="multica-open">Открыть Multica</button>' : ''}
      </div>
    </div>

    <div class="stats-row">
      <div class="stat"><div class="value">${tasks.length}</div><div class="label">всего задач</div></div>
      <div class="stat"><div class="value">${tasks.filter((t) => t.status === 'doing').length}</div><div class="label">в работе</div></div>
      <div class="stat"><div class="value">${tasks.filter((t) => t.status === 'review').length}</div><div class="label">на ревью</div></div>
      <div class="stat"><div class="value">${done}</div><div class="label">готово</div></div>
      <div class="stat" style="min-width:220px">
        <div class="value">${percent}%</div>
        <div class="label">прогресс</div>
        <div class="progress" style="margin-top:7px"><i style="width:${percent}%"></i></div>
      </div>
    </div>

    ${multica.url ? `<div class="banner info"><span>Multica: ${esc(multica.url)}</span><button class="btn small ghost" data-act="multica-open">Открыть</button></div>` : ''}

    <div id="ship-mrs">${shipSection()}</div>

    <div class="kanban">
      ${columns
        .map((column) => {
          const items = tasks.filter((task) => task.status === column.id);
          return `<section class="column" data-column="${esc(column.id)}">
            <div class="column-head"><span class="name">${esc(column.name)}</span><span class="count">${items.length}</span></div>
            ${items.map((task) => taskCard(task)).join('')}
            <button class="column-add" data-act="task-new" data-status="${esc(column.id)}">＋ добавить</button>
          </section>`;
        })
        .join('')}
    </div>`;

  bindKanban();
}

function taskCard(task) {
  const links = (task.links?.artifacts || [])
    .map((id) => `<button class="link-chip" data-act="open-artifact" data-id="${esc(id)}" title="${esc(id)}">${esc(shortId(id))}</button>`)
    .join('');
  return `<article class="task-card" draggable="true" data-task="${esc(task.id)}">
    <div class="task-title">${esc(task.title)}</div>
    ${task.description ? `<div class="task-desc">${esc(task.description)}</div>` : ''}
    <div class="task-meta">
      ${priorityBadge(task.priority)}
      ${task.assignee ? `<span class="badge">${esc(task.assignee)}</span>` : ''}
      ${task.due ? `<span class="badge">${esc(task.due)}</span>` : ''}
      ${task.multicaUrl ? `<button class="link-chip" data-act="open-url" data-url="${esc(task.multicaUrl)}">Multica</button>` : ''}
    </div>
    ${links ? `<div class="task-links">${links}</div>` : ''}
    <div class="task-actions">
      <button class="btn tiny" data-act="task-edit" data-id="${esc(task.id)}">Изменить</button>
      <button class="btn tiny" data-act="task-delete" data-id="${esc(task.id)}">Удалить</button>
    </div>
  </article>`;
}

function bindKanban() {
  for (const card of document.querySelectorAll('.task-card')) {
    card.addEventListener('dragstart', (event) => {
      event.dataTransfer.setData('text/plain', card.dataset.task);
      card.classList.add('dragging');
    });
    card.addEventListener('dragend', () => card.classList.remove('dragging'));
  }
  for (const column of document.querySelectorAll('.column')) {
    column.addEventListener('dragover', (event) => {
      event.preventDefault();
      column.classList.add('drag-over');
    });
    column.addEventListener('dragleave', () => column.classList.remove('drag-over'));
    column.addEventListener('drop', async (event) => {
      event.preventDefault();
      column.classList.remove('drag-over');
      const taskId = event.dataTransfer.getData('text/plain');
      const task = findTask(taskId);
      if (!task || task.status === column.dataset.column) return;
      task.status = column.dataset.column;
      await saveSection('delivery');
      render();
    });
  }
}

export async function saveSection(section) {
  try {
    const data = await api.boards.save({ projectDir: state.projectDir, section, data: state.boards[section], rev: state.boards.revs?.[section] ?? 0 });
    if (data?.conflict) {
      // Другое окно уже сохранило эту секцию: показываем свежую версию, правку повторить вручную.
      state.boards = data.boards;
      render();
      toast('Доску изменили в другом окне — показана свежая версия, повторите правку', 'err');
      return false;
    }
    state.boards = data;
    return true;
  } catch (err) {
    toast(`Сохранение: ${err.message}`, 'err');
    return false;
  }
}

export function taskModal(existing, defaultStatus) {
  const title = el('input', { class: 'input', value: existing?.title || '' });
  const description = el('textarea', { class: 'input', rows: '3' });
  description.value = existing?.description || '';
  const status = el(
    'select',
    { class: 'input' },
    (state.boards.delivery.columns || []).map((column) =>
      el('option', { value: column.id, text: column.name, selected: (existing?.status || defaultStatus) === column.id ? true : null }),
    ),
  );
  const priority = el(
    'select',
    { class: 'input' },
    ['low', 'normal', 'high', 'critical'].map((value) =>
      el('option', { value, text: value, selected: (existing?.priority || 'normal') === value ? true : null }),
    ),
  );
  const assignee = el('input', { class: 'input', value: existing?.assignee || '' });
  const due = el('input', { class: 'input', type: 'date', value: existing?.due || '' });
  const links = el('input', {
    class: 'input',
    value: (existing?.links?.artifacts || []).join(', '),
    placeholder: 'skill:review, adr:storage',
  });
  const multicaUrl = el('input', { class: 'input', value: existing?.multicaUrl || '', placeholder: 'https://…/issues/…' });

  const modal = openModal({
    title: existing ? 'Изменить задачу' : 'Новая задача',
    body: [
      field('Название', title),
      field('Описание', description),
      el('div', { class: 'form-row' }, [field('Колонка', status), field('Приоритет', priority)]),
      el('div', { class: 'form-row' }, [field('Исполнитель', assignee), field('Срок', due)]),
      field('Связанные артефакты (через запятую)', links),
      field('Ссылка на задачу в Multica', multicaUrl),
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
          const task = existing || { id: uid(), createdAt: new Date().toISOString() };
          Object.assign(task, {
            title: title.value.trim(),
            description: description.value.trim(),
            status: status.value,
            priority: priority.value,
            assignee: assignee.value.trim(),
            due: due.value,
            links: {
              artifacts: links.value
                .split(',')
                .map((item) => item.trim())
                .filter(Boolean),
            },
            multicaUrl: multicaUrl.value.trim(),
            updatedAt: new Date().toISOString(),
          });
          if (!existing) state.boards.delivery.tasks.push(task);
          modal.close();
          await saveSection('delivery');
          render();
        },
      }),
    ],
  });
}

export async function deleteTask(id) {
  const task = findTask(id);
  if (!task) return;
  const modal = openModal({
    title: 'Удалить задачу?',
    size: 'small',
    body: [el('p', { class: 'dim', text: task.title })],
    footer: [
      el('button', { class: 'btn', type: 'button', text: 'Отмена', onclick: () => modal.close() }),
      el('button', {
        class: 'btn danger',
        type: 'button',
        text: 'Удалить',
        onclick: async () => {
          state.boards.delivery.tasks = state.boards.delivery.tasks.filter((item) => item.id !== id);
          modal.close();
          await saveSection('delivery');
          render();
        },
      }),
    ],
  });
}

export function multicaModal() {
  const multica = state.boards.delivery.multica || {};
  const url = el('input', { class: 'input', value: multica.url || '', placeholder: 'http://127.0.0.1:3000' });
  const modal = openModal({
    title: 'Multica',
    body: [
      el('p', {
        class: 'muted',
        text: 'Multica — отдельное self-hosted приложение (Go + Postgres). MAI Code не запускает его и пока не синхронизирует задачи через API: доска работает локально, а Multica открывается по ссылке. Это честное ограничение текущей версии.',
      }),
      field('Базовый URL или ссылка на проект', url),
      el('p', { class: 'muted', text: 'Задачи можно связать с конкретным issue через поле «Ссылка на задачу в Multica».' }),
    ],
    footer: [
      el('button', { class: 'btn', type: 'button', text: 'Отмена', onclick: () => modal.close() }),
      el('button', {
        class: 'btn primary',
        type: 'button',
        text: 'Сохранить',
        onclick: async () => {
          state.boards.delivery.multica = { ...multica, url: url.value.trim() };
          modal.close();
          await saveSection('delivery');
          render();
        },
      }),
    ],
  });
}

export function openMultica() {
  const url = state.boards.delivery.multica?.url;
  if (!url) {
    toast('Укажите URL Multica', 'err');
    return;
  }
  api.openExternal(url);
}
