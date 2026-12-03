/**
 * Слэш-команды (runSlash), git в чате: /commit и /review (CC11.1, CC11.3, ADR 0059), рабочие копии
 * для чатов (CC11.5, ADR 0076). Перенесено из renderer/app.js без изменения поведения (R4.1).
 */
import { $, INIT_PROMPT, MODE_FALLBACK, api, applyRename, autosize, compactNow, el, field, forkChat, importChat, modelLabel, newChat, openContext, openCost, openModal, openResume, openRewindList, refreshBranch, refreshSessions, refreshTrust, renameChat, renderAll, send, setPermissionMode, state, toast } from '../app.js';
import { updateChrome } from './chat-view.js';
import { openMemory } from './settings.js';
import { openConnectors, openHooks, openOnboarding, openPackages, openPermissions, openProjects, openSchedule, openSubagents, openTrash } from './workspace.js';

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
export function keepLocalCards(prev, next) {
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

export function shipStatusNode(message) {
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
export const fmtBytes = (n) => {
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
export function tabifySettings(modal, initialTab = '') {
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
export async function openCleanup() {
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
export async function openUpdates() {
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
export async function openPrivacy() {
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

export async function loadCommands() {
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
export async function runSlash(text) {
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
