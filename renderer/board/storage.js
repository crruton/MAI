/**
 * Доска: хранилище артефактов (R4.3). Перенесено из renderer/board.js без изменения поведения.
 */
import { $, KINDS, api, el, esc, field, fmtDate, linesHtml, loadArtifacts, openModal, render, state, toast } from '../board.js';
import { storageInfra } from './infra.js';
import { storageRepowise } from './repowise.js';

/* ---------- storage ---------- */

export function renderStorage() {
  const tab = state.storageTab;
  $('#view').innerHTML = `
    <div class="page-head">
      <div>
        <h1>Хранилище</h1>
        <p>Версии навыков, AGENTS.md, OpenSpec, ADR и диаграмм. Postgres, Vault и SeaweedFS — опциональный слой.</p>
      </div>
      <div class="head-actions">
        <button class="btn" data-act="artifact-new">＋ Артефакт</button>
        <button class="btn ghost" data-act="artifact-import">Импорт из проекта</button>
        <button class="btn ghost" data-act="artifact-folder">Папка</button>
      </div>
    </div>
    <div class="subtabs">
      <button class="subtab ${tab === 'artifacts' ? 'active' : ''}" data-act="storage-tab" data-tab="artifacts">Артефакты</button>
      <button class="subtab ${tab === 'infra' ? 'active' : ''}" data-act="storage-tab" data-tab="infra">Инфраструктура</button>
      <button class="subtab ${tab === 'repowise' ? 'active' : ''}" data-act="storage-tab" data-tab="repowise">Repowise</button>
    </div>
    ${tab === 'artifacts' ? storageArtifacts() : ''}
    ${tab === 'infra' ? storageInfra() : ''}
    ${tab === 'repowise' ? storageRepowise() : ''}`;
}

function storageArtifacts() {
  const stats = state.artifactStats;
  const artifacts = state.artifacts || [];
  const artifact = state.artifact;
  const history = state.artifactHistory || [];
  return `
    <div class="stats-row">
      <div class="stat"><div class="value">${stats?.total ?? 0}</div><div class="label">артефактов</div></div>
      <div class="stat"><div class="value">${stats?.versions ?? 0}</div><div class="label">версий</div></div>
      <div class="stat"><div class="value">${Math.round((stats?.bytes || 0) / 1024)}</div><div class="label">КБ в текущих версиях</div></div>
      <div class="stat"><div class="value">${stats?.byKind?.skill || 0}</div><div class="label">навыков</div></div>
      <div class="stat"><div class="value">${stats?.byKind?.adr || 0}</div><div class="label">ADR</div></div>
    </div>

    <div class="split">
      <div class="card">
        <div class="card-head">
          <h2>Артефакты</h2>
          <button class="btn tiny" data-act="artifact-refresh">Обновить</button>
        </div>
        <div class="inline-form" style="margin-bottom:8px">
          <input class="input" placeholder="Поиск по содержимому…" value="${esc(state.artifactQuery)}" data-input="artifact-search" />
        </div>
        <div class="inline-form" style="margin-bottom:10px">
          <select class="input" data-change="artifact-kind">
            <option value="">Все типы</option>
            ${KINDS.map(([value, label]) => `<option value="${value}" ${state.artifactKind === value ? 'selected' : ''}>${label}</option>`).join('')}
          </select>
        </div>
        <div class="scroll-list">
          ${artifacts.length
            ? artifacts
                .map(
                  (item) => `<button class="list-item ${artifact?.id === item.id ? 'selected' : ''}" data-act="artifact-select" data-id="${esc(item.id)}" style="text-align:left;width:100%">
                    <div class="grow">
                      <div class="title">${esc(item.name)}</div>
                      <div class="sub">${esc(item.kind)} · v${esc(item.current)} · ${esc(item.versions)} версий · ${esc(fmtDate(item.updatedAt))}</div>
                    </div>
                  </button>`,
                )
                .join('')
            : '<div class="empty-note">Пусто. Нажмите «Импорт из проекта».</div>'}
        </div>
      </div>

      <div>
        ${
          artifact
            ? `<div class="card">
                <div class="card-head">
                  <h2>${esc(artifact.name)}</h2>
                  <span class="badge accent">${esc(artifact.kind)}</span>
                </div>
                <div class="form">
                  <div class="form-row">
                    <div class="field"><label>Имя</label><input class="input" id="artifact-name" value="${esc(artifact.name)}" /></div>
                    <div class="field"><label>Заголовок</label><input class="input" id="artifact-title" value="${esc(artifact.title)}" /></div>
                  </div>
                  <div class="field"><label>Содержимое</label><textarea class="input" id="artifact-content" rows="18" style="min-height:340px">${esc(artifact.content)}</textarea></div>
                  <div class="field"><label>Комментарий к версии</label><input class="input" id="artifact-note" placeholder="что изменилось" /></div>
                  <div class="form-actions" style="justify-content:space-between">
                    <div style="display:flex;gap:6px;flex-wrap:wrap">
                      <button class="btn ghost small" data-act="artifact-export">Экспорт</button>
                      ${artifact.meta?.file ? '<button class="btn ghost small" data-act="artifact-apply">Записать в файл</button>' : ''}
                      <button class="btn danger small" data-act="artifact-delete">Удалить</button>
                    </div>
                    <button class="btn primary" data-act="artifact-save">Сохранить версию</button>
                  </div>
                </div>
              </div>

              <div class="card">
                <div class="card-head"><h2>История версий</h2><span class="hint">${history.length}</span></div>
                ${
                  history.length
                    ? `<div class="list">${history
                        .slice()
                        .reverse()
                        .map(
                          (version) => `<div class="list-item">
                            <div class="grow">
                              <div class="title">v${version.version} ${version.current ? '<span class="badge green">текущая</span>' : ''}</div>
                              <div class="sub">${fmtDate(version.at)} · ${Math.round((version.size || 0) / 1024)} КБ ${version.note ? `· ${esc(version.note)}` : ''}</div>
                            </div>
                            <div class="row-actions">
                              <button class="btn tiny" data-act="version-view" data-version="${version.version}">Показать</button>
                              ${version.current ? '' : `<button class="btn tiny" data-act="version-diff" data-version="${version.version}">Diff</button><button class="btn tiny" data-act="version-restore" data-version="${version.version}">Вернуть</button>`}
                            </div>
                          </div>`,
                        )
                        .join('')}</div>`
                    : '<div class="empty-note">История пуста.</div>'
                }
              </div>`
            : '<div class="card"><div class="empty-note">Выберите артефакт слева или создайте новый.</div></div>'
        }
      </div>
    </div>`;
}

export async function selectArtifact(id) {
  try {
    state.artifact = await api.artifacts.get({ projectDir: state.projectDir, id });
    state.artifactHistory = await api.artifacts.history({ projectDir: state.projectDir, id });
    state.storageTab = 'artifacts';
    render();
  } catch (err) {
    toast(err.message, 'err');
  }
}

export async function saveArtifact() {
  if (!state.artifact) return;
  const name = $('#artifact-name')?.value.trim();
  const title = $('#artifact-title')?.value.trim();
  const content = $('#artifact-content')?.value ?? '';
  const note = $('#artifact-note')?.value.trim() || '';
  try {
    await api.artifacts.save({
      projectDir: state.projectDir,
      artifact: {
        id: state.artifact.id,
        kind: state.artifact.kind,
        name: name || state.artifact.name,
        title: title || name || state.artifact.title,
        content,
        meta: state.artifact.meta || {},
        note,
      },
    });
    toast('Версия сохранена', 'ok');
    await selectArtifact(state.artifact.id);
    await loadArtifacts();
  } catch (err) {
    toast(err.message, 'err');
  }
}

export function newArtifactModal() {
  const kind = el('select', { class: 'input' }, KINDS.map(([value, label]) => el('option', { value, text: label })));
  const name = el('input', { class: 'input', placeholder: 'Например: review-checklist' });
  const title = el('input', { class: 'input' });
  const content = el('textarea', { class: 'input', rows: '12' });
  const modal = openModal({
    title: 'Новый артефакт',
    size: 'large',
    body: [el('div', { class: 'form-row' }, [field('Тип', kind), field('Имя', name)]), field('Заголовок', title), field('Содержимое', content)],
    footer: [
      el('button', { class: 'btn', type: 'button', text: 'Отмена', onclick: () => modal.close() }),
      el('button', {
        class: 'btn primary',
        type: 'button',
        text: 'Создать',
        onclick: async () => {
          if (!name.value.trim()) {
            toast('Нужно имя', 'err');
            return;
          }
          try {
            const res = await api.artifacts.save({
              projectDir: state.projectDir,
              artifact: {
                kind: kind.value,
                name: name.value.trim(),
                title: title.value.trim() || name.value.trim(),
                content: content.value,
                note: 'создан вручную',
              },
            });
            modal.close();
            await loadArtifacts();
            await selectArtifact(res.artifact.id);
            toast('Артефакт создан', 'ok');
          } catch (err) {
            toast(err.message, 'err');
          }
        },
      }),
    ],
  });
}

export async function deleteArtifact() {
  if (!state.artifact) return;
  const modal = openModal({
    title: 'Удалить артефакт?',
    size: 'small',
    body: [el('p', { class: 'dim', text: `${state.artifact.name} (${state.artifact.versions} версий)` }), el('p', { class: 'muted', text: 'Blob-версии останутся в папке blobs, но запись и зеркало будут удалены.' })],
    footer: [
      el('button', { class: 'btn', type: 'button', text: 'Отмена', onclick: () => modal.close() }),
      el('button', {
        class: 'btn danger',
        type: 'button',
        text: 'Удалить',
        onclick: async () => {
          try {
            await api.artifacts.remove({ projectDir: state.projectDir, id: state.artifact.id });
            modal.close();
            state.artifact = null;
            state.artifactHistory = [];
            await loadArtifacts();
            render();
            toast('Артефакт удалён', 'ok');
          } catch (err) {
            toast(`Не удалось удалить: ${err.message}`, 'err');
          }
        },
      }),
    ],
  });
}

export async function exportArtifact() {
  if (!state.artifact) return;
  try {
    const res = await api.artifacts.export({ projectDir: state.projectDir, id: state.artifact.id });
    if (res.ok) toast(`Сохранено: ${res.file}`, 'ok');
  } catch (err) {
    toast(err.message, 'err');
  }
}

export async function applyArtifact() {
  if (!state.artifact) return;
  try {
    const res = await api.artifacts.applyToFile({ projectDir: state.projectDir, id: state.artifact.id });
    if (res.ok) toast(`Записано: ${res.file}`, 'ok');
    else toast(res.error || 'Не удалось', 'err');
  } catch (err) {
    toast(err.message, 'err');
  }
}

export async function importArtifacts() {
  try {
    const res = await api.artifacts.import({ projectDir: state.projectDir });
    const counts = Object.entries(res.imported || {})
      .filter(([, value]) => value)
      .map(([key, value]) => `${key}: ${value}`)
      .join(', ');
    toast(counts ? `Импортировано — ${counts}` : 'Новых артефактов нет', 'ok');
    await loadArtifacts();
  } catch (err) {
    toast(err.message, 'err');
  }
}

export async function viewVersion(version) {
  if (!state.artifact) return;
  try {
    const content = await api.artifacts.version({ projectDir: state.projectDir, id: state.artifact.id, version });
    openModal({
      title: `${state.artifact.name} · v${version}`,
      size: 'large',
      body: [el('pre', { class: 'source', text: content || '(пусто)' })],
      footer: [
        el('button', { class: 'btn', type: 'button', text: 'Закрыть', onclick: () => document.querySelector('.modal-backdrop')?.remove() }),
        el('button', {
          class: 'btn primary',
          type: 'button',
          text: 'Сделать текущей',
          onclick: async () => {
            await api.artifacts.restore({ projectDir: state.projectDir, id: state.artifact.id, version });
            document.querySelector('.modal-backdrop')?.remove();
            await selectArtifact(state.artifact.id);
            toast('Версия восстановлена', 'ok');
          },
        }),
      ],
    });
  } catch (err) {
    toast(err.message, 'err');
  }
}

export async function diffVersion(version) {
  if (!state.artifact) return;
  try {
    const lines = await api.artifacts.diff({ projectDir: state.projectDir, id: state.artifact.id, from: version });
    openModal({
      title: `Diff · v${version} → v${state.artifact.current}`,
      size: 'large',
      body: [el('pre', { class: 'source', html: linesHtml(lines) })],
      footer: [el('button', { class: 'btn', type: 'button', text: 'Закрыть', onclick: () => document.querySelector('.modal-backdrop')?.remove() })],
    });
  } catch (err) {
    toast(err.message, 'err');
  }
}

export async function restoreVersion(version) {
  if (!state.artifact) return;
  try {
    await api.artifacts.restore({ projectDir: state.projectDir, id: state.artifact.id, version });
    await selectArtifact(state.artifact.id);
    await loadArtifacts();
    toast(`Версия ${version} восстановлена`, 'ok');
  } catch (err) {
    toast(err.message, 'err');
  }
}
