/**
 * Отрисовка чата (R4.1): сообщения и карточки инструментов, вопросы агента и карточка плана
 * (CC1.7, CC1.8), список сессий, рантаймы, модели, меню. Перенесено из renderer/app.js без
 * изменения поведения.
 */
import { renderMarkdown } from '../markdown.js';
import { $, api, contextLabel, el, enabledRuntimes, exportChat, fmtDate, forkChat, loadSession, modelLabel, newChat, openRewind, providerOf, refreshSessions, renameChat, renderAll, selectModel, selectRuntime, send, shortPath, startEdit, state, toast } from '../app.js';
import { RISK_LABEL, diffView } from './events.js';
import { fmtBytes, shipStatusNode } from './commands.js';
import { closePickers, createPicker } from './picker.js';

/* ---------- вопросы агента и карточка плана (CC1.7, CC1.8) ---------- */

/**
 * Системное уведомление, когда окно не в фокусе (CC7.14): агент ждёт ответа
 * или закончил. Клик возвращает окно.
 */
export function notify(title, body) {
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

export function openQuestion(event) {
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

export function questionCard() {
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

export function emptyState() {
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
export function pickExportFormat(anchor, { chatFile = false } = {}) {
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

/** Реплика пользователя: «изменить» и «вернуться сюда» — у сохранённого чата, пока агент не работает. */
function userNode(message, index) {
  const edited = state.checkpointTurns?.has(index);
  const actions = state.sessionId && index >= 0 && !state.running;
  return el('div', { class: `msg msg-user${state.editingTurn === index ? ' editing' : ''}` }, [
    actions ? el('button', { class: 'edit-btn', type: 'button', title: 'Изменить и отправить заново: сообщение и всё после него заменятся', text: '✎', onclick: () => startEdit(index) }) : null,
    actions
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

function compactionNode(message) {
  return el('div', { class: 'msg msg-compaction' }, [
    el('details', { class: 'compaction-card' }, [
      el('summary', { text: `Контекст ${message.auto ? 'автоматически ' : ''}сжат: ${message.messages || 0} сообщений → сводка${message.instructions ? ` (учтено: ${message.instructions})` : ''}` }),
      el('div', { class: 'md', html: renderMarkdown(message.content || '') }),
    ]),
  ]);
}

/** Карточка замечания (хук или ревизор): заголовок и текст без служебного префикса. */
function remarkNode(cardClass, head, text) {
  return el('div', { class: 'msg msg-review' }, [el('div', { class: cardClass }, [el('div', { class: 'review-head', text: head }), el('div', { class: 'md', html: renderMarkdown(text) })])]);
}

/** Токены шага (A3.8): вход · выход, из входа — кэш. */
function usageBadge(u) {
  return el('span', {
    class: 'msg-usage',
    text: `↑${contextLabel(u.input)} ↓${contextLabel(u.output)}`,
    title: `Токены шага: вход ${u.input}${u.cached ? ` (из кэша ${u.cached})` : ''}, выход ${u.output}, всего ${u.total}`,
  });
}

function assistantNode(message) {
  const head = el('div', { class: 'msg-head' }, [el('div', { class: 'msg-name', text: `MAI · ${modelLabel(message.model || state.model)}` })]);
  if (message.usage) head.append(usageBadge(message.usage));
  if (message.content) head.append(exportMenu(message.content));
  const body = el('div', { class: 'msg-body' }, [head]);
  if (message.reasoning) body.append(thinkingBlock(message.reasoning));
  if (message.content) body.append(el('div', { class: 'md', html: renderMarkdown(message.content) }));
  if (message.tool_calls?.length) body.append(el('div', { class: 'tools' }, message.tool_calls.map((call) => toolCard(call.id, call.function.name, safeJson(call.function.arguments)))));
  return el('div', { class: 'msg msg-assistant' }, [el('div', { class: 'avatar', text: 'M' }), body]);
}

/** Узел сообщения по роли. */
const MESSAGE_NODES = {
  user: userNode,
  'ship-status': (message) => shipStatusNode(message),
  runtime: (message) => runtimeNode(message.name || 'Рантайм', message.content || '', message.code, false),
  compaction: compactionNode,
  hook: (message) => remarkNode('review-card hook-card', `Хук ${message.event || ''} · работа не принята`, String(message.content || '').replace(/^\[Хук [^\]]+\]\s*/, '')),
  // Замечание ревизора — не реплика пользователя (ADR 0027, A3.4).
  review: (message) => remarkNode('review-card', `Ревизор · раунд ${message.round || ''} · на доработку`, String(message.content || '').replace(/^\[Ревизор, раунд \d+\]\s*/, '')),
  assistant: assistantNode,
};

export function messageNode(message, index = -1) {
  return Object.hasOwn(MESSAGE_NODES, message.role) ? MESSAGE_NODES[message.role](message, index) : null;
}

export function liveNode() {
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

export function runtimeNode(name, output, code, running) {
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

export function safeJson(raw) {
  try {
    return JSON.stringify(JSON.parse(raw || '{}'));
  } catch {
    return String(raw || '');
  }
}

const toolPath = (value) => String(value || '').split(/[\\/]/).filter(Boolean).slice(-2).join('/');
const diffStats = (result) => (result?.diff ? ` +${result.diff.added} −${result.diff.removed}` : '');
function readRange(args) {
  if (!args.offset && !args.limit) return '';
  const from = args.offset || 1;
  return `:${from}${args.limit ? `-${from + args.limit - 1}` : ''}`;
}

/** Заголовки известных инструментов: имя → (args, result) → { verb, detail }. */
const TOOL_TITLES = {
  read_file: (args) => ({ verb: 'Read', detail: `${toolPath(args.path)}${readRange(args)}` }),
  list_files: (args) => ({ verb: 'List', detail: toolPath(args.path) || '.' }),
  grep: (args) => ({ verb: 'Grep', detail: `${args.pattern || ''}${args.path ? ` в ${toolPath(args.path)}` : ''}` }),
  write_file: (args, result) => ({ verb: result?.diff?.created ? 'Create' : 'Write', detail: `${toolPath(args.path)}${diffStats(result)}` }),
  edit_file: (args, result) => ({ verb: 'Edit', detail: `${toolPath(args.path)}${diffStats(result)}` }),
  run_shell: (args) => ({ verb: 'Bash', detail: String(args.command || '') }),
  memory_append: (args) => ({ verb: 'Memory', detail: `+ ${args.scope || 'project'}` }),
  ask_user: (args) => ({ verb: 'Ask', detail: args.questions?.[0]?.question || '' }),
  exit_plan: () => ({ verb: 'Plan', detail: 'план на согласование' }),
  load_skill: (args) => ({ verb: 'Skill', detail: args.name || '' }),
  agent: (args) => ({ verb: `Agent ${args.type || ''}`.trim(), detail: args.description || String(args.prompt || '').slice(0, 120) }),
};

/** Заголовок карточки инструмента по-человечески (CC7.2): «Edit main.js +3 −1», «Bash npm test». */
function toolTitle(name, argsText, result) {
  let args = {};
  try {
    args = JSON.parse(argsText || '{}');
  } catch {
    args = {};
  }
  if (Object.hasOwn(TOOL_TITLES, name)) return TOOL_TITLES[name](args, result);
  return { verb: name.startsWith('mcp__') ? `MCP ${name.split('__')[1]}` : name, detail: String(argsText || '').slice(0, 160) };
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

export function renderSessions() {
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

/* ---------- выбор модели и рантайма (ADR 0145) ---------- */

/** Пикеры создаются один раз: их списки перерисовываются данными. */
let modelPicker = null;
let runtimePicker = null;

function ensurePickers() {
  modelPicker ||= createPicker({
    field: $('#model-select'),
    list: $('#model-list'),
    searchable: true,
    searchPlaceholder: 'Поиск модели…',
    onPick: (key) => selectModel(key),
  });
  runtimePicker ||= createPicker({
    field: $('#runtime-select'),
    list: $('#runtime-list'),
    onPick: (id) => selectRuntime(id),
  });
}

export function renderModels() {
  ensurePickers();
  if (!state.models.length) {
    modelPicker.update([{ value: state.model, label: state.model || 'Модели не загружены', disabled: true }], state.model);
    return;
  }

  if (!state.models.some((m) => m.key === state.model) && state.models[0]) {
    state.model = state.models[0].key;
  }
  modelPicker.update(
    state.models.map((model) => ({
      value: model.key,
      label: `${model.name}${model.context ? ` · ${contextLabel(model.context)}` : ''}`,
      group: model.providerName || model.provider,
    })),
    state.model,
  );
  renderRunnerChip();
}

/**
 * Точка на ⚙ (N9): обновление высокого риска (/updates) или место для очистки
 * от 100 МБ при стабильной версии (/cleanup). Без неё ⚙ ничего не просит.
 */
export async function refreshAttention() {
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
export function renderRunnerChip() {
  const name = $('#runner-chip .runner-name');
  if (!name) return;
  const runtime = state.runtime && state.runtime !== 'agent' ? (state.runtime === '__all__' ? 'все рантаймы параллельно' : state.runtimes?.[state.runtime]?.name || state.runtime) : '';
  name.textContent = runtime || (state.model ? modelLabel(state.model) : 'модель не выбрана');
  $('#runner-chip').title = runtime ? `Внешний агент: ${runtime}` : `Модель: ${state.model || '—'}`;
}

/** Всплывающие меню шапки и «Кто выполняет»: одно открыто, клик вне или Esc — закрыть. */
export function closeMenus(except = null) {
  // Списки выбора живут внутри панелей: закрытая панель не должна оставлять
  // открытым свой список при следующем открытии.
  closePickers();
  // Окно чипа хода — тоже всплывающее: открыто одно окно за раз.
  for (const pop of document.querySelectorAll('.menu-pop, .turn-pop')) {
    if (pop === except) continue;
    pop.hidden = true;
    document.querySelector(`[aria-controls="${pop.id}"]`)?.setAttribute('aria-expanded', 'false');
  }
}
export function bindMenus() {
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

export function renderRuntimes() {
  ensurePickers();
  const items = [{ value: 'agent', label: 'Встроенный агент' }];
  const enabled = enabledRuntimes();
  if (enabled.length > 1) {
    items.push({ value: '__all__', label: `Все включённые (${enabled.length}, параллельно)` });
  }
  for (const [id, runtime] of Object.entries(state.runtimes)) {
    const disabled = runtime.enabled === false;
    items.push({ value: id, label: `${runtime.name || id}${disabled ? ' (выкл.)' : ''}`, disabled });
  }
  if (state.runtime !== 'agent' && state.runtime !== '__all__' && !state.runtimes[state.runtime]) {
    state.runtime = 'agent';
    renderRunnerChip();
  }
  if (state.runtime === '__all__' && enabled.length < 2) state.runtime = 'agent';
  runtimePicker.update(items, state.runtime);
}

export function updateChrome() {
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
