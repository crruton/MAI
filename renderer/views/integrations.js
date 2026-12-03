/**
 * Экраны интеграций (R4.1): провайдеры, рантаймы, встроенная документация, MCP, плагины, Multica,
 * Docker-песочницы. Перенесено из renderer/app.js без изменения поведения.
 */
import { renderMarkdown } from '../markdown.js';
import { $, api, el, field, loadModels, openModal, state, toast } from '../app.js';
import { renderRuntimes } from './chat-view.js';
import { openConnectors } from './workspace.js';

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

export async function openProviders() {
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

export async function openRuntimes() {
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

export async function openDocs(start = 'README.md') {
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

export async function openMcp() {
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

export async function openPlugins() {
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

export async function openMultica() {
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

export async function openSandboxes() {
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
