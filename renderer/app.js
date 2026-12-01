import { renderMarkdown } from './markdown.js';

const $ = (selector) => document.querySelector(selector);
const api = window.mai;

const state = {
  settings: null,
  models: [],
  errors: {},
  sessions: [],
  sessionId: null,
  messages: [],
  toolResults: {},
  live: null,
  liveRuntimes: [],
  attachments: [],
  running: false,
  projectDir: '',
  model: '',
  runtime: 'agent',
  runtimes: {},
  renderQueued: false,
  auth: null,
  permissionMode: 'manual',
  permissionModes: [],
  approvalOpen: false,
  trust: null,
  // Открытый вопрос ask_user или карточка плана exit_plan (CC1.7, CC1.8).
  question: null,
  // Слэш-команды: null — ещё не загружены (CC7.7).
  commands: null,
  // Список чатов: все проекты или текущий, строка поиска (CC6.6, CC6.7).
  sessionsAll: false,
  sessionsQuery: '',
  // Редактируемое сообщение пользователя (CC6.3): индекс в истории или null.
  editingTurn: null,
  // Заполнение контекста модели (CC5.1): { used, window, exact }.
  context: null,
  // Индексы сообщений пользователя, после которых есть чекпоинт правок (CC6.1).
  checkpointTurns: new Set(),
  // Запрос разрешения — карточкой в ленте (CC7.1).
  approval: null,
  // Живой вывод команд по id вызова (CC7.4).
  liveOutput: {},
  // Список задач агента (CC1.5) и очередь сообщений (CC7.5).
  todos: [],
  todosCollapsed: false,
  queue: [],
};

/* ---------- утилиты ---------- */

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === 'class') node.className = value;
    else if (key === 'html') node.innerHTML = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else if (value !== undefined && value !== null && value !== false) node.setAttribute(key, value);
  }
  for (const child of [].concat(children)) {
    if (child == null) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

function toast(message, kind = '') {
  const node = el('div', { class: `toast ${kind}`, text: message });
  $('#toasts').append(node);
  setTimeout(() => node.remove(), kind === 'err' ? 7000 : 3500);
}

function fmtDate(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  const today = new Date();
  const sameDay = date.toDateString() === today.toDateString();
  return sameDay
    ? date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' });
}

function shortPath(value) {
  if (!value) return 'Папка не выбрана';
  const parts = value.split(/[\\/]/).filter(Boolean);
  return parts.slice(-2).join('\\');
}

function contextLabel(tokens) {
  if (!tokens) return '';
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_048_576;
    if (Math.abs(millions - Math.round(millions)) < 0.1) return `${Math.round(millions)}M`;
    return `${millions.toFixed(1)}M`;
  }
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}K`;
  return String(tokens);
}

function modelEntry(key) {
  return state.models.find((m) => m.key === key) || null;
}

function modelLabel(key) {
  const entry = modelEntry(key);
  if (entry) return entry.name;
  return String(key || '').split('/').pop();
}

function providerOf(key) {
  const providerId = String(key || '').split('/')[0];
  return state.settings?.providers?.[providerId] || null;
}

function activeRuntime() {
  if (state.runtime === 'agent' || state.runtime === '__all__') return null;
  return state.runtimes[state.runtime] || null;
}

function enabledRuntimes() {
  return Object.entries(state.runtimes)
    .filter(([, runtime]) => runtime.enabled !== false && runtime.command)
    .map(([id]) => id);
}

/* ---------- вложения ---------- */

const MAX_ATTACHMENTS = 20;
// Совпадает с MAX_TOTAL_BYTES в electron/lib/attachments.js.
const MAX_TOTAL_BYTES = 500 * 1024 * 1024;

/**
 * Вложения не вставляются в промпт. Файл копируется в `.mai-code/uploads/<сессия>/`,
 * а в контекст уходит манифест с путями. Агент читает файл инструментами
 * read_file и grep, поэтому размер файла не ограничен размером контекста.
 */
function attachmentBlock() {
  if (!state.attachments.length) return '';
  const lines = state.attachments.map((item) => {
    const parts = [`- ${item.name} (${formatSize(item.size)}, ${item.kind})`, `путь: ${item.path}`];
    if (item.textPath) parts.push(`извлечённый текст: ${item.textPath}`);
    if (item.meta?.extracted) parts.push(`распаковано в: ${item.meta.extracted}`);
    if (item.meta?.lines) parts.push(`строк: ${item.meta.lines}`);
    if (item.meta?.pages) parts.push(`страниц: ~${item.meta.pages}`);
    if (item.meta?.sheets) parts.push(`листов: ${item.meta.sheets}`);
    if (item.meta?.slides) parts.push(`слайдов: ${item.meta.slides}`);
    if (item.meta?.entries) parts.push(`файлов в архиве: ${item.meta.entries}`);
    if (item.note) parts.push(`примечание: ${item.note}`);
    return parts.join('\n  ');
  });
  return `\n\n[Вложения: ${state.attachments.length}. Файлы лежат в проекте, читай их через read_file и grep.]\n${lines.join('\n')}`;
}

function formatSize(bytes) {
  const value = Number(bytes) || 0;
  if (value >= 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} МБ`;
  if (value >= 1024) return `${Math.round(value / 1024)} КБ`;
  return `${value} Б`;
}

const KIND_LABEL = {
  text: 'текст',
  image: 'изображение',
  pdf: 'PDF',
  docx: 'Word',
  xlsx: 'таблица',
  pptx: 'презентация',
  archive: 'архив',
  binary: 'двоичный',
};

/** Распознаёт текст на изображении-вложении и добавляет путь к тексту в манифест. */
async function recognizeAttachmentText(item) {
  if (!state.projectDir) {
    toast('Сначала выберите папку проекта', 'err');
    return;
  }
  item.ocrBusy = true;
  renderAttachments();
  try {
    const result = await api.ocr.recognize({ projectDir: state.projectDir, path: item.path });
    if (!result.ok) {
      toast(result.error || 'Не удалось распознать текст', 'err');
      return;
    }
    item.textPath = result.textPath;
    item.meta = { ...(item.meta || {}), lines: result.lines };
    item.note = result.note || '';
    toast(`Текст распознан: ${result.lines} строк, движок ${result.engine}`);
  } catch (err) {
    toast(err?.message || 'Не удалось распознать текст', 'err');
  } finally {
    item.ocrBusy = false;
    renderAttachments();
  }
}

function renderAttachments() {
  const box = $('#attachments');
  if (!box) return;
  box.replaceChildren();
  box.hidden = !state.attachments.length;
  state.attachments.forEach((item, index) => {
    const label = KIND_LABEL[item.kind] || item.kind;
    const chip = el('span', { class: 'attachment-chip', title: item.note || item.path }, [
      el('span', { class: 'name', text: item.name }),
      el('span', { class: 'size', text: `${formatSize(item.size)} · ${label}` }),
    ]);
    // OCR имеет смысл только для изображений и только пока текста нет.
    if (item.kind === 'image' && !item.textPath) {
      chip.append(el('button', {
        type: 'button',
        text: item.ocrBusy ? '…' : 'текст',
        title: 'Распознать текст на изображении',
        disabled: Boolean(item.ocrBusy),
        onclick: () => recognizeAttachmentText(item),
      }));
    }
    chip.append(el('button', {
      type: 'button',
      text: '×',
      title: 'Убрать вложение',
      onclick: async () => {
        state.attachments.splice(index, 1);
        renderAttachments();
        await api.attachments.remove({ projectDir: state.projectDir, path: item.path });
      },
    }));
    if (item.note) chip.classList.add('warn');
    box.append(chip);
  });
  // Суммарный размер: видно, сколько уйдёт в проект и не близко ли к лимиту.
  if (!state.attachments.length) return;
  const total = state.attachments.reduce((sum, item) => sum + (Number(item.size) || 0), 0);
  const totalChip = el('span', { class: 'attachment-total', title: 'Суммарный размер вложений' }, [
    el('span', { text: `${state.attachments.length} из ${MAX_ATTACHMENTS} · ${formatSize(total)}` }),
  ]);
  if (total > MAX_TOTAL_BYTES) totalChip.classList.add('warn');
  box.append(totalChip);
}

function clearAttachments() {
  state.attachments = [];
  renderAttachments();
}

/** Добавляет уже сохранённые записи манифеста в состояние. */
function pushEntries(entries) {
  for (const entry of entries || []) {
    if (state.attachments.length >= MAX_ATTACHMENTS) {
      toast(`Можно прикрепить не больше ${MAX_ATTACHMENTS} файлов`, 'err');
      break;
    }
    if (state.attachments.some((item) => item.path === entry.path)) continue;
    state.attachments.push(entry);
  }
  renderAttachments();
}

/** Прикрепляет файлы по путям на диске (drag&drop, выбор в диалоге). */
async function addPaths(paths) {
  const list = (paths || []).filter(Boolean);
  if (!list.length) return;
  if (!state.projectDir) {
    toast('Сначала выберите папку проекта', 'err');
    return;
  }
  const result = await api.attachments.add({
    projectDir: state.projectDir,
    sessionId: state.sessionId,
    paths: list,
  });
  if (!result.ok) {
    toast(result.error || 'Не удалось прикрепить файлы', 'err');
    return;
  }
  for (const error of result.errors || []) toast(error, 'err');
  pushEntries(result.entries);
}

/** Прикрепляет файлы из буфера обмена или перетаскиванием без пути. */
async function addBlobs(files) {
  for (const file of Array.from(files || [])) {
    if (!file.type?.startsWith('image/')) {
      toast(`${file.name}: перетащите файл из проводника или выберите через скрепку`, 'err');
      continue;
    }
    const dataUrl = await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => resolve('');
      reader.readAsDataURL(file);
    });
    if (!dataUrl) {
      toast(`${file.name}: не удалось прочитать файл`, 'err');
      continue;
    }
    const result = await api.attachments.addImage({
      projectDir: state.projectDir,
      sessionId: state.sessionId,
      name: file.name,
      dataUrl,
    });
    if (!result.ok) {
      toast(result.error || 'Не удалось прикрепить изображение', 'err');
      continue;
    }
    pushEntries([result.entry]);
  }
}

/** Открывает системный диалог выбора файлов. */
async function pickAttachments() {
  if (!state.projectDir) {
    toast('Сначала выберите папку проекта', 'err');
    return;
  }
  const result = await api.attachments.pick({
    projectDir: state.projectDir,
    sessionId: state.sessionId,
  });
  if (!result.ok) {
    toast(result.error || 'Не удалось прикрепить файлы', 'err');
    return;
  }
  for (const error of result.errors || []) toast(error, 'err');
  pushEntries(result.entries);
}

/* ---------- режимы разрешений ---------- */

// Запасной список на случай, если IPC недоступен. Источник правды — MODE_INFO в main.
const MODE_FALLBACK = [
  { id: 'manual', label: 'Вручную', description: 'Спрашивать перед каждой правкой, командой и внешним инструментом.' },
  { id: 'acceptEdits', label: 'Принимать правки', description: 'Правки файлов — без вопросов, команды и внешние инструменты — с подтверждением.' },
  { id: 'smart', label: 'Авто', description: 'Правки проекта и безопасные команды — без вопросов; рискованное — с подтверждением.' },
  { id: 'plan', label: 'План', description: 'Только чтение и план с альтернативами.' },
  { id: 'dontAsk', label: 'Только разрешённое', description: 'Только то, что разрешено правилами; остальное отклоняется.' },
  { id: 'bypass', label: 'Без вопросов', description: 'Всё без подтверждения, кроме guardrails и правил deny.', warning: true, adminOnly: true },
];

async function renderModeSelect() {
  const select = $('#mode-select');
  if (!select) return;
  const modes = state.permissionModes.length ? state.permissionModes : MODE_FALLBACK;
  select.replaceChildren();
  for (const mode of modes) {
    select.append(
      el('option', {
        value: mode.id,
        text: mode.warning ? `⚠ ${mode.label}` : mode.label,
        title: mode.disabled ? `${mode.description} Недоступно: ${mode.reason || 'для вашей роли или этой папки'}.` : mode.description || '',
        disabled: mode.disabled ? 'disabled' : null,
      }),
    );
  }
  select.value = state.permissionMode;
  const info = modes.find((m) => m.id === state.permissionMode);
  select.title = info?.description || 'Режим разрешений';
  select.classList.toggle('mode-plan', state.permissionMode === 'plan');
  select.classList.toggle('mode-bypass', state.permissionMode === 'bypass');
  select.classList.toggle('mode-dontask', state.permissionMode === 'dontAsk');
  renderTurnChip();
}

/**
 * Чип хода (N9): «Код · Правки · средняя». Вид работы, режим разрешений и
 * глубина живут во всплывающем окне под ним; здесь — только подпись.
 */
const EFFORT_LABELS = { low: 'быстро', medium: 'средняя', high: 'глубоко' };
function renderTurnChip() {
  const chip = $('#turn-chip');
  if (!chip) return;
  const mode = (state.permissionModes.length ? state.permissionModes : MODE_FALLBACK).find((m) => m.id === state.permissionMode);
  const effortOn = !$('#effort-select')?.hidden;
  chip.querySelector('.turn-kind').textContent = state.kind === 'task' ? 'Задача' : 'Код';
  chip.querySelector('.turn-rest').textContent = [mode ? ` · ${mode.label}` : '', effortOn && state.effort ? ` · ${EFFORT_LABELS[state.effort] || state.effort}` : ''].join('');
  chip.classList.toggle('mode-bypass', state.permissionMode === 'bypass');
  chip.classList.toggle('mode-plan', state.permissionMode === 'plan');
  const field = $('.turn-effort');
  if (field) field.hidden = !effortOn;
}

function toggleTurnPop(open) {
  const pop = $('#turn-pop');
  const chip = $('#turn-chip');
  if (!pop || !chip) return;
  const next = open ?? pop.hidden;
  if (next) closeMenus(pop);
  pop.hidden = !next;
  chip.setAttribute('aria-expanded', String(next));
  if (next) pop.querySelector('.kind-btn.active, select')?.focus();
}

/** Перечитывает режим для текущей сессии (или значение по умолчанию). */
async function refreshPermissionMode() {
  try {
    const result = await api.permissions.modes(state.sessionId);
    state.permissionMode = result.current;
    state.permissionModes = result.modes;
  } catch {
    state.permissionMode = 'manual';
    state.permissionModes = MODE_FALLBACK;
  }
  renderModeSelect();
}

async function setPermissionMode(mode) {
  const info0 = (state.permissionModes.length ? state.permissionModes : MODE_FALLBACK).find((m) => m.id === mode);
  if (info0?.warning && !window.confirm(`${info0.label}: ${info0.description}\n\nВключить?`)) {
    renderModeSelect();
    return;
  }
  const result = await api.permissions.set(mode, state.sessionId);
  if (result && result.ok === false) {
    toast(result.error || 'Режим не изменён', 'err');
    await refreshPermissionMode();
    return;
  }
  state.permissionMode = result?.mode || mode;
  renderModeSelect();
  const info = (state.permissionModes.length ? state.permissionModes : MODE_FALLBACK).find(
    (m) => m.id === state.permissionMode,
  );
  if (info) {
    const scope = result?.scope === 'session' ? 'для этого чата' : 'по умолчанию для новых чатов';
    toast(`${info.label} ${scope}: ${info.description}`, 'ok');
  }
}

/* ---------- доверие к папке (ADR 0028) ---------- */

async function refreshTrust() {
  // Свои команды проекта зависят от папки и доверия к ней.
  state.commands = null;
  if (!api.trust || !state.projectDir) {
    state.trust = null;
    updateChrome();
    return null;
  }
  try {
    state.trust = await api.trust.get(state.projectDir);
  } catch {
    state.trust = null;
  }
  updateChrome();
  return state.trust;
}

/**
 * Окно «Доверять папке?». Показывает, что в папке исполняется или влияет на
 * агента. Если есть плагины или MCP, рекомендован ответ «Ограниченно».
 * Возвращает 'trusted', 'restricted' или null (окно закрыто без ответа).
 */
function askTrust(info = {}) {
  return new Promise((resolve) => {
    const found = info.found || {};
    const recommended = found.executable ? 'restricted' : 'trusted';
    const items = [];
    if (found.plugins) items.push(`плагины .mai-code/plugins: ${found.plugins} — исполняются в приложении`);
    if (found.mcpServers?.length) items.push(`MCP-серверы .mai-code/mcp.json: ${found.mcpServers.join(', ')} — запускают процессы`);
    if (found.agents) items.push('AGENTS.md — инструкции агенту');
    if (found.memory) items.push('.mai-code/memory.md — память проекта');
    if (found.skills) items.push(`навыки проекта: ${found.skills}`);
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      resolve(value);
    };
    const option = (key, label, value, hint) =>
      el(
        'button',
        {
          class: `btn approve-option${value === recommended ? ' primary recommended' : ''}`,
          type: 'button',
          'data-trust': value,
          onclick: () => {
            finish(value);
            modal.close();
          },
        },
        [
          el('span', { class: 'approve-key', text: key }),
          el('span', { class: 'trust-option-text' }, [el('b', { text: label }), el('small', { text: hint })]),
          value === recommended ? el('span', { class: 'recommended-badge', text: 'Рекомендуется' }) : null,
        ],
      );
    const isAdmin = (state.auth?.role || 'admin') === 'admin';
    const modal = openModal({
      title: 'Доверять этой папке?',
      small: true,
      onClose: () => finish(null),
      body: [
        el('div', { class: 'approve-args', text: info.projectDir || state.projectDir || '' }),
        el('p', {
          text: items.length
            ? 'В папке найдено то, что исполняется или влияет на агента:'
            : 'В папке нет плагинов, MCP-серверов и инструкций для агента.',
        }),
        items.length ? el('ul', { class: 'trust-list' }, items.map((t) => el('li', { text: t }))) : null,
        el('p', {
          class: 'hint-text',
          text: 'Доверяйте только своим папкам и проверенным репозиториям. Решение действует и для вложенных папок, его можно изменить в «Настройках».',
        }),
      ],
      footer: [
        isAdmin ? option('1', 'Доверяю', 'trusted', 'загрузить плагины, MCP, AGENTS.md, память и навыки проекта') : null,
        option(isAdmin ? '2' : '1', 'Ограниченно', 'restricted', 'работать без кода и инструкций проекта; «Без вопросов» не действует'),
      ].filter(Boolean),
    });
    modal.modal.classList.add('approve-modal', 'trust-modal');
    modal.footEl.querySelector('.recommended')?.focus();
  });
}

/** Блок «Доверие к папкам» в настройках: текущая папка и список решений. */
function trustSettingsBlock() {
  const box = el('div', { class: 'trust-settings' });
  const label = { trusted: 'доверена', restricted: 'ограниченно', unknown: 'нет решения' };
  const render = async () => {
    const [current, list] = await Promise.all([refreshTrust(), api.trust?.list ? api.trust.list() : []]);
    box.replaceChildren(
      el('div', { class: 'hint-text', text: `Текущая папка: ${label[current?.state] || 'нет решения'}${current?.inherited ? ` (наследуется от ${current.folder})` : ''}` }),
      el('div', { class: 'row' }, [
        el('button', {
          class: 'btn small',
          type: 'button',
          text: 'Решить заново',
          onclick: async () => {
            if (await decideTrust(await api.trust.get(state.projectDir))) render();
          },
        }),
      ]),
      ...(list || []).map((item) =>
        el('div', { class: 'trust-row' }, [
          el('span', { class: `project-trust trust-${item.state}`, text: label[item.state] || item.state }),
          el('span', { class: 'trust-folder', text: item.folder, title: item.folder }),
          el('button', {
            class: 'btn ghost small',
            type: 'button',
            text: 'Забыть',
            onclick: async () => {
              const result = await api.trust.remove(item.folder).catch((err) => ({ ok: false, error: err.message }));
              if (result?.ok === false) toast(result.error || 'Не удалось', 'err');
              render();
            },
          }),
        ]),
      ),
    );
  };
  render();
  return box;
}

/** Решение о доверии с сохранением. true — решение принято. */
async function decideTrust(info) {
  const decision = await askTrust(info);
  if (!decision) return false;
  const result = await api.trust.set(info.projectDir || state.projectDir, decision);
  if (result?.ok === false) {
    toast(result.error || 'Решение не сохранено', 'err');
    return false;
  }
  await refreshTrust();
  toast(decision === 'trusted' ? 'Папка доверена' : 'Папка открыта ограниченно', 'ok');
  return true;
}

/** Запуск, которому может понадобиться решение о доверии: спрашиваем и повторяем один раз. */
async function withTrust(start) {
  let result = await start();
  if (result?.needTrust) {
    const decided = await decideTrust(result);
    if (!decided) return { ok: false, error: 'Запуск отменён: нет решения о доверии к папке' };
    result = await start();
  }
  return result;
}

/* ---------- модальные окна ---------- */

let modalSeq = 0;
function openModal({ title, body, footer, small = false, wide = false, onClose }) {
  const root = $('#modal-root');
  // Доступность (CC7.17): фокус уходит в окно и возвращается туда, откуда пришёл.
  const returnFocus = document.activeElement;
  const close = () => {
    backdrop.remove();
    document.removeEventListener('keydown', onKey, true);
    onClose?.();
    if (returnFocus?.isConnected && !document.querySelector('.modal-backdrop')) returnFocus.focus?.();
  };
  const titleId = `modal-title-${(modalSeq += 1)}`;
  const head = el('div', { class: 'modal-head' }, [
    el('h2', { text: title, id: titleId }),
    el('button', { class: 'x', type: 'button', text: '×', 'aria-label': 'Закрыть', onclick: close }),
  ]);
  const bodyEl = el('div', { class: 'modal-body' }, body);
  const footEl = el('div', { class: 'modal-foot' }, footer || []);
  const modal = el('div', { class: `modal${small ? ' small' : ''}${wide ? ' wide' : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId }, [head, bodyEl, footEl]);
  const backdrop = el('div', { class: 'modal-backdrop' }, [modal]);
  backdrop.addEventListener('mousedown', (event) => {
    if (event.target === backdrop) close();
  });
  // Esc закрывает верхнее окно; Tab не выходит за его пределы.
  const focusable = () => [...modal.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter((n) => !n.disabled && n.offsetParent !== null);
  const onKey = (event) => {
    if (backdrop !== root.lastElementChild) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === 'Tab') {
      const list = focusable();
      if (!list.length) return;
      const first = list[0];
      const last = list[list.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !modal.contains(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
    }
  };
  document.addEventListener('keydown', onKey, true);
  root.append(backdrop);
  setTimeout(() => {
    if (!modal.contains(document.activeElement)) (focusable().find((n) => !n.classList.contains('x')) || modal.querySelector('.x'))?.focus();
  }, 0);
  return { close, bodyEl, footEl, modal };
}

function field(label, input) {
  return el('label', { class: 'field' }, [el('span', { text: label }), input]);
}

/* ---------- отрисовка ---------- */

function scheduleRender() {
  if (state.renderQueued) return;
  state.renderQueued = true;
  requestAnimationFrame(() => {
    state.renderQueued = false;
    renderAll();
  });
}

function isNearBottom() {
  const box = $('#messages');
  return box.scrollHeight - box.scrollTop - box.clientHeight < 120;
}

/* ---------- рабочие папки чата (CW1.2, ADR 0045) ---------- */

let workDirsFor = undefined;
async function renderWorkDirs(force = false) {
  const bar = $('#work-dirs');
  if (!bar || (!force && workDirsFor === state.sessionId)) return;
  workDirsFor = state.sessionId;
  if (!state.sessionId) {
    bar.hidden = true;
    return;
  }
  let info;
  try {
    info = await api.chat.dirs(state.sessionId);
  } catch {
    bar.hidden = true;
    return;
  }
  const extra = (info.roots || []).filter((r) => !r.primary);
  const admin = state.auth?.role !== 'guest';
  // Путь проекта не дублируем: он уже в кнопке проекта ниже (N9).
  // Блок показываем только когда есть что показать — лишние папки или пропавшие.
  if (!extra.length && !(info.missing || []).length && !admin) {
    bar.hidden = true;
    return;
  }
  bar.replaceChildren(
    ...extra.map((r) =>
      el('span', { class: 'work-dir', title: r.dir, 'data-dir': r.dir }, [
        `@${r.name}`,
        el('button', {
          class: 'work-dir-remove',
          type: 'button',
          title: 'Убрать доступ',
          text: '×',
          onclick: async () => {
            await api.chat.removeDir(state.sessionId, r.dir);
            renderWorkDirs(true);
          },
        }),
      ]),
    ),
    ...(info.missing || []).map((d) => el('span', { class: 'work-dir missing', title: d, text: `${d.split(/[\\/]/).pop()} (нет на диске)` })),
    admin
      ? el('button', {
          class: 'btn ghost small work-dir-add',
          type: 'button',
          text: '＋ папка',
          title: 'Дать агенту доступ к ещё одной папке в этом чате',
          onclick: async () => {
            const r = await api.chat.addDir(state.sessionId);
            if (r?.ok === false && !r.cancelled) toast(r.error, 'err');
            renderWorkDirs(true);
          },
        })
      : null,
  );
  bar.hidden = false;
}

/* ---------- прерванная работа (CW5.2, ADR 0051) ---------- */

const CONTINUE_PROMPT =
  'Работа прервалась: приложение закрылось, пока ты выполнял задачу. Продолжи с того места, где остановился. ' +
  'Сначала проверь, что уже сделано: список задач (todo_write), файлы и результаты команд выше, — и не повторяй выполненные шаги.';

function renderRunBanner() {
  const banner = $('#run-banner');
  if (!banner) return;
  if (state.run?.status !== 'interrupted' || state.running) {
    banner.hidden = true;
    return;
  }
  const done = (state.todos || []).filter((t) => t.status === 'completed').length;
  const total = (state.todos || []).length;
  banner.replaceChildren(
    el('span', { text: `⏸ Работа прервалась${state.run.endedAt ? ` (${new Date(state.run.endedAt).toLocaleString()})` : ''}: приложение закрылось во время ответа агента${total ? `, сделано ${done} из ${total} задач` : ''}.` }),
    el('button', {
      class: 'btn primary small run-continue',
      type: 'button',
      text: 'Продолжить',
      onclick: () => {
        state.run = null;
        renderRunBanner();
        send({ text: CONTINUE_PROMPT, display: 'Продолжить прерванную работу' });
      },
    }),
    el('button', {
      class: 'btn ghost small',
      type: 'button',
      text: 'Скрыть',
      onclick: () => {
        state.run = null;
        renderRunBanner();
      },
    }),
  );
  banner.hidden = false;
}

/* ---------- «Код / Задача» (CW1.1, ADR 0046) ---------- */

let kindFor = undefined;
function paintKind() {
  $('#results-btn')?.addEventListener('click', openResults);
  $('#effort-select')?.addEventListener('change', (e) => {
    state.effort = e.target.value;
    renderTurnChip();
    try {
      localStorage.setItem('mai.effort', state.effort);
    } catch {
      /* хранилище недоступно */
    }
  });
  try {
    state.effort = localStorage.getItem('mai.effort') || '';
  } catch {
    state.effort = '';
  }
  for (const button of document.querySelectorAll('#kind-toggle .kind-btn')) {
    button.classList.toggle('active', button.dataset.kind === (state.kind || 'code'));
  }
  renderTurnChip();
  const input = $('#input');
  if (input) input.placeholder = state.kind === 'task'
    ? 'Опишите задачу: что сделать с документами, какой нужен результат…  Enter — отправить'
    : 'Опишите задачу…  Enter — отправить, Shift+Enter — новая строка. Файлы можно перетащить сюда';
}
async function syncKind(force = false) {
  if (!force && kindFor === state.sessionId) return;
  kindFor = state.sessionId;
  try {
    state.kind = (await api.chat.kind(state.sessionId || null)).kind;
  } catch {
    state.kind = state.kind || 'code';
  }
  paintKind();
}
async function setKind(kind) {
  const result = await api.chat.setKind(state.sessionId || null, kind);
  state.kind = result.kind;
  paintKind();
  toast(result.kind === 'task' ? 'Режим «Задача»: документы и данные, без git и инструментов кода' : 'Режим «Код»: программирование', 'ok');
}

/* ---------- результаты задачи (CW2.6, ADR 0047) ---------- */

const RESULT_STATUS = { created: 'создан', changed: 'изменён', deleted: 'удалён' };
let resultsFor = undefined;
async function refreshResults(force = false) {
  const button = $('#results-btn');
  if (!button) return;
  if (!force && resultsFor === state.sessionId) return;
  resultsFor = state.sessionId;
  let items = [];
  try {
    items = state.sessionId ? await api.chat.results(state.sessionId) : [];
  } catch {
    items = [];
  }
  state.results = items;
  button.hidden = !items.length;
  button.textContent = `📄 Результаты · ${items.length}`;
}

async function openResults() {
  await refreshResults(true);
  const items = state.results || [];
  const preview = el('pre', { class: 'result-preview', text: 'Выберите файл, чтобы посмотреть начало.' });
  const list = el(
    'div',
    { class: 'results-list' },
    items.map((item) =>
      el('div', { class: `result-row status-${item.status}`, 'data-file': item.file }, [
        el('button', {
          class: 'result-name',
          type: 'button',
          text: item.name,
          title: item.file,
          onclick: async () => {
            const r = await api.chat.previewResult(state.sessionId, item.file);
            preview.textContent = !r.ok ? r.error : r.preview === null ? `${item.name}: ${formatBytes(item.size)} — превью только для текстовых файлов, откройте его.` : r.preview || '(пусто)';
          },
        }),
        el('span', { class: 'hint-text', text: `${RESULT_STATUS[item.status]} · ${item.status === 'deleted' ? 'в корзине' : formatBytes(item.size)}` }),
        el('span', { class: 'result-actions' }, [
          item.openable
            ? el('button', {
                class: 'btn small result-open',
                type: 'button',
                text: 'Открыть',
                onclick: async () => {
                  const r = await api.chat.openResult(state.sessionId, item.file);
                  if (r?.ok === false) toast(r.error, 'err');
                },
              })
            : null,
          el('button', {
            class: 'btn ghost small result-show',
            type: 'button',
            text: 'В папке',
            onclick: () => api.chat.showResult(state.sessionId, item.file),
          }),
        ]),
      ]),
    ),
  );
  openModal({
    title: 'Результаты чата',
    body: [
      items.length ? list : el('p', { class: 'hint-text', text: 'Агент в этом чате ещё не создавал и не менял файлов.' }),
      items.length ? preview : null,
      el('p', { class: 'hint-text', text: 'Файлы, которые агент создал, изменил или удалил (удалённые — в /trash). Открываются только документы и картинки; остальное — «В папке».' }),
    ],
  });
}

/* ---------- глубина рассуждений (CC7.11, ADR 0058) ---------- */

let capsFor = undefined;
async function refreshEffort() {
  const select = $('#effort-select');
  if (!select || capsFor === state.model) return;
  capsFor = state.model;
  let caps = null;
  try {
    caps = await api.chat.caps(state.model);
  } catch {
    caps = null;
  }
  state.caps = caps;
  const levels = caps?.effort || [];
  for (const option of select.options) option.hidden = Boolean(option.value) && !levels.includes(option.value);
  select.hidden = !levels.length;
  if (!levels.includes(state.effort)) state.effort = '';
  select.value = state.effort || '';
  renderTurnChip();
}

function renderAll() {
  syncKind();
  renderStatusLine();
  refreshEffort();
  if (!state.running) refreshResults();
  renderWorkDirs();
  const box = $('#messages');
  const stick = isNearBottom();
  box.replaceChildren();

  if (!state.messages.length && !state.live && !state.liveRuntimes.length && !state.question && !state.approval) {
    box.append(emptyState());
    return;
  }

  state.messages.forEach((message, index) => {
    const node = messageNode(message, index);
    if (node) box.append(node);
  });
  if (state.live) box.append(liveNode());
  for (const live of state.liveRuntimes) {
    box.append(runtimeNode(live.name, live.output, null, true));
  }
  if (state.question) box.append(questionCard());
  if (state.approval) box.append(approvalCard());
  if (stick || state.question || state.approval) box.scrollTop = box.scrollHeight;
}

/* ---------- вопросы агента и карточка плана (CC1.7, CC1.8) ---------- */

/**
 * Системное уведомление, когда окно не в фокусе (CC7.14): агент ждёт ответа
 * или закончил. Клик возвращает окно.
 */
function notify(title, body) {
  try {
    if (document.hasFocus() || typeof Notification === 'undefined') return;
    if (Notification.permission === 'denied') return;
    const show = () => {
      const n = new Notification(title, { body: String(body || '').slice(0, 180), silent: false });
      n.onclick = () => {
        window.focus();
        api.focusMain?.();
        n.close();
      };
    };
    if (Notification.permission === 'granted') show();
    else Notification.requestPermission().then((p) => p === 'granted' && show());
  } catch {
    /* уведомления недоступны — не мешаем работе */
  }
}

function openQuestion(event) {
  notify(event.kind === 'plan' ? 'План готов' : 'Агент спрашивает', event.kind === 'plan' ? 'Выберите, как выполнить план' : event.questions?.[0]?.question);
  const questions = event.questions || [];
  state.question = {
    ...event,
    // Рекомендованный вариант выбран заранее: Enter сразу отвечает рекомендацией.
    picks: questions.map((q) => {
      const index = q.options.findIndex((o) => o.recommended);
      return index >= 0 ? [index] : [];
    }),
    other: questions.map(() => ''),
    feedback: '',
    alternative: Number.isInteger(event.recommended) ? event.recommended : 0,
  };
  renderAll();
  setTimeout(() => document.querySelector('.question-card .recommended, .question-card .primary')?.focus(), 0);
}

function answerQuestion(answer) {
  const current = state.question;
  if (!current) return;
  state.question = null;
  api.chat.answer(current.id, answer);
  renderAll();
}

function submitQuestions() {
  const q = state.question;
  const answers = q.questions.map((item, i) => {
    const labels = (q.picks[i] || []).map((index) => item.options[index]?.label).filter(Boolean);
    const other = String(q.other[i] || '').trim();
    if (item.multiSelect) return other ? [...labels, other] : labels;
    return other || labels[0] || '';
  });
  answerQuestion({ answers });
}

function questionsBody(q) {
  return q.questions.map((item, qi) =>
    el('div', { class: 'question-block' }, [
      el('div', { class: 'question-title' }, [
        item.header ? el('span', { class: 'question-chip', text: item.header }) : null,
        el('span', { text: item.question }),
        item.multiSelect ? el('span', { class: 'hint-text', text: ' (можно несколько)' }) : null,
      ]),
      el(
        'div',
        { class: 'question-options' },
        item.options.map((option, oi) => {
          const picked = (q.picks[qi] || []).includes(oi);
          return el(
            'button',
            {
              class: `question-option${picked ? ' picked' : ''}${option.recommended ? ' recommended' : ''}`,
              type: 'button',
              'aria-pressed': picked ? 'true' : 'false',
              onclick: () => {
                const list = q.picks[qi] || [];
                q.picks[qi] = item.multiSelect ? (picked ? list.filter((x) => x !== oi) : [...list, oi]) : [oi];
                if (!item.multiSelect) q.other[qi] = '';
                renderAll();
              },
            },
            [
              el('span', { class: 'approve-key', text: String(oi + 1) }),
              el('span', { class: 'question-option-text' }, [
                el('b', { text: option.label }),
                option.description ? el('small', { text: option.description }) : null,
              ]),
              option.recommended ? el('span', { class: 'recommended-badge', text: 'Рекомендуется' }) : null,
            ],
          );
        }),
      ),
      el('input', {
        class: 'question-other',
        placeholder: 'Другое…',
        value: q.other[qi] || '',
        oninput: (e) => {
          q.other[qi] = e.target.value;
        },
      }),
    ]),
  );
}

function planBody(q) {
  const tiles = (q.alternatives || []).map((alt, index) =>
    el(
      'button',
      {
        class: `plan-alt${q.alternative === index ? ' picked' : ''}${q.recommended === index ? ' recommended' : ''}`,
        type: 'button',
        onclick: () => {
          q.alternative = index;
          renderAll();
        },
      },
      [
        el('div', { class: 'plan-alt-head' }, [
          el('b', { text: alt.title }),
          el('span', { class: `risk-badge risk-${alt.risk}`, text: RISK_LABEL[alt.risk] || alt.risk }),
          q.recommended === index ? el('span', { class: 'recommended-badge', text: 'Рекомендуется' }) : null,
        ]),
        alt.summary ? el('div', { class: 'plan-alt-text', text: alt.summary }) : null,
        alt.pros ? el('div', { class: 'plan-alt-pros', text: `+ ${alt.pros}` }) : null,
        alt.cons ? el('div', { class: 'plan-alt-cons', text: `− ${alt.cons}` }) : null,
      ],
    ),
  );
  return [
    el('div', { class: 'md plan-text', html: renderMarkdown(q.plan || '') }),
    tiles.length ? el('div', { class: 'docs-group-title', text: 'Альтернативы' }) : null,
    tiles.length ? el('div', { class: 'plan-alts' }, tiles) : null,
  ];
}

function questionCard() {
  const q = state.question;
  const isPlan = q.kind === 'plan';
  const feedback = el('textarea', {
    class: 'approve-feedback',
    rows: '2',
    placeholder: isPlan ? 'Замечания к плану (необязательно)' : 'Комментарий (необязательно)',
    value: q.feedback || '',
    oninput: (e) => {
      q.feedback = e.target.value;
    },
  });
  feedback.value = q.feedback || '';
  const bypassAllowed = (state.permissionModes || []).some((m) => m.id === 'bypass' && !m.disabled);
  const approve = (mode) => answerQuestion({ action: 'approve', mode, alternative: q.alternative, feedback: q.feedback });
  const footer = isPlan
    ? [
        el('button', { class: 'btn primary recommended', type: 'button', onclick: () => approve('acceptEdits') }, [
          el('span', { text: 'Выполнить: принимать правки' }),
          el('span', { class: 'recommended-badge', text: 'Рекомендуется' }),
        ]),
        el('button', { class: 'btn', type: 'button', text: 'Выполнить: вручную', onclick: () => approve('manual') }),
        bypassAllowed ? el('button', { class: 'btn', type: 'button', text: '⚠ Без вопросов', onclick: () => approve('bypass') }) : null,
        el('button', {
          class: 'btn ghost',
          type: 'button',
          text: 'Доработать план',
          onclick: () => answerQuestion({ action: 'revise', feedback: q.feedback }),
        }),
      ]
    : [
        el('button', { class: 'btn primary recommended', type: 'button', text: 'Ответить', onclick: submitQuestions }),
        el('button', { class: 'btn ghost', type: 'button', text: 'Пропустить', onclick: () => answerQuestion({ cancelled: true }) }),
      ];
  return el('div', { class: `question-card${isPlan ? ' plan-card' : ''}` }, [
    el('div', { class: 'question-head', text: isPlan ? 'План готов — как выполнить?' : 'Агент спрашивает' }),
    ...(isPlan ? planBody(q) : questionsBody(q)),
    feedback,
    el('div', { class: 'question-foot' }, footer.filter(Boolean)),
  ]);
}

/** Клавиши карточки: 1–4 — вариант (первый вопрос), Enter — рекомендованное, Esc — пропустить. */
document.addEventListener('keydown', (event) => {
  const q = state.question;
  if (!q || state.approvalOpen) return;
  const tag = event.target?.tagName || '';
  if (event.target?.id === 'input') return; // поле ввода чата — своё поведение
  if (tag === 'BUTTON' && (event.key === 'Enter' || event.key === ' ')) return; // нативный клик
  const inField = /^(INPUT|TEXTAREA|SELECT)$/.test(tag);
  // В поле «Другое…» Enter отправляет ответ; в textarea Enter — перевод строки.
  if (inField && event.key !== 'Escape' && !(event.key === 'Enter' && tag === 'INPUT')) return;
  if (!inField && q.kind === 'questions' && /^[1-4]$/.test(event.key) && q.questions.length) {
    const item = q.questions[0];
    const index = Number(event.key) - 1;
    if (!item.options[index]) return;
    q.picks[0] = item.multiSelect ? [...new Set([...(q.picks[0] || []), index])] : [index];
    renderAll();
    event.preventDefault();
  } else if (event.key === 'Enter' && !event.shiftKey) {
    if (q.kind === 'plan') answerQuestion({ action: 'approve', mode: 'acceptEdits', alternative: q.alternative, feedback: q.feedback });
    else submitQuestions();
    event.preventDefault();
  } else if (event.key === 'Escape') {
    answerQuestion(q.kind === 'plan' ? { action: 'revise', feedback: q.feedback } : { cancelled: true });
    event.preventDefault();
  }
});

function emptyState() {
  const wrap = el('div', { class: 'empty' }, [
    el('div', { class: 'empty-mark', text: 'M' }),
    el('h1', { text: 'Чем займёмся?' }),
    el('p', {
      text: 'Выберите папку проекта, модель MAI — и опишите задачу. Агент прочитает код, внесёт правки и запустит проверки.',
    }),
  ]);
  const hints = el('div', { class: 'hints' }, [
    hintButton('Разобрать проект', 'Объясни структуру этого проекта и найди слабые места'),
    hintButton('Исправить ошибки', 'Найди и исправь ошибки в последних изменениях'),
    hintButton('Написать тесты', 'Напиши тесты для основного модуля'),
  ]);
  wrap.append(hints);
  return wrap;
}

function hintButton(label, text) {
  return el('button', {
    class: 'hint',
    type: 'button',
    text: label,
    onclick: () => {
      $('#input').value = text;
      send();
    },
  });
}

/**
 * Меню «Скачать» у сообщения: md, txt, docx, xlsx.
 *
 * Содержимое собирает main-процесс (`electron/lib/export`), здесь только
 * вызов и обратная связь. См. ADR 0025.
 */
function exportMenu(markdown) {
  const menu = el('div', { class: 'msg-export' });
  const formats = [['md', 'MD'], ['txt', 'TXT'], ['docx', 'DOCX'], ['xlsx', 'XLSX']];
  for (const [format, label] of formats) {
    const button = el('button', { type: 'button', text: label, title: `Скачать в ${label}` });
    button.addEventListener('click', async () => {
      button.disabled = true;
      const result = await api.export.message({ markdown, format });
      button.disabled = false;
      if (result?.ok) {
        button.classList.add('done');
        button.textContent = '✓';
        setTimeout(() => { button.classList.remove('done'); button.textContent = label; }, 1500);
      } else if (result?.error) {
        toast(result.error);
      }
    });
    menu.append(button);
  }
  return menu;
}

/**
 * Спрашивает формат у пользователя через простое меню у кнопки.
 * Возвращает `md`, `txt`, `docx`, `xlsx` или пустую строку при отмене.
 */
function pickExportFormat(anchor, { chatFile = false } = {}) {
  return new Promise((resolve) => {
    const menu = el('div', { class: 'export-picker' });
    const formats = [['md', 'Markdown'], ['txt', 'Текст'], ['docx', 'Word'], ['xlsx', 'Excel'], ...(chatFile ? [['json', 'Файл чата MAI — открыть в другом MAI']] : [])];
    let settled = false;
    const close = (value) => {
      if (settled) return;
      settled = true;
      menu.remove();
      document.removeEventListener('click', onOutside, true);
      resolve(value);
    };
    const onOutside = (event) => {
      if (!menu.contains(event.target)) close('');
    };
    for (const [format, label] of formats) {
      menu.append(el('button', { type: 'button', text: label, onclick: () => close(format) }));
    }
    anchor.after(menu);
    setTimeout(() => document.addEventListener('click', onOutside, true), 0);
  });
}

function messageNode(message, index = -1) {
  if (message.role === 'user') {
    const edited = state.checkpointTurns?.has(index);
    return el('div', { class: `msg msg-user${state.editingTurn === index ? ' editing' : ''}` }, [
      state.sessionId && index >= 0 && !state.running
        ? el('button', {
            class: 'edit-btn',
            type: 'button',
            title: 'Изменить и отправить заново: сообщение и всё после него заменятся',
            text: '✎',
            onclick: () => startEdit(index),
          })
        : null,
      state.sessionId && index >= 0 && !state.running
        ? el('button', {
            class: `rewind-btn${edited ? ' edited' : ''}`,
            type: 'button',
            title: edited ? 'Вернуться сюда: откатить правки файлов и диалог' : 'Вернуться сюда: откатить диалог',
            text: '↺',
            onclick: () => openRewind(index),
          })
        : null,
      el('div', { class: 'bubble', text: message.display || message.content || '' }),
    ]);
  }
  if (message.role === 'ship-status') return shipStatusNode(message);
  if (message.role === 'runtime') {
    return runtimeNode(message.name || 'Рантайм', message.content || '', message.code, false);
  }
  if (message.role === 'compaction') {
    return el('div', { class: 'msg msg-compaction' }, [
      el('details', { class: 'compaction-card' }, [
        el('summary', {
          text: `Контекст ${message.auto ? 'автоматически ' : ''}сжат: ${message.messages || 0} сообщений → сводка${message.instructions ? ` (учтено: ${message.instructions})` : ''}`,
        }),
        el('div', { class: 'md', html: renderMarkdown(message.content || '') }),
      ]),
    ]);
  }
  if (message.role === 'hook') {
    return el('div', { class: 'msg msg-review' }, [
      el('div', { class: 'review-card hook-card' }, [
        el('div', { class: 'review-head', text: `Хук ${message.event || ''} · работа не принята` }),
        el('div', { class: 'md', html: renderMarkdown(String(message.content || '').replace(/^\[Хук [^\]]+\]\s*/, '')) }),
      ]),
    ]);
  }
  if (message.role === 'review') {
    // Замечание ревизора — не реплика пользователя (ADR 0027, A3.4).
    return el('div', { class: 'msg msg-review' }, [
      el('div', { class: 'review-card' }, [
        el('div', { class: 'review-head', text: `Ревизор · раунд ${message.round || ''} · на доработку` }),
        el('div', { class: 'md', html: renderMarkdown(String(message.content || '').replace(/^\[Ревизор, раунд \d+\]\s*/, '')) }),
      ]),
    ]);
  }
  if (message.role === 'assistant') {
    const head = el('div', { class: 'msg-head' }, [
      el('div', { class: 'msg-name', text: `MAI · ${modelLabel(message.model || state.model)}` }),
    ]);
    if (message.usage) {
      // Токены шага (A3.8): вход · выход, из входа — кэш.
      const u = message.usage;
      head.append(
        el('span', {
          class: 'msg-usage',
          text: `↑${contextLabel(u.input)} ↓${contextLabel(u.output)}`,
          title: `Токены шага: вход ${u.input}${u.cached ? ` (из кэша ${u.cached})` : ''}, выход ${u.output}, всего ${u.total}`,
        }),
      );
    }
    if (message.content) head.append(exportMenu(message.content));
    const body = el('div', { class: 'msg-body' }, [head]);
    if (message.reasoning) body.append(thinkingBlock(message.reasoning));
    if (message.content) body.append(el('div', { class: 'md', html: renderMarkdown(message.content) }));
    if (message.tool_calls?.length) {
      const tools = el('div', { class: 'tools' });
      for (const call of message.tool_calls) {
        tools.append(toolCard(call.id, call.function.name, safeJson(call.function.arguments)));
      }
      body.append(tools);
    }
    return el('div', { class: 'msg msg-assistant' }, [el('div', { class: 'avatar', text: 'M' }), body]);
  }
  return null;
}

function liveNode() {
  const body = el('div', { class: 'msg-body' }, [
    el('div', { class: 'msg-name', text: `MAI · ${modelLabel(state.model)}` }),
  ]);
  if (state.live.reasoning) body.append(thinkingBlock(state.live.reasoning, true));
  if (state.live.content) body.append(el('div', { class: 'md', html: renderMarkdown(state.live.content) }));
  if (state.live.tools.length) {
    const tools = el('div', { class: 'tools' });
    for (const tool of state.live.tools) {
      tools.append(toolCard(tool.id, tool.name, tool.args));
    }
    body.append(tools);
  }
  if (!state.live.content && !state.live.tools.length && !state.live.reasoning) {
    body.append(el('div', { class: 'typing' }, [el('i'), el('i'), el('i')]));
  }
  return el('div', { class: 'msg msg-assistant' }, [el('div', { class: 'avatar', text: 'M' }), body]);
}

function runtimeNode(name, output, code, running) {
  const body = el('div', { class: 'msg-body' }, [
    el('div', { class: 'msg-name' }, [
      name,
      running ? ' · выполняется' : code === 0 || code == null ? '' : ` · код ${code}`,
    ]),
    el('pre', { class: 'terminal', text: output || '…' }),
  ]);
  return el('div', { class: 'msg msg-assistant' }, [el('div', { class: 'avatar mono', text: '$' }), body]);
}

function thinkingBlock(text, open = false) {
  const details = el('details', { class: 'thinking' });
  if (open) details.setAttribute('open', '');
  details.append(el('summary', { text: '▸ Размышления' }));
  details.append(el('div', { class: 'think-body', text }));
  return details;
}

function safeJson(raw) {
  try {
    return JSON.stringify(JSON.parse(raw || '{}'));
  } catch {
    return String(raw || '');
  }
}

/** Заголовок карточки инструмента по-человечески (CC7.2): «Edit main.js +3 −1», «Bash npm test». */
function toolTitle(name, argsText, result) {
  let args = {};
  try {
    args = JSON.parse(argsText || '{}');
  } catch {
    args = {};
  }
  const file = (value) => String(value || '').split(/[\\/]/).filter(Boolean).slice(-2).join('/');
  const stats = result?.diff ? ` +${result.diff.added} −${result.diff.removed}` : '';
  switch (name) {
    case 'read_file': {
      const range = args.offset || args.limit ? `:${args.offset || 1}${args.limit ? `-${(args.offset || 1) + args.limit - 1}` : ''}` : '';
      return { verb: 'Read', detail: `${file(args.path)}${range}` };
    }
    case 'list_files':
      return { verb: 'List', detail: file(args.path) || '.' };
    case 'grep':
      return { verb: 'Grep', detail: `${args.pattern || ''}${args.path ? ` в ${file(args.path)}` : ''}` };
    case 'write_file':
      return { verb: result?.diff?.created ? 'Create' : 'Write', detail: `${file(args.path)}${stats}` };
    case 'edit_file':
      return { verb: 'Edit', detail: `${file(args.path)}${stats}` };
    case 'run_shell':
      return { verb: 'Bash', detail: String(args.command || '') };
    case 'memory_append':
      return { verb: 'Memory', detail: `+ ${args.scope || 'project'}` };
    case 'ask_user':
      return { verb: 'Ask', detail: args.questions?.[0]?.question || '' };
    case 'exit_plan':
      return { verb: 'Plan', detail: 'план на согласование' };
    case 'load_skill':
      return { verb: 'Skill', detail: args.name || '' };
    case 'agent':
      return { verb: `Agent ${args.type || ''}`.trim(), detail: args.description || String(args.prompt || '').slice(0, 120) };
    default:
      return { verb: name.startsWith('mcp__') ? `MCP ${name.split('__')[1]}` : name, detail: String(argsText || '').slice(0, 160) };
  }
}

function toolCard(id, name, argsText) {
  const result = state.toolResults[id];
  const status = result ? (result.ok ? 'ok' : 'err') : 'run';
  const live = !result ? state.liveOutput[id] : '';
  // Пока команда идёт, карточка раскрыта и показывает живой вывод (CC7.4).
  const card = el('div', { class: `tool-card${(result && !result.ok) || live ? ' open' : ''}` });
  const title = toolTitle(name, argsText, result);
  const head = el('div', { class: 'tool-head' }, [
    el('span', { class: `tool-dot ${status}` }),
    el('span', { class: 'tool-name', text: title.verb, title: name }),
    el('span', { class: 'tool-args', text: String(title.detail || '').slice(0, 200) }),
  ]);
  head.addEventListener('click', () => card.classList.toggle('open'));
  const body = el('div', { class: 'tool-body' });
  body.append(el('div', { class: 'tool-label', text: 'Аргументы' }));
  body.append(el('pre', { text: String(argsText || '') }));
  if (live) {
    body.append(el('div', { class: 'tool-label', text: 'Вывод (идёт)' }));
    body.append(el('pre', { class: 'tool-live', text: live.slice(-6000) }));
  }
  if (result?.diff) body.append(diffView(result.diff, { limit: 200 }));
  if (result) {
    body.append(el('div', { class: 'tool-label', text: result.ok ? 'Результат' : 'Ошибка' }));
    body.append(el('pre', { text: String(result.content || '').slice(0, 20000) }));
  }
  card.append(head, body);
  return card;
}

function renderSessions() {
  const box = $('#sessions');
  box.replaceChildren();
  const scope = $('#sessions-scope');
  if (scope) {
    scope.textContent = state.sessionsAll ? 'все проекты' : 'этот проект';
    scope.title = state.sessionsAll ? 'Показать только чаты текущей папки' : 'Показать чаты всех проектов';
  }
  if (!state.sessions.length) {
    box.append(
      el('div', {
        class: 'sessions-empty',
        text: state.sessionsQuery ? 'Ничего не найдено' : state.sessionsAll ? 'Чатов пока нет' : 'В этой папке чатов нет — «все проекты» покажет остальные',
      }),
    );
  }
  for (const session of state.sessions) {
    const node = el('button', {
      class: `session${session.id === state.sessionId ? ' active' : ''}`,
      type: 'button',
      onclick: () => loadSession(session.id),
    }, [
      el('span', { class: 'session-title', text: `${session.run === 'interrupted' ? '⏸ ' : ''}${session.title || 'Без названия'}`, title: session.run === 'interrupted' ? 'Работа прервалась — откройте чат, чтобы продолжить' : '' }),
      el('span', {
        class: 'session-meta',
        text: `${modelLabel(session.model)} · ${fmtDate(session.updatedAt)}${state.sessionsAll && session.projectDir ? ` · ${shortPath(session.projectDir)}` : ''}`,
      }),
      session.match ? el('span', { class: 'session-match', text: `…${session.match}…` }) : null,
    ]);
    // Переименовать и форк (CC6.8, CC6.5).
    node.append(
      el('span', { class: 'del session-rename', text: '✎', title: 'Переименовать', 'aria-label': 'Переименовать чат', onclick: (event) => { event.stopPropagation(); renameChat(session.id, session.title); } }),
      el('span', { class: 'del session-fork', text: '⑂', title: 'Копия чата — попробовать другой подход', 'aria-label': 'Копия чата', onclick: (event) => { event.stopPropagation(); forkChat(session.id); } }),
      // Скачать чат (N9): из строки чата, а не отдельной кнопкой панели.
      el('span', {
        class: 'del session-export',
        text: '⤓',
        title: 'Скачать чат',
        'aria-label': 'Скачать чат',
        onclick: async (event) => {
          event.stopPropagation();
          let anchor = event.currentTarget;
          // Загрузка чата перерисовывает список: меню — у новой строки активного чата.
          if (session.id !== state.sessionId) {
            await loadSession(session.id);
            anchor = document.querySelector('#sessions .session.active .session-export') || $('#export-chat');
          }
          exportChat(anchor);
        },
      }),
    );
    const del = el('span', {
      class: 'del',
      text: '✕',
      title: 'Удалить чат',
      'aria-label': 'Удалить чат',
      onclick: async (event) => {
        event.stopPropagation();
        await api.sessions.remove(session.id);
        if (state.sessionId === session.id) newChat();
        await refreshSessions();
      },
    });
    node.append(del);
    box.append(node);
  }
}

function renderModels() {
  const select = $('#model-select');
  select.replaceChildren();
  if (!state.models.length) {
    select.append(el('option', { value: state.model, text: state.model || 'Модели не загружены' }));
    return;
  }

  const groups = new Map();
  for (const model of state.models) {
    if (!groups.has(model.provider)) groups.set(model.provider, { name: model.providerName, items: [] });
    groups.get(model.provider).items.push(model);
  }

  for (const [, group] of groups) {
    const optgroup = el('optgroup', { label: group.name });
    for (const model of group.items) {
      const suffix = model.context ? ` · ${contextLabel(model.context)}` : '';
      optgroup.append(el('option', { value: model.key, text: `${model.name}${suffix}` }));
    }
    select.append(optgroup);
  }

  if (!state.models.some((m) => m.key === state.model) && state.models[0]) {
    state.model = state.models[0].key;
  }
  select.value = state.model;
  renderRunnerChip();
}

/**
 * Точка на ⚙ (N9): обновление высокого риска (/updates) или место для очистки
 * от 100 МБ при стабильной версии (/cleanup). Без неё ⚙ ничего не просит.
 */
async function refreshAttention() {
  const dot = $('#settings-dot');
  if (!dot) return;
  const reasons = [];
  try {
    const report = await api.updates?.last();
    if (report?.counts?.high) reasons.push(`обновления: высокий риск ${report.counts.high} — /updates`);
  } catch {
    /* отчёта нет */
  }
  try {
    const plan = await api.cleanup?.plan();
    if (plan?.stable && plan.bytes >= 100 * 1024 * 1024) reasons.push(`можно освободить ${fmtBytes(plan.bytes)} — /cleanup`);
  } catch {
    /* план недоступен */
  }
  dot.hidden = !reasons.length;
  $('#settings-btn').title = reasons.length ? `Настройки · ${reasons.join('; ')}` : 'Настройки';
}

/** «Кто выполняет» (N9): внешний рантайм, если выбран, иначе модель. */
function renderRunnerChip() {
  const name = $('#runner-chip .runner-name');
  if (!name) return;
  const runtime = state.runtime && state.runtime !== 'agent' ? (state.runtime === '__all__' ? 'все рантаймы параллельно' : state.runtimes?.[state.runtime]?.name || state.runtime) : '';
  name.textContent = runtime || (state.model ? modelLabel(state.model) : 'модель не выбрана');
  $('#runner-chip').title = runtime ? `Внешний агент: ${runtime}` : `Модель: ${state.model || '—'}`;
}

/** Всплывающие меню шапки и «Кто выполняет»: одно открыто, клик вне или Esc — закрыть. */
function closeMenus(except = null) {
  // Окно чипа хода — тоже всплывающее: открыто одно окно за раз.
  for (const pop of document.querySelectorAll('.menu-pop, .turn-pop')) {
    if (pop === except) continue;
    pop.hidden = true;
    document.querySelector(`[aria-controls="${pop.id}"]`)?.setAttribute('aria-expanded', 'false');
  }
}
function bindMenus() {
  for (const button of document.querySelectorAll('.menu-btn, #runner-chip')) {
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      const pop = document.getElementById(button.getAttribute('aria-controls'));
      if (!pop) return;
      const open = pop.hidden;
      closeMenus(pop);
      pop.hidden = !open;
      button.setAttribute('aria-expanded', String(open));
      if (open) pop.querySelector('select, .menu-item')?.focus();
    });
  }
  document.addEventListener('click', (event) => {
    if (!event.target.closest?.('.menu-pop, .turn-wrap')) closeMenus();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && document.querySelector('.menu-pop:not([hidden])')) closeMenus();
  });
  // Пункт меню выполнен — меню закрывается.
  for (const item of document.querySelectorAll('.menu-pop .menu-item')) item.addEventListener('click', () => closeMenus());
}

function renderRuntimes() {
  const select = $('#runtime-select');
  select.replaceChildren();
  select.append(el('option', { value: 'agent', text: 'Встроенный агент' }));
  const enabled = enabledRuntimes();
  if (enabled.length > 1) {
    select.append(
      el('option', {
        value: '__all__',
        text: `Все включённые (${enabled.length}, параллельно)`,
      }),
    );
  }
  for (const [id, runtime] of Object.entries(state.runtimes)) {
    const disabled = runtime.enabled === false;
    const option = el('option', {
      value: id,
      text: `${runtime.name || id}${disabled ? ' (выкл.)' : ''}`,
    });
    if (disabled) option.disabled = true;
    select.append(option);
  }
  if (state.runtime !== 'agent' && state.runtime !== '__all__' && !state.runtimes[state.runtime]) {
    state.runtime = 'agent';
    renderRunnerChip();
  }
  if (state.runtime === '__all__' && enabled.length < 2) state.runtime = 'agent';
  select.value = state.runtime;
}

function updateChrome() {
  renderRunnerChip();
  $('#project-name').textContent = shortPath(state.projectDir);
  $('#project-name').title = state.projectDir || '';
  const badge = $('#project-trust');
  if (badge) {
    const trust = state.trust?.projectDir === state.projectDir ? state.trust.state : '';
    badge.hidden = !trust || trust === 'trusted';
    badge.className = `project-trust trust-${trust || 'none'}`;
    badge.textContent = trust === 'restricted' ? 'ограниченно' : trust === 'unknown' ? 'не доверена' : '';
    badge.title =
      trust === 'restricted'
        ? 'Плагины, MCP, AGENTS.md, память и навыки проекта не загружаются'
        : 'Решение о доверии к папке спросим перед первым запуском';
  }
  const provider = providerOf(state.model);
  const ready = Boolean(provider?.apiKeySet);
  $('#conn').classList.toggle('bad', !ready);
  $('#conn').querySelector('span').textContent = ready
    ? `${provider?.name || 'MAI'} подключён`
    : `нет ключа · ${provider?.name || 'MAI'}`;
}

/* ---------- данные ---------- */

/** Список чатов: текущего проекта или всех (CC6.6), с поиском по тексту (CC6.7). */
async function refreshSessions() {
  state.sessions = await api.sessions.list({
    projectDir: state.sessionsAll ? '' : state.projectDir,
    query: state.sessionsQuery || '',
  });
  renderSessions();
}

async function loadSession(id) {
  const session = await api.sessions.get(id);
  if (!session) return;
  state.sessionId = session.id;
  state.messages = session.messages || [];
  state.model = session.model || state.model;
  if (session.projectDir) state.projectDir = session.projectDir;
  refreshTrust();
  state.toolResults = {};
  state.liveOutput = {};
  state.todos = todosFromHistory(state.messages);
  state.run = session.run || null;
  renderRunBanner();
  renderTodos();
  refreshContext();
  await refreshCheckpoints();
  state.live = null;
  state.liveRuntimes = [];
  clearAttachments();
  await refreshPermissionMode();
  for (const message of state.messages) {
    if (message.role === 'tool' && message.tool_call_id) {
      state.toolResults[message.tool_call_id] = {
        ok: !String(message.content || '').startsWith('Ошибка'),
        content: message.content,
        diff: message.diff || null,
      };
    }
  }
  $('#model-select').value = state.model;
  updateChrome();
  renderAll();
  renderSessions();
}

function newChat() {
  state.editingTurn = null;
  if ($('#edit-banner')) $('#edit-banner').hidden = true;
  state.sessionId = null;
  state.messages = [];
  state.toolResults = {};
  state.liveOutput = {};
  state.todos = [];
  state.run = null;
  renderRunBanner();
  renderTodos();
  state.context = null;
  renderContextMeter();
  state.live = null;
  state.liveRuntimes = [];
  clearAttachments();
  refreshPermissionMode();
  renderAll();
  renderSessions();
  $('#input').focus();
}

async function loadModels(force = false) {
  const result = await api.models(force);
  if (!result.ok) {
    toast(result.error, 'err');
    return;
  }
  state.models = result.models || [];
  state.errors = result.errors || {};
  for (const [provider, error] of Object.entries(state.errors)) {
    console.warn(`[models] ${provider}: ${error}`);
  }
  renderModels();
  updateChrome();
}

/* ---------- отправка ---------- */

/**
 * Отправка. `override` — запрос из слэш-команды: агенту уходит развёрнутый
 * шаблон, в чате видна сама команда (CC7.7, CC7.8).
 */
async function send(override = null) {
  closeSuggest();
  if (state.running) {
    await queueMessage();
    return;
  }
  const input = $('#input');
  const typed = input.value.trim();
  if (!override && typed.startsWith('/') && !typed.startsWith('//')) {
    await runSlash(typed);
    return;
  }
  // `!команда` (CC7.10): выполнить самому, без модели; `!!` — обычный текст.
  if (!override && /^!\S/.test(typed) && !typed.startsWith('!!') && !typed.includes('\n')) {
    await runDirect(typed.slice(1).trim());
    return;
  }
  // `# правило` — в память, а не агенту (CC4.3). `##` и многострочный текст — обычное сообщение.
  if (!override && /^#\s+\S/.test(typed) && !typed.includes('\n')) {
    rememberLine(typed.replace(/^#\s+/, ''));
    return;
  }
  const text = override ? override.text : typed;
  const hasFiles = state.attachments.length > 0;
  if (!text && !hasFiles) return;
  const display = override?.display || text || 'Прикреплённые файлы';
  const prompt = text + attachmentBlock();
  // Картинки уходят модели как изображения, если она их принимает (F1).
  const images = state.attachments.filter((item) => item.kind === 'image').map((item) => item.path);

  const runtime = activeRuntime();
  const multi = state.runtime === '__all__';
  if (!runtime && !multi) {
    const provider = providerOf(state.model);
    if (!provider?.apiKeySet) {
      toast(`Нет ключа провайдера «${provider?.name || 'MAI'}»`, 'err');
      openProviders();
      return;
    }
  }
  if (!state.projectDir) {
    toast('Выберите папку проекта', 'err');
    await pickProject();
    return;
  }

  // Редактирование: диалог откатывается к сообщению только когда всё готово к отправке.
  if (state.editingTurn !== null && !(await applyEdit())) return;

  input.value = '';
  autosize();
  clearAttachments();

  if (multi) {
    await sendRuntimeMany(prompt, display);
    return;
  }
  if (runtime) {
    await sendRuntime(runtime, prompt, display);
    return;
  }

  state.messages.push({ role: 'user', content: display, display });
  state.live = { content: '', reasoning: '', tools: [] };
  state.running = true;
  setRunning(true);
  renderAll();

  const result = await withTrust(() =>
    api.chat.start({
      sessionId: state.sessionId,
      text: prompt,
      displayText: display,
      model: state.model,
      projectDir: state.projectDir,
      permissionMode: state.permissionMode,
      kind: state.kind || 'code',
      // /ship и /fix-ci — в trace MR (E3.G3).
      ship: override?.ship || '',
      effort: state.effort || '',
      images,
    }),
  );
  if (!result.ok) {
    toast(result.error, 'err');
    state.running = false;
    state.live = null;
    setRunning(false);
    state.messages.pop();
    renderAll();
    return;
  }
  state.sessionId = result.sessionId;
  await refreshSessions();
  // Сессия создана — режим теперь принадлежит ей, а не значению по умолчанию.
  await refreshPermissionMode();
}

async function sendRuntime(runtime, prompt, display = prompt) {
  state.messages.push({ role: 'user', content: display });
  const id = state.runtime;
  state.liveRuntimes = [{ id, name: runtime.name || 'Рантайм', output: '' }];
  state.running = true;
  setRunning(true);
  renderAll();

  const result = await withTrust(() =>
    api.runtimes.run({
      sessionId: state.sessionId,
      runtime: id,
      text: prompt,
      displayText: display,
      model: state.model,
      projectDir: state.projectDir,
    }),
  );

  if (!result.ok) {
    toast(result.error, 'err');
    state.running = false;
    state.liveRuntimes = [];
    setRunning(false);
    state.messages.pop();
    renderAll();
    return;
  }
  state.sessionId = result.sessionId;
  await refreshSessions();
}

async function sendRuntimeMany(prompt, display = prompt) {
  const ids = enabledRuntimes();
  if (!ids.length) {
    toast('Нет включённых рантаймов', 'err');
    return;
  }
  state.messages.push({ role: 'user', content: display });
  state.liveRuntimes = ids.map((id) => ({
    id,
    name: state.runtimes[id]?.name || id,
    output: '',
  }));
  state.running = true;
  setRunning(true);
  renderAll();

  const result = await withTrust(() =>
    api.runtimes.runMany({
      sessionId: state.sessionId,
      runtimes: ids,
      text: prompt,
      displayText: display,
      model: state.model,
      projectDir: state.projectDir,
    }),
  );

  if (!result.ok) {
    toast(result.error, 'err');
    state.running = false;
    state.liveRuntimes = [];
    setRunning(false);
    state.messages.pop();
    renderAll();
    return;
  }
  state.sessionId = result.sessionId;
  await refreshSessions();
}

function setRunning(running) {
  $('#send').hidden = running;
  $('#stop').hidden = !running;
  $('#composer-hint').textContent = running
    ? state.liveRuntimes.length
      ? 'Рантайм работает…'
      : 'Агент работает · Enter — в очередь · Esc — остановить'
    : '';
}

/* ---------- слэш-команды и @файл (CC7.7–CC7.9) ---------- */

const INIT_PROMPT = [
  'Изучи этот проект: структура, стек, команды сборки и тестов, соглашения в коде.',
  'Напиши или обнови AGENTS.md в корне проекта: короткие обязательные правила для агентов —',
  'как собирать и тестировать, где что лежит, чего не делать. Без воды, только проверенное.',
  'Если AGENTS.md уже есть — сохрани действующие правила и дополни.',
].join(' ');

/* ---------- git: /commit и /review (CC11.1, CC11.3, ADR 0059) ---------- */

/** Коммит по просьбе: агент смотрит изменения, пишет сообщение, коммитит после подтверждения команды. */
function commitPrompt(args = '') {
  const attribution = String(state.settings?.gitAttribution || '').trim();
  return [
    'Сделай коммит текущих изменений.',
    '1. Посмотри `git status` и `git diff` (и `git diff --staged`), `git log -5 --oneline` — чтобы следовать стилю сообщений проекта.',
    '2. Не добавляй в коммит файлы с секретами (.env, ключи, токены) и случайный мусор (сборки, логи) — если такие есть, скажи о них.',
    '3. Составь сообщение: короткая первая строка о сути изменения, затем, если нужно, — почему. Покажи его мне в ответе.',
    attribution ? `4. В конце сообщения добавь строки подписи (каждая — отдельной строкой):\n${attribution}` : '4. Подпись агента в сообщение не добавляй.',
    '5. Выполни `git add` нужных файлов и `git commit` одной командой run_shell (сообщение — через -m или файл); я подтвержу команду.',
    'Не делай `git push`, не меняй историю (amend, rebase, reset) и не трогай ветки, если я не прошу.',
    args ? `Уточнение от меня: ${args}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** Ревью: текущий diff или PR. Только чтение — находки со ссылками на строки. */
function reviewPrompt(args = '') {
  const pr = /^\s*#?(\d+)\s*$/.exec(args)?.[1];
  const target = pr
    ? `pull request #${pr}: получи его изменения командой \`gh pr diff ${pr}\` (если gh нет — \`git fetch origin pull/${pr}/head\` и diff с основной веткой)`
    : args
      ? `изменения: ${args}`
      : 'текущие изменения: `git diff HEAD` и новые файлы из `git status`';
  return [
    `Сделай ревью кода — ${target}.`,
    'Только читай: файлы не меняй и ничего не коммить. Чтобы понять контекст, открывай соседний код (read_file, grep).',
    'Ищи по существу: ошибки логики, падения на краевых случаях, гонки, утечки ресурсов, уязвимости (инъекции, секреты, права), нарушения правил проекта из AGENTS.md, отсутствие тестов для нового поведения.',
    'Ответ — список находок по убыванию важности: **важно / стоит поправить / мелочь**, `файл:строка`, что не так, чем грозит (конкретный сценарий) и как исправить.',
    'Не выдумывай проблем ради списка: если серьёзного нет — так и скажи. В конце — одна строка общего вывода.',
  ].join('\n');
}

/** Ревью безопасности (CC11.4): то же, что /review, с фокусом на уязвимостях. */
function securityReviewPrompt(args = '') {
  const pr = /^\s*#?(\d+)\s*$/.exec(args)?.[1];
  const target = pr
    ? `pull request #${pr}: получи изменения командой \`gh pr diff ${pr}\` (если gh нет — \`git fetch origin pull/${pr}/head\` и diff с основной веткой)`
    : args
      ? `изменения: ${args}`
      : 'текущие изменения: `git diff HEAD` и новые файлы из `git status`';
  return [
    `Сделай ревью безопасности — ${target}.`,
    'Только читай: файлы не меняй, ничего не запускай кроме команд git/gh для получения diff. Контекст — соседний код (read_file, grep): откуда приходят данные и куда уходят.',
    'Ищи уязвимости, которые вносят именно эти изменения: инъекции (SQL, команд ОС, шаблонов, путей — path traversal), XSS, SSRF, небезопасная десериализация, обход проверки прав и аутентификации, IDOR, секреты в коде и логах, слабая криптография, небезопасные настройки по умолчанию, гонки при проверке прав, опасные зависимости.',
    'Для каждой находки: **критично / высокий / средний / низкий**, уверенность (высокая / средняя), `файл:строка`, путь атаки — откуда приходит недоверенный ввод и что получает атакующий, и исправление.',
    'Не включай теоретическое без пути атаки, стиль и «хорошо бы» — только то, что можно эксплуатировать. Нет находок — так и скажи. В конце — одна строка общего вывода.',
  ].join('\n');
}

/** Pull request (CC11.2): ветка, push, описание по шаблону репозитория, gh/glab. */
function prPrompt(args = '') {
  const attribution = String(state.settings?.gitAttribution || '').trim();
  return [
    'Создай pull request с текущей работой.',
    '1. Посмотри `git status`, текущую ветку, `git remote -v` и `git log` относительно основной ветки (`origin/HEAD`). Незакоммиченные изменения — сначала спроси, коммитить ли их (как /commit).',
    '2. Если ты на основной или защищённой ветке (main, master) — создай новую ветку с понятным именем; в защищённую ветку не пушь.',
    '3. Найди шаблон описания: `.github/pull_request_template.md`, `.github/PULL_REQUEST_TEMPLATE/*`, `docs/pull_request_template.md`, `PULL_REQUEST_TEMPLATE.md` (для GitLab — `.gitlab/merge_request_templates/*`). Есть шаблон — заполни его разделы по сути изменений; пункты про секреты, токены, внутренние адреса пропусти. Нет — коротко: что и зачем, как проверено.',
    '4. Заголовок — короткая суть изменений, как первая строка хорошего коммита.',
    attribution ? `5. В конце описания добавь подпись:\n${attribution}` : '5. Подпись агента в описание не добавляй.',
    '6. Отправь ветку: `git push -u origin <ветка>`. Создай PR: GitHub — `gh pr create --title … --body-file <файл>`, GitLab — `glab mr create --title … --description …`; описание — через файл во временной папке. Нет gh/glab — дай ссылку на создание PR из вывода push и готовый текст описания.',
    '7. В ответе — ссылка на PR и итог. Не мерджи PR, не меняй историю (amend, rebase, force push).',
    args ? `Уточнение от меня: ${args}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * /ship (E3.C1, ADR 0108): как Claude Ship /ship, для GitLab и GitHub. Коммит — отдельной
 * командой git commit: MAI добавит трейлеры Agent-Model и Agent-User (ADR 0116), по ним
 * approver проверяет независимость модели (ADR 0110). Draft не снимается, merge не делается.
 */
function shipPrompt(args = '') {
  return [
    'Доведи текущую работу до Draft merge request — как /ship в Claude Ship.',
    '1. Посмотри `git status`, текущую ветку, `git remote -v`, `git log` относительно основной ветки. Определи платформу по remote: GitLab — `glab`, GitHub — `gh`.',
    '2. Проверки до push: найди команды проекта в AGENTS.md, package.json, Makefile, CI-конфиге и запусти линтер и тесты затронутых частей. Упало — почини или остановись и скажи, что упало. Красное не пушь.',
    '3. Если ты на основной или защищённой ветке (main, master, dev, если она защищена) — создай новую ветку: `<ключ задачи>-<кратко>` в нижнем регистре или `ship/<кратко>`.',
    '4. Коммит: только файлы этой задачи, без секретов и мусора. Сделай `git add` и отдельной командой `git commit -m "..."` — не склеивай через && или ;, тогда MAI добавит трейлеры Agent-Model и Agent-User. Сообщение — в стиле `git log` проекта.',
    '5. `git push -u origin <ветка>`. В защищённую ветку не пушь, историю не переписывай.',
    '6. Описание: если доступен навык `to-mr` — загрузи его (load_skill) и следуй ему. Иначе — разделы Summary (проблема и итоговое поведение), Evidence (что проверено и результат), Merge Danger (миграции, конфиги, риски; нет — «Существенных рисков не выявлено»). Есть шаблон MR/PR в репозитории — заполни его. Заголовок — `[КЛЮЧ] Кратко` или `[NO-KEY] Кратко`.',
    '7. Создай черновик: GitLab — `glab mr create --draft --title … --description …` (описание — из файла во временной папке), GitHub — `gh pr create --draft --title … --body-file …`. Сначала проверь, нет ли уже открытого MR/PR из этой ветки — тогда обнови его, а не создавай второй.',
    '8. Если в проекте есть `.mai-code/ship.yaml` — скажи, что ревью и решение approver\'а придут из CI (MAI Ship). Draft не снимай, не апрувь и не мерджи сам.',
    '9. В ответе — ссылка на MR/PR, ветка, что проверено и что упало (если упало).',
    args ? `Ключ задачи или уточнение от меня: ${args}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * /mr (E3.C2, ADR 0125): статус открытых MR MAI Ship карточкой в ленте. Только показ: в сессию
 * не пишется и модели не уходит (история чата живёт в main).
 */
const SHIP_MR_STATUS = {
  'needs-human': ['amber', 'нужен человек'],
  blocked: ['red', 'заблокирован'],
  paused: ['', 'пауза'],
  'red-ci': ['red', 'CI красный'],
  approved: ['green', 'одобрен'],
  'in-progress': ['blue', 'в работе'],
};
const SHIP_PIPELINE = { success: 'pipeline ✓', failed: 'pipeline ✗', running: 'pipeline …', pending: 'pipeline ожидает', canceled: 'pipeline отменён' };

/** Карточки /mr живут только в окне: при обновлении истории из main остаются на своём месте. */
function keepLocalCards(prev, next) {
  const cards = [];
  let n = 0;
  for (const m of prev) {
    if (m.role === 'ship-status') cards.push({ at: n, m });
    else n += 1;
  }
  if (!cards.length) return next;
  const out = [...next];
  for (const c of cards.reverse()) out.splice(Math.min(c.at, out.length), 0, c.m);
  return out;
}

async function showShipStatus() {
  let res;
  try {
    res = await api.boards.shipStatus({ projectDir: state.projectDir });
  } catch (err) {
    res = { ok: false, error: err.message };
  }
  state.messages.push({ role: 'ship-status', ...res });
  renderAll();
}

/**
 * /fix-ci [номер MR] [уточнение] (E3.C3, ADR 0129): локальный steward. MAI читает упавшие
 * джобы и blocking-находки через glab, агент чинит в этом же чате и пушит в ветку MR.
 */
async function runLocalFix(args = '') {
  const m = /^!?(\d+)\b\s*([\s\S]*)$/.exec(args.trim());
  const iid = m ? Number(m[1]) : null;
  const extra = m ? m[2].trim() : args.trim();
  let res;
  try {
    res = await api.boards.shipLocalFix({ projectDir: state.projectDir, iid, args: extra });
  } catch (err) {
    res = { ok: false, error: err.message };
  }
  if (!res?.ok) {
    toast('Локальный steward: ' + (res?.error || 'ошибка') + '. Нужен glab с входом в GitLab проекта.', 'err');
    return;
  }
  const what = [res.jobs.length ? 'джоб ' + res.jobs.length : '', res.findings ? 'находок ' + res.findings : ''].filter(Boolean).join(', ');
  await send({ text: res.prompt, display: '/fix-ci !' + res.mr.iid + (what ? ' · ' + what : '') + (extra ? ' ' + extra : ''), ship: 'fix-ci' });
}

function shipStatusNode(message) {
  const head = el('div', { class: 'review-head ship-feed-head' }, [
    el('span', { text: 'MAI Ship · merge requests' }),
    message.at ? el('span', { class: 'muted', text: ' · ' + new Date(message.at).toLocaleTimeString() }) : null,
  ]);
  let body;
  if (!message.ok) body = el('p', { class: 'hint-text', text: 'Статус MR недоступен: ' + (message.error || 'ошибка') + '. Нужен glab с входом в GitLab проекта (glab auth login).' });
  else if (!message.items?.length) body = el('p', { class: 'hint-text', text: 'Открытых MR нет. Создайте Draft MR командой /ship.' });
  else
    body = el(
      'div',
      { class: 'ship-feed-list' },
      message.items.map((mr) => {
        const [tone, label] = SHIP_MR_STATUS[mr.status] || ['', mr.status];
        const a = mr.approver;
        const facts = [
          SHIP_PIPELINE[mr.pipeline] || (mr.pipeline ? 'pipeline ' + mr.pipeline : 'pipeline нет'),
          'ревью: ' + mr.review.findings + ', открыто ' + mr.review.open + (mr.review.blocking ? ', blocking' : ''),
          'steward: ' + mr.steward.rounds,
          a ? 'approver: ' + a.decision + (a.mode === 'observe' ? ' (observe)' : '') + (a.stale ? ', старый SHA' : '') : 'approver: ещё не оценил',
          mr.cost ? 'расход $' + mr.cost.usd : null,
        ].filter(Boolean);
        return el('div', { class: 'ship-feed-item' }, [
          el('button', { class: 'link-btn', type: 'button', text: '!' + mr.iid, onclick: () => mr.url && api.openExternal(mr.url) }),
          el('span', { class: 'ship-feed-title', text: ' ' + mr.title + (mr.draft ? ' · Draft' : '') }),
          el('span', { class: 'ship-badge ' + tone, text: label }),
          el('div', { class: 'ship-feed-facts', text: facts.join(' · ') }),
          mr.status !== 'paused' && (mr.status === 'red-ci' || (mr.review.open && mr.review.blocking))
            ? el('button', { class: 'btn ship-fix-btn', type: 'button', text: 'Починить здесь', title: 'Локальный steward: агент чинит CI и blocking-находки в этом чате (/fix-ci)', onclick: () => runLocalFix(String(mr.iid)) })
            : null,
        ]);
      }),
    );
  return el('div', { class: 'msg msg-review' }, [el('div', { class: 'review-card ship-feed' }, [head, body])]);
}

/* ---------- рабочие копии для чатов (CC11.5, ADR 0076) ---------- */

/**
 * /signoff [fail] [контекст] (N1, ADR 0097): тесты проекта → статус коммита в
 * GitHub. Окно показывает шаги, вывод упавших тестов и итог.
 */
const fmtBytes = (n) => {
  if (n < 1024) return `${n} Б`;
  const u = ['КБ', 'МБ', 'ГБ'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(v >= 10 ? 0 : 1).replace('.', ',')} ${u[i]}`;
};

/**
 * Вкладки настроек (N9, ADR 0105): метки `.settings-tab-mark` делят тело окна на
 * разделы; слева — список вкладок. Поля не пересоздаются: «Сохранить» видит все.
 */
function tabifySettings(modal, initialTab = '') {
  const body = modal.bodyEl;
  const panes = new Map();
  let current = null;
  for (const node of [...body.children]) {
    if (node.classList.contains('settings-tab-mark')) {
      const name = node.dataset.tab;
      if (!panes.has(name)) panes.set(name, el('div', { class: 'settings-pane', 'data-tab': name, role: 'tabpanel' }));
      current = panes.get(name);
      node.remove();
      continue;
    }
    if (!current) {
      panes.set('Основное', el('div', { class: 'settings-pane', 'data-tab': 'Основное', role: 'tabpanel' }));
      current = panes.get('Основное');
    }
    current.append(node);
  }
  const nav = el('nav', { class: 'settings-tabs', role: 'tablist', 'aria-label': 'Разделы настроек' });
  const show = (name) => {
    for (const [n, pane] of panes) pane.hidden = n !== name;
    for (const b of nav.children) {
      b.classList.toggle('on', b.dataset.tab === name);
      b.setAttribute('aria-selected', String(b.dataset.tab === name));
    }
  };
  for (const name of panes.keys()) {
    nav.append(el('button', { class: 'settings-tab', type: 'button', role: 'tab', 'data-tab': name, text: name, onclick: () => show(name) }));
  }
  body.replaceChildren(el('div', { class: 'settings-layout' }, [nav, el('div', { class: 'settings-panes' }, [...panes.values()])]));
  modal.modal.classList.add('settings-modal');
  show(panes.has(initialTab) ? initialTab : 'Основное');
}

/** /cleanup (N7, ADR 0103): старые копии, вывод, временное и кеши — по отметкам. */
async function openCleanup() {
  const plan = await api.cleanup.plan();
  const picks = new Map();
  const total = el('p', { class: 'cleanup-total' });
  const update = () => {
    const bytes = [...picks.values()].reduce((s, b) => s + b, 0);
    total.textContent = picks.size ? `Выбрано: ${picks.size}, освободится ${fmtBytes(bytes)}` : 'Ничего не выбрано';
    removeBtn.disabled = !picks.size;
  };
  const removeBtn = el('button', {
    class: 'btn primary cleanup-apply',
    type: 'button',
    text: 'Удалить отмеченное',
    onclick: async () => {
      const res = await api.cleanup.apply([...picks.keys()]);
      if (!res.ok) return toast(res.error || 'Не удалось', 'err');
      toast(`Освобождено ${res.freed}${res.skipped.length ? `, пропущено ${res.skipped.length}` : ''}`, 'ok');
      modal.close();
      openCleanup();
    },
  });
  const rows = plan.items.map((item) => {
    const cb = item.removable ? el('input', { type: 'checkbox', class: 'cleanup-pick' }) : null;
    if (cb) {
      cb.checked = true;
      picks.set(item.id, item.bytes);
      cb.onchange = () => {
        if (cb.checked) picks.set(item.id, item.bytes);
        else picks.delete(item.id);
        update();
      };
    }
    return el('div', { class: `list-item cleanup-item${item.removable ? '' : ' readonly'}` }, [
      cb,
      el('div', { class: 'grow' }, [
        el('div', { class: 'title', text: `${item.kind} · ${fmtBytes(item.bytes)} · ${item.ageDays} дн.` }),
        el('div', { class: 'sub mono', text: item.path }),
        el('div', { class: 'sub', text: item.reason }),
      ]),
    ]);
  });
  const status = plan.stable
    ? `Версия ${plan.version} работает стабильно с ${new Date(plan.since).toLocaleDateString()} — старые копии можно удалять.`
    : `Версия ${plan.version || '—'} работает с ${plan.since ? new Date(plan.since).toLocaleDateString() : 'сегодня'}: старые копии навыков удалятся, когда она проработает несколько дней без сбоев.`;
  const modal = openModal({
    title: 'Освободить место',
    wide: true,
    body: [el('p', { class: 'hint-text cleanup-status', text: status }), rows.length ? el('div', { class: 'cleanup-list' }, rows) : el('div', { class: 'empty-note', text: 'Удалять нечего.' }), total],
    footer: [removeBtn, el('button', { class: 'btn ghost', type: 'button', text: 'Закрыть', onclick: () => modal.close() })],
  });
  update();
}

/**
 * /updates (N6, ADR 0102): обновления по риску; пакеты npm — обновить на
 * отдельной ветке с тестами, в проект — только после слияния.
 */
async function openUpdates() {
  const RISK = { high: ['red', 'высокий'], medium: ['amber', 'средний'], low: ['green', 'низкий'], info: ['', 'сведения'] };
  const KIND = { update: 'обновление', security: 'уязвимость', conflict: 'конфликт' };
  const head = el('p', { class: 'hint-text updates-head', text: 'Загружаю последний отчёт…' });
  const box = el('div', { class: 'updates-list' });
  const result = el('pre', { class: 'output updates-result', hidden: true });
  const selected = new Map();
  const applyBtn = el('button', { class: 'btn primary updates-apply', type: 'button', text: 'Обновить на ветке и прогнать тесты', disabled: true });
  const render = (report) => {
    box.replaceChildren();
    selected.clear();
    applyBtn.disabled = true;
    if (!report) {
      head.textContent = 'Отчёта ещё нет — нажмите «Проверить сейчас».';
      return;
    }
    const c = report.counts || {};
    head.textContent = `Проверено ${new Date(report.at).toLocaleString()}: высокий риск ${c.high || 0}, средний ${c.medium || 0}, низкий ${c.low || 0}.${report.npmChecked ? '' : ' Зависимости npm не проверялись: нет package.json или папка не доверена.'}${report.errors?.length ? ` Не проверено: ${report.errors.join('; ')}` : ''}`;
    if (!report.items.length) box.append(el('div', { class: 'empty-note', text: 'Всё актуально.' }));
    for (const item of report.items) {
      const [color, label] = RISK[item.risk] || RISK.info;
      const pick = item.source === 'npm' && item.kind === 'update' && item.current && item.latest;
      const cb = pick ? el('input', { type: 'checkbox', class: 'updates-pick', 'data-name': item.name }) : null;
      if (cb) {
        cb.onchange = () => {
          if (cb.checked) selected.set(item.name, item.latest);
          else selected.delete(item.name);
          applyBtn.disabled = !selected.size;
        };
      }
      box.append(
        el('div', { class: `list-item updates-item risk-${item.risk}` }, [
          cb,
          el('div', { class: 'grow' }, [
            el('div', { class: 'title' }, [el('span', { class: `badge ${color}`, text: label }), ` ${item.source} · ${KIND[item.kind] || item.kind}: ${item.name}${item.current ? ` ${item.current}` : ''}${item.latest ? ` → ${item.latest}` : ''}`]),
            item.note ? el('div', { class: 'sub', text: item.note }) : null,
          ]),
        ]),
      );
    }
  };
  const scanBtn = el('button', {
    class: 'btn updates-scan',
    type: 'button',
    text: 'Проверить сейчас',
    onclick: async () => {
      scanBtn.disabled = true;
      head.textContent = 'Проверяю npm, навыки, CLI и релизы MAI Code…';
      const res = await api.updates.scan({ projectDir: state.projectDir }).catch((err) => ({ ok: false, error: err.message }));
      scanBtn.disabled = false;
      if (!res.ok) return toast(`Обновления: ${res.error}`, 'err');
      render(res.report);
    },
  });
  applyBtn.onclick = async () => {
    const packages = [...selected].map(([name, version]) => ({ name, version }));
    applyBtn.disabled = true;
    result.hidden = false;
    result.textContent = `Создаю ветку mai/update-…, ставлю ${packages.map((p) => `${p.name}@${p.version}`).join(', ')} и запускаю тесты…`;
    const res = await api.updates.apply({ projectDir: state.projectDir, packages }).catch((err) => ({ ok: false, error: err.message }));
    applyBtn.disabled = false;
    if (res.error && !res.branch) {
      result.textContent = `✗ ${res.error}`;
      return;
    }
    result.textContent = [
      res.ok ? `✓ Стабильно: ветка ${res.branch}${res.testsRun ? `, тесты (${res.command}) прошли` : ', тестов в проекте нет — проверьте вручную'}.` : `✗ ${!res.installOk ? 'npm install не прошёл' : 'тесты не прошли'} на ветке ${res.branch} — проект не тронут.`,
      `Рабочая копия: ${res.dir}. Слить — /worktree, удалить — там же.`,
      '',
      res.output || '',
    ].join('\n');
  };
  const modal = openModal({
    title: 'Обновления',
    wide: true,
    body: [el('p', { class: 'hint-text', text: 'Раз в сутки MAI сам проверяет зависимости, уязвимости, конфликты версий, встроенные навыки, CLI и новую версию приложения. Обновление — только на отдельной ветке с тестами.' }), head, box, result],
    footer: [scanBtn, applyBtn, el('button', { class: 'btn ghost', type: 'button', text: 'Закрыть', onclick: () => modal.close() })],
  });
  render(await api.updates.last().catch(() => null));
}

/** /privacy (N2, ADR 0098): куда уходят данные и чек-лист «строго локально». */
async function openPrivacy() {
  const report = await api.privacy.report({ projectDir: state.projectDir });
  const LEVEL = { fail: ['red', 'наружу'], warn: ['amber', 'может уйти'], info: ['green', 'локально'] };
  const verdict = report.strictLocal
    ? el('p', { class: 'privacy-verdict ok-text', text: '✓ Строго локально: данные не покидают этот компьютер и частную сеть.' })
    : el('p', { class: 'privacy-verdict', text: `Наружу: ${report.counts.fail} · может уйти: ${report.counts.warn} · локально: ${report.counts.info}` });
  const list = el(
    'div',
    { class: 'privacy-findings' },
    report.findings.map((f) =>
      el('div', { class: `privacy-finding level-${f.level}` }, [
        el('div', { class: 'privacy-title' }, [el('span', { class: `badge ${LEVEL[f.level][0]}`, text: LEVEL[f.level][1] }), ` ${f.area}: ${f.title}`]),
        el('div', { class: 'hint-text', text: f.detail }),
        f.fix ? el('div', { class: 'hint-text', text: `→ ${f.fix}` }) : null,
      ]),
    ),
  );
  const checklist = el(
    'ul',
    { class: 'privacy-checklist' },
    report.checklist.map((c) => el('li', { class: c.ok ? 'ok' : 'no', text: `${c.ok ? '✓' : '✗'} ${c.label}${c.detail ? ` — ${c.detail}` : ''}` })),
  );
  const modal = openModal({
    title: 'Куда уходят данные',
    wide: true,
    body: [
      el('p', { class: 'hint-text', text: 'Отчёт по текущим настройкам и подключениям. Он ничего не меняет — исправлять в настройках, коннекторах и MCP.' }),
      verdict,
      list,
      el('div', { class: 'docs-group-title', text: 'Чек-лист «строго локально»' }),
      checklist,
    ],
    footer: [el('button', { class: 'btn primary', type: 'button', text: 'Закрыть', onclick: () => modal.close() })],
  });
}

async function runSignoffCommand(text = '') {
  const parts = text.split(/\s+/).filter(Boolean);
  const fail = parts[0]?.toLowerCase() === 'fail';
  const context = (fail ? parts[1] : parts[0]) || '';
  const name = context ? `signoff/${context}` : 'signoff';
  const steps = el('pre', { class: 'output signoff-log', text: fail ? `Отмечаю ${name} = failure…` : 'Проверяю git и запускаю тесты проекта…' });
  const verdict = el('p', { class: 'hint-text signoff-verdict', text: 'Выполняется — тесты могут идти несколько минут.' });
  const modal = openModal({
    title: `Signoff · ${name}`,
    body: [el('p', { class: 'hint-text', text: 'Тесты проекта проходят на вашей машине → статус коммита в GitHub на HEAD. Правила ветки не меняются.' }), verdict, steps],
    footer: [el('button', { class: 'btn primary', type: 'button', text: 'Закрыть', onclick: () => modal.close() })],
  });
  const res = await api.signoff.run({ projectDir: state.projectDir, context, fail }).catch((err) => ({ ok: false, error: err.message, log: [] }));
  steps.textContent = [...(res.log || []), ...(res.output ? ['', '— вывод тестов (конец) —', res.output] : [])].join('\n') || '—';
  verdict.textContent = res.ok ? `✓ ${res.context} = ${res.state} на ${res.repo}@${String(res.sha).slice(0, 7)}` : `✗ ${res.error}`;
  verdict.classList.toggle('err-text', !res.ok);
  toast(res.ok ? `Signoff: ${res.context} = ${res.state}` : `Signoff: ${res.error}`, res.ok ? 'ok' : 'err');
}

async function openWorktrees(name = '') {
  if (name) {
    const r = await api.git.createWorktree(state.projectDir, name);
    if (!r?.ok) return toast(r?.error || 'Не удалось создать рабочую копию', 'err');
    await switchToDir(r.dir);
    toast(`Чат в рабочей копии: ветка ${r.branch}. Основная папка не меняется.`);
    return;
  }
  const info = await api.git.worktrees(state.projectDir);
  if (!info?.ok) return toast(info?.error || 'Рабочие копии недоступны', 'err');
  const input = el('input', { class: 'worktree-name', placeholder: 'имя, например fix-login' });
  const view = openModal({
    title: 'Рабочие копии (git worktree)',
    body: [
      el('p', { class: 'hint-text', text: 'Отдельная папка на своей ветке от последнего коммита: можно вести параллельную задачу, не трогая основную. Новый чат откроется в копии.' }),
      el(
        'div',
        { class: 'worktree-list' },
        info.items.map((w) =>
          el('div', { class: `worktree-row${w.dir === state.projectDir ? ' active' : ''}`, 'data-dir': w.dir }, [
            el('div', { class: 'package-info' }, [el('b', { text: w.main ? 'основная папка' : w.branch || '(без ветки)' }), el('div', { class: 'hint-text', text: w.dir })]),
            el('button', { class: 'btn ghost small worktree-open', type: 'button', text: 'Открыть', onclick: async () => { view.close(); await api.git.openWorktree(w.dir); await switchToDir(w.dir); } }),
            w.main
              ? null
              : el('button', {
                  class: 'btn ghost small worktree-remove',
                  type: 'button',
                  text: 'Убрать',
                  title: 'Папка удаляется; несохранённое коммитится в её ветку, ветка остаётся',
                  onclick: async () => {
                    if (!window.confirm(`Убрать рабочую копию ${w.branch}? Несохранённое будет закоммичено в ветку, ветка останется.`)) return;
                    const r = await api.git.removeWorktree(info.repo, w.dir);
                    if (!r?.ok) return toast(r.error, 'err');
                    view.close();
                    if (state.projectDir === w.dir) await switchToDir(info.repo);
                    toast(`Копия убрана, ветка ${r.branch} осталась`);
                  },
                }),
          ]),
        ),
      ),
      field('Новая копия', input),
    ],
    footer: [el('button', { class: 'btn primary worktree-create', type: 'button', text: 'Создать и открыть', onclick: async () => { const n = input.value.trim(); if (!n) return; view.close(); await openWorktrees(n); } })],
  });
}

/** Перейти в папку (копию) и начать в ней новый чат. */
async function switchToDir(dir) {
  state.settings = await api.settings.get();
  state.projectDir = dir;
  updateChrome();
  newChat();
  await refreshSessions();
  refreshBranch();
  await refreshTrust();
}

async function loadCommands() {
  try {
    state.commands = await api.commands.list(state.projectDir);
  } catch {
    state.commands = [];
  }
  return state.commands;
}

function commandHelp() {
  const rows = (state.commands || []).map((c) =>
    el('div', { class: 'help-row' }, [
      el('code', { text: `/${c.name}${c.argumentHint ? ` ${c.argumentHint}` : ''}` }),
      el('span', { text: c.description || '' }),
      el('span', { class: 'hint-text', text: { builtin: '', project: 'проект', global: 'глобальная', skill: 'навык' }[c.source] || '' }),
    ]),
  );
  openModal({
    title: 'Команды и клавиши',
    body: [
      el('div', { class: 'help-table' }, rows),
      el('div', { class: 'docs-group-title', text: 'Клавиши' }),
      el('div', { class: 'hint-text', text: 'Enter — отправить (во время работы — в очередь) · Shift+Enter — новая строка · Esc — остановить · Shift+Tab — режим · ↑ — последнее сообщение · @ — файл проекта · / — команда' }),
      el('div', { class: 'hint-text', text: 'Свои команды: .mai-code/commands/<имя>.md (проект) и папка commands в данных приложения. В тексте — $ARGUMENTS и $1…$9.' }),
    ],
  });
}

/** Выполняет `/команда аргументы`. */
async function runSlash(text) {
  const input = $('#input');
  const match = /^\/(\S+)\s*([\s\S]*)$/.exec(text);
  if (!match) return;
  const name = match[1].toLowerCase();
  const args = match[2].trim();
  const clear = () => {
    input.value = '';
    autosize();
  };
  // Своя команда с именем commit/review сильнее встроенной (ADR 0059).
  const overridden = ['commit', 'review'].includes(name) && (state.commands || []).some((c) => c.name.toLowerCase() === name && c.source !== 'builtin');
  switch (overridden ? '' : name) {
    case 'help':
      clear();
      await loadCommands();
      commandHelp();
      return;
    case 'clear':
      clear();
      newChat();
      return;
    case 'resume':
      clear();
      await openResume(args);
      return;
    case 'model': {
      const q = args.toLowerCase();
      const found = state.models.find((m) => m.key.toLowerCase() === q) || state.models.find((m) => `${m.key} ${m.name || ''}`.toLowerCase().includes(q));
      if (!q || !found) {
        toast(q ? `Модель «${args}» не найдена` : 'Укажите часть названия модели: /model opus', 'err');
        return;
      }
      clear();
      state.model = found.key;
      $('#model-select').value = found.key;
      state.settings = await api.settings.save({ activeModel: found.key });
      updateChrome();
      toast(`Модель: ${modelLabel(found.key)}`, 'ok');
      return;
    }
    case 'mode': {
      const modes = state.permissionModes.length ? state.permissionModes : MODE_FALLBACK;
      const found = modes.find((m) => m.id.toLowerCase() === args.toLowerCase() || m.label.toLowerCase() === args.toLowerCase());
      if (!found) {
        toast(`Режимы: ${modes.map((m) => m.id).join(', ')}`, 'err');
        return;
      }
      clear();
      await setPermissionMode(found.id);
      return;
    }
    case 'init':
      clear();
      await send({ text: INIT_PROMPT, display: '/init' });
      return;
    case 'commit':
      clear();
      await send({ text: commitPrompt(args), display: `/commit${args ? ` ${args}` : ''}` });
      return;
    case 'review':
      clear();
      await send({ text: reviewPrompt(args), display: `/review${args ? ` ${args}` : ''}` });
      return;
    case 'security-review':
      clear();
      await send({ text: securityReviewPrompt(args), display: `/security-review${args ? ` ${args}` : ''}` });
      return;
    case 'pr':
      clear();
      await send({ text: prPrompt(args), display: `/pr${args ? ` ${args}` : ''}` });
      return;
    case 'ship':
      clear();
      await send({ text: shipPrompt(args), display: `/ship${args ? ` ${args}` : ''}`, ship: 'ship' });
      return;
    case 'mr':
      clear();
      await showShipStatus();
      return;
    case 'fix-ci':
      clear();
      await runLocalFix(args);
      return;
    case 'worktree':
      clear();
      await openWorktrees(args.trim());
      return;
    case 'signoff':
      clear();
      await runSignoffCommand(args.trim());
      return;
    case 'privacy':
      clear();
      await openPrivacy();
      return;
    case 'updates':
      clear();
      await openUpdates();
      return;
    case 'cleanup':
      clear();
      await openCleanup();
      return;
    case 'memory':
      clear();
      openMemory();
      return;
    case 'export':
      clear();
      $('#export-chat')?.click();
      return;
    case 'hook':
      // Тихо, если хук просто отработал; заметно — если заблокировал или упал.
      if (event.decision === 'deny' || event.decision === 'block') toast(`Хук ${event.event}: заблокировано`, 'err');
      else if (event.error) toast(`Хук ${event.event} завершился с ошибкой: ${event.error}`, 'err');
      break;
    case 'context':
      clear();
      await openContext();
      return;
    case 'compact':
      clear();
      await compactNow(args);
      return;
    case 'cost':
      clear();
      openCost();
      return;
    case 'hooks':
      clear();
      await openHooks();
      return;
    case 'permissions':
      clear();
      await openPermissions();
      return;
    case 'trash':
      clear();
      await openTrash();
      return;
    case 'schedule':
      clear();
      await openSchedule();
      return;
    case 'connectors':
      clear();
      await openConnectors();
      return;
    case 'onboarding':
      clear();
      await openOnboarding();
      return;
    case 'rename':
      clear();
      if (!state.sessionId) return toast('Сначала начните чат');
      if (args.trim()) await applyRename(state.sessionId, args.trim());
      else renameChat(state.sessionId, state.sessions.find((s) => s.id === state.sessionId)?.title || '');
      return;
    case 'fork':
      clear();
      if (!state.sessionId) return toast('Сначала начните чат');
      await forkChat(state.sessionId);
      return;
    case 'import':
      clear();
      await importChat();
      return;
    case 'rewind':
      clear();
      openRewindList();
      return;
    case 'projects':
      clear();
      await openProjects();
      return;
    case 'agents':
      clear();
      await openSubagents();
      return;
    case 'packages':
      clear();
      await openPackages();
      return;
    default: {
      const result = await api.commands.expand(state.projectDir, name, args);
      if (!result?.ok) {
        toast(result?.error || `Команда /${name} не найдена. /help — список`, 'err');
        return;
      }
      clear();
      await send({ text: result.prompt, display: text });
    }
  }
}

/* ---------- хуки (ADR 0035) ---------- */

async function openHooks() {
  const info = await api.chat.hooks(state.projectDir);
  const rows = info.rows || [];
  openModal({
    title: 'Хуки',
    body: [
      rows.length
        ? el(
            'div',
            { class: 'help-table' },
            rows.map((r) =>
              el('div', { class: 'help-row hook-row' }, [
                el('code', { text: `${r.event}${r.matcher && r.matcher !== '*' ? ` · ${r.matcher}` : ''}` }),
                el('span', { class: 'suggest-path', text: r.command }),
                el('span', { class: 'hint-text', text: `${{ project: 'проект', managed: 'организация' }[r.source] || (r.source?.startsWith?.('package') ? r.source : 'глобальный')} · ${r.timeout} с` }),
              ]),
            ),
          )
        : el('p', { text: 'Хуков нет.' }),
      info.trusted ? null : el('p', { class: 'hint-text', text: 'Папка не доверена: хуки проекта не загружены.' }),
      el('p', {
        class: 'hint-text',
        text: `Хуки проекта — ${info.projectFile}; глобальные — поле hooks в settings.json. Команда получает JSON на stdin; код 2 блокирует действие (причина — stderr), JSON { "decision", "reason", "additionalContext" } на stdout — решение и контекст.`,
      }),
    ],
  });
}

/* ---------- проекты (CW1.5, ADR 0065) ---------- */

async function activateProject(project) {
  const r = await api.chat.activateProject(project?.id || null);
  if (r?.ok === false) return toast(r.error, 'err');
  if (project) {
    state.projectDir = project.primaryDir;
    newChat();
    // Вид нового чата — как у проекта.
    await api.chat.setKind(null, project.kind);
    state.kind = project.kind;
    paintKind();
  }
  state.activeProject = project?.id || null;
  updateChrome();
  refreshSessions();
  const trust = await refreshTrust();
  if (trust?.state === 'unknown') await decideTrust(trust);
  toast(project ? `Проект «${project.name}» открыт` : 'Проект закрыт', 'ok');
}

function projectForm(existing, onSaved) {
  const draft = { ...(existing || { name: '', primaryDir: '', extraDirs: [], instructions: '', connectors: [], kind: 'task' }) };
  const name = el('input', { class: 'project-name-input', value: draft.name, placeholder: 'Отчётность отдела' });
  const primary = el('span', { class: 'hint-text project-primary', text: draft.primaryDir || 'папка не выбрана' });
  const extras = el('div', { class: 'project-extras' });
  const renderExtras = () =>
    extras.replaceChildren(
      ...draft.extraDirs.map((d) =>
        el('span', { class: 'work-dir', title: d }, [d.split(/[\\/]/).pop(), el('button', { class: 'work-dir-remove', type: 'button', text: '×', onclick: () => ((draft.extraDirs = draft.extraDirs.filter((x) => x !== d)), renderExtras()) })]),
      ),
    );
  renderExtras();
  const instructions = el('textarea', { class: 'project-instructions', rows: '4', placeholder: 'Что агент должен знать об этом проекте: для кого результаты, формат, где что лежит' });
  instructions.value = draft.instructions || '';
  const kind = el('select', { class: 'project-kind' }, [el('option', { value: 'task', text: 'Задача' }), el('option', { value: 'code', text: 'Код' })]);
  kind.value = draft.kind || 'task';
  const sandboxSel = el('select', { class: 'project-sandbox' }, [
    el('option', { value: 'inherit', text: 'как в настройках' }),
    el('option', { value: 'docker', text: 'всегда в Docker' }),
    el('option', { value: 'off', text: 'без песочницы' }),
  ]);
  sandboxSel.value = draft.sandbox || 'inherit';
  const connectors = el('div', { class: 'project-connectors' });
  api.mcp
    .status()
    .then((servers) =>
      connectors.replaceChildren(
        ...(servers.length
          ? servers.map((s) => {
              const box = el('input', { type: 'checkbox', value: s.name, checked: draft.connectors.includes(s.name) ? 'checked' : null });
              return el('label', { class: 'hint-text' }, [box, ` ${s.name}`]);
            })
          : [el('span', { class: 'hint-text', text: 'MCP-серверов нет — подключите в /connectors' })]),
      ),
    )
    .catch(() => {});
  return el('div', { class: 'project-form' }, [
    field('Название', name),
    el('div', { class: 'row' }, [
      el('label', { class: 'field' }, [el('span', { text: 'Основная папка (инструкции и память — здесь)' }), primary]),
      el('button', {
        class: 'btn ghost small project-pick',
        type: 'button',
        text: 'Выбрать…',
        onclick: async () => {
          const dir = await api.chat.pickProjectDir();
          if (dir) {
            draft.primaryDir = dir;
            primary.textContent = dir;
          }
        },
      }),
    ]),
    el('div', { class: 'row' }, [
      el('label', { class: 'field' }, [el('span', { text: 'Ещё папки' }), extras]),
      el('button', {
        class: 'btn ghost small project-add-dir',
        type: 'button',
        text: '＋ папка',
        onclick: async () => {
          const dir = await api.chat.pickProjectDir();
          if (dir && !draft.extraDirs.includes(dir)) {
            draft.extraDirs.push(dir);
            renderExtras();
          }
        },
      }),
    ]),
    field('Инструкции проекта', instructions),
    el('label', { class: 'field' }, [el('span', { text: 'Коннекторы (ничего не выбрано — все)' }), connectors]),
    el('div', { class: 'row' }, [field('Вид чатов', kind), field('Команды агента', sandboxSel)]),
    el('button', {
      class: 'btn primary small project-save',
      type: 'button',
      text: existing ? 'Сохранить' : 'Создать проект',
      onclick: async () => {
        const r = await api.chat.saveProject({
          id: existing?.id,
          name: name.value,
          primaryDir: draft.primaryDir,
          extraDirs: draft.extraDirs,
          instructions: instructions.value,
          connectors: [...connectors.querySelectorAll('input:checked')].map((b) => b.value),
          kind: kind.value,
          sandbox: sandboxSel.value,
        });
        if (r?.ok === false) return toast(r.error, 'err');
        toast(`Проект «${r.project.name}» сохранён`, 'ok');
        onSaved(r.project);
      },
    }),
  ]);
}

async function openProjects() {
  const list = el('div', { class: 'projects-list' });
  const formBox = el('div', { class: 'project-form-box' });
  const render = async () => {
    const { projects, active } = await api.chat.projects();
    list.replaceChildren(
      ...(projects.length
        ? projects.map((p) =>
            el('div', { class: `project-row${p.id === active ? ' active' : ''}`, 'data-id': p.id }, [
              el('div', { class: 'package-info' }, [
                el('b', { text: `${p.name}${p.id === active ? ' · открыт' : ''}` }),
                el('div', { class: 'hint-text', text: `${p.primaryDir}${p.extraDirs.length ? ` + ещё ${p.extraDirs.length}` : ''} · ${p.kind === 'code' ? 'Код' : 'Задача'}${p.connectors.length ? ` · коннекторы: ${p.connectors.join(', ')}` : ''}` }),
              ]),
              el('span', { class: 'trash-actions' }, [
                p.id === active
                  ? el('button', { class: 'btn ghost small', type: 'button', text: 'Закрыть', onclick: async () => (await activateProject(null), render()) })
                  : el('button', { class: 'btn primary small project-open', type: 'button', text: 'Открыть', onclick: async () => (await activateProject(p), render()) }),
                el('button', { class: 'btn ghost small project-edit', type: 'button', text: 'Изменить', onclick: () => formBox.replaceChildren(projectForm(p, () => (formBox.replaceChildren(), render()))) }),
                el('button', {
                  class: 'btn ghost small',
                  type: 'button',
                  text: 'Удалить',
                  onclick: async () => {
                    if (!window.confirm(`Удалить проект «${p.name}»? Папки и чаты останутся.`)) return;
                    await api.chat.removeProject(p.id);
                    render();
                  },
                }),
              ]),
            ]),
          )
        : [el('p', { class: 'hint-text', text: 'Проектов нет. Проект собирает папки, инструкции и коннекторы, чтобы открыть их одним кликом.' })]),
    );
  };
  openModal({
    title: 'Проекты',
    body: [
      list,
      el('button', { class: 'btn small project-new', type: 'button', text: '＋ Новый проект', onclick: () => formBox.replaceChildren(projectForm(null, () => (formBox.replaceChildren(), render()))) }),
      formBox,
      el('p', { class: 'hint-text', text: 'Открытый проект: основная папка — текущая, новые чаты получают его папки, инструкции, вид и только его коннекторы. Память — memory.md основной папки. Папки и чаты при удалении проекта не трогаются.' }),
    ],
  });
  await render();
}

/* ---------- каталог коннекторов (CW3.1, ADR 0052) ---------- */

/* ---------- онбординг: роль → набор → коннекторы → пример задачи (CW6.1, CW6.2, ADR 0070) ---------- */

async function finishOnboarding(role) {
  try {
    state.settings = await api.settings.save({ onboarding: { ...(state.settings.onboarding || {}), done: true, ...(role ? { role } : {}) } });
  } catch {
    /* гость: настройки не сохраняются — мастер просто закроется */
  }
}

async function openOnboarding() {
  const info = await api.chat.roles();
  let chosen = null;
  const view = openModal({
    title: 'Добро пожаловать в MAI Code',
    wide: true,
    body: [],
    onClose: () => finishOnboarding(chosen?.id),
  });
  const step = (body, footer) => {
    view.bodyEl.replaceChildren(...body);
    view.footEl.replaceChildren(...footer);
  };

  const examples = () =>
    step(
      [
        el('p', { class: 'onboarding-step', text: 'Шаг 3 из 3 · С чего начать' }),
        el('p', { text: 'Выберите пример — он появится в поле ввода, его можно поправить перед отправкой. Для задач с документами выберите вид чата «Задача».' }),
        el(
          'div',
          { class: 'onboarding-examples' },
          (chosen?.examples || []).map((text) =>
            el('button', {
              class: 'btn ghost onboarding-example',
              type: 'button',
              text,
              onclick: () => {
                const input = $('#input');
                input.value = text;
                input.dispatchEvent(new Event('input'));
                view.close();
                input.focus();
              },
            }),
          ),
        ),
      ],
      [el('button', { class: 'btn primary', type: 'button', text: 'Готово', onclick: () => view.close() })],
    );

  const connectors = (installed) => {
    const ids = chosen.connectors || [];
    const parts = installed?.parts || {};
    step(
      [
        el('p', { class: 'onboarding-step', text: 'Шаг 2 из 3 · Набор установлен' }),
        el('p', { class: 'onboarding-installed', text: `«${chosen.title}»: навыков ${parts.skills || 0}, команд ${parts.commands || 0}. Набор — обычный пакет: его можно выключить в «Пакетах» (/packages).` }),
        ids.length
          ? el('p', { text: `Подходящие коннекторы: ${ids.join(', ')}. Подключение — вход в сервис через браузер или токен; можно сделать и позже (/connectors).` })
          : el('p', { text: 'Коннекторы для этой роли не нужны — работа идёт с файлами на компьютере.' }),
      ],
      [
        ids.length
          ? el('button', {
              class: 'btn ghost onboarding-connect',
              type: 'button',
              text: 'Подключить коннекторы',
              onclick: () => {
                view.close();
                openConnectors({ only: ids });
              },
            })
          : null,
        el('button', { class: 'btn primary onboarding-next', type: 'button', text: 'Дальше', onclick: examples }),
      ].filter(Boolean),
    );
  };

  const install = async (role) => {
    chosen = role;
    step([el('p', { text: `Устанавливаю набор «${role.title}»…` })], []);
    const result = await api.chat.installRole(role.id);
    if (!result?.ok) {
      step([el('p', { class: 'error-text', text: `Не удалось установить набор: ${result?.error || 'ошибка'}` })], [el('button', { class: 'btn', type: 'button', text: 'Назад', onclick: roles })]);
      return;
    }
    for (const w of result.warnings || []) toast(w, 'err');
    const fromCatalog = [...(result.catalogSkills?.installed || []), ...(result.catalogSkills?.updated || [])];
    if (fromCatalog.length) toast(`Навыки команды для роли: ${fromCatalog.join(', ')}`, 'ok');
    connectors(result.package);
  };

  function roles() {
    step(
      [
        el('p', { class: 'onboarding-step', text: 'Шаг 1 из 3 · Чем вы занимаетесь?' }),
        el('p', { class: 'hint-text', text: 'Агент получит навыки и команды для вашей работы. Роль можно сменить позже командой /onboarding.' }),
        el(
          'div',
          { class: 'role-cards' },
          info.roles.map((role) =>
            el('button', { class: `role-card${role.installed ? ' installed' : ''}`, type: 'button', 'data-role': role.id, onclick: () => install(role) }, [
              el('div', { class: 'role-title', text: `${role.icon} ${role.title}` }),
              el('div', { class: 'hint-text', text: role.summary }),
              role.installed ? el('span', { class: 'badge ok', text: 'установлен' }) : null,
            ]),
          ),
        ),
      ],
      [el('button', { class: 'btn ghost onboarding-skip', type: 'button', text: 'Пропустить', onclick: () => view.close() })],
    );
  }
  roles();
}

async function openConnectors({ only = [] } = {}) {
  const grid = el('div', { class: 'connectors' });
  const render = async () => {
    // Из онбординга (CW6.2) — только коннекторы, подходящие роли.
    const list = (await api.mcp.connectors()).filter((c) => !only.length || only.includes(c.id));
    grid.replaceChildren(
      ...list.map((c) => {
        const token = c.auth === 'token' && !c.installed ? el('input', { class: 'connector-token', type: 'password', placeholder: c.tokenHint || 'токен', autocomplete: 'off' }) : null;
        const label = c.installed ? (c.status === 'ready' ? 'подключён' : c.status === 'needs_auth' ? 'нужен вход' : c.status) : '';
        return el('div', { class: `connector${c.installed ? ' installed' : ''}`, 'data-id': c.id }, [
          el('div', { class: 'connector-head' }, [
            el('b', { text: c.name }),
            el('span', { class: 'hint-text', text: ` · ${c.category}${c.source === 'managed' ? ' · от организации' : ''}` }),
            label ? el('span', { class: `badge ${c.status === 'ready' ? 'ok' : c.status === 'needs_auth' ? 'warn' : ''}`, text: label }) : null,
          ]),
          el('div', { class: 'hint-text', text: c.description }),
          el('div', { class: 'hint-text connector-auth', text: c.auth === 'oauth' ? 'Вход через браузер' : c.auth === 'token' ? 'Нужен токен — хранится зашифрованным' : 'Без входа' }),
          token,
          c.auth === 'token' && c.tokenUrl && !c.installed
            ? el('button', { class: 'btn ghost small', type: 'button', text: 'Где взять токен', onclick: () => api.openExternal(c.tokenUrl) })
            : null,
          el('div', { class: 'connector-actions' }, [
            c.installed
              ? el('button', {
                  class: 'btn ghost small connector-remove',
                  type: 'button',
                  text: 'Отключить',
                  onclick: async () => {
                    if (!window.confirm(`Отключить ${c.name}? Вход и токен будут удалены.`)) return;
                    await api.mcp.removeConnector(c.id);
                    render();
                  },
                })
              : el('button', {
                  class: 'btn primary small connector-add',
                  type: 'button',
                  text: 'Подключить',
                  onclick: async (e) => {
                    const button = e.currentTarget;
                    button.disabled = true;
                    button.textContent = c.auth === 'oauth' ? 'Ждём браузер…' : 'Подключаем…';
                    const r = await api.mcp.addConnector(c.id, token?.value || '');
                    if (r?.ok === false) toast(r.error, 'err');
                    else toast(`${c.name} подключён: инструментов ${r.tools?.length || 0}`, 'ok');
                    state.settings = await api.settings.get();
                    render();
                  },
                }),
            c.docs ? el('button', { class: 'btn ghost small', type: 'button', text: 'Описание', onclick: () => api.openExternal(c.docs) }) : null,
          ]),
        ]);
      }),
    );
  };
  // Локальные коннекторы (CW3.3, ADR 0072): сервисы на вашей машине или в сети команды.
  const localGrid = el('div', { class: 'connectors local-connectors' }, [el('p', { class: 'hint-text', text: 'Проверяю локальные сервисы…' })]);
  const LOCAL_STATUS = { ready: ['работает', 'ok'], off: ['выключен', ''], missing: ['не настроен', ''], error: ['не отвечает', 'warn'] };
  let view = null;
  const runLocal = async (action, card) => {
    if (action.kind === 'toggle') {
      const r = await api.mcp.toggleLocalConnector(card.id, !action.enabled);
      if (r?.ok === false) toast(r.error, 'err');
      state.settings = await api.settings.get();
      return renderLocal();
    }
    const [where, name] = String(action.target).split(':');
    view?.close();
    if (where === 'storage') api.boards.open('storage', `tab:${name}`);
    else document.querySelector(`[data-panel="${name}"]`)?.click();
  };
  const renderLocal = async () => {
    const cards = (await api.mcp.localConnectors?.().catch(() => [])) || [];
    localGrid.replaceChildren(
      ...cards.map((c) => {
        const [label, tone] = LOCAL_STATUS[c.status] || [c.status, ''];
        return el('div', { class: `connector local${c.status === 'ready' ? ' installed' : ''}`, 'data-id': c.id }, [
          el('div', { class: 'connector-head' }, [el('b', { text: c.name }), el('span', { class: `badge ${tone}`, text: label })]),
          el('div', { class: 'hint-text', text: c.description }),
          c.detail ? el('div', { class: 'hint-text connector-detail', text: c.detail }) : null,
          el('div', { class: 'connector-actions' }, [
            el('button', { class: `btn small local-action ${c.action.kind === 'toggle' && !c.action.enabled ? 'primary' : 'ghost'}`, type: 'button', text: c.action.label, onclick: () => runLocal(c.action, c) }),
            c.extra ? el('button', { class: 'btn ghost small local-extra', type: 'button', text: c.extra.label, onclick: () => runLocal(c.extra, c) }) : null,
          ]),
        ]);
      }),
    );
  };
  view = openModal({
    title: 'Коннекторы',
    wide: true,
    body: [
      grid,
      only.length ? null : el('div', { class: 'docs-group-title', text: 'Локальные' }),
      only.length ? null : localGrid,
      el('p', {
        class: 'hint-text',
        text: 'Коннектор — удалённый MCP-сервер сервиса. Отправка писем, сообщений и публикаций через него всегда спрашивается, даже в «Без вопросов». Свои коннекторы организация задаёт в managed-settings.json (поле connectors). Подключение — роль admin.',
      }),
    ],
  });
  // Локальные — не мешая основному списку: проверки сервисов идут несколько секунд.
  if (!only.length) renderLocal();
  else localGrid.replaceChildren();
  await render();
}

/* ---------- плановые задачи (CW5.1, ADR 0050) ---------- */

const RUN_STATUS = { ok: 'готово', error: 'ошибка', busy: 'папка занята — повтор позже' };

async function openSchedule() {
  const list = el('div', { class: 'schedule-list' });
  const log = el('div', { class: 'schedule-log' });
  const render = (view) => {
    const tasks = view?.tasks || [];
    list.replaceChildren(
      ...(tasks.length
        ? tasks.map((t) =>
            el('div', { class: `schedule-row${t.enabled ? '' : ' disabled'}`, 'data-id': t.id }, [
              el('label', { class: 'package-toggle', title: t.enabled ? 'Выключить' : 'Включить' }, [
                el('input', {
                  type: 'checkbox',
                  checked: t.enabled ? 'checked' : null,
                  onchange: async (e) => {
                    const r = await api.chat.saveSchedule({ id: t.id, enabled: e.target.checked });
                    if (r?.ok === false) toast(r.error, 'err');
                    render(r?.ok === false ? await api.chat.schedule() : r);
                  },
                }),
              ]),
              el('div', { class: 'package-info' }, [
                el('b', { text: t.title }),
                el('span', { class: 'hint-text schedule-when', text: ` · ${t.description}${t.nextRun ? ` · следующий: ${new Date(t.nextRun).toLocaleString()}` : ''}` }),
                el('div', { class: 'hint-text', text: `${t.kind === 'code' ? 'Код' : 'Задача'} · ${t.projectDir}${t.lastRun ? ` · последний: ${new Date(t.lastRun).toLocaleString()} — ${RUN_STATUS[t.lastStatus] || t.lastStatus}` : ''}${t.running ? ' · выполняется…' : ''}` }),
                el('div', { class: 'schedule-prompt', text: t.prompt.slice(0, 200) }),
              ]),
              el('span', { class: 'trash-actions' }, [
                el('button', {
                  class: 'btn small schedule-run',
                  type: 'button',
                  text: 'Запустить',
                  onclick: async (e) => {
                    e.currentTarget.disabled = true;
                    toast(`«${t.title}» запущена`, 'ok');
                    const r = await api.chat.runSchedule(t.id);
                    toast(r?.ok ? `«${t.title}»: готово` : `«${t.title}»: ${r?.error || 'ошибка'}`, r?.ok ? 'ok' : 'err');
                    render(await api.chat.schedule());
                    refreshSessions();
                  },
                }),
                el('button', { class: 'btn ghost small', type: 'button', text: 'Журнал', onclick: () => showLog(t.id) }),
                el('button', {
                  class: 'btn ghost small',
                  type: 'button',
                  text: 'Удалить',
                  onclick: async () => {
                    if (!window.confirm(`Удалить задачу «${t.title}»?`)) return;
                    render(await api.chat.removeSchedule(t.id));
                  },
                }),
              ]),
            ]),
          )
        : [el('p', { class: 'hint-text', text: 'Плановых задач нет.' })]),
    );
  };
  const showLog = async (id) => {
    const runs = await api.chat.scheduleRuns(id);
    log.replaceChildren(
      el('div', { class: 'docs-group-title', text: 'Журнал запусков' }),
      ...(runs.length
        ? runs.map((r) =>
            el('div', { class: 'help-row schedule-run-row' }, [
              el('code', { text: new Date(r.at).toLocaleString() }),
              el('span', { text: `${RUN_STATUS[r.status] || r.status}${r.reason === 'manual' ? ' (вручную)' : ''}${r.error ? `: ${r.error}` : ''}${r.summary ? ` — ${r.summary.slice(0, 160)}` : ''}` }),
              r.sessionId
                ? el('button', {
                    class: 'btn ghost small',
                    type: 'button',
                    text: 'Открыть чат',
                    onclick: () => {
                      modal.close();
                      loadSession(r.sessionId);
                    },
                  })
                : el('span'),
            ]),
          )
        : [el('p', { class: 'hint-text', text: 'Запусков ещё не было.' })]),
    );
  };

  const title = el('input', { class: 'schedule-title', placeholder: 'Утренняя сводка' });
  const prompt = el('textarea', { class: 'schedule-prompt-input', rows: '3', placeholder: 'Что сделать: «Прочитай новые файлы в @Входящие и сделай сводку в сводка.md»' });
  const when = el('select', { class: 'schedule-type' }, [
    el('option', { value: 'weekdays', text: 'по будням' }),
    el('option', { value: 'daily', text: 'каждый день' }),
    el('option', { value: 'interval', text: 'каждые N минут' }),
  ]);
  const time = el('input', { class: 'schedule-time', type: 'time', value: '09:00' });
  const every = el('input', { class: 'schedule-every', type: 'number', min: '15', value: '60', title: 'Минут, не меньше 15' });
  const kind = el('select', { class: 'schedule-kind' }, [el('option', { value: 'task', text: 'Задача' }), el('option', { value: 'code', text: 'Код' })]);
  const add = async () => {
    const schedule =
      when.value === 'interval'
        ? { type: 'interval', everyMinutes: Number(every.value) }
        : { type: 'daily', time: time.value, days: when.value === 'weekdays' ? [1, 2, 3, 4, 5] : [1, 2, 3, 4, 5, 6, 7] };
    const r = await api.chat.saveSchedule({ title: title.value, prompt: prompt.value, schedule, kind: kind.value, projectDir: state.projectDir, model: state.model });
    if (r?.ok === false) return toast(r.error, 'err');
    title.value = '';
    prompt.value = '';
    render(r);
  };
  const modal = openModal({
    title: 'Плановые задачи',
    body: [
      list,
      log,
      el('div', { class: 'docs-group-title', text: 'Новая задача (в текущей папке)' }),
      field('Название', title),
      field('Что сделать', prompt),
      el('div', { class: 'row' }, [field('Когда', when), field('Время', time), field('Каждые, мин', every), field('Вид', kind)]),
      el('button', { class: 'btn primary small schedule-add', type: 'button', text: 'Добавить', onclick: add }),
      el('p', {
        class: 'hint-text',
        text: 'Задача выполняется, пока открыто приложение, в режиме «Только разрешённое»: спросить некого, поэтому выполняется только то, что разрешено правилами (/permissions). Пропущенный запуск (приложение было закрыто) выполнится один раз после старта, если прошло меньше суток. Результат — новый чат «⏰ …» и уведомление.',
      }),
    ],
  });
  render(await api.chat.schedule());
}

/* ---------- корзина (CW1.4, ADR 0044) ---------- */

function formatBytes(n) {
  if (n < 1024) return `${n} Б`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} КБ`;
  return `${(n / 1024 / 1024).toFixed(1)} МБ`;
}

async function openTrash() {
  const list = el('div', { class: 'help-table trash-list' });
  const render = async () => {
    const { items } = await api.chat.trash();
    list.replaceChildren(
      ...(items.length
        ? items.map((item) =>
            el('div', { class: 'help-row trash-row', 'data-id': item.id }, [
              el('code', { text: item.name }),
              el('span', { class: 'suggest-path', text: `${item.original} · ${item.dir ? `папка, файлов: ${item.files}` : formatBytes(item.bytes)} · ${new Date(item.deletedAt).toLocaleString()}` }),
              el('span', { class: 'trash-actions' }, [
                el('button', {
                  class: 'btn small trash-restore',
                  type: 'button',
                  text: 'Восстановить',
                  onclick: async () => {
                    let r = await api.chat.restoreTrash(item.id);
                    if (r?.ok === false && /уже есть/.test(r.error || '') && window.confirm(`${r.error}. Заменить?`)) r = await api.chat.restoreTrash(item.id, true);
                    if (r?.ok === false) return toast(r.error, 'err');
                    toast(`Восстановлено: ${item.original}`, 'ok');
                    render();
                  },
                }),
                el('button', {
                  class: 'btn ghost small trash-purge',
                  type: 'button',
                  text: 'Удалить навсегда',
                  onclick: async () => {
                    if (!window.confirm(`Удалить «${item.name}» без возможности восстановить?`)) return;
                    await api.chat.purgeTrash({ id: item.id });
                    render();
                  },
                }),
              ]),
            ]),
          )
        : [el('p', { class: 'hint-text', text: 'Корзина пуста.' })]),
    );
  };
  await render();
  openModal({
    title: 'Корзина',
    body: [
      list,
      el('p', {
        class: 'hint-text',
        text: 'Агент не удаляет файлы окончательно: инструмент delete_file переносит их сюда, и на каждое удаление спрашивается разрешение (кроме режима «Без вопросов»). Записи старше 30 дней удаляются сами.',
      }),
    ],
  });
}

/* ---------- панель «Разрешения» (CC2.9, ADR 0038) ---------- */

const LEVEL_LABEL = {
  managed: 'организация',
  global: 'пользователь',
  project: 'проект (git)',
  local: 'проект (только у меня)',
  session: 'этот чат',
};
const ACTION_LABEL = { allow: 'разрешено', ask: 'спросит', deny: 'запрещено' };

async function openPermissions() {
  const info = await api.permissions.modes(state.sessionId);
  const editable = { session: Boolean(info.sessionId), local: info.trusted && info.role === 'admin', global: info.role === 'admin' };
  const list = el('div', { class: 'help-table perm-rules' });
  const render = (data) => {
    list.replaceChildren();
    let count = 0;
    for (const level of ['managed', 'global', 'project', 'local', 'session']) {
      const rules = data.rules?.[level] || {};
      for (const kind of ['deny', 'ask', 'allow']) {
        for (const rule of rules[kind] || []) {
          count += 1;
          list.append(
            el('div', { class: 'help-row perm-row', 'data-level': level, 'data-kind': kind }, [
              el('span', { class: `perm-kind perm-${kind}`, text: kind }),
              el('code', { text: rule }),
              el('span', { class: 'hint-text', text: LEVEL_LABEL[level] }),
              editable[level]
                ? el('button', {
                    class: 'btn ghost small',
                    type: 'button',
                    text: 'Убрать',
                    onclick: async () => {
                      const result = await api.permissions.rules({ sessionId: state.sessionId, scope: level, kind, remove: [rule] });
                      if (result?.ok === false) return toast(result.error, 'error');
                      render(await api.permissions.modes(state.sessionId));
                    },
                  })
                : el('span'),
            ]),
          );
        }
      }
    }
    if (!count) list.append(el('p', { class: 'hint-text', text: 'Правил нет — решения принимает режим.' }));
  };
  render(info);

  const tool = el('select', { class: 'perm-tool' }, [
    el('option', { value: 'run_shell', text: 'команда (run_shell)' }),
    el('option', { value: 'write_file', text: 'запись файла (write_file)' }),
    el('option', { value: 'edit_file', text: 'правка файла (edit_file)' }),
    el('option', { value: 'read_file', text: 'чтение файла (read_file)' }),
  ]);
  const subject = el('input', { class: 'perm-subject', placeholder: 'npm test или src/app.js' });
  const verdict = el('p', { class: 'perm-verdict hint-text' });
  const check = async () => {
    const r = await api.permissions.explain({ sessionId: state.sessionId, tool: tool.value, subject: subject.value });
    const where = r.levels?.length ? ` (${r.levels.map((l) => LEVEL_LABEL[l === 'user' ? 'global' : l] || l).join(', ')})` : '';
    verdict.textContent = `${ACTION_LABEL[r.action] || r.action}${r.rule ? ` — правило ${r.rule}${where}` : ''}${r.reason ? ` · ${r.reason}` : ''}`;
    verdict.dataset.action = r.action;
  };
  subject.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') check();
  });

  const modeLabel = info.modes?.find((m) => m.id === info.current)?.label || info.current;
  openModal({
    title: 'Разрешения',
    body: [
      el('p', { text: `Режим: ${modeLabel}. Запрет (deny) с любого уровня сильнее любого разрешения.` }),
      info.managed?.present
        ? el('p', {
            class: 'hint-text',
            text: `Настройки организации: ${info.managed.file}${info.managed.disableBypassMode ? ' · «Без вопросов» запрещён' : ''}`,
          })
        : null,
      info.trusted ? null : el('p', { class: 'hint-text', text: 'Папка не доверена: правила проекта не действуют.' }),
      list,
      el('h4', { text: 'Что будет с вызовом' }),
      el('div', { class: 'perm-check' }, [tool, subject, el('button', { class: 'btn', type: 'button', text: 'Проверить', onclick: check })]),
      verdict,
      el('p', {
        class: 'hint-text',
        text: info.files
          ? `Проект: ${info.files.project} (в git) и ${info.files.local} (только у вас). Пользователь — поле permissions в settings.json.`
          : 'Откройте проект, чтобы видеть его правила.',
      }),
    ],
  });
}

async function openSubagents() {
  const defs = await api.chat.agents(state.projectDir);
  openModal({
    title: 'Субагенты',
    body: [
      el(
        'div',
        { class: 'help-table' },
        defs.map((d) =>
          el('div', { class: 'help-row' }, [
            el('code', { text: d.name }),
            el('span', { text: d.description }),
            el('span', { class: 'hint-text', text: `${{ builtin: 'встроенный', project: 'проект', global: 'глобальный' }[d.source] || d.source} · ${d.tools ? d.tools.join(', ') : 'все инструменты'}` }),
          ]),
        ),
      ),
      el('p', {
        class: 'hint-text',
        text: 'Агент сам поручает подзадачу инструментом agent и получает только итог. Свои типы — .mai-code/agents/<имя>.md: frontmatter description и tools (через запятую), тело — промпт. Разрешения субагента — те же, что у чата.',
      }),
    ],
  });
}

/* ---------- пакеты плагинов (ADR 0037) ---------- */

function packageParts(parts = {}) {
  const items = [];
  if (parts.commands) items.push(`команд: ${parts.commands}`);
  if (parts.agents) items.push(`агентов: ${parts.agents}`);
  if (parts.skills) items.push(`навыков: ${parts.skills}`);
  if (parts.plugins) items.push(`плагинов: ${parts.plugins}`);
  if (parts.hooks) items.push('хуки');
  if (parts.mcp) items.push(`MCP: ${parts.mcp}`);
  return items.join(' · ') || 'пусто';
}

async function openPackages() {
  const box = el('div', { class: 'packages-list' });
  const source = el('input', { class: 'sessions-search package-source', placeholder: 'Папка с mai-package.json или git-URL (https://…)' });
  const render = async () => {
    const info = await api.chat.packages(state.projectDir);
    box.replaceChildren(
      ...(info.packages.length
        ? info.packages.map((p) =>
            el('div', { class: `package-row${p.enabled ? '' : ' disabled'}` }, [
              el('label', { class: 'package-toggle', title: p.enabled ? 'Выключить' : 'Включить' }, [
                el('input', {
                  type: 'checkbox',
                  checked: p.enabled ? 'checked' : null,
                  onchange: async (e) => {
                    const r = await api.chat.togglePackage(p.name, e.target.checked);
                    if (r?.ok === false) toast(r.error || 'Не удалось', 'err');
                    state.commands = null;
                    render();
                  },
                }),
              ]),
              el('div', { class: 'package-info' }, [
                el('b', { text: `${p.name}${p.version ? ` ${p.version}` : ''}` }),
                el('span', { class: 'hint-text', text: ` · ${p.source === 'project' ? 'проект' : 'глобальный'}${p.executable ? ' · исполняемый код' : ''}` }),
                p.description ? el('div', { class: 'hint-text', text: p.description }) : null,
                el('div', { class: 'package-parts', text: packageParts(p.parts) }),
              ]),
              p.source === 'global'
                ? el('button', {
                    class: 'btn ghost small',
                    type: 'button',
                    text: 'Удалить',
                    onclick: async () => {
                      if (!window.confirm(`Удалить пакет «${p.name}»?`)) return;
                      const r = await api.chat.uninstallPackage(p.name);
                      if (r?.ok === false) toast(r.error || 'Не удалось', 'err');
                      state.commands = null;
                      render();
                    },
                  })
                : null,
            ]),
          )
        : [el('div', { class: 'sessions-empty', text: 'Пакетов нет.' })]),
      info.trusted ? null : el('p', { class: 'hint-text', text: 'Папка не доверена: пакеты проекта не загружены.' }),
    );
  };
  const install = async (replace = false) => {
    const from = source.value.trim();
    if (!from) return;
    const r = await api.chat.installPackage(from, replace);
    if (r?.ok === false && /уже установлен/.test(r.error || '') && window.confirm(`${r.error}. Заменить?`)) return install(true);
    if (r?.ok === false) {
      toast(r.error || 'Пакет не установлен', 'err');
      return;
    }
    toast(`Установлен ${r.package.name}: ${packageParts(r.package.parts)}`, 'ok');
    // Дубли навыков (CC10.5): какой будет работать.
    for (const w of r.warnings || []) toast(w, 'err');
    source.value = '';
    state.commands = null;
    render();
  };
  // Каталоги (маркетплейс, ADR 0042).
  const market = el('div', { class: 'market-list' });
  const marketUrl = el('input', { class: 'market-url', placeholder: 'Каталог: git-URL или папка с mai-marketplace.json' });
  const renderMarket = (data) => {
    const list = data?.marketplaces || [];
    market.replaceChildren(
      ...(list.length
        ? list.map((m) =>
            el('div', { class: 'market', 'data-market': m.name }, [
              el('div', { class: 'market-head' }, [
                el('b', { text: m.name }),
                el('span', { class: 'hint-text', text: ` · ${m.url}${m.description ? ` · ${m.description}` : ''}` }),
                el('button', {
                  class: 'btn ghost small',
                  type: 'button',
                  text: 'Убрать',
                  onclick: async () => renderMarket(await api.chat.removeMarketplace(m.name)),
                }),
              ]),
              m.error ? el('p', { class: 'hint-text', text: m.error }) : null,
              ...m.packages.map((p) =>
                el('div', { class: 'market-row', 'data-package': p.name }, [
                  el('div', { class: 'package-info' }, [
                    el('b', { text: `${p.name}${p.version ? ` ${p.version}` : ''}` }),
                    el('span', {
                      class: 'hint-text market-state',
                      text: p.installedVersion === null ? '' : p.updateAvailable ? ` · установлена ${p.installedVersion || 'без версии'}` : ' · установлен',
                    }),
                    p.description ? el('div', { class: 'hint-text', text: p.description }) : null,
                  ]),
                  p.installedVersion !== null && !p.updateAvailable
                    ? el('span')
                    : el('button', {
                        class: `btn small ${p.updateAvailable ? 'primary' : 'ghost'} market-install`,
                        type: 'button',
                        text: p.updateAvailable ? 'Обновить' : 'Установить',
                        onclick: async (e) => {
                          e.currentTarget.disabled = true;
                          const r = await api.chat.installFromMarketplace(m.name, p.name, p.installedVersion !== null);
                          if (r?.ok === false) {
                            toast(r.error || 'Пакет не установлен', 'err');
                            e.currentTarget.disabled = false;
                            return;
                          }
                          for (const w of r.warnings || []) toast(w, 'err');
                          toast(`${p.updateAvailable ? 'Обновлён' : 'Установлен'} ${r.package.name} ${r.package.version || ''}: ${packageParts(r.package.parts)}`, 'ok');
                          state.commands = null;
                          renderMarket(r);
                          render();
                        },
                      }),
                ]),
              ),
            ]),
          )
        : [el('p', { class: 'hint-text', text: 'Каталогов нет. Добавьте git-репозиторий или папку с mai-marketplace.json.' })]),
    );
  };
  const addMarket = async () => {
    const url = marketUrl.value.trim();
    if (!url) return;
    const r = await api.chat.addMarketplace(url);
    if (r?.ok === false) return toast(r.error || 'Каталог не добавлен', 'err');
    marketUrl.value = '';
    renderMarket(r);
  };
  openModal({
    title: 'Пакеты плагинов',
    body: [
      box,
      el('div', { class: 'docs-group-title', text: 'Каталоги' }),
      market,
      el('div', { class: 'row' }, [
        marketUrl,
        el('button', { class: 'btn small', type: 'button', text: 'Добавить', onclick: addMarket }),
        el('button', {
          class: 'btn ghost small',
          type: 'button',
          text: 'Обновить каталоги',
          onclick: async () => {
            const r = await api.chat.refreshMarketplaces();
            if (r?.errors?.length) toast(r.errors.join('; '), 'err');
            renderMarket(r);
          },
        }),
      ]),
      el('div', { class: 'docs-group-title', text: 'Установить' }),
      el('div', { class: 'row' }, [source, el('button', { class: 'btn primary small package-install', type: 'button', text: 'Установить', onclick: () => install(false) })]),
      el('p', {
        class: 'hint-text',
        text: 'Пакет — папка с mai-package.json и папками commands/, agents/, skills/, plugins/, файлами hooks.json и mcp.json. Плагины, хуки и MCP пакета — исполняемый код: ставьте только проверенные пакеты. Установка, удаление и включение — роль admin.',
      }),
    ],
  });
  await render();
  try {
    renderMarket(await api.chat.marketplaces());
  } catch {
    renderMarket(null);
  }
}

/* ---------- быстрая запись в память (CC4.3) ---------- */

/** Плашка «Запомнить?» (F4): урок от модели — в память проекта, глобальную или нет. */
function showMemorySuggest(text) {
  document.querySelector('.memory-suggest')?.remove();
  const bar = el('div', { class: 'memory-suggest', role: 'status' });
  const save = async (scope) => {
    const result = await api.memory.append({ projectDir: state.projectDir, scope, text });
    bar.remove();
    if (result?.ok === false) toast(result.error || 'Не удалось записать в память', 'err');
    else toast(result?.changed === false ? 'Это уже есть в памяти' : `Записано в ${scope === 'global' ? 'глобальную память' : 'память проекта'}`, 'ok');
  };
  bar.append(
    el('span', { class: 'memory-suggest-text', text: `💡 Запомнить: «${text}»?` }),
    el('button', { class: 'btn small primary memory-suggest-project', type: 'button', text: 'В проект', onclick: () => save('project') }),
    el('button', { class: 'btn small ghost memory-suggest-global', type: 'button', text: 'Глобально', onclick: () => save('global') }),
    el('button', { class: 'btn small ghost memory-suggest-no', type: 'button', text: 'Нет', onclick: () => bar.remove() }),
  );
  const composer = document.querySelector('.composer') || document.querySelector('#input')?.parentElement;
  composer?.parentElement?.insertBefore(bar, composer);
}

function rememberLine(text) {
  const save = async (scope) => {
    modal.close();
    const result = await api.memory.append({ projectDir: state.projectDir, scope, text });
    if (result?.ok === false) {
      toast(result.error || 'Не удалось записать в память', 'err');
      return;
    }
    const input = $('#input');
    input.value = '';
    autosize();
    toast(result.changed === false ? 'Это уже есть в памяти' : `Записано в ${scope === 'global' ? 'глобальную память' : 'память проекта'}`, 'ok');
  };
  const option = (key, label, scope, hint, recommended) =>
    el('button', { class: `btn approve-option${recommended ? ' primary recommended' : ''}`, type: 'button', 'data-scope': scope, onclick: () => save(scope) }, [
      el('span', { class: 'approve-key', text: key }),
      el('span', { class: 'trust-option-text' }, [el('b', { text: label }), el('small', { text: hint })]),
      recommended ? el('span', { class: 'recommended-badge', text: 'Рекомендуется' }) : null,
    ]);
  const modal = openModal({
    title: 'Запомнить?',
    small: true,
    body: [el('div', { class: 'approve-args', text: text }), el('p', { class: 'hint-text', text: 'Память подмешивается в системный промпт агента. Версии и откат — в панели «Память».' })],
    footer: [
      option('1', 'В память проекта', 'project', '.mai-code/memory.md — только этот проект', true),
      option('2', 'В глобальную память', 'global', 'для всех проектов', false),
    ],
  });
  modal.modal.classList.add('approve-modal', 'remember-modal');
  modal.footEl.querySelector('.recommended')?.focus();
}

/* ---------- редактирование сообщения и /resume (CC6.3, CC6.4) ---------- */

function startEdit(index) {
  const message = state.messages[index];
  if (!message || message.role !== 'user') return;
  state.editingTurn = index;
  const input = $('#input');
  input.value = message.display || message.content || '';
  autosize();
  input.focus();
  $('#edit-banner').hidden = false;
  renderAll();
}

function cancelEdit() {
  if (state.editingTurn === null) return;
  state.editingTurn = null;
  $('#edit-banner').hidden = true;
  $('#input').value = '';
  autosize();
  renderAll();
}

/** Перед отправкой отредактированного сообщения диалог откатывается к нему (файлы не трогаем). */
async function applyEdit() {
  const turn = state.editingTurn;
  if (turn === null) return true;
  const result = await api.chat.rewind(state.sessionId, turn, 'conversation');
  if (!result?.ok) {
    toast(result?.error || 'Не удалось заменить сообщение', 'err');
    return false;
  }
  state.messages = result.messages || [];
  state.editingTurn = null;
  $('#edit-banner').hidden = true;
  return true;
}

async function openResume(query = '') {
  const search = el('input', { class: 'sessions-search', type: 'search', placeholder: 'Поиск по заголовку и тексту…', value: query });
  const list = el('div', { class: 'resume-list' });
  const render = async () => {
    const items = await api.sessions.list({ query: search.value });
    list.replaceChildren(
      ...(items.length
        ? items.slice(0, 30).map((item) =>
            el('button', {
              class: `session${item.id === state.sessionId ? ' active' : ''}`,
              type: 'button',
              onclick: async () => {
                modal.close();
                await loadSession(item.id);
                refreshSessions();
              },
            }, [
              el('span', { class: 'session-title', text: item.title || 'Без названия' }),
              el('span', { class: 'session-meta', text: `${fmtDate(item.updatedAt)} · ${shortPath(item.projectDir)} · запросов: ${item.count}` }),
              item.match ? el('span', { class: 'session-match', text: `…${item.match}…` }) : null,
            ]),
          )
        : [el('div', { class: 'sessions-empty', text: 'Ничего не найдено' })]),
    );
  };
  let timer = null;
  search.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(render, 200);
  });
  const modal = openModal({ title: 'Продолжить чат', body: [search, list] });
  modal.modal.classList.add('resume-modal');
  await render();
  search.focus();
}

/* ---------- чекпоинты и откат (CC6.1) ---------- */

async function refreshCheckpoints() {
  if (!state.sessionId) {
    state.checkpointTurns = new Set();
    return;
  }
  try {
    const turns = await api.chat.checkpoints(state.sessionId);
    state.checkpointTurns = new Set(turns.map((t) => t.turn));
  } catch {
    state.checkpointTurns = new Set();
  }
}

/* ---------- чаты: имя, копия, файл, точки отката (CC6.2, CC6.5, CC6.8, CC6.9, ADR 0073) ---------- */

/** `!команда`: чат создаётся, если его ещё нет; вывод появляется в ленте. */
async function runDirect(command) {
  const input = $('#input');
  if (!state.sessionId) {
    const created = await api.sessions.create({ title: 'Новый чат', model: state.model, projectDir: state.projectDir, permissionMode: state.permissionMode, kind: state.kind });
    state.sessionId = created?.id || null;
  }
  if (!state.sessionId) return toast('Не удалось создать чат', 'err');
  toast(`Выполняю: ${command}`);
  const r = await api.sessions.shell(state.sessionId, command);
  if (!r?.ok) return toast(r?.error || 'Команда не выполнена', 'err');
  input.value = '';
  autosize();
  await loadSession(state.sessionId);
  await refreshSessions();
}

async function applyRename(id, title) {
  const r = await api.sessions.rename(id, title);
  if (!r?.ok) return toast(r?.error || 'Не удалось переименовать', 'err');
  await refreshSessions();
}

function renameChat(id, current = '') {
  const input = el('input', { class: 'rename-input', value: current || '', maxlength: '80' });
  const save = async () => {
    const title = input.value.trim();
    if (!title) return;
    view.close();
    await applyRename(id, title);
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      save();
    }
  });
  const view = openModal({
    title: 'Переименовать чат',
    small: true,
    body: [field('Имя', input), el('p', { class: 'hint-text', text: 'Имя, данное вручную, автозаголовок не меняет.' })],
    footer: [el('button', { class: 'btn primary rename-save', type: 'button', text: 'Сохранить', onclick: save })],
  });
  setTimeout(() => input.select(), 0);
}

async function forkChat(id, upTo = null) {
  const r = await api.sessions.fork(id, upTo);
  if (!r?.ok) return toast(r?.error || 'Не удалось сделать копию', 'err');
  await refreshSessions();
  await loadSession(r.id);
  toast(`Копия: ${r.title}. Откат файлов из исходного чата здесь недоступен.`);
}

async function importChat() {
  const r = await api.sessions.importFile();
  if (r?.canceled) return;
  if (!r?.ok) return toast(r?.error || 'Не удалось открыть файл', 'err');
  await refreshSessions();
  await loadSession(r.id);
  toast(`Открыт чат: ${r.title}`);
}

/** Список точек отката (двойной Esc): ваши сообщения, правки файлов отмечены. */
function openRewindList() {
  if (!state.sessionId) return toast('В этом чате ещё нечего откатывать');
  const turns = state.messages.map((m, index) => ({ m, index })).filter(({ m }) => m.role === 'user');
  if (!turns.length) return toast('В этом чате ещё нечего откатывать');
  const view = openModal({
    title: 'Вернуться к сообщению',
    body: [
      el('p', { class: 'hint-text', text: 'Выберите сообщение: откатится диалог после него, а правки файлов — по вашему выбору на следующем шаге.' }),
      el(
        'div',
        { class: 'rewind-list' },
        turns
          .reverse()
          .map(({ m, index }) =>
            el('button', { class: 'btn ghost rewind-point', type: 'button', 'data-turn': String(index), onclick: () => { view.close(); openRewind(index); } }, [
              el('span', { text: `${state.checkpointTurns?.has(index) ? '✎ ' : ''}${String(m.display || m.content || '').replace(/\s+/g, ' ').slice(0, 120)}` }),
            ]),
          ),
      ),
    ],
  });
}

async function openRewind(turn) {
  const plan = await api.chat.rewindPlan(state.sessionId, turn);
  if (!plan?.ok) {
    toast(plan?.error || 'Откат недоступен', 'err');
    return;
  }
  const files = plan.files || [];
  const actionText = { restore: 'вернуть', delete: 'удалить (файла не было)', skip: 'пропустить' };
  const recommended = files.length ? 'both' : 'conversation';
  const run = async (mode) => {
    modal.close();
    const result = await api.chat.rewind(state.sessionId, turn, mode);
    if (!result?.ok) {
      toast(result?.error || 'Откат не выполнен', 'err');
      return;
    }
    if (mode !== 'code') {
      state.messages = result.messages || [];
      state.toolResults = {};
      for (const m of state.messages) {
        if (m.role === 'tool' && m.tool_call_id) state.toolResults[m.tool_call_id] = { ok: !String(m.content || '').startsWith('Ошибка'), content: m.content, diff: m.diff || null };
      }
      state.todos = todosFromHistory(state.messages);
      renderTodos();
      const input = $('#input');
      input.value = result.text || '';
      autosize();
      input.focus();
    }
    await refreshCheckpoints();
    renderAll();
    refreshContext();
    const parts = [];
    if (mode !== 'conversation') parts.push(`файлов возвращено: ${result.restored?.length || 0}`);
    if (mode !== 'code') parts.push('диалог возвращён к сообщению');
    if (result.failed?.length) parts.push(`не удалось: ${result.failed.map((f) => f.file).join(', ')}`);
    toast(`Откат: ${parts.join(' · ')}`, result.failed?.length ? 'err' : 'ok');
  };
  const option = (key, label, mode, hint, disabled = false) =>
    el(
      'button',
      {
        class: `btn approve-option${mode === recommended ? ' primary recommended' : ''}`,
        type: 'button',
        'data-mode': mode,
        disabled: disabled ? 'disabled' : null,
        onclick: () => run(mode),
      },
      [
        el('span', { class: 'approve-key', text: key }),
        el('span', { class: 'trust-option-text' }, [el('b', { text: label }), el('small', { text: hint })]),
        mode === recommended ? el('span', { class: 'recommended-badge', text: 'Рекомендуется' }) : null,
      ],
    );
  const modal = openModal({
    title: 'Вернуться к сообщению?',
    small: true,
    body: [
      el('div', { class: 'approve-args', text: plan.text }),
      files.length
        ? el('div', { class: 'rewind-files' }, [
            el('div', { class: 'docs-group-title', text: `Файлы (${files.length})` }),
            ...files.map((f) =>
              el('div', { class: 'rewind-file' }, [
                el('span', { class: 'suggest-path', text: f.file }),
                el('span', { class: 'hint-text', text: `${actionText[f.action] || f.action}${f.changed ? '' : ' · уже как было'}${f.reason ? ` · ${f.reason}` : ''}` }),
              ]),
            ),
          ])
        : el('p', { class: 'hint-text', text: 'После этого сообщения агент не правил файлы через write_file и edit_file.' }),
      el('p', {
        class: 'hint-text',
        text: `Диалог: сообщение и ${Math.max(0, plan.later - 1)} следующих уйдут из чата, текст вернётся в поле ввода. Изменения, сделанные командами run_shell, откат не возвращает.`,
      }),
    ],
    footer: [
      option('1', 'Код и диалог', 'both', 'файлы и чат — как до этого сообщения', !files.length),
      option('2', 'Только диалог', 'conversation', 'файлы остаются как есть'),
      option('3', 'Только код', 'code', 'чат остаётся, файлы — как до сообщения', !files.length),
    ],
  });
  modal.modal.classList.add('approve-modal', 'rewind-modal');
  modal.footEl.querySelector('.recommended')?.focus();
}

/* ---------- контекст, компакция, стоимость (CC5.1–CC5.5) ---------- */

function renderContextMeter() {
  const meter = $('#context-meter');
  if (!meter) return;
  const c = state.context;
  if (!c?.window || !c.used) {
    meter.hidden = true;
    return;
  }
  const pct = Math.min(100, Math.round((c.used / c.window) * 100));
  meter.hidden = false;
  meter.textContent = `контекст ${pct}%`;
  meter.className = `context-meter${pct >= 85 ? ' ctx-high' : pct >= 70 ? ' ctx-mid' : ''}`;
  meter.title = `${c.exact ? '' : '≈ '}${contextLabel(c.used)} из ${contextLabel(c.window)} токенов. С 80% ранняя часть диалога сжимается в сводку. /context — подробно`;
  renderStatusLine();
}

async function refreshContext() {
  if (!state.sessionId) {
    state.context = null;
    renderContextMeter();
    return;
  }
  try {
    const stats = await api.chat.context({ sessionId: state.sessionId, model: state.model });
    state.context = { used: stats.used, window: stats.window, exact: stats.exact };
  } catch {
    state.context = null;
  }
  renderContextMeter();
}

async function openContext() {
  const stats = await api.chat.context({ sessionId: state.sessionId, projectDir: state.projectDir, model: state.model });
  const max = Math.max(1, ...stats.parts.map((p) => p.tokens));
  const pct = Math.round((stats.used / stats.window) * 100);
  openModal({
    title: 'Контекст модели',
    body: [
      el('p', {
        text: `${stats.exact ? '' : '≈ '}${contextLabel(stats.used)} из ${contextLabel(stats.window)} токенов (${pct}%). ${stats.exact ? 'По данным провайдера за последний запрос и оценке новых сообщений.' : 'Оценка по размеру текста: провайдер ещё не прислал usage.'}`,
      }),
      el(
        'div',
        { class: 'context-parts' },
        stats.parts
          .filter((p) => p.tokens > 0)
          .map((p) =>
            el('div', { class: 'context-row' }, [
              el('span', { text: p.label }),
              el('span', { class: 'context-bar' }, [el('i', { style: `width:${Math.max(2, Math.round((p.tokens / max) * 100))}%` })]),
              el('span', { class: 'context-num', text: `≈ ${contextLabel(p.tokens)}` }),
            ]),
          ),
      ),
      el('p', { class: 'hint-text', text: 'С 80% ранняя часть диалога автоматически сжимается в сводку. Вручную — /compact [что сохранить].' }),
    ],
  });
}

async function compactNow(instructions = '') {
  if (state.running) {
    toast('Агент работает — сожмите контекст после ответа', 'err');
    return;
  }
  if (!state.sessionId) {
    toast('Нет чата для компакции', 'err');
    return;
  }
  setHint('Сжимаю контекст…');
  const result = await api.chat.compact(state.sessionId, instructions);
  setHint('');
  if (!result?.ok) {
    toast(result?.error || 'Компакция не удалась', 'err');
    return;
  }
  state.messages = result.messages;
  renderAll();
  await refreshContext();
  toast(`Контекст сжат: ${result.marker.messages} сообщений → сводка`, 'ok');
}

function setHint(text) {
  const hint = $('#composer-hint');
  if (hint) hint.textContent = text;
}

/** Цена модели за 1 млн токенов из настроек провайдера, если задана. */
function priceOf(modelKey) {
  const [providerId, ...rest] = String(modelKey || '').split('/');
  const id = rest.join('/');
  const provider = state.settings?.providers?.[providerId];
  return (provider?.models || []).find((m) => m.id === id)?.price || null;
}

/** Стоимость чата по ценам моделей: { total, priced, rows }. */
function sessionCost() {
  const byModel = new Map();
  for (const m of state.messages) {
    if (m.role !== 'assistant' || !m.usage) continue;
    const key = m.model ? (m.model.includes('/') ? m.model : `${String(state.model).split('/')[0]}/${m.model}`) : state.model;
    const row = byModel.get(key) || { input: 0, output: 0, cached: 0, steps: 0 };
    row.input += m.usage.input || 0;
    row.output += m.usage.output || 0;
    row.cached += m.usage.cached || 0;
    row.steps += 1;
    byModel.set(key, row);
  }
  let total = 0;
  let priced = true;
  const rows = [...byModel.entries()].map(([key, row]) => {
    const price = priceOf(key);
    const cost = price ? (row.input * price.input + row.output * (price.output || 0)) / 1e6 : null;
    if (cost == null) priced = false;
    else total += cost;
    return { key, row, cost };
  });
  return { total, priced, rows };
}

/* ---------- статусная строка (CC7.12, ADR 0074) ---------- */

const STATUS_ITEMS = [
  ['model', 'модель'],
  ['mode', 'режим'],
  ['branch', 'ветка git'],
  ['context', 'контекст %'],
  ['cost', 'стоимость'],
];
const STATUS_DEFAULT = ['model', 'mode', 'branch', 'cost'];

async function refreshBranch() {
  try {
    state.branch = state.projectDir ? (await api.git?.branch?.(state.projectDir)) || '' : '';
  } catch {
    state.branch = '';
  }
  renderStatusLine();
}

function renderStatusLine() {
  const line = document.querySelector('#statusline');
  if (!line) return;
  const items = Array.isArray(state.settings?.statusLine) ? state.settings.statusLine : STATUS_DEFAULT;
  const parts = [];
  for (const item of items) {
    if (item === 'model' && state.model) parts.push(['model', modelLabel(state.model)]);
    if (item === 'mode') {
      const mode = (state.permissionModes.length ? state.permissionModes : MODE_FALLBACK).find((m) => m.id === state.permissionMode);
      if (mode) parts.push(['mode', mode.label]);
    }
    if (item === 'branch' && state.branch) parts.push(['branch', `⎇ ${state.branch}`]);
    if (item === 'context' && state.context?.window && state.context.used) parts.push(['context', `контекст ${Math.min(100, Math.round((state.context.used / state.context.window) * 100))}%`]);
    if (item === 'cost') {
      const cost = sessionCost();
      if (cost.total) parts.push(['cost', `$${cost.total.toFixed(cost.total < 1 ? 4 : 2)}${cost.priced ? '' : '+'}`]);
    }
  }
  if (!parts.length) {
    line.textContent = 'Агент может менять файлы и запускать команды — с вашего подтверждения';
    return;
  }
  line.replaceChildren(...parts.flatMap(([key, text], i) => [i ? el('span', { class: 'status-sep', text: ' · ' }) : null, el('span', { class: `status-${key}`, text })]).filter(Boolean));
  line.title = 'Статусная строка — что показывать, задаётся в «Настройках»';
}

function openCost() {
  const { total, priced, rows: data } = sessionCost();
  const rows = data.map(({ key, row, cost }) =>
    el('div', { class: 'context-row' }, [
      el('span', { text: modelLabel(key) }),
      el('span', { class: 'context-num', text: `${row.steps} шагов · ↑${contextLabel(row.input)}${row.cached ? ` (кэш ${contextLabel(row.cached)})` : ''} ↓${contextLabel(row.output)}` }),
      el('span', { class: 'context-num', text: cost == null ? 'цена не задана' : `$${cost.toFixed(4)}` }),
    ]),
  );
  openModal({
    title: 'Токены и стоимость чата',
    body: [
      rows.length ? el('div', { class: 'context-parts' }, rows) : el('p', { text: 'Провайдер ещё не прислал данных о токенах для этого чата.' }),
      rows.length && total ? el('p', { text: `Итого: $${total.toFixed(4)}${priced ? '' : ' (без моделей без цены)'}` }) : null,
      el('p', { class: 'hint-text', text: 'Цена задаётся у модели провайдера: "price": { "input": 3, "output": 15 } — долларов за 1 млн токенов.' }),
    ],
  });
}

/* ---------- всплывающие подсказки ---------- */

const suggest = { kind: '', items: [], index: 0, token: null, timer: null };

/** Группы команд «/» (N9, ADR 0105). Свои команды проекта и пакетов — отдельно. */
const SLASH_GROUPS = {
  'Чат': ['compact', 'context', 'cost', 'clear', 'rename', 'fork', 'rewind', 'resume', 'export', 'import', 'help'],
  'Модель и режим': ['model', 'mode'],
  'Git': ['commit', 'review', 'security-review', 'pr', 'ship', 'mr', 'fix-ci', 'worktree', 'signoff'],
  'Проект': ['init', 'memory', 'agents', 'hooks', 'permissions', 'trash', 'projects', 'onboarding'],
  'Подключения': ['connectors', 'packages', 'schedule'],
  'Обслуживание': ['updates', 'cleanup', 'privacy'],
};
const SLASH_GROUP_ORDER = [...Object.keys(SLASH_GROUPS), 'Свои команды', 'Другое'];
function slashGroup(item) {
  if (item.source && item.source !== 'builtin') return 'Свои команды';
  return Object.keys(SLASH_GROUPS).find((g) => SLASH_GROUPS[g].includes(item.name)) || 'Другое';
}

function closeSuggest() {
  suggest.kind = '';
  suggest.items = [];
  const box = $('#suggest');
  if (box) box.hidden = true;
}

function renderSuggest() {
  const box = $('#suggest');
  if (!box) return;
  if (!suggest.items.length) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  let lastGroup = '';
  box.replaceChildren(
    ...suggest.items.flatMap((item, i) => {
      // Заголовок группы перед первой командой группы (только для «/»).
      const group = suggest.kind === 'slash' ? slashGroup(item) : '';
      const head = group && group !== lastGroup ? el('div', { class: 'suggest-group', text: group }) : null;
      lastGroup = group || lastGroup;
      return [head, el(
        'button',
        {
          class: `suggest-item${i === suggest.index ? ' active' : ''}`,
          type: 'button',
          onmousedown: (e) => {
            e.preventDefault();
            suggest.index = i;
            acceptSuggest(false);
          },
        },
        suggest.kind === 'slash'
          ? [
              el('code', { text: `/${item.name}` }),
              item.argumentHint ? el('span', { class: 'hint-text', text: item.argumentHint }) : null,
              el('span', { class: 'suggest-desc', text: item.description || '' }),
              item.source !== 'builtin' ? el('span', { class: 'suggest-source', text: { project: 'проект', global: 'глобальная', skill: 'навык', mcp: 'MCP' }[item.source] || '' }) : null,
            ]
          : [el('span', { class: 'suggest-path', text: item })],
      )].filter(Boolean);
    }),
  );
  box.querySelector('.suggest-item.active')?.scrollIntoView({ block: 'nearest' });
}

/** Что подсказывать по тексту до курсора: команду в начале строки или файл после @. */
async function updateSuggest() {
  const input = $('#input');
  const before = input.value.slice(0, input.selectionStart ?? input.value.length);
  const slash = /^\/(\S*)$/.exec(before);
  if (slash && !input.value.includes('\n')) {
    if (!state.commands) await loadCommands();
    const q = slash[1].toLowerCase();
    const list = (state.commands || []).filter((c) => c.name.toLowerCase().startsWith(q));
    const more = (state.commands || []).filter((c) => !c.name.toLowerCase().startsWith(q) && c.name.toLowerCase().includes(q));
    suggest.kind = 'slash';
    // Группы (N9): пустой «/» — все команды по группам, иначе совпадения; порядок групп
    // и стрелки совпадают, потому что список отсортирован по группе.
    const matched = q ? [...list, ...more].slice(0, 20) : state.commands || [];
    suggest.items = matched.map((c, i) => ({ c, i, g: SLASH_GROUP_ORDER.indexOf(slashGroup(c)) })).sort((a, b) => a.g - b.g || (q ? a.i - b.i : 0)).map((x) => x.c);
    suggest.index = 0;
    suggest.token = { start: 0, end: before.length };
    renderSuggest();
    return;
  }
  const mention = /(^|\s)@([^\s@]*)$/.exec(before);
  if (mention) {
    const query = mention[2];
    const start = before.length - query.length - 1;
    clearTimeout(suggest.timer);
    suggest.timer = setTimeout(async () => {
      const files = state.projectDir ? await api.files.search(state.projectDir, query).catch(() => []) : [];
      // Ресурсы MCP (CC9.3, ADR 0071): `@сервер:uri`.
      const q = query.toLowerCase();
      const resources = (await api.mcp.resources?.().catch(() => []) || [])
        .map((r) => `${r.server}:${r.uri}`)
        .filter((ref) => ref.toLowerCase().includes(q))
        .slice(0, 10);
      const items = [...files, ...resources];
      if (!items.length) return closeSuggest();
      // Курсор мог уйти, пока шёл поиск.
      const now = input.value.slice(0, input.selectionStart ?? input.value.length);
      if (!/(^|\s)@([^\s@]*)$/.test(now)) return;
      suggest.kind = 'mention';
      suggest.items = items;
      suggest.index = 0;
      suggest.token = { start, end: now.length };
      renderSuggest();
    }, 120);
    return;
  }
  closeSuggest();
}

/** Подставляет выбранное. Команда без аргументов по Enter выполняется сразу. */
function acceptSuggest(run) {
  const input = $('#input');
  const item = suggest.items[suggest.index];
  if (!item || !suggest.token) return;
  const { start, end } = suggest.token;
  if (suggest.kind === 'slash') {
    input.value = `/${item.name}${item.argumentHint ? ' ' : ''}${input.value.slice(end)}`;
    closeSuggest();
    autosize();
    input.focus();
    if (run && !item.argumentHint) send();
    return;
  }
  const insert = `@${item}${item.endsWith('/') ? '' : ' '}`;
  input.value = `${input.value.slice(0, start)}${insert}${input.value.slice(end)}`;
  const caret = start + insert.length;
  input.setSelectionRange(caret, caret);
  closeSuggest();
  autosize();
  input.focus();
  // Папка: сразу показать её содержимое.
  if (item.endsWith('/')) updateSuggest();
}

function onSuggestKey(event) {
  if (!suggest.items.length) return;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    const step = event.key === 'ArrowDown' ? 1 : -1;
    suggest.index = (suggest.index + step + suggest.items.length) % suggest.items.length;
    renderSuggest();
  } else if (event.key === 'Tab' && !event.shiftKey) {
    acceptSuggest(false);
  } else if (event.key === 'Enter' && !event.shiftKey) {
    acceptSuggest(true);
  } else if (event.key === 'Escape') {
    closeSuggest();
  } else {
    return;
  }
  event.preventDefault();
  event.stopImmediatePropagation();
}

/* ---------- очередь сообщений, задачи, клавиши (CC7.5, CC1.5, CC7.6) ---------- */

/** Сообщение во время работы агента уходит в очередь и встанет в историю перед следующим шагом. */
async function queueMessage() {
  const input = $('#input');
  const text = input.value.trim();
  if (!text) return;
  if (state.liveRuntimes.length) {
    toast('Внешний рантайм не принимает сообщения на ходу — дождитесь ответа', 'err');
    return;
  }
  if (state.attachments.length) toast('Вложения уйдут со следующим запросом, после ответа агента');
  const result = await api.chat.queue(text, text);
  if (result?.idle) {
    // Агент как раз закончил — отправляем обычным запросом.
    state.running = false;
    await send();
    return;
  }
  if (!result?.ok) {
    toast(result?.error || 'Сообщение не поставлено в очередь', 'err');
    return;
  }
  state.queue.push({ id: result.id, text });
  input.value = '';
  autosize();
  renderQueue();
}

function renderQueue() {
  const box = $('#queue');
  if (!box) return;
  box.hidden = !state.queue.length;
  box.replaceChildren(
    ...state.queue.map((item) =>
      el('div', { class: 'queue-item', title: 'Агент прочитает это перед следующим шагом' }, [
        el('span', { class: 'queue-label', text: 'в очереди' }),
        el('span', { class: 'queue-text', text: item.text }),
        el('button', {
          class: 'queue-remove',
          type: 'button',
          title: 'Убрать из очереди и вернуть в поле ввода',
          text: '✕',
          onclick: async () => {
            const result = await api.chat.unqueue(item.id);
            state.queue = state.queue.filter((q) => q.id !== item.id);
            if (result?.ok) {
              const input = $('#input');
              input.value = [item.text, input.value].filter(Boolean).join('\n');
              autosize();
            } else {
              toast(result?.error || 'Уже передано агенту');
            }
            renderQueue();
          },
        }),
      ]),
    ),
  );
}

/** Последний список задач из истории — при открытии чата. */
function todosFromHistory(messages) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const calls = messages[i]?.tool_calls || [];
    for (let j = calls.length - 1; j >= 0; j -= 1) {
      if (calls[j]?.function?.name !== 'todo_write') continue;
      try {
        const todos = JSON.parse(calls[j].function.arguments || '{}').todos;
        return Array.isArray(todos) ? todos : [];
      } catch {
        return [];
      }
    }
  }
  return [];
}

function renderTodos() {
  const box = $('#todos');
  if (!box) return;
  const todos = state.todos || [];
  box.hidden = !todos.length;
  if (!todos.length) {
    box.replaceChildren();
    return;
  }
  const done = todos.filter((t) => t.status === 'completed').length;
  const current = todos.find((t) => t.status === 'in_progress');
  const icon = { pending: '☐', in_progress: '◐', completed: '☑' };
  box.replaceChildren(
    el(
      'button',
      {
        class: 'todos-head',
        type: 'button',
        onclick: () => {
          state.todosCollapsed = !state.todosCollapsed;
          renderTodos();
        },
      },
      [
        el('span', { text: `Задачи агента: ${done} из ${todos.length}` }),
        // Текущий шаг виден и в свёрнутом списке (CW5.3).
        current ? el('span', { class: 'todos-current hint-text', text: `сейчас: ${current.activeForm || current.content}` }) : null,
        el('span', { class: 'hint-text', text: state.todosCollapsed ? '▸' : '▾' }),
      ],
    ),
    state.todosCollapsed
      ? null
      : el(
          'ul',
          { class: 'todos-list' },
          todos.map((t) =>
            el('li', { class: `todo todo-${t.status}` }, [
              el('span', { class: 'todo-icon', text: icon[t.status] || '☐' }),
              el('span', { text: t.status === 'in_progress' && t.activeForm ? t.activeForm : t.content }),
            ]),
          ),
        ),
  );
}

function stopRun() {
  if (state.liveRuntimes.length) api.runtimes.stop();
  else api.chat.stop();
}

/** Режимы по кругу для Shift+Tab: недоступные пропускаются, «Без вопросов» — с подтверждением. */
function nextMode() {
  const modes = (state.permissionModes.length ? state.permissionModes : MODE_FALLBACK).filter((m) => !m.disabled);
  const index = modes.findIndex((m) => m.id === state.permissionMode);
  return modes[(index + 1) % modes.length]?.id || 'manual';
}

/**
 * Горячие клавиши (CC7.6): Esc — остановить агента, Shift+Tab — следующий
 * режим, ↑ в пустом поле — вернуть последнее сообщение.
 */
document.addEventListener('keydown', (event) => {
  if (state.approval || state.question || document.querySelector('.modal-backdrop')) return;
  const input = $('#input');
  if (event.key === 'Escape' && state.running) {
    event.preventDefault();
    stopRun();
    return;
  }
  if (event.key === 'Escape' && state.editingTurn !== null) {
    event.preventDefault();
    cancelEdit();
    return;
  }
  // Двойной Esc (CC6.2): список точек отката.
  if (event.key === 'Escape') {
    const now = Date.now();
    if (state.lastEscape && now - state.lastEscape < 500) {
      state.lastEscape = 0;
      event.preventDefault();
      openRewindList();
      return;
    }
    state.lastEscape = now;
  }
  if (event.key === 'Tab' && event.shiftKey && (event.target === input || event.target === document.body)) {
    event.preventDefault();
    setPermissionMode(nextMode());
    return;
  }
  if (event.key === 'ArrowUp' && event.target === input && !input.value) {
    const last = [...state.messages].reverse().find((m) => m.role === 'user');
    if (last) {
      event.preventDefault();
      input.value = last.display || last.content || '';
      autosize();
    }
  }
});

/* ---------- события ---------- */

function handleEvent(event) {
  switch (event.type) {
    case 'delta':
      if (!state.live) state.live = { content: '', reasoning: '', tools: [] };
      state.live.content += event.text;
      scheduleRender();
      break;
    case 'reasoning':
      if (!state.live) state.live = { content: '', reasoning: '', tools: [] };
      state.live.reasoning += event.text;
      scheduleRender();
      break;
    case 'assistant':
      state.messages.push(event.message);
      state.live = { content: '', reasoning: '', tools: [] };
      scheduleRender();
      break;
    case 'tool_call':
      if (!state.live) state.live = { content: '', reasoning: '', tools: [] };
      state.live.tools.push({ id: event.id, name: event.name, args: safeJson(JSON.stringify(event.args)) });
      scheduleRender();
      break;
    case 'tool_result':
      state.toolResults[event.id] = { ok: event.ok, content: event.content, diff: event.diff || null };
      scheduleRender();
      break;
    case 'approval':
      askApproval(event);
      break;
    case 'question':
      openQuestion(event);
      break;
    case 'context':
      state.context = { used: event.used, window: event.window, exact: event.exact };
      renderContextMeter();
      break;
    case 'compact:start':
      setHint('Сжимаю контекст…');
      break;
    case 'compaction':
      state.messages.push(event.marker);
      setHint(state.running ? 'Агент работает · Enter — в очередь · Esc — остановить' : '');
      toast(`Контекст ${event.marker.auto ? 'автоматически ' : ''}сжат: ${event.marker.messages} сообщений → сводка`, 'ok');
      scheduleRender();
      break;
    case 'tool_progress': {
      const previous = state.liveOutput[event.id] || '';
      state.liveOutput[event.id] = (previous + event.text).slice(-20000);
      scheduleRender();
      break;
    }
    case 'todos':
      state.todos = event.todos || [];
      renderTodos();
      break;
    case 'queued:consumed': {
      const ids = new Set(event.ids || []);
      for (const item of state.queue.filter((q) => ids.has(q.id))) {
        state.messages.push({ role: 'user', content: item.text, display: item.text, queued: true });
      }
      state.queue = state.queue.filter((q) => !ids.has(q.id));
      renderQueue();
      scheduleRender();
      break;
    }
    case 'queued:returned': {
      // Агент закончил, не взяв сообщения: возвращаем их в поле ввода.
      const input = $('#input');
      const texts = (event.items || []).map((item) => item.text);
      state.queue = [];
      renderQueue();
      if (texts.length) {
        input.value = [...texts, input.value].filter(Boolean).join('\n');
        autosize();
        toast('Сообщения из очереди возвращены в поле ввода');
      }
      break;
    }
    case 'question:expired':
      state.question = null;
      toast('Вопрос агента остался без ответа — агент продолжил по рекомендации', 'err');
      renderAll();
      break;
    case 'mode:changed':
      refreshPermissionMode();
      break;
    case 'approval:expired':
      state.approvalOpen = false;
      state.approval = null;
      renderAll();
      toast('Подтверждение истекло — действие отменено', 'err');
      break;
    case 'notice':
      toast(event.text || '', event.level === 'warn' ? 'err' : 'ok');
      break;
    case 'review:start':
      toast(`Ревизор ${event.model || ''} проверяет ответ…`);
      break;
    case 'review:result':
      toast(
        event.verdict === 'approve'
          ? `Ревизор: принято${event.reason ? ` — ${event.reason}` : ''}`
          : `Ревизор: на доработку${event.reason ? ` — ${event.reason}` : ''}`,
        event.verdict === 'approve' ? 'ok' : 'err',
      );
      break;
    case 'done':
      refreshCheckpoints().then(() => renderAll());
      refreshResults(true);
      notify('Агент закончил', [...(event.messages || [])].reverse().find((m) => m.role === 'assistant' && m.content)?.content || '');
      state.messages = event.messages ? keepLocalCards(state.messages, event.messages) : state.messages;
      state.live = null;
      state.running = false;
      setRunning(false);
      renderAll();
      refreshSessions();
      break;
    case 'error':
      toast(event.message || 'Ошибка', 'err');
      state.live = null;
      state.running = false;
      setRunning(false);
      renderAll();
      refreshSessions();
      break;
    case 'scheduled:run':
      refreshSessions();
      break;
    case 'scheduled:open':
      if (event.sessionId) loadSession(event.sessionId);
      break;
    case 'saved':
      if (event.sessionId) state.sessionId = event.sessionId;
      refreshSessions();
      refreshBranch();
      break;
    case 'agent:background':
      // Фоновый субагент (CC8.6): старт и итог; итог уже в истории чата.
      if (event.done) {
        toast(`Фоновый субагент «${event.task?.description}»: ${event.task?.status}`, event.task?.status === 'ошибка' ? 'err' : 'ok');
        if (event.sessionId === state.sessionId && !state.running) loadSession(state.sessionId);
      } else {
        toast(`Субагент «${event.task?.description}» работает в фоне (${event.task?.id})`);
      }
      break;
    case 'memory:suggest':
      // «Запомнить?» (F4): плашка над полем ввода, без модального окна.
      if (event.sessionId === state.sessionId) showMemorySuggest(event.text);
      break;
    case 'title':
      // Автозаголовок от модели (CC6.8).
      refreshSessions();
      break;
    case 'runtime:start': {
      const id = event.runtimeId || '__single__';
      let live = state.liveRuntimes.find((item) => item.id === id);
      if (!live) {
        live = { id, name: event.name || 'Рантайм', output: '' };
        state.liveRuntimes.push(live);
      }
      live.name = event.name || live.name;
      scheduleRender();
      break;
    }
    case 'runtime:chunk': {
      const id = event.runtimeId || '__single__';
      const live = state.liveRuntimes.find((item) => item.id === id) || state.liveRuntimes[0];
      if (live) {
        live.output += event.text;
        scheduleRender();
      }
      break;
    }
    case 'runtime:exit': {
      const id = event.runtimeId || '__single__';
      const index = state.liveRuntimes.findIndex((item) => item.id === id);
      const live = index >= 0 ? state.liveRuntimes[index] : null;
      const name = event.name || live?.name || 'Рантайм';
      const output = event.output ?? live?.output ?? '';
      if (index >= 0) state.liveRuntimes.splice(index, 1);
      const remaining = event.pending ?? state.liveRuntimes.length;
      state.running = remaining > 0;
      setRunning(state.running);
      state.messages.push({ role: 'runtime', runtimeId: event.runtimeId || '', name, content: output, code: event.code });
      if (event.sessionId) state.sessionId = event.sessionId;
      if (event.error) toast(`${name}: ${event.error}`, 'err');
      renderAll();
      refreshSessions();
      break;
    }
    default:
      break;
  }
}

const RISK_LABEL = { low: 'Низкий риск', medium: 'Средний риск', high: 'Высокий риск' };
/** Аргументы инструмента по строкам: «поле: значение» — для превью отправки. */
function prettyArgs(raw) {
  try {
    const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!data || typeof data !== 'object') return String(raw);
    return Object.entries(data)
      .map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value, null, 2)}`)
      .join('\n');
  } catch {
    return String(raw);
  }
}

const CLASS_LABEL = {
  read: 'чтение',
  write: 'правка файла',
  delete: 'удаление (в корзину)',
  exec: 'команда',
  memory: 'память',
  network: 'сеть',
  send: 'отправка от вашего имени',
  external: 'внешний инструмент',
};

/** Diff правки: строки с подсветкой, счётчики +/−. */
function diffView(diff, { limit = 400 } = {}) {
  if (!diff?.lines?.length) return null;
  const rows = diff.lines.slice(0, limit).map((line) =>
    el('div', { class: `diff-row diff-${line.type === '+' ? 'add' : line.type === '-' ? 'del' : line.type === '@' ? 'hunk' : 'ctx'}` }, [
      el('span', { class: 'diff-sign', text: line.type === '@' ? '' : line.type }),
      el('span', { class: 'diff-text', text: line.text }),
    ]),
  );
  return el('div', { class: 'diff-view' }, [
    el('div', { class: 'diff-stats' }, [
      diff.created ? el('span', { text: 'новый файл · ' }) : null,
      el('span', { class: 'diff-plus', text: `+${diff.added}` }),
      el('span', { text: ' ' }),
      el('span', { class: 'diff-minus', text: `−${diff.removed}` }),
      diff.truncated ? el('span', { class: 'hint-text', text: ' · показано не всё' }) : null,
    ]),
    el('div', { class: 'diff-body' }, rows),
  ]);
}

/**
 * Запрос разрешения (ADR 0027, CC7.1) — карточкой в ленте. Три ответа, как в
 * Claude Code: 1 — да; 2 — да и не спрашивать (правило на чат или всегда);
 * 3 — нет, с пояснением для агента. Рекомендованный ответ подсвечен и в фокусе.
 */
function askApproval(event) {
  notify('Нужно разрешение', event.summary || event.tool || '');
  // Второй запрос не должен перекрывать первый: первый остался бы без ответа.
  if (state.approval) {
    api.chat.approve(event.id, false, { feedback: 'Предыдущий запрос ещё открыт.' });
    toast('Предыдущее подтверждение ещё открыто — новое действие отклонено', 'err');
    return;
  }
  state.approvalOpen = true;
  state.approval = { ...event, feedback: '', scope: 'session' };
  renderAll();
  setTimeout(() => document.querySelector('.approval-card .recommended')?.focus(), 0);
}

function answerApproval(allow, extra = {}) {
  const current = state.approval;
  if (!current) return;
  // Пояснение берём из поля: вставка и автозаполнение не всегда шлют input.
  const typed = document.querySelector('.approval-card .approve-feedback')?.value;
  if (!allow && typed !== undefined) extra = { ...extra, feedback: typed };
  state.approval = null;
  state.approvalOpen = false;
  api.chat.approve(current.id, allow, extra);
  renderAll();
}

function approvalCard() {
  const a = state.approval;
  const recommended = a.recommended === 'deny' ? 'deny' : 'allow';
  const suggestions = Array.isArray(a.suggestions) ? a.suggestions : [];
  const risk = a.risk || 'medium';
  const feedback = el('textarea', {
    class: 'approve-feedback',
    rows: '2',
    placeholder: 'Что сделать иначе (необязательно, уйдёт агенту при отказе)',
    oninput: (e) => {
      a.feedback = e.target.value;
    },
  });
  feedback.value = a.feedback || '';
  const scope = el('select', { class: 'approve-scope', onchange: (e) => (a.scope = e.target.value) }, [
    el('option', { value: 'session', text: 'в этом чате' }),
    el('option', { value: 'local', text: 'в этом проекте (только у меня)' }),
    el('option', { value: 'global', text: 'всегда (все чаты)' }),
  ]);
  scope.value = a.scope || 'session';
  const option = (key, label, kind, onclick) =>
    el(
      'button',
      { class: `btn approve-option${kind === recommended ? ' primary recommended' : ''}`, type: 'button', 'data-key': key, onclick },
      [
        el('span', { class: 'approve-key', text: key }),
        el('span', { text: label }),
        kind === recommended ? el('span', { class: 'recommended-badge', text: 'Рекомендуется' }) : null,
      ],
    );
  return el('div', { class: 'approval-card' }, [
    el('div', { class: 'question-head', text: 'Разрешить действие?' }),
    el('div', { class: 'approve-meta' }, [
      el('span', { class: `risk-badge risk-${risk}`, text: RISK_LABEL[risk] || risk }),
      el('span', { class: 'approve-class', text: CLASS_LABEL[a.cls] || a.cls || '' }),
      el('span', { class: 'hint-text', text: a.tool || a.name || '' }),
    ]),
    el('div', { class: 'approve-args', text: a.summary || '' }),
    diffView(a.diff),
    a.why
      ? el('p', {
          class: `hint-text approve-why${a.decisionSource === 'injection' ? ' approve-injection' : ''}`,
          text: `${a.decisionSource === 'injection' ? '⚠ Возможна атака через данные' : a.decisionSource === 'classifier' ? 'Авто спрашивает' : 'Почему спрашиваем'}: ${a.why}.`,
        })
      : null,
    a.rule ? el('p', { class: 'hint-text', text: `Сработало правило ask: ${a.rule}` }) : null,
    // Отправка (CW3.2): что уйдёт — сразу видно, не под спойлером.
    a.args && a.cls === 'send' ? el('div', { class: 'approve-send' }, [el('div', { class: 'approve-send-title', text: 'Будет отправлено:' }), el('pre', { class: 'approve-send-body', text: prettyArgs(a.args) })]) : null,
    a.args && a.cls === 'external'
      ? el('details', { class: 'approve-details' }, [el('summary', { text: 'Аргументы' }), el('pre', { text: a.args })])
      : null,
    feedback,
    el('div', { class: 'approve-actions' }, [
      option('1', 'Да', 'allow', () => answerApproval(true)),
      suggestions.length
        ? el('div', { class: 'approve-always' }, [
            option('2', `Да, и не спрашивать: ${suggestions.join(', ')}`, 'always', () =>
              answerApproval(true, { remember: a.scope || 'session', rules: suggestions }),
            ),
            scope,
          ])
        : null,
      option('3', 'Нет', 'deny', () => answerApproval(false, { feedback: a.feedback })),
    ]),
  ]);
}

/** Клавиши запроса разрешения: 1 — да, 2 — да и не спрашивать, 3/Esc — нет. */
document.addEventListener('keydown', (event) => {
  const a = state.approval;
  if (!a) return;
  const tag = event.target?.tagName || '';
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag) && event.key !== 'Escape') return;
  const suggestions = Array.isArray(a.suggestions) ? a.suggestions : [];
  if (event.key === '1') answerApproval(true);
  else if (event.key === '2' && suggestions.length) answerApproval(true, { remember: a.scope || 'session', rules: suggestions });
  else if (event.key === '3' || event.key === 'Escape') answerApproval(false, { feedback: a.feedback });
  else return;
  event.preventDefault();
  event.stopImmediatePropagation();
}, true);

/* ---------- настройки ---------- */

async function openSettings(initialTab = '') {
  const settings = state.settings;
  const temperature = el('input', { type: 'number', step: '0.1', min: '0', max: '2', value: settings.temperature });
  const maxIterations = el('input', { type: 'number', min: '1', max: '100', value: settings.maxIterations });
  // Запасная модель (ADR 0057): на неё агент переходит, если основная недоступна.
  // Git (ADR 0059): защищённые ветки и подпись коммитов.
  const protectedBranches = el('input', { class: 'protected-branches', placeholder: 'main, master (пусто — без защиты)', value: (settings.protectedBranches ?? ['main', 'master']).join(', ') });
  const gitAttribution = el('textarea', { class: 'git-attribution', rows: '2', placeholder: 'Подпись в коммитах агента, например: Co-Authored-By: MAI Code <ai@example.com>' });
  gitAttribution.value = settings.gitAttribution || '';
  const fallbackModel = el('input', { class: 'fallback-model', placeholder: 'провайдер/модель, например openai/gpt-5-mini', value: settings.fallbackModel || '' });
  // Модель для «Плана» (CC13.5): сильная думает, основная выполняет.
  const planModel = el('input', { class: 'plan-model', placeholder: 'провайдер/модель; пусто — та же, что у чата', value: settings.planModel || '' });
  const outside = el('input', { type: 'checkbox' });
  outside.checked = Boolean(settings.allowOutsideProject);
  // Браузер агента (CW4.1, CW4.2, ADR 0069): включение и сайты без вопросов / под запретом.
  const browserEnabled = el('input', { type: 'checkbox', class: 'browser-enabled' });
  browserEnabled.checked = settings.browserEnabled !== false;
  const browserAllow = el('input', { class: 'browser-allow', placeholder: 'например: wikipedia.org, docs.google.com', value: (settings.browserSites?.allow || []).join(', ') });
  const browserBlock = el('input', { class: 'browser-block', placeholder: 'например: mybank.ru', value: (settings.browserSites?.block || []).join(', ') });
  // Тема (CC7.16, ADR 0074).
  const theme = el('select', { class: 'theme-select' }, [['dark', 'Тёмная'], ['light', 'Светлая'], ['system', 'Как в системе']].map(([value, text]) => el('option', { value, text })));
  theme.value = ['dark', 'light', 'system'].includes(settings.theme) ? settings.theme : 'dark';
  // Статусная строка (CC7.12): что показывать.
  const statusOn = new Set(Array.isArray(settings.statusLine) ? settings.statusLine : STATUS_DEFAULT);
  const statusBoxes = STATUS_ITEMS.map(([key, label]) => {
    const box = el('input', { type: 'checkbox', class: 'statusline-item', 'data-item': key });
    box.checked = statusOn.has(key);
    return el('label', { class: 'hint-text' }, [box, ` ${label} `]);
  });
  // Уведомления (CW5.4).
  const NOTIFY_KINDS = [['done', 'агент закончил'], ['approval', 'нужно подтверждение'], ['question', 'агент спрашивает'], ['error', 'ошибка'], ['background', 'фоновый субагент'], ['scheduled', 'плановая задача']];
  const nset = settings.notifications || {};
  const kindBoxes = (cls, current, fallback) =>
    NOTIFY_KINDS.map(([key, label]) => {
      const box = el('input', { type: 'checkbox', class: cls, 'data-kind': key });
      box.checked = (Array.isArray(current) ? current : fallback).includes(key);
      return el('label', { class: 'hint-text' }, [box, ` ${label} `]);
    });
  const notifyOn = el('input', { type: 'checkbox', class: 'notify-enabled' });
  notifyOn.checked = nset.enabled !== false;
  const desktopKinds = kindBoxes('notify-desktop', nset.desktop, NOTIFY_KINDS.map(([k]) => k));
  // Каналы мессенджеров (CW5.4): Telegram, MAX, WhatsApp, Rocket.Chat, webhook.
  const channelsBox = el('div', { class: 'notify-channels' });
  const channelRows = [];
  const CHANNEL_FIELDS = {
    telegram: [['token', 'Токен бота (@BotFather)', true], ['chatId', 'chat_id (личка, группа или канал)']],
    max: [['token', 'Токен бота (business.max.ru)', true], ['chatId', 'chat_id или user_id'], ['target', 'Кому', false, [['chat', 'чат (chat_id)'], ['user', 'пользователь (user_id)']]], ['apiBase', 'Адрес API (пусто — platform-api2.max.ru)']],
    whatsapp: [['token', 'Токен WhatsApp Cloud API', true], ['phoneNumberId', 'Phone number ID отправителя'], ['to', 'Номер получателя, например 79001234567'], ['template', 'Шаблон (вне 24-часового окна; пусто — текст)'], ['lang', 'Язык шаблона, например ru']],
    rocketchat: [['url', 'Адрес входящего webhook Rocket.Chat', true]],
    webhook: [['url', 'Адрес webhook: Slack, Mattermost, Discord, Teams', true]],
  };
  const TYPE_LABELS = [['telegram', 'Telegram'], ['max', 'MAX'], ['whatsapp', 'WhatsApp'], ['rocketchat', 'Rocket.Chat'], ['webhook', 'Webhook (Slack, Mattermost, Discord, Teams)']];
  const addChannel = (raw = { type: 'telegram' }) => {
    const id = raw.id || `ch-${Math.random().toString(36).slice(2, 8)}`;
    const row = el('div', { class: 'notify-channel', 'data-id': id });
    const type = el('select', { class: 'channel-type' }, TYPE_LABELS.map(([v, t]) => el('option', { value: v, text: t })));
    type.value = raw.type || 'telegram';
    const enabled = el('input', { type: 'checkbox', class: 'channel-enabled' });
    enabled.checked = raw.enabled !== false;
    const kinds = kindBoxes('channel-kind', raw.kinds, ['done', 'error', 'scheduled']);
    const fieldsBox = el('div', { class: 'row channel-fields' });
    const inputs = {};
    const renderFields = () => {
      fieldsBox.replaceChildren(
        ...CHANNEL_FIELDS[type.value].map(([key, label, secret, options]) => {
          const input = options ? el('select', { 'data-field': key }, options.map(([v, t]) => el('option', { value: v, text: t }))) : el('input', { 'data-field': key, ...(secret ? { type: 'password', autocomplete: 'off' } : {}), placeholder: label });
          input.value = raw[key] ?? (options ? options[0][0] : '');
          inputs[key] = input;
          return field(label, input);
        }),
      );
    };
    type.addEventListener('change', () => {
      for (const k of Object.keys(inputs)) delete inputs[k];
      renderFields();
    });
    renderFields();
    const test = el('button', { class: 'btn ghost small channel-test', type: 'button', text: 'Проверить', title: 'Сначала сохраните настройки', onclick: async () => { const r = await api.notify?.test(id); toast(r?.channels?.[id] ? 'Доставлено' : `Не доставлено${r?.errors?.[0] ? `: ${r.errors[0]}` : ' — сохраните настройки и проверьте поля'}`, r?.channels?.[id] ? 'ok' : 'err'); } });
    const remove = el('button', { class: 'btn ghost small channel-remove', type: 'button', text: 'Удалить', onclick: () => { row.remove(); channelRows.splice(channelRows.indexOf(entry), 1); } });
    row.append(el('div', { class: 'row' }, [el('label', { class: 'hint-text' }, [enabled, ' ']), type, test, remove]), fieldsBox, el('div', { class: 'statusline-items' }, kinds));
    const entry = {
      id,
      value: () => {
        const out = { id, type: type.value, enabled: enabled.checked, kinds: checked(kinds) };
        for (const [k, input] of Object.entries(inputs)) out[k] = input.value.trim();
        return out;
      },
    };
    channelRows.push(entry);
    channelsBox.append(row);
  };
  for (const c of nset.channels || []) addChannel(c);
  // Старая настройка с одним webhook — каналом, чтобы её было видно и можно удалить.
  if (nset.webhookSet && !(nset.channels || []).some((c) => c.id === 'legacy')) addChannel({ id: 'legacy', type: 'webhook', url: '***', kinds: nset.webhook });
  const checked = (boxes) => boxes.map((l) => l.querySelector('input')).filter((b) => b.checked).map((b) => b.dataset.kind);
  // «Запомнить?» после прогона (F4).
  const suggestMem = el('input', { type: 'checkbox', class: 'suggest-memory' });
  suggestMem.checked = settings.suggestMemory !== false;
  // Инструкции других агентов (CC4.6).
  const compat = el('input', { type: 'checkbox', class: 'compat-instructions' });
  compat.checked = settings.compatInstructions !== false;
  // Чаты (CC6.8, CC6.9).
  const autoTitle = el('input', { type: 'checkbox', class: 'auto-title' });
  autoTitle.checked = settings.autoTitle !== false;
  const retention = el('input', { type: 'number', min: '0', max: '3650', class: 'session-retention', value: String(settings.sessionRetentionDays || 0) });
  const siteList = (input) => input.value.split(',').map((d) => d.trim()).filter(Boolean);
  const reviewerEnabled = el('input', { type: 'checkbox' });
  reviewerEnabled.checked = Boolean(settings.reviewer?.enabled);
  const reviewerModel = el('input', {
    value: settings.reviewer?.model || '',
    placeholder: 'провайдер/модель или пусто — модель агента',
  });
  const reviewerVerify = el('input', { type: 'checkbox', class: 'reviewer-verify' });
  reviewerVerify.checked = settings.reviewer?.verify !== false;
  const reviewerRounds = el('input', {
    type: 'number',
    min: '0',
    max: '5',
    value: settings.reviewer?.maxRounds ?? 2,
  });
  const guard = settings.guardrails || {};
  const guardEnabled = el('input', { type: 'checkbox' });
  guardEnabled.checked = guard.enabled !== false;
  const guardDangerous = el('input', { type: 'checkbox' });
  guardDangerous.checked = guard.blockDangerous !== false;
  const guardSecrets = el('input', { type: 'checkbox' });
  guardSecrets.checked = guard.protectSecrets !== false;
  const guardAllowSecrets = el('input', { type: 'checkbox' });
  guardAllowSecrets.checked = Boolean(guard.allowSecrets);
  const guardMaxLength = el('input', {
    type: 'number',
    min: '100',
    max: '20000',
    value: guard.maxCommandLength ?? 4000,
  });
  const guardExtra = el('textarea', {
    rows: '3',
    placeholder: 'Дополнительные запреты: по одному регулярному выражению в строке',
  });
  guardExtra.value = (guard.extraDeny || []).join('\n');
  // Песочница для команд агента (ADR 0040).
  const shellBox = settings.shellSandbox || {};
  // Фильтр секретов в запросах к модели (N3).
  const secretMode = el('select', { class: 'secret-filter-mode' }, [
    el('option', { value: 'mask', text: 'маскировать — модель видит [СКРЫТО:…] (рекомендуется)' }),
    el('option', { value: 'warn', text: 'предупреждать — отправлять как есть' }),
    el('option', { value: 'block', text: 'блокировать — не отправлять запрос' }),
    el('option', { value: 'off', text: 'выключен' }),
  ]);
  secretMode.value = settings.secretFilter || 'mask';
  // Оболочка команд агента (F26): auto — по ОС.
  const isWin = /Windows/i.test(navigator.userAgent);
  const shellKind = el('select', { class: 'shell-kind' }, [
    el('option', { value: 'auto', text: isWin ? 'авто — cmd.exe' : 'авто — $SHELL (bash/zsh) или sh' }),
    ...(isWin ? [el('option', { value: 'cmd', text: 'cmd.exe' }), el('option', { value: 'powershell', text: 'Windows PowerShell' })] : [el('option', { value: 'bash', text: 'bash' }), el('option', { value: 'zsh', text: 'zsh' }), el('option', { value: 'sh', text: 'sh' })]),
    el('option', { value: 'pwsh', text: 'PowerShell 7 (pwsh)' }),
  ]);
  shellKind.value = settings.shell || 'auto';
  const shellMode = el('select', { class: 'shell-sandbox-mode' }, [
    el('option', { value: 'off', text: 'выключена — команды на компьютере' }),
    el('option', { value: 'docker', text: 'всегда в Docker' }),
    el('option', { value: 'tasks', text: 'в Docker только в чатах «Задача»' }),
  ]);
  shellMode.value = ['docker', 'tasks'].includes(shellBox.mode) ? shellBox.mode : 'off';
  const shellImage = el('input', { class: 'shell-sandbox-image', value: shellBox.image || 'node:22-bookworm-slim' });
  const shellNetwork = el('select', { class: 'shell-sandbox-network' }, [
    el('option', { value: 'none', text: 'выключена' }),
    el('option', { value: 'bridge', text: 'включена' }),
  ]);
  shellNetwork.value = shellBox.network === 'bridge' ? 'bridge' : 'none';
  const shellHost = el('textarea', { rows: '2', class: 'shell-sandbox-host', placeholder: 'Команды на хосте, по маске в строке: git *' });
  // Поиск в интернете (ADR 0056).
  const web = settings.webSearch || {};
  const webProvider = el('select', { class: 'web-provider' }, [
    el('option', { value: 'duckduckgo', text: 'DuckDuckGo (без ключа)' }),
    el('option', { value: 'searxng', text: 'SearXNG (свой адрес)' }),
    el('option', { value: 'brave', text: 'Brave Search (ключ)' }),
  ]);
  webProvider.value = web.provider || 'duckduckgo';
  const webUrl = el('input', { class: 'web-url', placeholder: 'https://searx.example.org', value: web.url || '' });
  const webKey = el('input', { class: 'web-key', type: 'password', placeholder: web.apiKeySet ? 'ключ сохранён' : 'ключ Brave Search', value: web.apiKeySet ? '***' : '' });
  const webPrivate = el('input', { type: 'checkbox', class: 'web-private' });
  webPrivate.checked = Boolean(web.allowPrivate);
  shellHost.value = (shellBox.hostCommands || []).join('\n');
  const telemetry = settings.telemetry || {};
  const telemetryEnabled = el('input', { type: 'checkbox' });
  telemetryEnabled.checked = Boolean(telemetry.enabled);
  const telemetryEndpoint = el('input', {
    value: telemetry.endpoint || 'http://127.0.0.1:4318',
    placeholder: 'http://127.0.0.1:4318',
  });
  const mas = settings.mas || {};
  const masEnabled = el('input', { type: 'checkbox' });
  masEnabled.checked = mas.enabled !== false;
  const masUrl = el('input', {
    value: mas.url || 'http://127.0.0.1:8765',
    placeholder: 'http://127.0.0.1:8765',
  });
  const masModel = el('input', {
    value: mas.model || 'gigaam-v3-e2e-ctc',
    placeholder: 'gigaam-v3-e2e-ctc',
  });
  const masToken = el('input', {
    value: '',
    placeholder: mas.tokenSet ? 'токен сохранён — оставьте пусто' : 'автоматически из %APPDATA%\\MAS\\data\\api-token',
  });
  // Движок голосового ввода (F18): MAS локально или провайдер.
  const voiceSettings = settings.voice || {};
  const voiceEngine = el('select', { class: 'voice-engine' }, [
    el('option', { value: 'mas', text: 'MAS — локально, запись не покидает компьютер' }),
    el('option', { value: 'provider', text: 'Провайдер — audio/transcriptions (Whisper и др.)' }),
  ]);
  voiceEngine.value = voiceSettings.engine === 'provider' ? 'provider' : 'mas';
  const voiceModel = el('input', { class: 'voice-model', value: voiceSettings.model || '', placeholder: 'openai/whisper-1' });
  const voiceLanguage = el('input', { class: 'voice-language', value: voiceSettings.language || 'ru', placeholder: 'ru' });
  const masCheck = el('button', {
    class: 'btn',
    type: 'button',
    text: 'Проверить связь',
    onclick: async () => {
      const status = await api.mas.status();
      if (status.ok) toast(`MAS ${status.version}: связь есть, модель ${status.model}`, 'ok');
      else toast(status.error || 'MAS недоступен', 'error');
    },
  });

  const ocr = settings.ocr || {};
  const ocrEnabled = el('input', { type: 'checkbox' });
  ocrEnabled.checked = ocr.enabled !== false;
  const ocrEngine = el('select', {}, [
    el('option', { value: 'auto', text: 'Авто — локальный движок, сеть последней' }),
    el('option', { value: 'winrt', text: 'Windows (WinRT) — офлайн' }),
    el('option', { value: 'vision', text: 'macOS Vision — офлайн' }),
    el('option', { value: 'tesseract', text: 'tesseract — офлайн, нужен в PATH' }),
    el('option', { value: 'mai', text: 'Шлюз MAI — сеть, расход токенов' }),
  ]);
  ocrEngine.value = ocr.engine || 'auto';
  const ocrLanguage = el('input', { value: ocr.language || 'ru', placeholder: 'ru' });
  const ocrCheck = el('button', {
    class: 'btn',
    type: 'button',
    text: 'Проверить движки',
    onclick: async () => {
      const status = await api.ocr.status({ force: true });
      if (!status.ok) {
        toast(status.error || 'OCR недоступен', 'error');
        return;
      }
      const ready = Object.entries(status.engines || {})
        .filter(([, info]) => info.available)
        .map(([id]) => id);
      if (ready.length) {
        toast(`OCR: доступны ${ready.join(', ')}. Выбран ${status.preferred || 'нет'}`, 'ok');
      } else {
        toast('OCR: ни один движок не доступен', 'error');
      }
    },
  });
  // Вкладка «Обслуживание» (N9): обновления и место — с кнопками /updates и /cleanup.
  const maintenanceBox = el('div', { class: 'settings-maintenance' }, [el('p', { class: 'hint-text', text: 'Загружаю…' })]);
  (async () => {
    const [report, plan] = await Promise.all([api.updates?.last().catch(() => null), api.cleanup?.plan().catch(() => null)]);
    const c = report?.counts || {};
    maintenanceBox.replaceChildren(
      el('div', { class: 'docs-group-title', text: 'Обновления' }),
      el('p', { class: 'hint-text', text: report ? `Проверено ${new Date(report.at).toLocaleString()}: высокий риск ${c.high || 0}, средний ${c.medium || 0}, низкий ${c.low || 0}. MAI проверяет раз в сутки.` : 'Ещё не проверялось — MAI проверит в фоне или нажмите «Обновления».' }),
      el('div', { class: 'row' }, [el('button', { class: 'btn settings-updates', type: 'button', text: 'Обновления (/updates)', onclick: () => { modal.close(); openUpdates(); } })]),
      el('div', { class: 'docs-group-title', text: 'Место на диске' }),
      el('p', { class: 'hint-text', text: plan ? `${plan.bytes ? `Можно освободить ${fmtBytes(plan.bytes)}` : 'Удалять нечего'}${plan.stable ? '' : '; старые копии навыков удалятся, когда версия поработает несколько дней'}.` : '—' }),
      el('div', { class: 'row' }, [el('button', { class: 'btn settings-cleanup', type: 'button', text: 'Освободить место (/cleanup)', onclick: () => { modal.close(); openCleanup(); } })]),
    );
  })();
  const modal = openModal({
    title: 'Настройки',
    // Вкладки (N9, ADR 0105): метки делят тело окна на разделы, поля и сохранение — прежние.
    body: [
      el('div', { class: 'settings-tab-mark', 'data-tab': 'Основное' }),
      el('div', { class: 'row' }, [
        field('Температура', temperature),
        field('Максимум шагов агента', maxIterations),
        field('Запасная модель', fallbackModel),
        field('Модель для «Плана»', planModel),
        field('Тема', theme),
        field('Защищённые ветки (пуш запрещён)', protectedBranches),
        field('Подпись в коммитах (/commit)', gitAttribution),
      ]),
      el('label', { class: 'field' }, [
        el('span', { text: 'Доступ к файлам вне проекта' }),
        el('label', { class: 'hint-text' }, [outside, ' разрешить абсолютные пути вне папки проекта']),
      ]),
      el('div', { class: 'field' }, [el('span', { text: 'Статусная строка под полем ввода' }), el('div', { class: 'statusline-items' }, statusBoxes)]),
      el('div', { class: 'settings-tab-mark', 'data-tab': 'Уведомления' }),
      el('div', { class: 'field' }, [
        el('span', { text: 'Уведомления' }),
        el('label', { class: 'hint-text' }, [notifyOn, ' на рабочем столе, когда окно MAI не в фокусе:']),
        el('div', { class: 'statusline-items' }, desktopKinds),
      ]),
      el('p', { class: 'hint-text', text: 'Мессенджеры: в канал уходит только заголовок и суть, без файлов. Токены хранятся зашифрованными; каналы задаёт администратор.' }),
      channelsBox,
      el('div', { class: 'row' }, [
        el('button', { class: 'btn ghost small channel-add', type: 'button', text: '＋ Канал', onclick: () => addChannel() }),
        el('button', { class: 'btn ghost small notify-test', type: 'button', text: 'Проверить на рабочем столе', onclick: async () => { const r = await api.notify?.test(); toast(r?.desktop ? 'Показано на рабочем столе' : 'Не показано — уведомления выключены в системе?', r?.desktop ? 'ok' : 'err'); } }),
      ]),
      el('div', { class: 'settings-tab-mark', 'data-tab': 'Основное' }),
      el('label', { class: 'field' }, [
        el('span', { text: 'Инструкции других агентов' }),
        el('label', { class: 'hint-text' }, [compat, ' читать также CLAUDE.md, GEMINI.md, правила Cursor и Copilot (повторы AGENTS.md пропускаются)']),
        el('label', { class: 'hint-text' }, [suggestMem, ' после работы с правками предлагать «Запомнить?» урок в память (один короткий запрос к модели)']),
      ]),
      el('label', { class: 'field' }, [
        el('span', { text: 'Чаты' }),
        el('label', { class: 'hint-text' }, [autoTitle, ' название чата придумывает модель после первого ответа (переименованные вручную не трогает)']),
      ]),
      el('div', { class: 'row' }, [field('Хранить чаты, дней (0 — всегда; старые удаляются при запуске)', retention)]),
      el('div', { class: 'settings-tab-mark', 'data-tab': 'Агент и браузер' }),
      el('label', { class: 'field' }, [
        el('span', { text: 'Браузер агента' }),
        el('label', { class: 'hint-text' }, [browserEnabled, ' агент может открывать сайты в своём окне, нажимать и заполнять формы (пароли и оплату — только вы)']),
      ]),
      el('div', { class: 'row' }, [
        field('Сайты без вопросов (и поддомены)', browserAllow),
        field('Сайты под запретом', browserBlock),
      ]),
      el('div', { class: 'settings-tab-mark', 'data-tab': 'Основное' }),
      el('label', { class: 'field' }, [
        el('span', { text: 'Ревизор: вторая модель проверяет ответ' }),
        el('label', { class: 'hint-text' }, [reviewerEnabled, ' включить approve/revise']),
        el('label', { class: 'hint-text' }, [reviewerVerify, ' если агент менял файлы — ревизор сам их читает (только чтение)']),
      ]),
      el('div', { class: 'row' }, [
        field('Модель ревизора', reviewerModel),
        field('Раундов доработки', reviewerRounds),
      ]),
      el('div', { class: 'settings-tab-mark', 'data-tab': 'Безопасность' }),
      el('div', { class: 'docs-group-title', text: 'Ключи и токены' }),
      el('p', {
        class: `hint-text secrets-${settings.secretsProtection || 'none'}`,
        text:
          settings.secretsProtection === 'os'
            ? 'Ключи провайдеров, токены Vault и MAS зашифрованы хранилищем ОС: в settings.json их не прочитать.'
            : settings.secretsProtection === 'weak'
              ? 'Хранилище ключей ОС недоступно (Linux без keyring): ключи зашифрованы без ключа ОС — это слабая защита.'
              : 'Хранилище ключей ОС недоступно: ключи лежат в settings.json открытым текстом.',
      }),
      settings.secretsUnreadable?.length
        ? el('p', {
            class: 'hint-text secrets-none',
            text: `Не удалось расшифровать: ${settings.secretsUnreadable.join(', ')}. Ключи на диске сохранены; введите их заново, если хранилище ОС сменилось.`,
          })
        : null,
      el('div', { class: 'docs-group-title', text: 'Доверие к папкам' }),
      trustSettingsBlock(),
      el('div', { class: 'docs-group-title', text: 'Guardrails' }),
      el('label', { class: 'hint-text' }, [guardEnabled, ' включить guardrails для встроенного агента']),
      el('label', { class: 'hint-text' }, [guardDangerous, ' блокировать разрушительные команды (rm -rf /, format, pipe-to-shell и т. п.)']),
      el('label', { class: 'hint-text' }, [guardSecrets, ' защищать секретные файлы (.env, ключи, .ssh, .npmrc)']),
      el('label', { class: 'hint-text' }, [guardAllowSecrets, ' разрешить доступ к секретам (осторожно)']),
      el('div', { class: 'row' }, [
        field('Максимальная длина команды', guardMaxLength),
        field('Дополнительные запреты', guardExtra),
      ]),
      el('p', {
        class: 'hint-text',
        text: 'Guardrails не заменяют песочницу: внешние рантаймы запускаются как отдельные процессы/контейнеры и не проходят эти проверки.',
      }),
      el('div', { class: 'settings-tab-mark', 'data-tab': 'Агент и браузер' }),
      el('div', { class: 'docs-group-title', text: 'Команды агента' }),
      field('Оболочка run_shell на компьютере', shellKind),
      field('Песочница run_shell (проект в /workspace, папки чата в /mnt, без лишних прав)', shellMode),
      el('div', { class: 'row' }, [field('Образ', shellImage), field('Сеть в контейнере', shellNetwork)]),
      field('На хосте (маски)', shellHost),
      el('p', {
        class: 'hint-text',
        text: 'Команда в контейнере — Linux (sh), даже на Windows. Если Docker не запущен, команда не выполнится на хосте молча — агент получит ошибку. Правки файлов проекта из контейнера видны сразу.',
      }),
      el('div', { class: 'docs-group-title', text: 'Поиск в интернете' }),
      el('div', { class: 'row' }, [field('Поисковик', webProvider), field('Адрес SearXNG', webUrl), field('Ключ', webKey)]),
      el('label', { class: 'hint-text' }, [webPrivate, ' разрешить web_fetch адреса локальной сети (localhost, 192.168.*) — осторожно']),
      el('div', { class: 'settings-tab-mark', 'data-tab': 'Данные и приватность' }),
      el('div', { class: 'docs-group-title', text: 'Куда уходят данные' }),
      el('div', { class: 'row' }, [el('button', { class: 'btn settings-privacy', type: 'button', text: 'Открыть отчёт (/privacy)', onclick: () => { modal.close(); openPrivacy(); } })]),
      field('Секреты в запросах к модели (ключи, токены, пароли, номера карт)', secretMode),
      el('div', { class: 'docs-group-title', text: 'OpenTelemetry' }),
      el('label', { class: 'hint-text' }, [telemetryEnabled, ' отправлять логи и трейсы в OTLP-коллектор']),
      field('OTLP HTTP endpoint', telemetryEndpoint),
      el('p', {
        class: 'hint-text',
        text: 'Локальный стек: npm run obs:up. Grafana — http://localhost:3001, Tempo/Loki — 72 часа.',
      }),
      el('div', { class: 'settings-tab-mark', 'data-tab': 'Голос и OCR' }),
      el('div', { class: 'docs-group-title', text: 'Голос — распознавание речи' }),
      el('div', { class: 'row' }, [field('Движок', voiceEngine), field('Модель провайдера', voiceModel), field('Язык', voiceLanguage)]),
      el('p', {
        class: 'hint-text',
        text: 'Провайдер: модель вида «провайдер/модель» (например, openai/whisper-1); запись уходит этому провайдеру. MAS ниже — локальный движок.',
      }),
      el('label', { class: 'hint-text' }, [masEnabled, ' кнопка микрофона отправляет запись в локальный MAS']),
      el('div', { class: 'row' }, [field('Адрес MAS', masUrl), field('Модель', masModel)]),
      el('div', { class: 'row' }, [field('Токен', masToken), masCheck]),
      el('p', {
        class: 'hint-text',
        text: 'MAS слушает только 127.0.0.1. Токен лежит в %APPDATA%\\MAS\\data\\api-token и подхватывается сам.',
      }),
      el('div', { class: 'docs-group-title', text: 'OCR — текст на изображениях' }),
      el('label', { class: 'hint-text' }, [ocrEnabled, ' кнопка «текст» у изображения распознаёт его']),
      el('div', { class: 'row' }, [field('Движок', ocrEngine), field('Язык', ocrLanguage)]),
      el('div', { class: 'row' }, [ocrCheck]),
      el('p', {
        class: 'hint-text',
        text: 'Локальные движки не отправляют изображение в сеть. Шлюз MAI отправляет и расходует токены.',
      }),
      el('div', { class: 'settings-tab-mark', 'data-tab': 'Основное' }),
      el('p', {
        class: 'hint-text',
        text: 'Провайдеры и ключи — «Кто выполняет ▾» → «Провайдеры и ключи…». Настройки лежат в %APPDATA%\\mai-code\\settings.json',
      }),
      el('div', { class: 'settings-tab-mark', 'data-tab': 'Обслуживание' }),
      maintenanceBox,
      el('div', { class: 'settings-tab-mark', 'data-tab': 'Доступ' }),
      el('p', { class: 'hint-text', text: 'Режим интерфейса (admin/guest), вход через Keycloak и корпоративный режим.' }),
      el('div', { class: 'row' }, [el('button', { class: 'btn settings-auth', type: 'button', text: 'Доступ и роли…', onclick: () => { modal.close(); openAuth(); } })]),
    ],
    footer: [
      el('button', {
        class: 'btn',
        type: 'button',
        text: 'Отмена',
        onclick: () => modal.close(),
      }),
      el('button', {
        class: 'btn primary',
        type: 'button',
        text: 'Сохранить',
        onclick: async () => {
          state.settings = await api.settings.save({
            temperature: Number(temperature.value),
            maxIterations: Number(maxIterations.value),
            fallbackModel: fallbackModel.value.trim(),
            planModel: planModel.value.trim(),
            protectedBranches: protectedBranches.value.split(',').map((b) => b.trim()).filter(Boolean),
            gitAttribution: gitAttribution.value.trim(),
            allowOutsideProject: outside.checked,
            browserEnabled: browserEnabled.checked,
            autoTitle: autoTitle.checked,
            compatInstructions: compat.checked,
            suggestMemory: suggestMem.checked,
            notifications: { enabled: notifyOn.checked, desktop: checked(desktopKinds), channels: channelRows.map((r) => r.value()), webhookUrl: '', webhook: [] },
            theme: theme.value,
            statusLine: STATUS_ITEMS.map(([key]) => key).filter((key) => statusBoxes.some((l) => l.querySelector(`[data-item=${key}]`)?.checked)),
            sessionRetentionDays: Math.max(0, Math.min(3650, Math.round(Number(retention.value) || 0))),
            browserSites: { allow: siteList(browserAllow), block: siteList(browserBlock) },
            reviewer: {
              enabled: reviewerEnabled.checked,
              model: reviewerModel.value.trim(),
              maxRounds: Math.max(0, Math.min(5, Number(reviewerRounds.value || 0))),
              verify: reviewerVerify.checked,
            },
            guardrails: {
              enabled: guardEnabled.checked,
              blockDangerous: guardDangerous.checked,
              protectSecrets: guardSecrets.checked,
              allowSecrets: guardAllowSecrets.checked,
              maxCommandLength: Math.max(100, Math.min(20000, Number(guardMaxLength.value || 4000))),
              extraDeny: guardExtra.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
            },
            webSearch: { provider: webProvider.value, url: webUrl.value.trim(), apiKey: webKey.value, allowPrivate: webPrivate.checked },
            shell: shellKind.value || 'auto',
            secretFilter: secretMode.value || 'mask',
            shellSandbox: {
              mode: shellMode.value,
              image: shellImage.value.trim(),
              network: shellNetwork.value,
              hostCommands: shellHost.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
            },
            telemetry: {
              enabled: telemetryEnabled.checked,
              endpoint: telemetryEndpoint.value.trim() || 'http://127.0.0.1:4318',
              serviceName: 'mai-code',
            },
            voice: { engine: voiceEngine.value, model: voiceModel.value.trim(), language: voiceLanguage.value.trim() || 'ru' },
            mas: {
              enabled: masEnabled.checked,
              url: masUrl.value.trim() || 'http://127.0.0.1:8765',
              model: masModel.value.trim() || 'gigaam-v3-e2e-ctc',
              // Пустое поле значит «оставить прежний токен»: иначе сохранение
              // настроек стирало токен удалённого MAS.
              token: masToken.value.trim() || String(mas.token || ''),
            },
            ocr: {
              enabled: ocrEnabled.checked,
              engine: ocrEngine.value || 'auto',
              language: ocrLanguage.value.trim() || 'ru',
            },
          });
          updateChrome();
          modal.close();
          toast('Настройки сохранены', 'ok');
        },
      }),
    ],
  });
  tabifySettings(modal, initialTab);
}

/* ---------- AGENTS.md ---------- */

async function openAgents() {
  if (!state.projectDir) return toast('Сначала выберите папку проекта', 'err');
  const data = await api.agents.read(state.projectDir);
  const projectArea = el('textarea', { rows: '12', placeholder: 'Инструкции для этого проекта…' });
  projectArea.value = data.project;
  const globalArea = el('textarea', { rows: '8', placeholder: 'Глобальные инструкции для всех проектов…' });
  globalArea.value = data.global;

  const modal = openModal({
    title: 'AGENTS.md',
    body: [
      el('p', { class: 'hint-text', text: data.projectFile }),
      projectArea,
      el('p', { class: 'hint-text', text: data.globalFile }),
      globalArea,
    ],
    footer: [
      el('button', {
        class: 'btn',
        type: 'button',
        text: 'Открыть папку',
        onclick: () => api.showItem(data.projectFile),
      }),
      el('button', {
        class: 'btn primary',
        type: 'button',
        text: 'Сохранить',
        onclick: async () => {
          await api.agents.write(data.projectFile, projectArea.value);
          await api.agents.write(data.globalFile, globalArea.value);
          modal.close();
          toast('AGENTS.md сохранён', 'ok');
        },
      }),
    ],
  });
}

/* ---------- память ---------- */

async function openMemory() {
  if (!state.projectDir) return toast('Сначала выберите папку проекта', 'err');
  const data = await api.memory.read(state.projectDir);
  const versions = data.versions || {};

  const projectArea = el('textarea', { rows: '12', placeholder: 'Уроки и решения этого проекта…' });
  projectArea.value = data.project;
  const globalArea = el('textarea', { rows: '8', placeholder: 'Общие уроки для всех проектов…' });
  globalArea.value = data.global;
  // Индикатор: сколько памяти попадает в промпт (CC4.5).
  const meter = (area, scope) => {
    const limit = data.limits?.[scope]?.limit || (scope === 'project' ? 12000 : 6000);
    const node = el('p', { class: `hint-text memory-meter memory-meter-${scope}` });
    const update = () => {
      const size = area.value.trim().length;
      node.textContent = size > limit ? `⚠ ${size} символов из ${limit}: агент видит в промпте только первые ${limit}, остальное — по запросу memory_read. Сократите или перенесите в AGENTS.md.` : `${size} из ${limit} символов в промпте`;
      node.classList.toggle('over', size > limit);
    };
    area.addEventListener('input', update);
    update();
    return node;
  };
  const projectMeter = meter(projectArea, 'project');
  const globalMeter = meter(globalArea, 'global');

  const historyTitle = el('p', { class: 'hint-text', text: 'История версий: проект' });
  const historyBox = el('div', { class: 'list' });

  const renderHistory = (scope) => {
    historyTitle.textContent = `История версий: ${scope === 'project' ? 'проект' : 'глобальная'}`;
    historyBox.replaceChildren();
    const items = versions[scope] || [];
    if (!items.length) {
      historyBox.append(el('p', { class: 'hint-text', text: 'Версий пока нет: первая появится после сохранения.' }));
      return;
    }
    for (const version of [...items].reverse()) {
      historyBox.append(
        el('div', { class: 'list-item' }, [
          el('div', {}, [
            el('div', { class: 'title', text: `v${version.version}${version.current ? ' · текущая' : ''}` }),
            el('div', {
              class: 'sub',
              text: `${fmtDate(version.at)} · ${version.size} Б · ${version.note || 'без пометки'}`,
            }),
          ]),
          el('div', { class: 'actions' }, [
            el('button', {
              class: 'btn ghost',
              type: 'button',
              text: 'Показать',
              onclick: async () => {
                try {
                  const text = await api.memory.version({ projectDir: state.projectDir, scope, version: version.version });
                  (scope === 'project' ? projectArea : globalArea).value = text;
                  toast(`Версия ${version.version} загружена в поле`, 'ok');
                } catch (err) {
                  toast(`Память: ${err.message}`, 'err');
                }
              },
            }),
            el('button', {
              class: 'btn ghost',
              type: 'button',
              text: 'Откатить',
              onclick: async () => {
                try {
                  await api.memory.restore({ projectDir: state.projectDir, scope, version: version.version });
                  modal.close();
                  toast(`Память откатана к версии ${version.version}`, 'ok');
                  openMemory();
                } catch (err) {
                  toast(`Память: ${err.message}`, 'err');
                }
              },
            }),
          ]),
        ]),
      );
    }
  };

  const modal = openModal({
    title: 'Память (memory.md)',
    body: [
      el('p', {
        class: 'hint-text',
        text: 'Память подмешивается в системный промпт: сначала глобальная, затем проектная. Пишите только подтверждённые уроки.',
      }),
      el('p', { class: 'hint-text', text: data.projectFile }),
      projectArea,
      projectMeter,
      el('p', { class: 'hint-text', text: data.globalFile }),
      globalArea,
      globalMeter,
      el('hr', { style: 'border:0;border-top:1px solid var(--border-soft)' }),
      el('div', { class: 'row' }, [
        el('button', { class: 'btn ghost', type: 'button', text: 'Версии проекта', onclick: () => renderHistory('project') }),
        el('button', { class: 'btn ghost', type: 'button', text: 'Версии глобальной', onclick: () => renderHistory('global') }),
      ]),
      historyTitle,
      historyBox,
    ],
    footer: [
      el('button', {
        class: 'btn',
        type: 'button',
        text: 'Открыть папку',
        onclick: () => api.showItem(data.projectFile),
      }),
      el('button', {
        class: 'btn primary',
        type: 'button',
        text: 'Сохранить',
        onclick: async () => {
          try {
            const project = await api.memory.save({
              projectDir: state.projectDir,
              scope: 'project',
              content: projectArea.value,
            });
            const globalResult = await api.memory.save({
              projectDir: state.projectDir,
              scope: 'global',
              content: globalArea.value,
            });
            versions.project = project.versions;
            versions.global = globalResult.versions;
            renderHistory('project');
            toast(project.changed || globalResult.changed ? 'Память сохранена' : 'Изменений нет', 'ok');
          } catch (err) {
            toast(`Память: ${err.message}`, 'err');
          }
        },
      }),
    ],
  });

  renderHistory('project');
}

/* ---------- доступ и роли ---------- */

/** Роли по возрастанию прав (ADR 0117): каждая следующая включает предыдущие. */
const ROLE_ORDER = ['guest', 'developer', 'lead', 'admin'];
/** Без данных о входе — локальный admin (D1). */
function roleAtLeast(level) {
  const role = state.auth?.role || 'admin';
  return ROLE_ORDER.indexOf(role) >= ROLE_ORDER.indexOf(level);
}

/** Какая роль нужна панели: та же раскладка, что у каналов IPC (ADR 0117). */
const PANEL_LEVEL = { multica: 'developer', memory: 'developer', sandbox: 'developer', skills: 'lead', agents: 'lead', providers: 'admin', runtimes: 'admin', plugins: 'admin' };

function applyRoleGuard() {
  const developer = roleAtLeast('developer');
  document.body.classList.toggle('role-guest', !developer);
  for (const [panel, level] of Object.entries(PANEL_LEVEL)) {
    const button = document.querySelector(`[data-panel="${panel}"]`);
    if (!button) continue;
    const allowed = roleAtLeast(level);
    button.disabled = !allowed;
    button.title = allowed ? '' : `Нужна роль ${level}`;
  }
  const newProject = $('#new-project-btn');
  if (newProject) {
    newProject.disabled = !developer;
    newProject.title = developer ? 'Создать проект в отдельной папке (это не изоляция: агент работает с вашими правами)' : 'Создание проектов доступно роли developer и выше';
  }
  // Смена папки — от developer; меню проекта открывается всем (N9).
  const projectPick = $('#project-pick');
  if (projectPick) {
    projectPick.disabled = !developer;
    projectPick.title = developer ? 'Сменить папку проекта' : 'Смена проекта доступна роли developer и выше';
  }
  const authButton = $('#auth-btn');
  if (authButton) {
    const role = state.auth?.role || 'admin';
    authButton.textContent = `Доступ · ${role}`;
  }
}

async function openAuth() {
  const auth = await api.auth.status();
  // Профиль команды (ADR 0118): что пришло от организации.
  const team = await api.team.status().catch(() => ({ configured: false }));
  state.auth = auth;
  applyRoleGuard();

  const issuer = el('input', {
    value: auth.issuer || '',
    placeholder: 'https://keycloak.example.com/realms/mai-code',
  });
  const clientId = el('input', { value: auth.clientId || 'mai-code-desktop' });
  const role = el('select', {}, [
    el('option', { value: 'admin', text: 'admin — полный доступ' }),
    el('option', { value: 'guest', text: 'guest — только чтение и чат' }),
  ]);
  role.value = auth.role || 'admin';
  const status = el('p', {
    class: 'hint-text',
    text: auth.mode === 'keycloak'
      ? `Keycloak: ${auth.user?.name || 'пользователь'}${auth.user?.email ? ` (${auth.user.email})` : ''}`
      : `Локальный режим: ${auth.user?.name || 'администратор'}`,
  });

  const modal = openModal({
    title: 'Доступ и роли',
    body: [
      el('p', {
        class: 'hint-text',
        text: 'Локальные роли разграничивают интерфейс, но не защищают данные от владельца машины. Настоящая граница появляется только при входе через Keycloak и серверном режиме.',
      }),
      status,
      el('dl', { class: 'kv' }, [
        el('dt', { text: 'Режим' }),
        el('dd', { text: auth.mode === 'keycloak' ? 'Keycloak (OIDC)' : 'локальный' }),
        el('dt', { text: 'Роль' }),
        el('dd', { text: auth.role }),
        el('dt', { text: 'Шифрование токенов' }),
        el('dd', { text: auth.encryption ? 'доступно (safeStorage)' : 'недоступно' }),
        el('dt', { text: 'Сессия Keycloak' }),
        el('dd', { text: auth.loggedIn ? 'активна' : 'нет' }),
      ]),
      auth.required ? el('p', { class: 'hint-text auth-corporate', text: `Корпоративный режим: вход обязателен, адрес Keycloak задан организацией (${auth.issuer || '—'}). Локальной роли нет.` }) : null,
      team.configured
        ? el('p', { class: `hint-text auth-team${team.ok ? '' : ' error-text'}`, text: team.ok
          ? `Профиль команды «${team.name}» (${team.from === 'managed' ? 'задан организацией' : 'из настроек'}): каталоги ${team.marketplaces.join(', ') || '—'}, MCP ${team.mcpServers.join(', ') || '—'}${team.agents ? ', AGENTS.md команды' : ''}${team.workspaceId ? `, workspace Multica ${team.workspaceId}` : ''}.`
          : `Профиль команды не применён: ${team.error || 'нет данных'}` })
        : null,
      auth.required ? null : el('div', { class: 'row' }, [field('Issuer Keycloak', issuer), field('Client ID', clientId)]),
      el('div', { class: 'row' }, [
        auth.required ? null : el('button', {
          class: 'btn',
          type: 'button',
          text: 'Сохранить Keycloak',
          onclick: async () => {
            try {
              state.auth = await api.auth.configure({ issuer: issuer.value.trim(), clientId: clientId.value.trim() });
              status.textContent = 'Настройки Keycloak сохранены. Теперь нажмите «Войти через Keycloak».';
              toast('Keycloak настроен', 'ok');
            } catch (err) {
              toast(`Доступ: ${err.message}`, 'err');
            }
          },
        }),
        el('button', {
          class: 'btn primary',
          type: 'button',
          text: 'Войти через Keycloak',
          onclick: async () => {
            status.textContent = 'Открываю браузер. Подтвердите вход и вернитесь в приложение…';
            const res = await api.auth.login();
            if (!res.ok) {
              status.textContent = `Не удалось войти: ${res.error}`;
              toast(`Keycloak: ${res.error}`, 'err');
              return;
            }
            state.auth = res;
            applyRoleGuard();
            status.textContent = `Вход выполнен: ${res.user?.name || 'пользователь'} · роль ${res.role}`;
            toast(`Вход выполнен, роль ${res.role}`, 'ok');
            modal.close();
            openAuth();
          },
        }),
        el('button', {
          class: 'btn ghost',
          type: 'button',
          text: 'Выйти',
          onclick: async () => {
            state.auth = await api.auth.logout();
            modal.close();
            // Корпоративный режим: после выхода — только экран входа.
            if (state.auth.required) return showLoginOnly(state.auth);
            applyRoleGuard();
            toast('Вы вышли, включён локальный admin', 'ok');
            openAuth();
          },
        }),
      ]),
      auth.required ? null : el('div', { class: 'row' }, [
        field('Локальная роль', role),
        el('button', {
          class: 'btn',
          type: 'button',
          text: 'Применить локальную роль',
          onclick: async () => {
            try {
              state.auth = await api.auth.setRole(role.value);
              applyRoleGuard();
              modal.close();
              toast(`Роль: ${state.auth.role}`, 'ok');
              openAuth();
            } catch (err) {
              toast(`Роль: ${err.message}`, 'err');
            }
          },
        }),
      ]),
    ],
    footer: [
      el('button', {
        class: 'btn',
        type: 'button',
        text: 'Где хранится',
        onclick: () => toast('%APPDATA%\\mai-code\\auth.json'),
      }),
      el('button', { class: 'btn primary', type: 'button', text: 'Закрыть', onclick: () => modal.close() }),
    ],
  });
}

/* ---------- новый проект в отдельной папке (F16) ---------- */

async function newProjectModal() {
  let root = '';
  try {
    root = await api.workspace.root();
  } catch {
    root = '';
  }

  const name = el('input', { placeholder: 'например, acme-portal' });
  const description = el('textarea', { rows: '3', placeholder: 'Одно предложение о проекте' });
  const parent = el('input', { value: root });
  const template = el('select', {}, [
    el('option', { value: 'blank', text: 'Пустой проект' }),
    el('option', { value: 'service', text: 'Сервис: Node + тесты + Docker + CI' }),
    el('option', { value: 'agent-app', text: 'Агентское приложение: каркас агента' }),
  ]);
  const repoHost = el('select', {}, [
    el('option', { value: 'none', text: 'Только локальный git' }),
    el('option', { value: 'github', text: 'GitHub (gh CLI)' }),
    el('option', { value: 'gitlab', text: 'GitLab (glab CLI)' }),
    el('option', { value: 'openscion', text: 'OpenScion (сервер SCM)' }),
  ]);
  const visibility = el('select', {}, [
    el('option', { value: 'private', text: 'Приватный' }),
    el('option', { value: 'public', text: 'Публичный' }),
  ]);

  const modal = openModal({
    title: 'Новый проект в отдельной папке',
    body: [
      el('p', {
        class: 'hint-text',
        text: 'Проект получит отдельную папку, свой .mai-code, memory.md и загрузки. Глобальные навыки и AGENTS.md остаются общими. Это не изоляция: агент работает с вашими правами; процессы и сеть изолирует только Docker («Docker» на панели).',
      }),
      el('div', { class: 'row' }, [field('Имя проекта', name), field('Шаблон', template)]),
      field('Описание', description),
      field('Где создать (родительская папка)', parent),
      el('div', { class: 'row' }, [field('Репозиторий', repoHost), field('Доступ', visibility)]),
      el('p', {
        class: 'hint-text',
        text: 'OpenScion — серверная SCM-система, а не git-хостинг. Будет создан локальный git и инструкция по импорту.',
      }),
    ],
    footer: [
      el('button', { class: 'btn', type: 'button', text: 'Отмена', onclick: () => modal.close() }),
      el('button', {
        class: 'btn primary',
        type: 'button',
        text: 'Создать',
        onclick: async () => {
          if (!name.value.trim()) return toast('Нужно имя проекта', 'err');
          try {
            const res = await api.workspace.create({
              name: name.value.trim(),
              description: description.value.trim(),
              parentDir: parent.value.trim() || root,
              template: template.value,
              repoHost: repoHost.value,
              visibility: visibility.value,
            });
            if (!res.ok) return toast(res.error || 'Не удалось создать проект', 'err');
            state.projectDir = res.projectDir;
            state.settings = await api.settings.get();
            updateChrome();
            modal.close();
            toast(`Проект создан: ${res.projectDir}`, 'ok');
            if (res.remote?.instructions || res.remote?.url) {
              openModal({
                title: 'Проект создан',
                body: [
                  el('p', { class: 'hint-text', text: res.projectDir }),
                  res.remote?.url ? el('p', { text: `Remote: ${res.remote.url}` }) : null,
                  res.remote?.instructions
                    ? el('pre', { class: 'hint-text', text: res.remote.instructions })
                    : el('p', { class: 'hint-text', text: 'Локальный git-репозиторий создан.' }),
                  el('p', {
                    class: 'hint-text',
                    text: res.git?.ok ? 'Начальный коммит создан.' : `git: ${res.git?.error || 'не инициализирован'}`,
                  }),
                ].filter(Boolean),
                footer: [
                  el('button', { class: 'btn', type: 'button', text: 'Открыть папку', onclick: () => api.showItem(res.projectDir) }),
                  el('button', { class: 'btn primary', type: 'button', text: 'Готово', onclick: () => document.querySelector('.modal-backdrop')?.remove() }),
                ],
              });
            }
          } catch (err) {
            toast(`Проект: ${err.message}`, 'err');
          }
        },
      }),
    ],
  });
}

/* ---------- навыки ---------- */

async function openSkills() {
  if (!state.projectDir) return toast('Сначала выберите папку проекта', 'err');
  const skills = await api.skills.list(state.projectDir);
  const list = el('div', { class: 'list' });
  if (!skills.length) list.append(el('p', { class: 'hint-text', text: 'Навыков пока нет.' }));
  for (const skill of skills) {
    list.append(
      el('div', { class: 'list-item' }, [
        el('div', {}, [
          el('div', { class: 'title', text: skill.name }),
          el('div', { class: 'sub', text: `${skill.description || 'без описания'} · ${skill.scope}${skill.overriddenBy ? ` · не используется: перекрыт навыком «${skill.overriddenBy}» с тем же именем` : ''}` }),
        ]),
        el('div', { class: 'actions' }, [
          el('button', { class: 'btn ghost', type: 'button', text: 'Файл', onclick: () => api.showItem(skill.file) }),
          el('button', {
            class: 'btn ghost',
            type: 'button',
            text: 'Удалить',
            onclick: async () => {
              await api.skills.remove(skill.file);
              modal.close();
              openSkills();
            },
          }),
        ]),
      ]),
    );
  }

  const name = el('input', { placeholder: 'например, review' });
  const description = el('input', { placeholder: 'когда применять навык' });
  const body = el('textarea', { rows: '6', placeholder: 'Инструкции навыка…' });

  const modal = openModal({
    title: 'Навыки',
    body: [
      list,
      el('hr', { style: 'border:0;border-top:1px solid var(--border-soft)' }),
      el('div', { class: 'row' }, [field('Имя', name), field('Описание', description)]),
      field('Текст навыка', body),
      el('p', { class: 'hint-text', text: 'Файл: <проект>/.mai-code/skills/<имя>/SKILL.md — агент видит список и загружает навык по необходимости.' }),
    ],
    footer: [
      el('button', {
        class: 'btn primary',
        type: 'button',
        text: 'Создать навык',
        onclick: async () => {
          if (!name.value.trim()) return toast('Нужно имя навыка', 'err');
          await api.skills.create({
            projectDir: state.projectDir,
            name: name.value,
            description: description.value,
            body: body.value,
            scope: 'project',
          });
          modal.close();
          openSkills();
        },
      }),
    ],
  });
}

/* ---------- провайдеры ---------- */

function parseModelsText(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [id, name, context] = line.split('|').map((part) => part.trim());
      return { id, name: name || '', context: context ? Number(context) : null };
    })
    .filter((model) => model.id);
}

function modelsToText(models) {
  return (models || []).map((m) => [m.id, m.name || '', m.context || ''].join(' | ')).join('\n');
}

function providerForm({ id = '', provider = {}, onDone }) {
  const idInput = el('input', { placeholder: 'agentrouter', value: id });
  if (id) idInput.disabled = true;
  const nameInput = el('input', { placeholder: 'AgentRouter', value: provider.name || '' });
  const baseInput = el('input', { placeholder: 'https://agentrouter.org/v1', value: provider.baseURL || '' });
  const keyInput = el('input', {
    type: 'password',
    placeholder: provider.apiKeySet ? `ключ сохранён (${provider.keyHint}…)` : 'sk-…',
  });
  const modelsArea = el('textarea', {
    rows: '4',
    placeholder: 'claude-opus-5-5 | Claude Opus 5.5 | 200000',
  });
  modelsArea.value = modelsToText(provider.models);

  const modal = openModal({
    title: id ? `Провайдер: ${provider.name || id}` : 'Новый провайдер',
    body: [
      el('div', { class: 'row' }, [field('ID', idInput), field('Название', nameInput)]),
      field('Base URL (OpenAI-совместимый)', baseInput),
      field('API-ключ', keyInput),
      field('Модели (если шлюз не отдаёт /models)', modelsArea),
      el('p', { class: 'hint-text', text: 'Формат строки: id | Название | контекст. Пустое поле — список возьмётся из /models.' }),
    ],
    footer: [
      el('button', { class: 'btn', type: 'button', text: 'Отмена', onclick: () => modal.close() }),
      el('button', {
        class: 'btn primary',
        type: 'button',
        text: 'Сохранить',
        onclick: async () => {
          const result = await api.providers.save(id || idInput.value, {
            name: nameInput.value.trim(),
            baseURL: baseInput.value.trim(),
            apiKey: keyInput.value.trim(),
            models: parseModelsText(modelsArea.value),
          });
          if (!result.ok) return toast(result.error, 'err');
          state.settings = await api.settings.get();
          await loadModels(true);
          renderRuntimes();
          modal.close();
          onDone?.();
          toast('Провайдер сохранён', 'ok');
        },
      }),
    ],
  });
}

async function openProviders() {
  const providers = await api.providers.list();
  const list = el('div', { class: 'list' });
  for (const [id, provider] of Object.entries(providers)) {
    const badge = el('span', {
      class: `badge ${provider.apiKeySet ? 'ok' : 'err'}`,
      text: provider.apiKeySet ? 'ключ есть' : 'нет ключа',
    });
    const live = state.models.filter((m) => m.provider === id).length;
    const status = el('span', { class: 'badge', text: `${live || provider.models?.length || 0} моделей` });
    list.append(
      el('div', { class: 'list-item' }, [
        el('div', {}, [
          el('div', { class: 'title' }, [provider.name || id, ' ', badge, ' ', status]),
          el('div', { class: 'sub', text: provider.baseURL }),
        ]),
        el('div', { class: 'actions' }, [
          el('button', {
            class: 'btn ghost',
            type: 'button',
            text: 'Проверить',
            onclick: async () => {
              const res = await api.providers.test(id);
              if (res.ok) toast(`${provider.name || id}: HTTP ${res.status}, моделей ${res.count}`, 'ok');
              else toast(`${provider.name || id}: ${res.error}`, 'err');
            },
          }),
          el('button', {
            class: 'btn ghost',
            type: 'button',
            text: 'Изменить',
            onclick: () => {
              modal.close();
              providerForm({ id, provider, onDone: openProviders });
            },
          }),
          el('button', {
            class: 'btn ghost',
            type: 'button',
            text: 'Удалить',
            onclick: async () => {
              const res = await api.providers.remove(id);
              if (!res.ok) return toast(res.error, 'err');
              state.settings = await api.settings.get();
              await loadModels(true);
              modal.close();
              openProviders();
            },
          }),
        ]),
      ]),
    );
  }

  // Локальные модели (N4, ADR 0100): Ollama, LM Studio, colibri, llama.cpp, Jan.
  const localBox = el('div', { class: 'list local-models' });
  const localHint = el('p', { class: 'hint-text local-models-hint', text: 'Ищу запущенные серверы на этом компьютере…' });
  const renderLocal = (found) => {
    localBox.replaceChildren();
    localHint.textContent = found.length
      ? 'Данные не покидают компьютер. Модель без вызова инструментов работает через текстовый протокол — медленнее и с ошибками чаще.'
      : 'Не найдено: Ollama (11434), LM Studio (1234), colibri или vLLM (8000), llama.cpp (8080), Jan (1337). Запустите сервер и нажмите «Найти».';
    for (const f of found) {
      localBox.append(
        el('div', { class: 'list-item local-model' }, [
          el('div', {}, [
            el('div', { class: 'title' }, [f.name, ' ', el('span', { class: `badge ${f.added ? 'ok' : ''}`, text: f.added ? 'добавлен' : f.empty ? 'нет моделей' : `${f.models.length} моделей` })]),
            el('div', { class: 'sub', text: `${f.baseURL}${f.models.length ? ` · ${f.models.slice(0, 4).join(', ')}${f.models.length > 4 ? '…' : ''}` : ` · ${f.hint}`}` }),
          ]),
          f.added || f.empty
            ? null
            : el('div', { class: 'actions' }, [
                el('button', {
                  class: 'btn primary local-add',
                  type: 'button',
                  text: 'Добавить',
                  onclick: async () => {
                    const res = await api.providers.addLocal(f.id, !state.settings?.activeModel);
                    if (!res.ok) return toast(res.error, 'err');
                    state.settings = await api.settings.get();
                    await loadModels(true);
                    toast(`${f.name}: добавлено моделей ${res.models}`, 'ok');
                    modal.close();
                    openProviders();
                  },
                }),
              ]),
        ]),
      );
    }
  };
  const findLocal = async () => {
    localHint.textContent = 'Ищу запущенные серверы на этом компьютере…';
    renderLocal(await api.providers.detectLocal().catch(() => []));
  };

  const modal = openModal({
    title: 'Провайдеры',
    body: [
      list,
      el('p', {
        class: 'hint-text',
        text: 'Любой OpenAI-совместимый шлюз: MAI, AgentRouter, OpenAI, DeepSeek. Anthropic подключается через совместимый режим.',
      }),
      el('div', { class: 'docs-group-title' }, ['Локальные модели ', el('button', { class: 'btn small ghost local-find', type: 'button', text: 'Найти', onclick: findLocal })]),
      localHint,
      localBox,
    ],
    footer: [
      el('button', {
        class: 'btn primary',
        type: 'button',
        text: 'Добавить провайдера',
        onclick: () => {
          modal.close();
          providerForm({ onDone: openProviders });
        },
      }),
    ],
  });
  findLocal();
}

/* ---------- рантаймы ---------- */

function runtimeForm({ id, runtime = {}, onDone }) {
  const idInput = el('input', { placeholder: 'opencode', value: id || '' });
  if (id) idInput.disabled = true;
  const nameInput = el('input', { placeholder: 'OpenCode', value: runtime.name || '' });
  const commandInput = el('input', { placeholder: 'opencode', value: runtime.command || '' });
  const argsArea = el('textarea', {
    rows: '5',
    placeholder: 'run\n--format\njson\n{prompt}',
  });
  argsArea.value = (runtime.args || []).join('\n');
  const targetInput = el('input', { placeholder: 'имя агента в herdr (для {target})', value: runtime.target || '' });
  const parserSelect = el('select', {}, [
    el('option', { value: '', text: 'Обычный текст' }),
    el('option', { value: 'opencode-json', text: 'OpenCode JSON-события' }),
  ]);
  parserSelect.value = runtime.parser || '';
  const modeSelect = el('select', {}, [
    el('option', { value: 'host', text: 'host — CLI на этой машине' }),
    el('option', { value: 'docker', text: 'docker — отдельный контейнер' }),
  ]);
  modeSelect.value = runtime.mode || 'host';
  const imageInput = el('input', { placeholder: 'например, ghcr.io/org/agent:latest', value: runtime.image || '' });
  const enabled = el('input', { type: 'checkbox' });
  enabled.checked = runtime.enabled !== false;

  const modal = openModal({
    title: id ? `Рантайм: ${runtime.name || id}` : 'Новый рантайм',
    body: [
      el('div', { class: 'row' }, [field('ID', idInput), field('Название', nameInput)]),
      field('Команда', commandInput),
      field('Аргументы (по одному в строке)', argsArea),
      el('div', { class: 'row' }, [field('Цель {target} (herdr)', targetInput), field('Формат вывода', parserSelect)]),
      el('div', { class: 'row' }, [field('Режим запуска', modeSelect), field('Docker-образ', imageInput)]),
      el('label', { class: 'hint-text' }, [enabled, ' включить рантайм (показывать в списке и разрешать запуск)']),
      el('p', {
        class: 'hint-text',
        text: 'Подстановки: {prompt}, {model}, {projectDir}, {target}. Если {prompt} не указан, запрос добавится последним аргументом.',
      }),
      el('p', {
        class: 'hint-text',
        text: 'Docker-режим: папка проекта монтируется в /workspace, сеть bridge, память 2g, CPU 2, cap-drop ALL. Образ должен содержать CLI рантайма.',
      }),
    ],
    footer: [
      el('button', { class: 'btn', type: 'button', text: 'Отмена', onclick: () => modal.close() }),
      el('button', {
        class: 'btn primary',
        type: 'button',
        text: 'Сохранить',
        onclick: async () => {
          const nextId = (id || idInput.value || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
          if (!nextId) return toast('Нужен ID рантайма', 'err');
          const next = {
            ...state.runtimes,
            [nextId]: {
              ...runtime,
              name: nameInput.value.trim() || nextId,
              command: commandInput.value.trim(),
              args: argsArea.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
              target: targetInput.value.trim(),
              parser: parserSelect.value,
              mode: modeSelect.value,
              image: imageInput.value.trim(),
              enabled: enabled.checked,
            },
          };
          state.runtimes = await api.runtimes.save(next);
          state.settings = await api.settings.get();
          renderRuntimes();
          modal.close();
          onDone?.();
          toast('Рантайм сохранён', 'ok');
        },
      }),
    ],
  });
}

async function openRuntimes() {
  state.runtimes = await api.runtimes.list();
  const probes = await api.runtimes.probe();
  const list = el('div', { class: 'list' });
  const entries = Object.entries(state.runtimes);
  if (!entries.length) list.append(el('p', { class: 'hint-text', text: 'Рантаймов нет.' }));
  for (const [id, runtime] of entries) {
    const enabled = runtime.enabled !== false;
    const probe = probes[id] || {};
    const badge = el('span', {
      class: `badge ${enabled ? 'ok' : ''}`,
      text: enabled ? 'включён' : 'выключен',
    });
    const availability = el('span', {
      class: `badge ${probe.available ? 'ok' : 'err'}`,
      text: runtime.mode === 'docker'
        ? (probe.available ? 'образ есть' : 'образа нет')
        : (probe.available ? `CLI найден${probe.version ? ` · ${probe.version}` : ''}` : 'CLI не найден'),
    });
    if (probe.outdated) availability.classList.replace('ok', 'warn');
    const sub = el('div', { class: 'sub' }, [
      `${runtime.command || 'команда не задана'}${runtime.mode === 'docker' ? ` · docker ${runtime.image || ''}` : ''}`,
      probe.error ? ` · ${probe.error}` : '',
    ]);
    list.append(
      el('div', { class: 'list-item' }, [
        el('div', {}, [
          el('div', { class: 'title' }, [runtime.name || id, ' ', badge, ' ', availability]),
          sub,
          runtime.note ? el('div', { class: 'sub', text: runtime.note }) : null,
        ]),
        el('div', { class: 'actions' }, [
          el('button', {
            class: 'btn ghost',
            type: 'button',
            text: enabled ? 'Выключить' : 'Включить',
            onclick: async () => {
              const next = {
                ...state.runtimes,
                [id]: { ...runtime, enabled: !enabled },
              };
              state.runtimes = await api.runtimes.save(next);
              state.settings = await api.settings.get();
              renderRuntimes();
              modal.close();
              openRuntimes();
            },
          }),
          el('button', {
            class: 'btn ghost',
            type: 'button',
            text: 'Изменить',
            onclick: () => {
              modal.close();
              runtimeForm({ id, runtime, onDone: openRuntimes });
            },
          }),
        ]),
      ]),
    );
  }

  const modal = openModal({
    title: 'Рантаймы',
    body: [
      list,
      el('p', {
        class: 'hint-text',
        text: '«Включить» добавляет рантайм в список рядом с моделью. Можно включить несколько: тогда в списке появится «Все включённые» и запрос уйдёт им параллельно. Без этого одновременно выполняется только один рантайм.',
      }),
      el('p', {
        class: 'hint-text',
        text: 'Режим host запускает CLI на этой машине. Режим docker запускает образ с папкой проекта в /workspace (нужен Docker).',
      }),
    ],
    footer: [
      // Перенос пресетов между машинами (F7): JSON без значений env.
      el('button', { class: 'btn ghost runtimes-export', type: 'button', text: 'Экспорт', onclick: async () => { const r = await api.runtimes.exportFile(); if (r?.ok) toast(`Сохранено рантаймов: ${r.count} — ${r.path}`, 'ok'); } }),
      el('button', {
        class: 'btn ghost runtimes-import',
        type: 'button',
        text: 'Импорт',
        onclick: async () => {
          const replace = window.confirm('Заменять рантаймы с теми же именами из файла? «Отмена» — оставить свои, добавить только новые.');
          const r = await api.runtimes.importFile(replace);
          if (r?.canceled) return;
          if (!r?.ok) return toast(r?.error || 'Не импортировано', 'err');
          toast(`Добавлено: ${r.added.length}, заменено: ${r.replaced.length}${r.skipped.length ? `, оставлены свои: ${r.skipped.join(', ')}` : ''}${r.errors.length ? `, с ошибками: ${r.errors.join('; ')}` : ''}. Ключи в env заполните сами.`, r.errors.length ? 'err' : 'ok');
          modal.close();
          state.runtimes = await api.runtimes.list();
          renderRuntimes();
          openRuntimes();
        },
      }),
      el('button', {
        class: 'btn primary',
        type: 'button',
        text: 'Добавить рантайм',
        onclick: () => {
          modal.close();
          runtimeForm({ onDone: openRuntimes });
        },
      }),
    ],
  });
}

/* ---------- встроенная документация (GitBook) ---------- */

function slugHeading(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

async function openDocs(start = 'README.md') {
  const listing = await api.docs.list();
  if (!listing.files.length) return toast('Документация не найдена', 'err');

  const sidebar = el('nav', { class: 'docs-sidebar' });
  const content = el('article', { class: 'docs-content md' });
  const toc = el('aside', { class: 'docs-toc' });
  const search = el('input', {
    class: 'docs-search',
    type: 'search',
    placeholder: 'Поиск по документации…',
  });
  let current = listing.files.some((f) => f.path === start) ? start : listing.files[0].path;

  const renderSidebar = (items, active) => {
    sidebar.replaceChildren();
    const groups = new Map();
    for (const item of items) {
      if (!groups.has(item.section)) groups.set(item.section, []);
      groups.get(item.section).push(item);
    }
    for (const [section, docs] of groups) {
      sidebar.append(el('div', { class: 'docs-group-title', text: section }));
      for (const doc of docs) {
        sidebar.append(
          el('button', {
            class: `docs-link${doc.path === active ? ' active' : ''}`,
            type: 'button',
            title: doc.path,
            text: doc.title,
            onclick: () => load(doc.path),
          }),
        );
      }
    }
  };

  const renderToc = () => {
    toc.replaceChildren(el('div', { class: 'docs-group-title', text: 'На этой странице' }));
    const headings = [...content.querySelectorAll('h1, h2, h3')];
    if (!headings.length) {
      toc.append(el('p', { class: 'hint-text', text: 'Нет заголовков' }));
      return;
    }
    for (const heading of headings) {
      const id = heading.id || slugHeading(heading.textContent);
      heading.id = id;
      toc.append(
        el('a', {
          class: `docs-toc-link level-${heading.tagName.slice(1)}`,
          href: `#${id}`,
          text: heading.textContent,
          onclick: (event) => {
            event.preventDefault();
            heading.scrollIntoView({ behavior: 'smooth', block: 'start' });
          },
        }),
      );
    }
  };

  const load = async (relative) => {
    current = relative;
    try {
      const doc = await api.docs.read(relative);
      content.innerHTML = renderMarkdown(doc.content);
      for (const heading of content.querySelectorAll('h1, h2, h3, h4')) {
        heading.id = slugHeading(heading.textContent);
      }
      for (const button of content.querySelectorAll('.copy-code')) {
        button.addEventListener('click', () => {
          const code = button.closest('pre')?.querySelector('code')?.textContent || '';
          api.clipboard.writeText(code);
          button.textContent = 'Скопировано';
          setTimeout(() => (button.textContent = 'Копировать'), 1200);
        });
      }
      renderSidebar(listing.files, current);
      renderToc();
      content.scrollTop = 0;
      search.value = '';
    } catch (err) {
      toast(`Документ: ${err.message}`, 'err');
    }
  };

  let searchSeq = 0;
  search.addEventListener('input', async () => {
    const query = search.value.trim();
    if (query.length < 2) {
      renderSidebar(listing.files, current);
      return;
    }
    const seq = ++searchSeq;
    const results = await api.docs.search(query);
    if (seq !== searchSeq) return;
    sidebar.replaceChildren(el('div', { class: 'docs-group-title', text: `Найдено: ${results.length}` }));
    if (!results.length) {
      sidebar.append(el('p', { class: 'hint-text', text: 'Ничего не найдено' }));
      return;
    }
    for (const result of results) {
      sidebar.append(
        el('button', {
          class: 'docs-link',
          type: 'button',
          title: `${result.path}:${result.line}`,
          onclick: async () => {
            await load(result.path);
            toast(`${result.path}, строка ${result.line}`, 'ok');
          },
        }, [
          el('span', { class: 'docs-result-title', text: result.title }),
          el('span', { class: 'docs-result-snippet', text: result.snippet }),
        ]),
      );
    }
  });

  const modal = openModal({
    title: 'Документация MAI Code',
    wide: true,
    body: [
      el('div', { class: 'docs-toolbar' }, [
        search,
        el('button', {
          class: 'btn ghost small',
          type: 'button',
          text: 'Открыть папку',
          onclick: () => api.openPath(listing.root),
        }),
      ]),
      el('div', { class: 'docs-shell' }, [sidebar, content, toc]),
    ],
    footer: [
      el('button', {
        class: 'btn ghost',
        type: 'button',
        text: 'Multica: синхронизировать задачи',
        onclick: async () => {
          try {
            const res = await api.multica.syncDocs();
            toast(`Multica: создано ${res.created}, обновлено ${res.updated}, пропущено ${res.skipped}`, 'ok');
          } catch (err) {
            toast(`Multica: ${err.message}`, 'err');
          }
        },
      }),
      el('button', { class: 'btn primary', type: 'button', text: 'Закрыть', onclick: () => modal.close() }),
    ],
  });
  await load(current);
}

/* ---------- MCP ---------- */

async function openMcp() {
  const status = await api.mcp.status();
  const servers = (await api.mcp.configs(state.projectDir)) || {};
  // Область каждого сервера (CC9.5): глобальный, пакет, проект (git), только у меня.
  let scopes = {};
  try {
    scopes = (await api.mcp.scopes(state.projectDir)) || {};
  } catch {
    scopes = {};
  }
  const SCOPE_LABEL = { global: 'глобальный', package: 'из пакета', project: 'проект (git)', local: 'проект (только у меня)' };
  const list = el('div', { class: 'list' });
  const names = new Set([...Object.keys(servers), ...status.map((s) => s.name)]);
  if (!names.size) list.append(el('p', { class: 'hint-text', text: 'MCP-серверы не настроены.' }));
  for (const name of names) {
    const info = status.find((s) => s.name === name);
    const badge = el('span', {
      class: `badge ${info?.status === 'ready' ? 'ok' : info?.status === 'error' ? 'err' : info?.status === 'needs_auth' ? 'warn' : ''}`,
      text: info?.status === 'needs_auth' ? 'нужен вход' : info?.status || (servers[name]?.disabled ? 'выключен' : 'не подключён'),
    });
    // OAuth (ADR 0041): вход в браузере для HTTP-серверов.
    const remote = Boolean(servers[name]?.url) && servers[name]?.oauth !== false;
    const loginButton = remote
      ? el('button', {
          class: `btn ${info?.status === 'needs_auth' ? 'primary' : 'ghost'} mcp-login`,
          type: 'button',
          text: info?.loggedIn ? 'Выйти' : 'Войти',
          onclick: async (e) => {
            const button = e.currentTarget;
            if (info?.loggedIn) {
              await api.mcp.logout(name);
              toast(`Выход из ${name}`, 'ok');
            } else {
              button.disabled = true;
              button.textContent = 'Ждём браузер…';
              const res = await api.mcp.login(name, state.projectDir);
              if (!res.ok) toast(res.error, 'err');
              else toast(`Вход выполнен: ${name}`, 'ok');
            }
            modal.close();
            openMcp();
          },
        })
      : null;
    list.append(
      el('div', { class: 'list-item' }, [
        el('div', {}, [
          el('div', { class: 'title' }, [name, ' ', badge, scopes[name] ? el('span', { class: 'hint-text mcp-scope', text: ` · ${SCOPE_LABEL[scopes[name]] || scopes[name]}` }) : null]),
          el('div', {
            class: 'sub',
            text: info?.tools?.length ? `инструменты: ${info.tools.join(', ')}` : servers[name]?.url || servers[name]?.command || '',
          }),
        ]),
        el('div', { class: 'actions' }, [
          loginButton,
          el('button', {
            class: 'btn ghost',
            type: 'button',
            text: 'Подключить',
            onclick: async () => {
              const res = await api.mcp.connect(name, state.projectDir);
              if (!res.ok) toast(res.error, 'err');
              else toast(`Подключено: ${name}`, 'ok');
              modal.close();
              openMcp();
            },
          }),
          el('button', {
            class: 'btn ghost',
            type: 'button',
            text: 'Удалить',
            onclick: async () => {
              await api.mcp.remove(name, state.projectDir);
              state.settings = await api.settings.get();
              modal.close();
              openMcp();
            },
          }),
        ]),
      ]),
    );
  }

  const name = el('input', { placeholder: 'filesystem' });
  const command = el('input', { placeholder: 'npx' });
  const args = el('input', { placeholder: '-y @modelcontextprotocol/server-filesystem C:\\project' });
  const url = el('input', { placeholder: 'https://… (для HTTP-сервера)' });
  const scope = el('select', { class: 'mcp-add-scope' }, [
    el('option', { value: 'global', text: 'для всех проектов' }),
    el('option', { value: 'local', text: 'в этом проекте (только у меня)' }),
  ]);

  const modal = openModal({
    title: 'MCP-серверы',
    body: [
      el('button', {
        class: 'btn small open-connectors',
        type: 'button',
        text: '🔌 Каталог коннекторов',
        onclick: () => {
          modal.close();
          openConnectors();
        },
      }),
      list,
      el('hr', { style: 'border:0;border-top:1px solid var(--border-soft)' }),
      el('div', { class: 'row' }, [field('Имя', name), field('Команда', command)]),
      field('Аргументы (через пробел)', args),
      field('или URL', url),
      field('Где', scope),
      el('p', {
        class: 'hint-text',
        text: 'Локальный сервер: команда + аргументы. Удалённый: URL (streamable HTTP). «Только у меня» — .mai-code/mcp.local.json, не попадает в git; общий для команды — .mai-code/mcp.json.',
      }),
    ],
    footer: [
      el('button', {
        class: 'btn primary',
        type: 'button',
        text: 'Добавить',
        onclick: async () => {
          if (!name.value.trim()) return toast('Нужно имя сервера', 'err');
          const config = url.value.trim()
            ? { url: url.value.trim() }
            : { command: command.value.trim(), args: args.value.trim().split(/\s+/).filter(Boolean) };
          if (!config.url && !config.command) return toast('Нужна команда или URL', 'err');
          if (scope.value === 'local') {
            const r = await api.mcp.saveLocal({ projectDir: state.projectDir, name: name.value.trim(), config });
            if (r?.ok === false) return toast(r.error, 'err');
            modal.close();
            openMcp();
            return;
          }
          const serversNext = { ...(state.settings.mcpServers || {}), [name.value.trim()]: config };
          state.settings = await api.settings.save({ mcpServers: serversNext });
          await api.mcp.sync(state.projectDir);
          modal.close();
          openMcp();
        },
      }),
    ],
  });
}

/* ---------- плагины ---------- */

async function openPlugins() {
  if (!state.projectDir) return toast('Сначала выберите папку проекта', 'err');
  const { plugins, dirs } = await api.plugins.list(state.projectDir);
  const list = el('div', { class: 'list' });
  if (!plugins.length) list.append(el('p', { class: 'hint-text', text: 'Плагинов пока нет.' }));
  for (const plugin of plugins) {
    list.append(
      el('div', { class: 'list-item' }, [
        el('div', {}, [
          el('div', { class: 'title', text: plugin.name }),
          el('div', { class: 'sub', text: plugin.error ? plugin.error : `инструментов: ${plugin.tools}` }),
        ]),
        el('div', { class: 'actions' }, [
          el('button', { class: 'btn ghost', type: 'button', text: 'Файл', onclick: () => api.showItem(plugin.file) }),
        ]),
      ]),
    );
  }

  const modal = openModal({
    title: 'Плагины',
    body: [
      list,
      el('p', { class: 'hint-text', text: dirs[0] }),
      el('p', { class: 'hint-text', text: 'Плагин — это .js-модуль: export default { name, tools: [{ schema, run }] }.' }),
    ],
    footer: [
      el('button', { class: 'btn', type: 'button', text: 'Открыть папку', onclick: () => api.plugins.openFolder(state.projectDir) }),
      el('button', {
        class: 'btn',
        type: 'button',
        text: 'Создать пример',
        onclick: async () => {
          await api.plugins.createExample(state.projectDir);
          modal.close();
          openPlugins();
        },
      }),
      el('button', {
        class: 'btn primary',
        type: 'button',
        text: 'Обновить',
        onclick: () => {
          modal.close();
          openPlugins();
        },
      }),
    ],
  });
}

/* ---------- Multica ---------- */

async function openMultica() {
  const status = await api.multica.status();
  const issues = await api.multica.issues(20);
  const config = status.config || {};
  const serverUrl = el('input', { value: config.url || 'http://localhost:8080' });
  const appUrl = el('input', { value: config.appUrl || 'http://localhost:3000' });
  const workspaceId = el('input', { value: config.workspaceId || '', placeholder: 'workspace id или slug (необязательно)' });
  const command = el('input', { value: config.command || 'multica' });

  const badge = el('span', {
    class: `badge ${status.available ? 'ok' : 'err'}`,
    text: status.available ? `CLI ${status.version || 'найден'}` : 'CLI не найден',
  });
  const list = el('div', { class: 'list' });
  if (!issues.ok) {
    list.append(el('p', { class: 'hint-text', text: `Задачи: ${issues.error}` }));
  } else if (!issues.issues.length) {
    list.append(el('p', { class: 'hint-text', text: 'Задач нет или CLI не авторизован.' }));
  } else {
    for (const issue of issues.issues) {
      list.append(
        el('div', { class: 'list-item' }, [
          el('div', {}, [
            el('div', { class: 'title', text: `${issue.key ? `${issue.key} · ` : ''}${issue.title}` }),
            el('div', { class: 'sub', text: `${issue.status || 'без статуса'}${issue.priority ? ` · ${issue.priority}` : ''}` }),
          ]),
        ]),
      );
    }
  }

  // Куда идут задачи этого проекта (E2.3, ADR 0112): общий settings.json проекта или личный.
  const target = await api.multica.target(state.projectDir).catch(() => ({ workspaceId: '', projectId: '', source: {} }));
  const wsSelect = el('select', { class: 'multica-ws' }, [el('option', { value: '', text: 'как в CLI (по умолчанию)' })]);
  const projSelect = el('select', { class: 'multica-project' }, [el('option', { value: '', text: 'без проекта' })]);
  const scopeSelect = el('select', { class: 'multica-scope' }, [
    el('option', { value: 'project', text: 'для команды (.mai-code/settings.json, в git)' }),
    el('option', { value: 'local', text: 'только у меня (settings.local.json)' }),
  ]);
  if (target.source?.workspaceId === 'local') scopeSelect.value = 'local';
  const setOptions = (select, items, current, empty) => {
    select.replaceChildren(el('option', { value: '', text: empty }), ...items.map((i) => el('option', { value: i.id, text: i.name ? `${i.name} · ${i.id.slice(0, 8)}` : i.id })));
    if (current && !items.some((i) => i.id === current)) select.append(el('option', { value: current, text: `${current} (не найден в списке)` }));
    select.value = current || '';
  };
  const loadProjects = async () => {
    const res = await api.multica.projects(wsSelect.value || '');
    setOptions(projSelect, res.ok ? res.projects : [], wsSelect.value === target.workspaceId ? target.projectId : '', res.ok ? 'без проекта' : `проекты: ${res.error}`.slice(0, 80));
  };
  if (status.available) {
    const res = await api.multica.workspaces();
    setOptions(wsSelect, res.ok ? res.workspaces : [], target.workspaceId, res.ok ? 'как в CLI (по умолчанию)' : `workspace: ${res.error}`.slice(0, 80));
    await loadProjects();
  }
  wsSelect.addEventListener('change', loadProjects);
  const sourceText = { local: 'личные настройки проекта', project: 'настройки проекта (git)', user: 'настройки MAI' };

  const modal = openModal({
    title: 'Multica — задачи из OpenSpec',
    body: [
      el('div', { class: 'row' }, [field('CLI', command), field('API', serverUrl)]),
      el('div', { class: 'row' }, [field('Web UI', appUrl), field('Workspace по умолчанию', workspaceId)]),
      el('div', { class: 'docs-group-title', text: 'Этот проект' }),
      el('div', { class: 'row' }, [field('Workspace', wsSelect), field('Проект Multica', projSelect)]),
      el('div', { class: 'row' }, [
        field('Где хранить', scopeSelect),
        el('button', {
          class: 'btn multica-save-target',
          type: 'button',
          text: 'Сохранить для проекта',
          onclick: async () => {
            try {
              const res = await api.multica.setTarget({ projectDir: state.projectDir, workspaceId: wsSelect.value, projectId: projSelect.value, scope: scopeSelect.value });
              if (!res?.ok) return toast(`Multica: ${res?.error || 'не сохранено'}`, 'err');
              toast(scopeSelect.value === 'project' ? 'Сохранено в .mai-code/settings.json — закоммитьте файл, чтобы команда синхронизировалась туда же' : 'Сохранено только для вас', 'ok');
            } catch (err) {
              toast(`Multica: ${err.message}`, 'err');
            }
          },
        }),
      ]),
      target.workspaceId
        ? el('p', { class: 'hint-text', text: `Сейчас: workspace ${target.workspaceId} (${sourceText[target.source.workspaceId] || ''})${target.projectId ? `, проект ${target.projectId}` : ''}.` })
        : null,
      el('p', { class: 'hint-text' }, [badge, ' Синхронизация идёт через официальный CLI: multica issue create/update/list.']),
      status.available
        ? null
        : el('p', { class: 'hint-text', text: status.hint || status.error || 'CLI не найден в PATH.' }),
      el('p', {
        class: 'hint-text',
        text: 'Идемпотентность: в описание задачи пишется маркер OpenSpec. Повторный sync обновляет задачу, а не создаёт дубль.',
      }),
      el('div', { class: 'docs-group-title', text: 'Последние задачи' }),
      list,
    ],
    footer: [
      status.available
        ? null
        : el('button', {
            class: 'btn',
            type: 'button',
            text: 'Установить CLI',
            onclick: async () => {
              toast('Устанавливаю Multica CLI через официальный скрипт…', 'ok');
              const res = await api.multica.install();
              if (!res.ok) return toast(`Multica: ${res.error}`, 'err');
              modal.close();
              toast(res.note || 'CLI установлен', 'ok');
              openMultica();
            },
          }),
      el('button', {
        class: 'btn',
        type: 'button',
        text: 'Проверить вход',
        onclick: async () => {
          const res = await api.multica.auth();
          toast(res.ok ? res.output : `Multica: ${res.error}`, res.ok ? 'ok' : 'err');
        },
      }),
      el('button', {
        class: 'btn',
        type: 'button',
        text: 'Открыть Web UI',
        onclick: () => api.openExternal(appUrl.value || 'http://localhost:3000'),
      }),
      el('button', {
        class: 'btn',
        type: 'button',
        text: 'Сохранить',
        onclick: async () => {
          state.settings = await api.settings.save({
            multica: {
              url: serverUrl.value.trim(),
              appUrl: appUrl.value.trim(),
              workspaceId: workspaceId.value.trim(),
              command: command.value.trim() || 'multica',
            },
          });
          toast('Настройки Multica сохранены', 'ok');
        },
      }),
      el('button', {
        class: 'btn primary',
        type: 'button',
        text: 'Синхронизировать OpenSpec',
        onclick: async () => {
          try {
            const res = await api.multica.syncDocs(state.projectDir);
            modal.close();
            toast(res.message || `Создано ${res.created}, обновлено ${res.updated}`, 'ok');
          } catch (err) {
            toast(`Multica: ${err.message}`, 'err');
          }
        },
      }),
      // Навыки каталога → Multica (E1.8, ADR 0113): сначала план, затем запись.
      el('button', {
        class: 'btn multica-skills',
        type: 'button',
        text: 'Навыки → Multica',
        title: 'Отдать навыки каталога команды в workspace этого проекта. Навыки, созданные вручную, не меняются',
        onclick: async () => {
          try {
            const plan = await api.multica.pushSkills({ projectDir: state.projectDir, dryRun: true });
            if (!plan.created && !plan.updated) return toast(plan.message, 'ok');
            if (!window.confirm(`${plan.message}. Записать в Multica?`)) return;
            const res = await api.multica.pushSkills({ projectDir: state.projectDir });
            toast(res.message, 'ok');
            const conflicts = res.actions.filter((a) => a.action === 'conflict').map((a) => a.name);
            if (conflicts.length) toast(`Не тронуты (созданы вручную): ${conflicts.join(', ')}`);
          } catch (err) {
            toast(`Multica: ${err.message}`, 'err');
          }
        },
      }),
      // Обратное направление (F14): «готово» в Multica → [x] в tasks.md.
      el('button', {
        class: 'btn multica-pull',
        type: 'button',
        text: 'Статусы → tasks.md',
        title: 'Задачи, закрытые в Multica, отмечаются [x] в openspec/changes/*/tasks.md',
        onclick: async () => {
          try {
            const res = await api.multica.pullStatuses(state.projectDir);
            toast(res.message || `Отмечено ${res.marked?.length || 0}`, 'ok');
            if (res.cancelled?.length) toast(`Отменены в Multica (галочка не ставится): ${res.cancelled.join(', ').slice(0, 300)}`);
          } catch (err) {
            toast(`Multica: ${err.message}`, 'err');
          }
        },
      }),
      // Состав workspace из профиля команды (E2.4): сначала план, применение — после подтверждения.
      el('button', {
        class: 'btn multica-roster',
        type: 'button',
        text: 'Состав из профиля',
        title: 'Пригласить участников, создать проекты и squads из mai-team.json (только admin)',
        onclick: async () => {
          try {
            const plan = await api.multica.roster({ projectDir: state.projectDir, dryRun: true });
            if (!plan.ok && plan.error) return toast(`Multica: ${plan.error}`, 'err');
            const lines = [...plan.steps, ...plan.unresolved.map((u) => `не найдено: ${u}`)];
            if (!plan.steps.length) return toast(`Состав workspace совпадает с профилем${plan.unresolved.length ? `; не найдено: ${plan.unresolved.join('; ').slice(0, 200)}` : ''}`, 'ok');
            if (!window.confirm(`Привести workspace к профилю команды?\n\n${lines.slice(0, 20).join('\n')}${lines.length > 20 ? `\n… ещё ${lines.length - 20}` : ''}`)) return;
            const res = await api.multica.roster({ projectDir: state.projectDir, dryRun: false });
            toast(res.message || 'готово', res.ok ? 'ok' : 'err');
            if (res.errors?.length) toast(res.errors.join('; ').slice(0, 300), 'err');
          } catch (err) {
            toast(`Multica: ${err.message}`, 'err');
          }
        },
      }),
    ],
  });
}

/* ---------- Docker-песочницы ---------- */

async function openSandboxes() {
  const status = await api.sandbox.status();
  const listing = await api.sandbox.list();
  const image = el('input', { value: 'node:22-alpine' });
  const ports = el('input', { placeholder: '3000:3000, 127.0.0.1:8080:8080' });
  const network = el('select', {}, [
    el('option', { value: 'bridge', text: 'bridge — сеть с доступом наружу' }),
    el('option', { value: 'none', text: 'none — без сети' }),
  ]);
  const memory = el('input', { value: '2g' });
  const cpus = el('input', { value: '2' });
  const command = el('input', { placeholder: 'необязательно: npm run dev' });

  const list = el('div', { class: 'list' });
  if (!status.available) {
    list.append(el('p', { class: 'hint-text', text: `Docker недоступен: ${status.error || 'не запущен'}` }));
  } else if (!listing.containers.length) {
    list.append(el('p', { class: 'hint-text', text: 'Контейнеров пока нет.' }));
  } else {
    for (const item of listing.containers) {
      list.append(
        el('div', { class: 'list-item' }, [
          el('div', {}, [
            el('div', { class: 'title' }, [item.name, ' ', el('span', { class: `badge ${item.running ? 'ok' : ''}`, text: item.state })]),
            el('div', {
              class: 'sub',
              text: `${item.image}${item.ports.length ? ` · ${item.ports.join(', ')}` : ''}${item.project ? ` · ${item.project}` : ''}`,
            }),
          ]),
          el('div', { class: 'actions' }, [
            el('button', {
              class: 'btn ghost',
              type: 'button',
              text: 'Логи',
              onclick: async () => {
                try {
                  const res = await api.sandbox.logs({ name: item.name, lines: 200 });
                  openModal({
                    title: `Логи: ${item.name}`,
                    body: [el('pre', { class: 'terminal', text: res.output || '(пусто)' })],
                    footer: [el('button', { class: 'btn', type: 'button', text: 'Закрыть', onclick: () => document.querySelector('.modal-backdrop')?.remove() })],
                  });
                } catch (err) {
                  toast(`Логи: ${err.message}`, 'err');
                }
              },
            }),
            el('button', {
              class: 'btn ghost',
              type: 'button',
              text: 'Остановить',
              onclick: async () => {
                try {
                  await api.sandbox.stop({ name: item.name });
                  modal.close();
                  openSandboxes();
                } catch (err) {
                  toast(`Остановка: ${err.message}`, 'err');
                }
              },
            }),
          ]),
        ]),
      );
    }
  }

  const modal = openModal({
    title: 'Docker-песочницы',
    body: [
      el('p', {
        class: 'hint-text',
        text: 'Контейнер изолирует процессы и сеть. Папка проекта монтируется в /workspace. Порты публикуются только явно, по умолчанию на 127.0.0.1.',
      }),
      el('div', { class: 'row' }, [field('Образ', image), field('Порты', ports)]),
      el('div', { class: 'row' }, [field('Сеть', network), field('Память', memory), field('CPU', cpus)]),
      field('Команда запуска', command),
      el('p', { class: 'hint-text', text: status.available ? `Docker ${status.version}` : `Docker: ${status.error || 'недоступен'}` }),
      el('div', { class: 'docs-group-title', text: 'Контейнеры MAI Code' }),
      list,
    ],
    footer: [
      el('button', {
        class: 'btn',
        type: 'button',
        text: 'Обновить',
        onclick: () => {
          modal.close();
          openSandboxes();
        },
      }),
      el('button', {
        class: 'btn primary',
        type: 'button',
        text: 'Запустить',
        onclick: async () => {
          if (!state.projectDir) return toast('Сначала выберите папку проекта', 'err');
          try {
            const res = await api.sandbox.start({
              projectDir: state.projectDir,
              image: image.value.trim(),
              ports: ports.value.trim(),
              network: network.value,
              memory: memory.value.trim() || '2g',
              cpus: cpus.value.trim() || '2',
              command: command.value.trim(),
            });
            modal.close();
            toast(`Контейнер ${res.name} запущен${res.ports.length ? `: ${res.ports.join(', ')}` : ''}`, 'ok');
          } catch (err) {
            toast(`Песочница: ${err.message}`, 'err');
          }
        },
      }),
    ],
  });
}

/* ---------- проект ---------- */

async function pickProject() {
  const dir = await api.project.pick();
  if (!dir) return;
  state.projectDir = dir;
  updateChrome();
  refreshSessions();
  refreshBranch();
  // Решение о доверии — сразу при выборе папки, как в Claude Code (ADR 0028).
  const trust = await refreshTrust();
  if (trust?.state === 'unknown') await decideTrust(trust);
}

/* ---------- голосовой ввод через MAS ---------- */

const voice = {
  recording: false,
  busy: false,
  context: null,
  stream: null,
  source: null,
  processor: null,
  sink: null,
  chunks: [],
  startedAt: 0,
  ticker: null,
  // Последняя запись, которую не удалось распознать (F18): «повторить» без новой записи.
  lastWav: null,
  error: '',
};

const VOICE_ENGINE_NAMES = { mas: 'MAS', provider: 'провайдер' };

/**
 * Состояние кнопки микрофона (F18): запись, распознавание, ошибка с причиной.
 * При ошибке распознавания рядом — «↻» (та же запись ещё раз).
 */
function setMicState(kind, message = '') {
  const button = $('#mic');
  if (!button) return;
  const engine = VOICE_ENGINE_NAMES[state.settings?.voice?.engine] || 'MAS';
  voice.error = kind === 'error' ? message : '';
  button.classList.toggle('recording', kind === 'recording');
  button.classList.toggle('busy', kind === 'busy');
  button.classList.toggle('error', kind === 'error');
  button.disabled = kind === 'busy';
  button.setAttribute('aria-pressed', kind === 'recording' ? 'true' : 'false');
  button.title =
    kind === 'recording'
      ? 'Идёт запись: нажмите, чтобы распознать'
      : kind === 'busy'
        ? `Распознаю (${engine})…`
        : kind === 'error'
          ? `Ошибка: ${message}. Нажмите, чтобы записать снова${voice.lastWav ? '; ↻ — распознать ту же запись ещё раз' : ''}`
          : `Голосовой ввод (${engine}): нажмите, продиктуйте задачу, нажмите ещё раз`;
  let retry = $('#mic-retry');
  if (kind === 'error' && voice.lastWav) {
    if (!retry) {
      retry = el('button', { class: 'btn icon mic-retry', id: 'mic-retry', type: 'button', text: '↻', title: 'Распознать ту же запись ещё раз', 'aria-label': 'Повторить распознавание', onclick: () => retryVoice() });
      button.after(retry);
    }
  } else {
    retry?.remove();
  }
}

/** Отправка записи на распознавание; при ошибке запись остаётся для «↻». */
async function transcribeWav(wav) {
  voice.busy = true;
  setMicState('busy');
  try {
    const result = await api.voice.transcribe({ wav });
    if (!result.text) {
      voice.lastWav = wav;
      setMicState('error', 'речь не разобрана — попробуйте ближе к микрофону');
      return;
    }
    voice.lastWav = null;
    insertIntoInput(result.text);
    setMicState('');
    toast(`Распознано за ${(result.elapsedMs / 1000).toFixed(1)} с (${VOICE_ENGINE_NAMES[result.engine] || 'MAS'})`, 'ok');
  } catch (error) {
    voice.lastWav = wav;
    setMicState('error', String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
  } finally {
    voice.busy = false;
  }
}

function retryVoice() {
  if (!voice.lastWav || voice.busy || voice.recording) return;
  transcribeWav(voice.lastWav);
}

function writeAscii(view, offset, text) {
  for (let index = 0; index < text.length; index += 1) {
    view.setUint8(offset + index, text.charCodeAt(index));
  }
}

/** Собирает WAV из кусков float32. Частота — какую дал AudioContext. */
function encodeWav(chunks, sampleRate) {
  const frames = chunks.reduce((total, chunk) => total + chunk.length, 0);
  const buffer = new ArrayBuffer(44 + frames * 2);
  const view = new DataView(buffer);
  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + frames * 2, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, frames * 2, true);
  let offset = 44;
  for (const chunk of chunks) {
    for (let index = 0; index < chunk.length; index += 1) {
      const value = Math.max(-1, Math.min(1, chunk[index]));
      view.setInt16(offset, value < 0 ? value * 0x8000 : value * 0x7fff, true);
      offset += 2;
    }
  }
  return new Uint8Array(buffer);
}

/** Вставляет текст в позицию курсора и не съедает уже набранное. */
function insertIntoInput(text) {
  const input = $('#input');
  const clean = String(text || '').trim();
  if (!clean) return false;
  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? start;
  const before = input.value.slice(0, start);
  const after = input.value.slice(end);
  const glue = before && !/\s$/.test(before) ? ' ' : '';
  const tail = after && !/^\s/.test(after) ? ' ' : '';
  input.value = `${before}${glue}${clean}${tail}${after}`;
  const caret = (before + glue + clean).length;
  input.setSelectionRange(caret, caret);
  input.focus();
  autosize();
  return true;
}

async function startVoice() {
  if (voice.recording || voice.busy) return;

  const status = await api.voice.status().catch((error) => ({ ok: false, error: error?.message || String(error) }));
  if (!status.ok) {
    voice.lastWav = null;
    setMicState('error', status.error || 'распознавание недоступно');
    return;
  }
  voice.lastWav = null;

  try {
    voice.stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    });
  } catch (error) {
    setMicState('error', `нет доступа к микрофону: ${error?.message || error}`);
    return;
  }

  try {
    voice.context = new AudioContext();
    voice.source = voice.context.createMediaStreamSource(voice.stream);
    voice.processor = voice.context.createScriptProcessor(4096, 1, 1);
    // Тишина в выход: иначе микрофон слышно в колонках.
    voice.sink = voice.context.createGain();
    voice.sink.gain.value = 0;
    voice.chunks = [];
    voice.processor.onaudioprocess = (event) => {
      voice.chunks.push(new Float32Array(event.inputBuffer.getChannelData(0)));
    };
    voice.source.connect(voice.processor);
    voice.processor.connect(voice.sink);
    voice.sink.connect(voice.context.destination);
  } catch (error) {
    stopTracks();
    setMicState('error', `не удалось начать запись: ${error?.message || error}`);
    return;
  }

  voice.recording = true;
  voice.startedAt = Date.now();
  setMicState('recording');
  voice.ticker = setInterval(() => {
    const seconds = ((Date.now() - voice.startedAt) / 1000).toFixed(0);
    $('#mic').title = `Идёт запись ${seconds} с: нажмите, чтобы распознать`;
  }, 1000);
}

function stopTracks() {
  try {
    voice.processor?.disconnect();
    voice.source?.disconnect();
    voice.sink?.disconnect();
  } catch {
    /* уже отключено */
  }
  try {
    voice.stream?.getTracks().forEach((track) => track.stop());
  } catch {
    /* уже остановлено */
  }
  try {
    voice.context?.close();
  } catch {
    /* уже закрыт */
  }
  if (voice.ticker) clearInterval(voice.ticker);
  voice.ticker = null;
  voice.processor = null;
  voice.source = null;
  voice.sink = null;
  voice.stream = null;
  voice.context = null;
}

async function stopVoice() {
  if (!voice.recording) return;
  voice.recording = false;
  const sampleRate = voice.context?.sampleRate || 48000;
  const chunks = voice.chunks;
  const seconds = (Date.now() - voice.startedAt) / 1000;
  stopTracks();
  voice.chunks = [];

  if (seconds < 0.6) {
    setMicState('error', 'слишком короткая запись — говорите дольше');
    return;
  }

  await transcribeWav(encodeWav(chunks, sampleRate));
}

function toggleVoice() {
  if (voice.busy) return;
  if (voice.recording) {
    stopVoice();
  } else {
    startVoice();
  }
}

/* ---------- ввод ---------- */

function autosize() {
  const input = $('#input');
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight, 220)}px`;
}

/* ---------- запуск ---------- */

/**
 * Экран «только вход» (F21, ADR 0093): корпоративный режим без сессии Keycloak.
 * Остальной интерфейс не грузится — каналы закрыты в main до входа.
 */
function showLoginOnly(auth = {}) {
  if (document.querySelector('.login-only')) return;
  const message = el('p', { class: 'login-only-status hint-text', text: auth.expired ? 'Сессия истекла — войдите снова.' : 'В вашей организации MAI Code работает только после входа.' });
  const button = el('button', {
    class: 'btn primary login-only-button',
    type: 'button',
    text: 'Войти через Keycloak',
    onclick: async () => {
      button.disabled = true;
      message.textContent = 'Открываю браузер. Подтвердите вход и вернитесь в приложение…';
      const res = await api.auth.login().catch((err) => ({ ok: false, error: err.message }));
      if (res.ok && res.loggedIn !== false) {
        message.textContent = `Вход выполнен: ${res.user?.name || 'пользователь'}. Загружаю…`;
        location.reload();
        return;
      }
      button.disabled = false;
      button.textContent = 'Повторить вход';
      message.textContent = `Не удалось войти: ${res.error || 'нет ответа'}`;
    },
  });
  const screen = el('div', { class: 'login-only', role: 'dialog', 'aria-label': 'Вход' }, [
    el('div', { class: 'login-only-card' }, [
      el('h1', { text: 'MAI Code' }),
      el('p', { text: 'Вход через Keycloak обязателен' }),
      el('p', { class: 'hint-text mono', text: auth.issuer || 'адрес Keycloak не задан в managed-settings.json' }),
      message,
      button,
    ]),
  ]);
  document.body.append(screen);
  button.focus();
}

/** Сессия могла истечь во время работы: раз в минуту — проверка и экран входа. */
function watchSession() {
  setInterval(async () => {
    const auth = await api.auth.status().catch(() => null);
    if (auth?.required && !auth.loggedIn) showLoginOnly({ ...auth, expired: true });
  }, 60_000);
}

/** Скачать текущий чат (кнопка «⤓» у строки чата, /export). */
async function exportChat(button) {
  const messages = state.messages.filter((m) => m.role === 'user' || m.role === 'assistant');
  if (!messages.length) {
    toast('В диалоге пока нет сообщений');
    return;
  }
  const format = await pickExportFormat(button, { chatFile: Boolean(state.sessionId) });
  if (!format) return;
  // Файл чата (CC6.9): вся история, открывается через /import.
  if (format === 'json') {
    const r = await api.sessions.exportFile(state.sessionId);
    if (r?.ok) toast(`Сохранено: ${r.path}`);
    else if (r?.error) toast(r.error, 'err');
    return;
  }
  button.disabled = true;
  const result = await api.export.chat({ messages, format, title: 'Диалог MAI Code' });
  button.disabled = false;
  if (result?.ok) toast(`Сохранено: ${result.file}`);
  else if (result?.error) toast(result.error);
}

async function init() {
  // Корпоративный режим (F21): без входа — только экран входа, до любых других вызовов.
  const auth0 = await api.auth.status().catch(() => null);
  if (auth0?.required && !auth0.loggedIn) {
    showLoginOnly(auth0);
    watchSession();
    return;
  }
  if (auth0?.required) watchSession();
  state.settings = await api.settings.get();
  state.projectDir = state.settings.projectDir || '';
  state.model = state.settings.activeModel || '';
  state.runtimes = await api.runtimes.list();
  try {
    const modes = await api.permissions.modes();
    state.permissionMode = modes.current;
    state.permissionModes = modes.modes;
  } catch {
    state.permissionMode = 'manual';
    state.permissionModes = MODE_FALLBACK;
  }
  try {
    state.auth = await api.auth.status();
  } catch {
    state.auth = null;
  }
  updateChrome();
  applyRoleGuard();
  renderModels();
  renderRuntimes();
  renderModeSelect();
  await refreshTrust();
  await loadModels();
  await refreshSessions();
  renderAll();
  refreshBranch();
  // Первый запуск (CW6.2): ещё нет чатов, мастер не пройден — предложить роль.
  if ((!state.auth || state.auth.role === 'admin') && !state.settings.onboarding?.done && !(state.sessions || []).length) {
    openOnboarding().catch(() => {});
  }

  api.chat.onEvent(handleEvent);

  $('#new-chat').addEventListener('click', newChat);
  $('#sessions-scope')?.addEventListener('click', () => {
    state.sessionsAll = !state.sessionsAll;
    refreshSessions();
  });
  let searchTimer = null;
  $('#sessions-search')?.addEventListener('input', (event) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.sessionsQuery = event.target.value;
      refreshSessions();
    }, 200);
  });

// Экспорт всего диалога: меню форматов открывается по клику.
$('#export-chat').addEventListener('click', (event) => exportChat(event.currentTarget));

  // Кнопка проекта (N9) открывает меню; смена папки — его первый пункт.
  $('#project-pick')?.addEventListener('click', pickProject);
  $('#project-trust-item')?.addEventListener('click', () => openSettings('Безопасность'));
  $('#new-project-btn').addEventListener('click', newProjectModal);
  $('#projects-btn')?.addEventListener('click', openProjects);
  // Точка на ⚙ (N9): сразу вкладка «Обслуживание», где написано, что требует внимания.
  $('#settings-btn').addEventListener('click', () => openSettings($('#settings-dot')?.hidden === false ? 'Обслуживание' : ''));
  for (const button of document.querySelectorAll('#kind-toggle .kind-btn')) {
    button.addEventListener('click', () => setKind(button.dataset.kind));
  }
  syncKind(true);
  // Точка на ⚙ (N9): чуть позже, чтобы не тормозить запуск.
  setTimeout(() => refreshAttention().catch(() => {}), 1500);
  $('#mode-select').addEventListener('change', (event) => setPermissionMode(event.target.value));
  // Чип хода (N9): открыть/закрыть; клик вне окна и Esc — закрыть.
  $('#turn-chip')?.addEventListener('click', (event) => {
    event.stopPropagation();
    toggleTurnPop();
  });
  document.addEventListener('click', (event) => {
    if (!event.target.closest?.('.turn-wrap')) toggleTurnPop(false);
  });
  $('#turn-pop')?.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      toggleTurnPop(false);
      $('#turn-chip')?.focus();
    }
  });
  $('#send').addEventListener('click', send);
  $('#mic').addEventListener('click', toggleVoice);
  $('#stop').addEventListener('click', stopRun);

  $('#model-select').addEventListener('change', async (event) => {
    state.model = event.target.value;
    state.settings = await api.settings.save({ activeModel: state.model });
    updateChrome();
  });

  $('#runtime-select').addEventListener('change', (event) => {
    state.runtime = event.target.value;
    renderRunnerChip();
  });
  bindMenus();

  for (const button of document.querySelectorAll('[data-panel]')) {
    button.addEventListener('click', () => {
      const panel = button.dataset.panel;
      if (panel === 'boards') api.boards.open('delivery', '');
      if (panel === 'storage') api.boards.open('storage', '');
      if (panel === 'agents') openAgents();
      if (panel === 'memory') openMemory();
      if (panel === 'skills') openSkills();
      if (panel === 'providers' || panel === 'local-models') openProviders();
      if (panel === 'connectors') openConnectors();
      if (panel === 'runtimes') openRuntimes();
      if (panel === 'mcp') openMcp();
      if (panel === 'plugins') openPlugins();
      if (panel === 'docs') openDocs();
      if (panel === 'multica') openMultica();
      if (panel === 'sandbox') openSandboxes();
      if (panel === 'auth') openAuth();
    });
  }

  const input = $('#input');
  input.addEventListener('input', autosize);
  // Подсказки раньше Enter → отправить: стрелки, Tab и Enter выбирают из списка.
  input.addEventListener('keydown', onSuggestKey);
  input.addEventListener('input', updateSuggest);
  input.addEventListener('blur', () => setTimeout(closeSuggest, 150));
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      send();
    }
  });

  $('#attach').addEventListener('click', () => pickAttachments());
  const composer = $('#composer');
  composer.addEventListener('dragover', (event) => {
    event.preventDefault();
    composer.classList.add('dragover');
  });
  composer.addEventListener('dragleave', () => composer.classList.remove('dragover'));
  composer.addEventListener('drop', async (event) => {
    event.preventDefault();
    composer.classList.remove('dragover');
    // Electron отдаёт настоящие пути файлов: так работает любой размер и архив.
    const paths = Array.from(event.dataTransfer?.files || [])
      .map((file) => api.pathForFile?.(file) || '')
      .filter(Boolean);
    if (paths.length) await addPaths(paths);
    else await addBlobs(event.dataTransfer?.files);
  });
  $('#input').addEventListener('paste', async (event) => {
    const items = Array.from(event.clipboardData?.items || []);
    const images = items.filter((item) => item.kind === 'file' && item.type.startsWith('image/'));
    if (!images.length) return;
    event.preventDefault();
    await addBlobs(images.map((item) => item.getAsFile()).filter(Boolean));
  });
  renderAttachments();

  $('#messages').addEventListener('click', (event) => {
    const copy = event.target.closest('.copy-code');
    if (copy) {
      const code = copy.closest('pre')?.querySelector('code')?.textContent || '';
      const write = api.clipboard?.writeText
        ? Promise.resolve(api.clipboard.writeText(code))
        : navigator.clipboard.writeText(code);
      write.then(() => {
        copy.textContent = 'Скопировано';
        setTimeout(() => (copy.textContent = 'Копировать'), 1500);
      });
      return;
    }
    const link = event.target.closest('a[href]');
    if (link) {
      event.preventDefault();
      api.openExternal(link.getAttribute('href'));
    }
  });

  input.focus();
}

init();
