/**
 * Доска: рантаймы и деплой (R4.3). Перенесено из renderer/board.js без изменения поведения.
 */
import { $, api, diffHtml, el, esc, field, fmtDate, openModal, render, state, statusBadge, toast } from '../board.js';
import { saveSection } from './delivery.js';

/* ---------- runners ---------- */

export function renderRunners() {
  const runners = state.boards.runners || { stages: [] };
  const stages = runners.stages || [];
  const running = stages.find((stage) => stage.status === 'running');
  const selected = stages.find((stage) => stage.id === state.openStage) || stages[0];
  const log = selected ? state.stageLogs[selected.id] ?? selected.log ?? '' : '';
  const git = state.git;
  const runtimes = Object.entries(state.settings?.runtimes || {});

  $('#view').innerHTML = `
    <div class="page-head">
      <div>
        <h1>Рантаймы и деплой</h1>
        <p>Стадии сборки, тестов и деплоя, журнал выполнения и состояние git.</p>
      </div>
      <div class="head-actions">
        <button class="btn ghost" data-act="git-refresh">Обновить git</button>
        <button class="btn" data-act="open-board" data-board="quality">Ошибки агента</button>
      </div>
    </div>

    <div class="stats-row">
      <div class="stat"><div class="value">${stages.length}</div><div class="label">стадий</div></div>
      <div class="stat"><div class="value">${stages.filter((s) => s.status === 'ok').length}</div><div class="label">успешных</div></div>
      <div class="stat"><div class="value">${stages.filter((s) => s.status === 'error').length}</div><div class="label">с ошибкой</div></div>
      <div class="stat"><div class="value">${running ? 'идёт' : 'свободно'}</div><div class="label">конвейер</div></div>
      <div class="stat"><div class="value">${runtimes.length}</div><div class="label">внешних рантаймов</div></div>
    </div>

    <div class="card">
      <div class="card-head">
        <h2>Конвейер</h2>
        <span class="hint">${running ? `выполняется: ${esc(running.name)}` : 'стадии запускаются вручную'}</span>
      </div>
      <div class="stages">
        ${stages
          .map(
            (stage) => `<div class="stage ${esc(stage.status || 'idle')}">
              <div class="stage-head">
                <span class="stage-name">${esc(stage.name)}</span>
                ${stage.status === 'running' ? '<span class="spinner"></span>' : statusBadge(stage.status)}
              </div>
              <div class="stage-command">${esc(stage.command || 'команда не задана')}</div>
              <div class="muted">${stage.lastRunAt ? `${fmtDate(stage.lastRunAt)} · код ${stage.lastExit ?? '—'}` : 'ещё не запускалась'}</div>
              <div class="stage-foot">
                <button class="btn small" data-act="stage-open" data-id="${esc(stage.id)}">Лог</button>
                <div style="display:flex;gap:4px">
                  <button class="btn tiny" data-act="stage-edit" data-id="${esc(stage.id)}">Изменить</button>
                  ${
                    stage.status === 'running'
                      ? '<button class="btn tiny danger" data-act="stage-stop">Стоп</button>'
                      : `<button class="btn tiny primary" data-act="stage-run" data-id="${esc(stage.id)}">Запустить</button>`
                  }
                </div>
              </div>
            </div>`,
          )
          .join('')}
      </div>
    </div>

    <div class="split" style="margin-top:12px">
      <div>
        <div class="card">
          <div class="card-head"><h2>Git</h2><span class="hint">${git?.ok ? esc(git.branch) : ''}</span></div>
          ${
            git?.ok
              ? `<dl class="kv">
                  <dt>Ветка</dt><dd class="mono">${esc(git.branch)}</dd>
                  <dt>HEAD</dt><dd class="mono">${esc(git.head)}</dd>
                  <dt>Изменения</dt><dd>${git.dirty} файл(ов) · +${git.ahead} / −${git.behind}</dd>
                  <dt>Remote</dt><dd class="mono">${esc(git.remote || '—')}</dd>
                </dl>
                <div class="list" style="margin-top:10px;max-height:260px;overflow:auto">
                  ${(git.files || [])
                    .slice(0, 60)
                    .map(
                      (file) => `<div class="list-item">
                        <span class="badge">${esc(file.status)}</span>
                        <div class="grow mono" style="font-size:11.5px">${esc(file.file)}</div>
                        <button class="btn tiny" data-act="file-diff" data-file="${esc(file.file)}">diff</button>
                      </div>`,
                    )
                    .join('') || '<div class="empty-note">Рабочее дерево чистое</div>'}
                </div>`
              : `<div class="empty-note">${esc(git?.error || 'git не найден или папка не репозиторий')}</div>`
          }
        </div>

        <div class="card">
          <div class="card-head"><h2>Внешние рантаймы</h2></div>
          ${
            runtimes.length
              ? `<div class="list">${runtimes
                  .map(
                    ([name, runtime]) => `<div class="list-item">
                      <div class="grow">
                        <div class="title">${esc(name)}</div>
                        <div class="sub mono">${esc(runtime?.command || '')} ${esc((runtime?.args || []).join(' '))}</div>
                      </div>
                      <span class="badge">${state.runtimeStatus?.running ? 'занят' : 'ожидает'}</span>
                    </div>`,
                  )
                  .join('')}</div>`
              : '<div class="empty-note">Рантаймы не настроены. Добавьте их в главном окне → «Рантаймы».</div>'
          }
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <h2>Журнал: ${esc(selected?.name || '—')}</h2>
          <div style="display:flex;gap:6px">
            ${selected?.status === 'running' ? '<button class="btn small danger" data-act="stage-stop">Остановить</button>' : ''}
            ${selected ? `<button class="btn small" data-act="stage-run" data-id="${esc(selected.id)}">Запустить</button>` : ''}
          </div>
        </div>
        <pre class="console" id="stage-console">${esc(log || 'Журнал пуст')}</pre>
        <p class="muted" style="margin:10px 0 0">
          Каждая стадия — обычная shell-команда в папке проекта. Для агентного деплоя задайте команду стадии
          (например, вызов вашего пайплайна), а прогресс и ошибки попадут в журнал и на доску качества.
        </p>
      </div>
    </div>`;
}

export function stageModal(id) {
  const stage = (state.boards.runners.stages || []).find((item) => item.id === id);
  if (!stage) return;
  const name = el('input', { class: 'input', value: stage.name || '' });
  const command = el('input', { class: 'input', value: stage.command || '', placeholder: 'npm.cmd run build' });
  const modal = openModal({
    title: 'Стадия конвейера',
    body: [field('Название', name), field('Команда', command), el('p', { class: 'muted', text: 'Команда выполняется через shell в папке проекта.' })],
    footer: [
      el('button', { class: 'btn', type: 'button', text: 'Отмена', onclick: () => modal.close() }),
      el('button', {
        class: 'btn primary',
        type: 'button',
        text: 'Сохранить',
        onclick: async () => {
          stage.name = name.value.trim() || stage.name;
          stage.command = command.value.trim();
          modal.close();
          await saveSection('runners');
          render();
        },
      }),
    ],
  });
}

export async function runStage(id) {
  if (state.runningStage) {
    toast('Другая стадия уже выполняется', 'err');
    return;
  }
  try {
    const res = await api.boards.stageRun({ projectDir: state.projectDir, stageId: id });
    if (!res.ok) {
      toast(res.error || 'Не удалось запустить', 'err');
      return;
    }
    state.runningStage = id;
    state.openStage = id;
    state.stageLogs[id] = '';
    toast(`Запущено: ${res.command}`, 'ok');
    render();
  } catch (err) {
    toast(err.message, 'err');
  }
}

export async function stopStage() {
  await api.boards.stageStop();
  toast('Останавливаю стадию…');
}

export async function showGitDiff(file) {
  try {
    const res = await api.boards.diff({ projectDir: state.projectDir, file });
    openModal({
      title: file ? `Diff · ${file}` : 'Git diff',
      size: 'large',
      body: [
        el('pre', { class: 'source', html: diffHtml(res.diff || res.stat || 'Изменений нет') }),
      ],
      footer: [el('button', { class: 'btn', type: 'button', text: 'Закрыть', onclick: () => document.querySelector('.modal-backdrop')?.remove() })],
    });
  } catch (err) {
    toast(err.message, 'err');
  }
}
