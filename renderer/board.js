import { repowiseAction, repowiseQuery } from './board/repowise.js';
import { clearErrors, ignoreIssue, paintStream, renderQuality, scan, selectAllIssues, showError, startCorrection, stopCorrection, toggleIssue } from './board/quality.js';
import { adrModal, deleteAdr, exportDiagram, exportView, loadCalibration, renderArchitecture, runCalibration, saveBaseline, saveModel, saveView, sendDiagramAgent } from './board/architecture.js';
import { pollSyncStatus, pullSecrets, pushSecrets, remoteSearch, saveInfra, syncInfra, syncNow, toggleAutoSync } from './board/infra.js';
import { deleteTask, findTask, loadShip, multicaModal, openMultica, renderDelivery, startShipPolling, syncShipIssues, taskModal } from './board/delivery.js';
import { renderRunners, runStage, showGitDiff, stageModal, stopStage } from './board/runners.js';
import { applyArtifact, deleteArtifact, diffVersion, exportArtifact, importArtifacts, newArtifactModal, renderStorage, restoreVersion, saveArtifact, selectArtifact, viewVersion } from './board/storage.js';
export const $ = (selector, root = document) => root.querySelector(selector);
export const api = window.mai;

const params = new URLSearchParams(location.search);
export const BOARD = params.get('board') || 'delivery';

const TITLES = {
  delivery: 'Доставка',
  architecture: 'Архитектура',
  runners: 'Рантаймы и деплой',
  quality: 'Качество и самокоррекция',
  storage: 'Хранилище и инфраструктура',
};

export const VIEW_ORDER = ['c1', 'c2', 'c3', 'c4', 'sequence', 'er', 'deployment', 'openapi'];
export const VIEW_NAMES = {
  c1: 'C1 · Контекст',
  c2: 'C2 · Контейнеры',
  c3: 'C3 · Компоненты',
  c4: 'C4 · Код',
  sequence: 'Sequence',
  er: 'ER-диаграмма',
  deployment: 'Deployment + sizing',
  openapi: 'OpenAPI',
};

export const KINDS = [
  ['skill', 'Навык'],
  ['agents', 'AGENTS.md'],
  ['openspec', 'OpenSpec'],
  ['adr', 'ADR'],
  ['diagram', 'Диаграмма'],
  ['openapi', 'OpenAPI'],
  ['note', 'Заметка'],
  ['plugin', 'Плагин'],
];

export const state = {
  projectDir: '',
  settings: null,
  boards: null,
  approvalOpen: false,
  viewsData: null,
  loadingViews: false,
  archTab: 'diagrams',
  openView: 'c1',
  showSource: false,
  storageTab: 'artifacts',
  artifacts: [],
  artifactStats: null,
  artifactKind: '',
  artifactQuery: '',
  artifact: null,
  artifactHistory: [],
  selectedIssues: new Set(),
  correctionLive: null,
  errors: null,
  git: null,
  runtimeStatus: null,
  openStage: 'build',
  stageLogs: {},
  runningStage: '',
  infraStatus: null,
  infraResult: null,
  repowiseStatus: null,
  repowiseOutput: '',
  remoteResults: null,
  diagramChat: {},
  diagramBusy: false,
};

/* ---------- helpers ---------- */

export const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'html') node.innerHTML = value;
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of [].concat(children)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function toast(message, kind = '') {
  const node = el('div', { class: `toast ${kind}`, text: message });
  $('#toasts').append(node);
  setTimeout(() => node.remove(), 4200);
}

export function fmtDate(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  return date.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function basename(value) {
  return String(value || '').split(/[\\/]/).filter(Boolean).pop() || value || '';
}

export function shortId(id) {
  const text = String(id || '');
  return text.length > 34 ? `${text.slice(0, 31)}…` : text;
}

export const uid = () =>
  typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `id-${Date.now()}-${Math.random().toString(16).slice(2)}`;

export function statusBadge(status) {
  const map = {
    idle: ['', 'ожидает'],
    running: ['blue', 'выполняется'],
    ok: ['green', 'успех'],
    error: ['red', 'ошибка'],
    stopped: ['amber', 'остановлено'],
    done: ['green', 'готово'],
    open: ['red', 'открыта'],
    ignored: ['', 'игнорируется'],
    accepted: ['green', 'принято'],
    proposed: ['blue', 'предложено'],
    rejected: ['red', 'отклонено'],
    superseded: ['amber', 'заменено'],
  };
  const [kind, label] = map[status] || ['', status || '—'];
  return `<span class="badge ${kind}">${esc(label)}</span>`;
}

export function priorityBadge(priority) {
  const map = {
    low: ['', 'низкий'],
    normal: ['blue', 'обычный'],
    high: ['amber', 'высокий'],
    critical: ['red', 'критичный'],
  };
  const [kind, label] = map[priority] || ['', priority || 'обычный'];
  return `<span class="badge ${kind}">${esc(label)}</span>`;
}

export function openModal({ title, body = [], footer = [], size = '', onClose }) {
  const root = $('#modal-root');
  const backdrop = el('div', { class: 'modal-backdrop' });
  const box = el('div', { class: `modal ${size}` });
  const close = () => {
    backdrop.remove();
    onClose?.();
  };
  box.append(
    el('div', { class: 'modal-head' }, [
      el('h3', { text: title }),
      el('button', { class: 'modal-close', type: 'button', text: '×', onclick: close }),
    ]),
    el('div', { class: 'modal-body' }, body),
  );
  if (footer.length) box.append(el('div', { class: 'modal-foot' }, footer));
  backdrop.append(box);
  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) close();
  });
  root.append(backdrop);
  return { close, body: box.querySelector('.modal-body') };
}

export function field(labelText, input) {
  return el('div', { class: 'field' }, [el('label', { text: labelText }), input]);
}

export function diffHtml(text) {
  const lines = String(text || '').split(/\r?\n/);
  return lines
    .map((line) => {
      let kind = 'same';
      if (line.startsWith('+') && !line.startsWith('+++')) kind = 'add';
      else if (line.startsWith('-') && !line.startsWith('---')) kind = 'del';
      return `<span class="diff-line ${kind}">${esc(line) || ' '}</span>`;
    })
    .join('\n');
}

export function linesHtml(lines) {
  return (lines || [])
    .map((line) => {
      const prefix = line.type === 'add' ? '+ ' : line.type === 'del' ? '- ' : '  ';
      return `<span class="diff-line ${esc(line.type)}">${esc(prefix + line.text)}</span>`;
    })
    .join('\n');
}

async function copyText(text) {
  try {
    if (api.clipboard?.writeText) {
      api.clipboard.writeText(text);
    } else {
      await navigator.clipboard.writeText(text);
    }
    toast('Скопировано', 'ok');
  } catch {
    toast('Не удалось скопировать', 'err');
  }
}

/* ---------- загрузка ---------- */

async function boot() {
  bindChrome();
  const settings = await api.settings.get();
  state.settings = settings;
  state.projectDir = settings.projectDir || '';
  updateChrome();
  if (!state.projectDir) {
    renderNoProject();
    return;
  }
  await loadAll();
}

async function loadAll() {
  try {
    const res = await api.boards.load({ projectDir: state.projectDir });
    state.boards = res.boards;
    state.settings = res.settings;
    if (res.projectDir) state.projectDir = res.projectDir;
  } catch (err) {
    toast(`Не удалось загрузить доски: ${err.message}`, 'err');
    return;
  }
  updateChrome();
  render();
  loadAux();
}

function loadAux() {
  if (BOARD === 'architecture') loadViews();
  if (BOARD === 'runners') {
    loadGit();
    loadRuntimeStatus();
  }
  if (BOARD === 'quality') {
    loadErrors();
    loadSkillUsage();
  }
  if (BOARD === 'storage') loadArtifacts();
  if (BOARD === 'delivery') startShipPolling();
}

async function refreshAll() {
  state.git = null;
  state.viewsData = null;
  state.errors = null;
  state.runtimeStatus = null;
  state.infraStatus = null;
  state.repowiseStatus = null;
  await loadAll();
  toast('Обновлено');
}

export async function loadViews() {
  if (state.loadingViews) return;
  state.loadingViews = true;
  try {
    state.viewsData = await api.boards.views({ projectDir: state.projectDir });
  } catch (err) {
    toast(`Представления: ${err.message}`, 'err');
  } finally {
    state.loadingViews = false;
    if (BOARD === 'architecture') render();
  }
}

async function loadGit() {
  try {
    state.git = await api.boards.git({ projectDir: state.projectDir });
  } catch (err) {
    state.git = { ok: false, error: err.message };
  }
  if (BOARD === 'runners') render();
}

async function loadRuntimeStatus() {
  try {
    state.runtimeStatus = await api.boards.runtimeStatus();
  } catch {
    state.runtimeStatus = null;
  }
  if (BOARD === 'runners') render();
}

async function loadSkillUsage() {
  try {
    state.skillUsage = await api.skills.usage({ projectDir: state.projectDir, days: 30 });
  } catch (err) {
    state.skillUsage = { ok: false, error: err.message };
  }
  if (BOARD === 'quality') render();
}

async function loadErrors() {
  try {
    state.errors = await api.boards.errors();
  } catch {
    state.errors = [];
  }
  if (BOARD === 'quality') render();
}

export async function loadArtifacts() {
  try {
    const [items, stats] = await Promise.all([
      api.artifacts.list({ projectDir: state.projectDir, kind: state.artifactKind, query: state.artifactQuery }),
      api.artifacts.stats({ projectDir: state.projectDir }),
    ]);
    state.artifacts = items;
    state.artifactStats = stats;
  } catch (err) {
    toast(`Хранилище: ${err.message}`, 'err');
  }
  if (BOARD === 'storage') render();
}

export async function loadInfra() {
  try {
    state.infraStatus = await api.infra.status();
  } catch (err) {
    state.infraStatus = { error: err.message };
  }
  if (BOARD === 'storage') render();
}

export async function loadRepowise() {
  try {
    state.repowiseStatus = await api.repowise.status({ projectDir: state.projectDir });
  } catch (err) {
    state.repowiseStatus = { installed: false, error: err.message };
  }
  if (BOARD === 'storage') render();
}

/* ---------- chrome ---------- */

function bindChrome() {
  for (const tab of document.querySelectorAll('.tab')) {
    tab.addEventListener('click', () => {
      const board = tab.dataset.board;
      if (board === BOARD) return;
      api.boards.open(board, '');
    });
  }
  $('#project-chip').addEventListener('click', pickProject);
  $('#refresh-btn').addEventListener('click', refreshAll);
  $('#main-btn').addEventListener('click', () => api.focusMain?.());
  api.boards.onEvent(handleBoardEvent);
  const applyFocus = (focus) => {
    if (!focus) return;
    // Вкладка «Хранилища» из каталога коннекторов (CW3.3): tab:infra, tab:repowise.
    if (focus.startsWith('tab:')) {
      state.storageTab = focus.slice('tab:'.length);
      if (state.storageTab === 'infra' && !state.infraStatus) loadInfra();
      if (state.storageTab === 'infra') pollSyncStatus();
      if (state.storageTab === 'repowise' && !state.repowiseStatus) loadRepowise();
      render();
    } else if (focus.startsWith('artifact:')) {
      state.storageTab = 'artifacts';
      selectArtifact(focus.slice('artifact:'.length));
    } else if (focus === 'adr') {
      state.archTab = 'adr';
      render();
    } else if (focus.startsWith('stage:')) {
      state.openStage = focus.slice('stage:'.length);
      render();
    }
  };
  api.boards.onFocus(({ focus } = {}) => applyFocus(focus));
  // Новое окно получает вкладку в адресе (?focus=tab:…); прочие фокусы — как раньше, событием.
  setTimeout(() => {
    const initial = new URLSearchParams(location.search).get('focus') || '';
    if (initial.startsWith('tab:')) applyFocus(initial);
  }, 0);
  $('#view').addEventListener('click', onClick);
  $('#view').addEventListener('input', onInput);
  $('#view').addEventListener('change', onChange);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target?.id === 'diagram-agent-input') {
      event.preventDefault();
      sendDiagramAgent();
      return;
    }
    if (event.key === 'Escape') {
      const backdrop = $('.modal-backdrop');
      if (backdrop) backdrop.remove();
    }
  });
}

function updateChrome() {
  for (const tab of document.querySelectorAll('.tab')) {
    tab.classList.toggle('active', tab.dataset.board === BOARD);
  }
  $('#board-subtitle').textContent = TITLES[BOARD] || 'доски проекта';
  document.title = `MAI Code — ${TITLES[BOARD] || 'Доски'}`;
  const name = state.projectDir ? basename(state.projectDir) : 'Папка не выбрана';
  $('#project-name').textContent = name;
  $('#project-name').title = state.projectDir || 'Выберите папку проекта';
}

async function pickProject() {
  const dir = await api.project.pick();
  if (!dir) return;
  state.projectDir = dir;
  state.boards = null;
  state.viewsData = null;
  state.artifacts = [];
  state.artifact = null;
  await loadAll();
}

function renderNoProject() {
  $('#view').innerHTML = `
    <div class="card" style="max-width:640px;margin:8vh auto;text-align:center;padding:34px">
      <h1 style="margin:0 0 8px;font-size:22px">Папка проекта не выбрана</h1>
      <p class="muted" style="margin:0 0 18px">Доски хранят данные в <span class="mono">&lt;проект&gt;/.mai-code/boards.json</span>, поэтому нужен проект.</p>
      <button class="btn primary" data-act="pick-project">Выбрать папку</button>
    </div>`;
}

/* ---------- events ---------- */

function handleBoardEvent(event) {
  if (!event || !event.type) return;
  switch (event.type) {
    case 'delta': {
      if (!state.correctionLive) state.correctionLive = { content: '', reasoning: '', tools: [], results: {}, running: true };
      state.correctionLive.content += event.text || '';
      paintStream();
      break;
    }
    case 'reasoning': {
      if (!state.correctionLive) state.correctionLive = { content: '', reasoning: '', tools: [], results: {}, running: true };
      state.correctionLive.reasoning += event.text || '';
      paintStream();
      break;
    }
    case 'tool_call': {
      if (!state.correctionLive) state.correctionLive = { content: '', reasoning: '', tools: [], results: {}, running: true };
      state.correctionLive.tools.push({ id: event.id, name: event.name, args: event.args });
      paintStream();
      break;
    }
    case 'tool_result': {
      if (state.correctionLive) {
        state.correctionLive.results[event.id] = { ok: event.ok, content: event.content };
        paintStream();
      }
      break;
    }
    case 'approval':
      askApproval(event);
      break;
    case 'approval:expired':
      state.approvalOpen = false;
      toast('Подтверждение истекло — действие отменено', 'err');
      break;
    case 'correction:done':
      state.correctionLive = null;
      state.selectedIssues.clear();
      toast('Самокоррекция завершена', 'ok');
      loadAll();
      break;
    case 'correction:error':
      state.correctionLive = null;
      toast(event.message || 'Самокоррекция прервана', 'err');
      loadAll();
      break;
    case 'stage:chunk': {
      const id = event.stageId;
      state.stageLogs[id] = (state.stageLogs[id] || '') + (event.text || '');
      if (state.openStage === id) {
        const node = $('#stage-console');
        if (node) {
          node.textContent = state.stageLogs[id];
          node.scrollTop = node.scrollHeight;
        }
      }
      break;
    }
    case 'stage:exit': {
      state.runningStage = '';
      if (event.log) state.stageLogs[event.stageId] = event.log;
      toast(event.code === 0 ? 'Стадия завершена успешно' : `Стадия завершилась с кодом ${event.code}`, event.code === 0 ? 'ok' : 'err');
      loadAll();
      break;
    }
    default:
      break;
  }
}

function askApproval(event) {
  // Второе подтверждение поверх первого оставило бы нижнюю модалку без ответа.
  if (state.approvalOpen) {
    api.chat.approve(event.id, false);
    toast('Предыдущее подтверждение ещё открыто — новое действие отклонено', 'err');
    return;
  }
  state.approvalOpen = true;
  let answered = false;
  const answer = (allow) => {
    if (answered) return;
    answered = true;
    state.approvalOpen = false;
    api.chat.approve(event.id, allow);
  };
  const modal = openModal({
    title: 'Подтверждение действия',
    size: 'small',
    // Закрытие крестиком или кликом по фону — отказ, а не вечное ожидание.
    onClose: () => answer(false),
    body: [
      el('p', { class: 'dim', text: 'Самокоррекция просит разрешение:' }),
      el('pre', { class: 'source', text: event.summary || '' }),
      el('p', { class: 'muted', text: `Инструмент: ${event.name}` }),
    ],
    footer: [
      el('button', {
        class: 'btn',
        type: 'button',
        text: 'Отклонить',
        onclick: () => {
          answer(false);
          modal.close();
        },
      }),
      el('button', {
        class: 'btn primary',
        type: 'button',
        text: 'Разрешить',
        onclick: () => {
          answer(true);
          modal.close();
        },
      }),
    ],
  });
}

/* ---------- router ---------- */

export function render() {
  if (!state.boards) {
    if (!state.projectDir) renderNoProject();
    return;
  }
  if (BOARD === 'delivery') renderDelivery();
  else if (BOARD === 'architecture') renderArchitecture();
  else if (BOARD === 'runners') renderRunners();
  else if (BOARD === 'quality') renderQuality();
  else if (BOARD === 'storage') renderStorage();
  else renderNoProject();
}

function onClick(event) {
  const target = event.target.closest('[data-act]');
  if (!target) return;
  const act = target.dataset.act;
  const id = target.dataset.id;
  const actions = {
    'pick-project': () => pickProject(),
    'open-url': () => api.openExternal(target.dataset.url),
    'open-board': () => api.boards.open(target.dataset.board, target.dataset.focus || ''),
    'open-artifact': () => api.boards.open('storage', `artifact:${target.dataset.id}`),

    'ship-refresh': () => loadShip(true),
    'ship-sync-issues': () => syncShipIssues(true),
    'task-new': () => taskModal(null, target.dataset.status || 'backlog'),
    'task-edit': () => taskModal(findTask(id), ''),
    'task-delete': () => deleteTask(id),
    'multica-config': () => multicaModal(),
    'multica-open': () => openMultica(),

    'arch-tab': () => {
      state.archTab = target.dataset.tab;
      if (state.archTab === 'calibration' && !state.calibration) loadCalibration();
      render();
    },
    calibrate: () => runCalibration(),
    'view-select': () => {
      state.openView = target.dataset.view;
      render();
    },
    'toggle-source': () => {
      state.showSource = !state.showSource;
      render();
    },
    'baseline': () => saveBaseline(),
    'save-view': () => saveView(),
    'export-view': () => exportView(),
    'diagram-agent-send': () => sendDiagramAgent(),
    'diagram-apply': async () => {
      const item = (state.diagramChat[state.openView] || [])[Number(target.dataset.index)];
      if (!item?.proposal || item.proposal.status !== 'pending') return;
      const res = await api.boards.diagramApply({ projectDir: state.projectDir, proposal: item.proposal.model, baseHash: item.proposal.baseHash });
      if (!res?.ok) return toast(`Не применено: ${res?.error || 'ошибка'}`, 'err');
      item.proposal.status = 'applied';
      state.viewsData = res.views;
      render();
      toast('Схема обновлена', 'ok');
    },
    'diagram-reject': () => {
      const item = (state.diagramChat[state.openView] || [])[Number(target.dataset.index)];
      if (item?.proposal) item.proposal.status = 'rejected';
      render();
    },
    'diagram-agent-clear': () => {
      delete state.diagramChat[state.openView];
      render();
    },
    'copy-puml': () => {
      const view = state.viewsData?.views?.[state.openView];
      copyText(state.openView === 'openapi' ? JSON.stringify(view?.spec || {}, null, 2) : view?.puml || '');
    },
    'adr-new': () => adrModal(null),
    'adr-edit': () => adrModal((state.boards.architecture.adrs || []).find((a) => a.id === id)),
    'adr-delete': () => deleteAdr(id),
    'model-save': () => saveModel(),

    'stage-run': () => runStage(id),
    'stage-stop': () => stopStage(),
    'stage-edit': () => stageModal(id),
    'stage-open': () => {
      state.openStage = id;
      render();
    },
    'git-refresh': () => loadGit(),
    'file-diff': () => showGitDiff(target.dataset.file || ''),
    'git-diff': () => showGitDiff(''),

    'scan': () => scan(),
    'issue-toggle': () => toggleIssue(id),
    'issue-ignore': () => ignoreIssue(id),
    'issue-open': () => api.boards.open('storage', `artifact:${id}`),
    'select-all': () => selectAllIssues(),
    'correction-start': () => startCorrection(),
    'correction-stop': () => stopCorrection(),
    'errors-clear': () => clearErrors(),
    'error-detail': () => showError(id),

    'storage-tab': () => {
      state.storageTab = target.dataset.tab;
      if (state.storageTab === 'infra' && !state.infraStatus) loadInfra();
      if (state.storageTab === 'infra') pollSyncStatus();
      if (state.storageTab === 'repowise' && !state.repowiseStatus) loadRepowise();
      render();
    },
    'artifact-select': () => selectArtifact(id),
    'artifact-new': () => newArtifactModal(),
    'artifact-save': () => saveArtifact(),
    'artifact-delete': () => deleteArtifact(),
    'artifact-export': () => exportArtifact(),
    'artifact-apply': () => applyArtifact(),
    'artifact-import': () => importArtifacts(),
    'artifact-folder': () => api.artifacts.openFolder({ projectDir: state.projectDir }),
    'version-view': () => viewVersion(Number(target.dataset.version)),
    'version-diff': () => diffVersion(Number(target.dataset.version)),
    'version-restore': () => restoreVersion(Number(target.dataset.version)),
    'artifact-refresh': () => loadArtifacts(),

    'infra-save': () => saveInfra(),
    'infra-probe': () => loadInfra(),
    'infra-sync': () => syncInfra(),
    'infra-sync-now': () => syncNow(),
    'infra-auto-sync': () => toggleAutoSync(target.checked),
    'infra-push': () => pushSecrets(),
    'infra-pull': () => pullSecrets(),
    'infra-search': () => remoteSearch(),

    'repowise-install': () => repowiseAction('install'),
    'repowise-refresh': () => loadRepowise(),
    'repowise-init': () => repowiseAction('init'),
    'repowise-update': () => repowiseAction('update'),
    'repowise-doctor': () => repowiseAction('doctor'),
    'repowise-mcp': () => repowiseAction('mcp'),
    'repowise-serve': () => repowiseAction('serve'),
    'repowise-restart': () => repowiseAction('restart'),
    'repowise-ask': () => repowiseQuery('ask'),
    'repowise-search': () => repowiseQuery('search'),
  };
  if (actions[act]) {
    event.preventDefault();
    actions[act]();
  }
}

let inputTimer = null;
function onInput(event) {
  const target = event.target.closest('[data-input]');
  if (!target) return;
  const kind = target.dataset.input;
  if (kind === 'artifact-search') {
    state.artifactQuery = target.value.trim();
    clearTimeout(inputTimer);
    inputTimer = setTimeout(loadArtifacts, 280);
  }
}

function onChange(event) {
  const target = event.target.closest('[data-change]');
  if (!target) return;
  const kind = target.dataset.change;
  if (kind === 'artifact-kind') {
    state.artifactKind = target.value;
    loadArtifacts();
  }
  if (kind === 'export-format') {
    const format = target.value;
    target.value = '';
    if (format) exportDiagram(format);
  }
}

/* ---------- start ---------- */

boot();
