/**
 * Доска: вкладка repowise (R4.3). Перенесено из renderer/board.js без изменения поведения.
 */
import { $, api, esc, loadRepowise, render, state, toast } from '../board.js';

/* ---------- repowise ---------- */

const MCP_STATES = { ready: ['green', 'отвечает'], connecting: ['amber', 'подключается'], error: ['red', 'ошибка'], disconnected: ['amber', 'не запущен'], needs_auth: ['amber', 'нужен вход'] };

/** Карточка MCP-сервера `serve --no-ui` (F13): состояние, перезапуски, кнопка. */
function repowiseMcpCard(mcp) {
  if (!mcp) {
    return `<div class="status-card repowise-mcp">
      <div class="name">MCP-сервер <span class="badge amber">не подключён</span></div>
      <div class="detail">нажмите «Подключить MCP»</div>
    </div>`;
  }
  const [color, label] = MCP_STATES[mcp.status] || ['red', mcp.status];
  const time = (iso) => (iso ? new Date(String(iso).split(' · ')[0]).toLocaleString() : '');
  const lines = [];
  if (mcp.error) lines.push(esc(mcp.error));
  lines.push(mcp.restarts ? `перезапусков: ${mcp.restarts}, последний — ${esc(time(mcp.lastRestartAt))}` : 'перезапусков не было');
  if (mcp.lastTimeout) lines.push(`причина: ${esc(String(mcp.lastTimeout).split(' · ')[1] || '')}`);
  return `<div class="status-card repowise-mcp">
    <div class="name">MCP-сервер <span class="badge ${color}">${esc(label)}</span>
      <button class="btn small ghost" data-act="repowise-restart">Перезапустить</button></div>
    <div class="detail">${lines.join('<br>')}</div>
  </div>`;
}

export function storageRepowise() {
  const status = state.repowiseStatus;
  return `
    <div class="split">
      <div class="card">
        <div class="card-head"><h2>Repowise</h2><button class="btn small" data-act="repowise-refresh">Проверить</button></div>
        <div class="status-grid">
          <div class="status-card">
            <div class="name">CLI ${status?.installed ? '<span class="badge green">установлен</span>' : '<span class="badge red">не найден</span>'}</div>
            <div class="detail">${esc(status?.version || status?.error || 'нажмите «Проверить»')}</div>
          </div>
          <div class="status-card">
            <div class="name">Индекс ${status?.indexed ? '<span class="badge green">есть</span>' : '<span class="badge amber">нет</span>'}</div>
            <div class="detail mono">${esc(status?.indexPath || '')}</div>
          </div>
          ${repowiseMcpCard(status?.mcp)}
        </div>
        <div class="head-actions" style="margin-top:12px">
          <button class="btn primary" data-act="repowise-install">Установить</button>
          <button class="btn" data-act="repowise-init">Индексировать</button>
          <button class="btn ghost" data-act="repowise-update">Обновить индекс</button>
          <button class="btn ghost" data-act="repowise-doctor">Doctor</button>
        </div>
        <div class="head-actions" style="margin-top:8px">
          <button class="btn" data-act="repowise-mcp">Подключить MCP</button>
          <button class="btn ghost" data-act="repowise-serve">Открыть дашборд</button>
        </div>
        <p class="muted" style="margin:12px 0 0">
          Repowise индексирует код, git-историю и тесты локально. Агент спрашивает индекс вместо чтения файлов — это
          сокращает расход токенов. MCP-сервер запускается командой <span class="mono">repowise serve --no-ui</span> в папке проекта;
          если он не ответил за 60 с, MAI перезапускает его и повторяет запрос.
        </p>
      </div>

      <div>
        <div class="card">
          <div class="card-head"><h2>Запрос к индексу</h2></div>
          <div class="inline-form">
            <input class="input" id="repowise-query" placeholder="Что сломается, если изменить agent.js?" />
            <button class="btn" data-act="repowise-ask">Спросить</button>
            <button class="btn ghost" data-act="repowise-search">Поиск</button>
          </div>
          <pre class="output" style="margin-top:10px">${esc(state.repowiseOutput || 'Ответ появится здесь.')}</pre>
        </div>

        <div class="card">
          <div class="card-head"><h2>Что даёт</h2></div>
          <dl class="kv">
            <dt>Меньше токенов</dt><dd>агент получает карточки файлов и зависимостей вместо grep по всему репозиторию</dd>
            <dt>Единая база</dt><dd>индекс общий для всех агентов и людей в проекте</dd>
            <dt>Риск изменений</dt><dd><span class="mono">repowise risk</span> показывает, что затронуто и какие тесты запустить</dd>
            <dt>Дистилляция</dt><dd>вывод тестов и установки сжимается перед отправкой модели</dd>
          </dl>
          <p class="muted" style="margin:10px 0 0">
            Ограничение: Repowise — Python-приложение; для работы нужен Python и установка через <span class="mono">uv</span> или
            <span class="mono">pipx</span>. Без него MAI Code продолжает работать обычными инструментами.
          </p>
        </div>
      </div>
    </div>`;
}

export async function repowiseAction(action) {
  try {
    if (action === 'install') {
      toast('Устанавливаю repowise, это может занять несколько минут…');
      const res = await api.repowise.install();
      toast(res.ok ? 'Repowise установлен' : `Не удалось: ${String(res.output || res.error || '').slice(0, 300)}`, res.ok ? 'ok' : 'err');
      state.repowiseOutput = res.output || '';
      await loadRepowise();
      return;
    }
    if (action === 'mcp') {
      const res = await api.repowise.connectMcp({ projectDir: state.projectDir });
      toast(res.ok ? 'MCP repowise подключён' : `MCP: ${res.error || 'не удалось подключить'}`, res.ok ? 'ok' : 'err');
      state.repowiseOutput = JSON.stringify(res, null, 2);
      render();
      return;
    }
    if (action === 'restart') {
      toast('Перезапускаю MCP-сервер repowise…');
      const res = await api.repowise.restartMcp();
      toast(res.ok ? 'MCP repowise перезапущен' : `MCP: ${res.error || 'не удалось перезапустить'}`, res.ok ? 'ok' : 'err');
      await loadRepowise();
      return;
    }
    if (action === 'serve') {
      const res = await api.repowise.serve({ projectDir: state.projectDir });
      state.repowiseOutput = res.output || res.url || '';
      toast(res.ok ? `Дашборд: ${res.url}` : 'Не удалось запустить дашборд', res.ok ? 'ok' : 'err');
      render();
      return;
    }
    toast('Выполняю…');
    const res = await api.repowise[action]({ projectDir: state.projectDir });
    state.repowiseOutput = res.output || res.error || JSON.stringify(res, null, 2);
    toast(res.ok ? 'Готово' : `Ошибка: ${String(res.error || res.output || '').slice(0, 200)}`, res.ok ? 'ok' : 'err');
    await loadRepowise();
  } catch (err) {
    state.repowiseOutput = `Ошибка: ${err.message}`;
    toast(`Repowise: ${err.message}`, 'err');
    render();
  }
}

export async function repowiseQuery(kind) {
  const query = $('#repowise-query')?.value.trim();
  if (!query) {
    toast('Введите запрос', 'err');
    return;
  }
  state.repowiseOutput =
    kind === 'search'
      ? 'Запрашиваю индекс… Поиск по большому проекту может занять до двух минут.'
      : 'Запрашиваю индекс…';
  render();
  // CLI внутри main имеет таймаут 120 с; страховка в UI не даёт вечному лоадеру,
  // если IPC почему-то не завершится.
  let timedOut = false;
  const guard = setTimeout(() => {
    timedOut = true;
    state.repowiseOutput = 'Индекс не ответил за две минуты. Проверьте repowise doctor или повторите позже.';
    render();
  }, 130_000);
  try {
    const res = await api.repowise[kind]({ projectDir: state.projectDir, question: query, query });
    if (!timedOut) state.repowiseOutput = res.output || res.error || '(пусто)';
  } catch (err) {
    if (!timedOut) {
      state.repowiseOutput = `Ошибка: ${err.message}`;
      toast(`Repowise: ${err.message}`, 'err');
    }
  } finally {
    clearTimeout(guard);
  }
  render();
}
