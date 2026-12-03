/**
 * События агента из main-процесса (R4.1): поток ответа, инструменты, подтверждения, вопросы,
 * компакция, ревизор, итог. Перенесено из renderer/app.js без изменения поведения.
 */
import { $, api, autosize, el, loadSession, refreshBranch, refreshCheckpoints, refreshPermissionMode, refreshResults, refreshSessions, renderAll, renderContextMeter, renderQueue, renderTodos, scheduleRender, send, setHint, setRunning, showMemorySuggest, state, toast } from '../app.js';
import { notify, openQuestion, safeJson } from './chat-view.js';
import { keepLocalCards } from './commands.js';

/* ---------- события ---------- */

export function handleEvent(event) {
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

export const RISK_LABEL = { low: 'Низкий риск', medium: 'Средний риск', high: 'Высокий риск' };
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
export function diffView(diff, { limit = 400 } = {}) {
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

export function approvalCard() {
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
