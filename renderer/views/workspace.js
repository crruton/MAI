/**
 * Экраны рабочего пространства (R4.1): хуки, проекты, каталог коннекторов и онбординг, плановые
 * задачи, корзина, панель «Разрешения», пакеты плагинов. Перенесено из renderer/app.js без
 * изменения поведения.
 */
import { $, api, decideTrust, el, field, loadModels, loadSession, newChat, openModal, paintKind, providerOf, refreshSessions, refreshTrust, state, toast } from '../app.js';
import { renderRuntimes, updateChrome } from './chat-view.js';

/* ---------- хуки (ADR 0035) ---------- */

export async function openHooks() {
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

export async function openProjects() {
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

/**
 * Шаг онбординга «Ключ модели»: без ключа первое сообщение не уйдёт, поэтому спрашиваем сразу.
 * Сохранить — тем же providers:save, проверить — запросом /models (как «Проверить» в «Провайдерах»).
 */
function keyStep({ step, providerId, provider, label, next }) {
  const input = el('input', { class: 'onboarding-key', type: 'password', placeholder: 'sk-…', autocomplete: 'off' });
  const status = el('p', { class: 'hint-text onboarding-key-status' });
  const check = async (button) => {
    const key = input.value.trim();
    if (!key) {
      status.textContent = 'Вставьте ключ или нажмите «Пропустить».';
      return;
    }
    button.disabled = true;
    status.textContent = 'Проверяю ключ…';
    const saved = await api.providers.save(providerId, { name: provider.name, baseURL: provider.baseURL, apiKey: key, models: provider.models || [] }).catch((err) => ({ ok: false, error: err?.message || String(err) }));
    const tested = saved?.ok ? await api.providers.test(providerId).catch((err) => ({ ok: false, error: err?.message || String(err) })) : saved;
    button.disabled = false;
    if (!tested?.ok) {
      status.textContent = `Не получилось: ${tested?.error || 'шлюз не ответил'}. Проверьте ключ или нажмите «Пропустить» — ключ можно ввести позже в «Провайдерах».`;
      return;
    }
    state.settings = await api.settings.get();
    await loadModels(true);
    renderRuntimes();
    toast(`${provider.name || providerId}: ключ работает, моделей ${tested.count ?? '—'}`, 'ok');
    next();
  };
  const go = el('button', { class: 'btn primary onboarding-key-save', type: 'button', text: 'Проверить и продолжить', onclick: (e) => check(e.currentTarget) });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') check(go);
  });
  step(
    [
      el('p', { class: 'onboarding-step', text: `${label} · Ключ модели` }),
      el('p', { text: `Агент отвечает через шлюз ${provider.name || providerId} (${provider.baseURL}). Вставьте API-ключ шлюза — его выдаёт тот, кто дал вам доступ к ${provider.name || providerId}.` }),
      field('API-ключ', input),
      status,
      el('p', { class: 'hint-text', text: 'Ключ хранится на этом компьютере в зашифрованном виде. Сменить ключ или добавить другой шлюз — «Кто выполняет ▾» → «Провайдеры и ключи…».' }),
    ],
    [el('button', { class: 'btn ghost onboarding-key-skip', type: 'button', text: 'Пропустить', onclick: next }), go],
  );
  setTimeout(() => input.focus(), 0);
}

export async function openOnboarding() {
  const info = await api.chat.roles();
  let chosen = null;
  // Нет ключа у провайдера активной модели — сначала шаг ключа (шагов 4 вместо 3).
  const providerId = String(state.model || state.settings?.activeModel || '').split('/')[0];
  const provider = providerOf(state.model || state.settings?.activeModel);
  const needKey = Boolean(provider && !provider.apiKeySet && provider.baseURL);
  const total = needKey ? 4 : 3;
  const label = (n) => `Шаг ${needKey ? n + 1 : n} из ${total}`;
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
        el('p', { class: 'onboarding-step', text: `${label(3)} · С чего начать` }),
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
        el('p', { class: 'onboarding-step', text: `${label(2)} · Набор установлен` }),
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
        el('p', { class: 'onboarding-step', text: `${label(1)} · Чем вы занимаетесь?` }),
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
  if (needKey) keyStep({ step, providerId, provider, label: `Шаг 1 из ${total}`, next: roles });
  else roles();
}

const CONNECTOR_STATUS = { ready: ['подключён', 'ok'], needs_auth: ['нужен вход', 'warn'] };
const CONNECTOR_AUTH = { oauth: 'Вход через браузер', token: 'Нужен токен — хранится зашифрованным' };

/** Кнопка «Подключить» или «Отключить» облачного коннектора; refresh — перерисовать список. */
function connectorButton(c, token, refresh) {
  if (c.installed) {
    return el('button', {
      class: 'btn ghost small connector-remove',
      type: 'button',
      text: 'Отключить',
      onclick: async () => {
        if (!window.confirm(`Отключить ${c.name}? Вход и токен будут удалены.`)) return;
        await api.mcp.removeConnector(c.id);
        refresh();
      },
    });
  }
  return el('button', {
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
      refresh();
    },
  });
}

/** Карточка облачного коннектора. */
function connectorCard(c, refresh) {
  const needsToken = c.auth === 'token' && !c.installed;
  const token = needsToken ? el('input', { class: 'connector-token', type: 'password', placeholder: c.tokenHint || 'токен', autocomplete: 'off' }) : null;
  const [label, tone] = c.installed ? CONNECTOR_STATUS[c.status] || [c.status, ''] : ['', ''];
  return el('div', { class: `connector${c.installed ? ' installed' : ''}`, 'data-id': c.id }, [
    el('div', { class: 'connector-head' }, [
      el('b', { text: c.name }),
      el('span', { class: 'hint-text', text: ` · ${c.category}${c.source === 'managed' ? ' · от организации' : ''}` }),
      label ? el('span', { class: `badge ${tone}`, text: label }) : null,
    ]),
    el('div', { class: 'hint-text', text: c.description }),
    el('div', { class: 'hint-text connector-auth', text: CONNECTOR_AUTH[c.auth] || 'Без входа' }),
    token,
    needsToken && c.tokenUrl ? el('button', { class: 'btn ghost small', type: 'button', text: 'Где взять токен', onclick: () => api.openExternal(c.tokenUrl) }) : null,
    el('div', { class: 'connector-actions' }, [
      connectorButton(c, token, refresh),
      c.docs ? el('button', { class: 'btn ghost small', type: 'button', text: 'Описание', onclick: () => api.openExternal(c.docs) }) : null,
    ]),
  ]);
}

const LOCAL_STATUS = { ready: ['работает', 'ok'], off: ['выключен', ''], missing: ['не настроен', ''], error: ['не отвечает', 'warn'] };

/** Карточка локального коннектора; run(action, card) — действие кнопки. */
function localConnectorCard(c, run) {
  const [label, tone] = LOCAL_STATUS[c.status] || [c.status, ''];
  return el('div', { class: `connector local${c.status === 'ready' ? ' installed' : ''}`, 'data-id': c.id }, [
    el('div', { class: 'connector-head' }, [el('b', { text: c.name }), el('span', { class: `badge ${tone}`, text: label })]),
    el('div', { class: 'hint-text', text: c.description }),
    c.detail ? el('div', { class: 'hint-text connector-detail', text: c.detail }) : null,
    el('div', { class: 'connector-actions' }, [
      el('button', { class: `btn small local-action ${c.action.kind === 'toggle' && !c.action.enabled ? 'primary' : 'ghost'}`, type: 'button', text: c.action.label, onclick: () => run(c.action, c) }),
      c.extra ? el('button', { class: 'btn ghost small local-extra', type: 'button', text: c.extra.label, onclick: () => run(c.extra, c) }) : null,
    ]),
  ]);
}

export async function openConnectors({ only = [] } = {}) {
  const grid = el('div', { class: 'connectors' });
  const render = async () => {
    // Из онбординга (CW6.2) — только коннекторы, подходящие роли.
    const list = (await api.mcp.connectors()).filter((c) => !only.length || only.includes(c.id));
    grid.replaceChildren(...list.map((c) => connectorCard(c, render)));
  };
  // Локальные коннекторы (CW3.3, ADR 0072): сервисы на вашей машине или в сети команды.
  const localGrid = el('div', { class: 'connectors local-connectors' }, [el('p', { class: 'hint-text', text: 'Проверяю локальные сервисы…' })]);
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
    localGrid.replaceChildren(...cards.map((c) => localConnectorCard(c, runLocal)));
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

export async function openSchedule() {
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

export function formatBytes(n) {
  if (n < 1024) return `${n} Б`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} КБ`;
  return `${(n / 1024 / 1024).toFixed(1)} МБ`;
}

export async function openTrash() {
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

export async function openPermissions() {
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

export async function openSubagents() {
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

/** Итог действия с пакетом: ошибка — тостом; список команд перечитать, окно — перерисовать. */
async function packageChanged(r, refresh) {
  if (r?.ok === false) toast(r.error || 'Не удалось', 'err');
  state.commands = null;
  refresh();
}

/** Строка установленного пакета: включить/выключить, удалить (только глобальный). */
function packageRow(p, refresh) {
  const toggle = el('input', {
    type: 'checkbox',
    checked: p.enabled ? 'checked' : null,
    onchange: async (e) => packageChanged(await api.chat.togglePackage(p.name, e.target.checked), refresh),
  });
  const remove = async () => {
    if (!window.confirm(`Удалить пакет «${p.name}»?`)) return;
    packageChanged(await api.chat.uninstallPackage(p.name), refresh);
  };
  return el('div', { class: `package-row${p.enabled ? '' : ' disabled'}` }, [
    el('label', { class: 'package-toggle', title: p.enabled ? 'Выключить' : 'Включить' }, [toggle]),
    el('div', { class: 'package-info' }, [
      el('b', { text: `${p.name}${p.version ? ` ${p.version}` : ''}` }),
      el('span', { class: 'hint-text', text: ` · ${p.source === 'project' ? 'проект' : 'глобальный'}${p.executable ? ' · исполняемый код' : ''}` }),
      p.description ? el('div', { class: 'hint-text', text: p.description }) : null,
      el('div', { class: 'package-parts', text: packageParts(p.parts) }),
    ]),
    p.source === 'global' ? el('button', { class: 'btn ghost small', type: 'button', text: 'Удалить', onclick: remove }) : null,
  ]);
}

function marketState(p) {
  if (p.installedVersion === null) return '';
  return p.updateAvailable ? ` · установлена ${p.installedVersion || 'без версии'}` : ' · установлен';
}

/** Пакет каталога: установить или обновить. onInstalled(r) — после успешной установки. */
function marketPackageRow(m, p, onInstalled) {
  const installed = p.installedVersion !== null;
  const install = async (e) => {
    e.currentTarget.disabled = true;
    const r = await api.chat.installFromMarketplace(m.name, p.name, installed);
    if (r?.ok === false) {
      toast(r.error || 'Пакет не установлен', 'err');
      e.currentTarget.disabled = false;
      return;
    }
    for (const w of r.warnings || []) toast(w, 'err');
    toast(`${p.updateAvailable ? 'Обновлён' : 'Установлен'} ${r.package.name} ${r.package.version || ''}: ${packageParts(r.package.parts)}`, 'ok');
    state.commands = null;
    onInstalled(r);
  };
  return el('div', { class: 'market-row', 'data-package': p.name }, [
    el('div', { class: 'package-info' }, [
      el('b', { text: `${p.name}${p.version ? ` ${p.version}` : ''}` }),
      el('span', { class: 'hint-text market-state', text: marketState(p) }),
      p.description ? el('div', { class: 'hint-text', text: p.description }) : null,
    ]),
    installed && !p.updateAvailable
      ? el('span')
      : el('button', { class: `btn small ${p.updateAvailable ? 'primary' : 'ghost'} market-install`, type: 'button', text: p.updateAvailable ? 'Обновить' : 'Установить', onclick: install }),
  ]);
}

/** Каталог (маркетплейс, ADR 0042) с его пакетами. */
function marketBlock(m, renderMarket, onInstalled) {
  return el('div', { class: 'market', 'data-market': m.name }, [
    el('div', { class: 'market-head' }, [
      el('b', { text: m.name }),
      el('span', { class: 'hint-text', text: ` · ${m.url}${m.description ? ` · ${m.description}` : ''}` }),
      el('button', { class: 'btn ghost small', type: 'button', text: 'Убрать', onclick: async () => renderMarket(await api.chat.removeMarketplace(m.name)) }),
    ]),
    m.error ? el('p', { class: 'hint-text', text: m.error }) : null,
    ...m.packages.map((p) => marketPackageRow(m, p, onInstalled)),
  ]);
}

export async function openPackages() {
  const box = el('div', { class: 'packages-list' });
  const source = el('input', { class: 'sessions-search package-source', placeholder: 'Папка с mai-package.json или git-URL (https://…)' });
  const render = async () => {
    const info = await api.chat.packages(state.projectDir);
    box.replaceChildren(
      ...(info.packages.length ? info.packages.map((p) => packageRow(p, render)) : [el('div', { class: 'sessions-empty', text: 'Пакетов нет.' })]),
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
    const onInstalled = (r) => {
      renderMarket(r);
      render();
    };
    market.replaceChildren(
      ...(list.length
        ? list.map((m) => marketBlock(m, renderMarket, onInstalled))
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
  const refreshMarkets = async () => {
    const r = await api.chat.refreshMarketplaces();
    if (r?.errors?.length) toast(r.errors.join('; '), 'err');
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
        el('button', { class: 'btn ghost small', type: 'button', text: 'Обновить каталоги', onclick: refreshMarkets }),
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
