# Состояние кода MAI и план рефакторинга

Дата актуальности: 02.12.2026, коммит `1f358ef`. Инструменты: repowise 0.59.0 (`repowise init
--no-prose`: граф, история git, маркеры здоровья, мёртвый код, расхождения документации; без
модели), свой скрипт поиска неиспользуемых экспортов, ручная проверка находок. Задачи плана — эпик
[R в бэклоге](BACKLOG-TEAM.md#r-здоровье-кода).

## Итог

| Показатель | Значение | Что значит |
|---|---|---|
| Файлов кода в анализе | 345 (341 продуктовых) | JS: Electron main, renderer, `electron/lib`, `scripts` |
| Средняя оценка здоровья | 4.77 из 10 | у горячих файлов — 2.6 |
| Находок | 3 062: 136 critical, 273 high, 2 116 medium, 537 low | 1 275 из них — «сложный код без теста» |
| Мёртвый код | почти нет | 2 экспорта без единого использования, ни одного модуля без импортов |
| Дубли | 47 файлов с заметным дублированием | в продукте — `tools/fs.js` ↔ `tools/shell.js` (31%), `skills.js` (30%) |
| Bus factor | 1 во всех 11 компонентах | весь код пишет один автор (с агентами) |

Главная проблема — не мёртвый код и не дубли, а **три монолита** с высокой сложностью, частыми
правками и багфиксами: `electron/lib/agent.js`, `electron/main.js`, `renderer/app.js`. Через них
проходит почти каждая задача, и именно в них за полгода было больше всего исправлений.

## 1. Сложность и монолиты

| Файл | Строк | Худшая функция | CCN | Багфиксов за 6 мес. |
|---|---|---|---|---|
| `renderer/app.js` | 7 355 | `openSettings` (481 строка) | 90 | 5 |
| `electron/main.js` | 4 311 | обработчик `ipcMain.handle`; всего 245 обработчиков | 94 | 4 |
| `electron/lib/agent.js` | 1 191 | `runAgentInner` (806 строк) | 305 | 3 |
| `renderer/board.js` | 2 758 | — | 28 | — |
| `electron/lib/tool-runner.js` | 223 | `runToolCall` | 74 | — |
| `electron/lib/config.js` | 392 | `saveSettings` | 52 | — |
| `electron/lib/ship/steward.js` | 277 | `runSteward` | 94 | — |
| `electron/lib/ship/approve.js` | 190 | `runApprove` | 45 | — |
| `scripts/mai-ship.mjs` | 226 | `runRole` | 63 | — |
| `electron/lib/boards.js` | 569 | `scanQuality` (153 строки) | 50 | — |
| `electron/lib/catalog-check.js` | 157 | `checkCatalog` | 45 | — |
| `electron/lib/ship/policy.js` | 182 | `validatePolicy` | 63 | — |

CCN — цикломатическая сложность; больше 15–20 уже трудно тестировать. `runAgentInner` с CCN 305 —
один цикл агента целиком: запрос, транспорт (chat/responses), вызовы инструментов, текстовый
протокол, компакция, повторы, ревизор.

Ещё в renderer: `handleEvent` (CCN 79), `runSlash` (66), `openMultica` (65), `openPackages` (49).

## 2. Скрытая связность

repowise видит файлы, которые меняются вместе, но не связаны импортом:

| Пара | Совместных правок | Причина |
|---|---|---|
| `renderer/app.js` ↔ `electron/lib/commands.js` | 96% | слэш-команды описаны дважды: в main и в renderer |
| `renderer/app.js` ↔ `electron/lib/ipc-schemas.js` | 85% | канал IPC = схема + `main.js` + `preload.cjs` + вызов в renderer |
| `renderer/board.js` ↔ `electron/main.js`, `preload.cjs` | 71% | то же для досок |
| `scripts/mai-ship.mjs` ↔ `ci/mai-ship.gitlab-ci.yml` | 100% | флаги CLI и шаблон CI не связаны контрактом |

Новый канал IPC сейчас — четыре файла руками (ARCHITECTURE: «добавляй в preload и main»). Это
источник рассинхронизации и самая частая причина правок в `main.js`.

## 3. Дубли и противоречия

**Таблица классов инструментов — в пяти местах.** Источник истины — `BUILTIN` в
`electron/lib/policy.js`. Рядом живут списки в `permissions.js` (`READ_TOOLS`, `WRITE_TOOLS`,
`SHELL_TOOLS`), `agent-defs.js` (`READ_TOOLS`), `agent.js` (`REVIEWER_TOOLS`, `CODE_ONLY_TOOLS`),
`injection.js` (`DATA_TOOLS`). Они уже расходятся: в `permissions.js` нет `glob`, `read_document`,
`preview_document`, `diagnostics`. Старые `decide()` и `hiddenToolsForMode()` из `permissions.js`
вызывают только тесты (комментарий в коде: «оставлена для старых вызовов и тестов»). Пока это не
баг, но новый инструмент легко добавить в один список и забыть в другом.

**Копии кода в продукте:**

- `electron/lib/tools/fs.js` ↔ `tools/shell.js`: 31% файла, 48 пар клонов (проверка путей, вывод
  в файл), меняются вместе.
- `electron/lib/skills.js` — 30% файла дублируется в других файлах; `commands.js`, `agent-defs.js`,
  `multica-skills.js`, `skills.js` одинаково обходят папки и читают файлы с frontmatter.
- `electron/lib/tools/repowise.js` (83%), `tools/web.js` (67%), `deploy.js` (57%),
  `export/zip.js` (47%) — однотипные обёртки вызова процесса или HTTP.

**Копии в скриптах:** `skills-export.mjs` ↔ `multica-skills.mjs` (74–81%, одна и та же обработка
аргументов и каталога); `marketplace-publish.mjs`, `marketplace-expire.mjs`, `ship-review-eval.mjs`
(40–58%: аргументы, env, клиент Authentik); `smoke-*.mjs` и `test-*.mjs` (40–67%: свой `check()` и
запуск процесса в каждом файле).

**Документация, которая противоречит коду** (из 44 находок repowise реальны эти; остальные —
пути в проектах пользователей и в других репозиториях):

- ADR 0015 (accepted) описывает `ensureMermaid()` и `renderMermaidInto()` в `renderer/board.js` —
  их нет; mermaid сейчас обрабатывают `attachments.js`, `boards.js`, `plantuml.js`. Нужно
  дополнение к ADR.
- Навыки каталога ссылаются на файлы, которых нет в шаблонах: `openspec/config.yaml`
  (`openspec`), `docs/pbc/_TEMPLATE.md` (`pbc`), `docs/prd/01-vision-positioning.md`
  (`product-discovery`). Проверить: это пути проекта пользователя или устаревшие ссылки.

## 4. Мёртвый код

| Что | Где | Решение |
|---|---|---|
| `metricsSnapshot` | `electron/lib/telemetry.js` | удалён (R1.2) |
| `titleBarMetrics` | `electron/lib/window.js` | удалён (R1.2) |
| `decide`, `hiddenToolsForMode`, `isWriteTool`, `isShellTool` | `permissions.js` | только тесты — убрать вместе с задачей таблицы классов |
| 12 экспортов только для тестов | `attachments`, `commands`, `metrics`, `ocr`, `plugin-host`, `project-lock`, `signoff`, `todo` и др. | оставить: это крючки тестов, но пометить `@internal` |
| 81 экспорт, который используется только внутри своего файла | `electron/lib/*` | снять `export` при ближайшей правке файла |
| `fileName` | `scripts/make-offline.mjs` | удалён (R1.2) |

Ложные срабатывания repowise: `electron/preload.cjs`, `electron/plugin-host/worker.mjs`,
`.mai-code/plugins/project-stats.js` — точки входа (Electron, worker, плагин), их не импортируют.

## 5. Неоптимальность

- **Синхронный ввод-вывод на горячих путях main-процесса** (44 находки): `trust.js`
  (`readTrust`, `inspectProject`), `trash.js`, `team-profile.js`, `tool-runner.js` (`spillOutput`),
  `worktree.js` (`git` через `spawnSync`). В main-процессе Electron это блокирует окно.
- **Чтение файлов во вложенных циклах** (8): `skills.js::listSkills`,
  `multica-skills.js::collectCatalogSkills`, `commands.js::listCustomCommands`,
  `agent-defs.js::listAgentDefs`, `catalog-check.js`, `artifacts.js::importExisting` — каждый
  вызов заново обходит и читает каталоги; нужен кэш по mtime.
- **Проглоченные исключения** (103, из них в продукте около 20): `ship/cost.js::parseCosts`,
  `ship/trace.js`, `tools/documents.js::previewFolder`, `renderer/board.js::pollSyncStatus` и др.
  Ошибку не видно ни в логе, ни в трассировке.

Влияние на скорость не измерено: это кандидаты, сначала — замер (раздел плана R3).

## 6. Тесты

repowise считает, что тесты достают 9 из 343 файлов, но это артефакт раскладки: тесты MAI — 100+
сценариев `scripts/test-*.mjs`, не парные файлы, и покрытие не снимается. Реальная дыра — **нет
измерения покрытия**: нельзя сказать, что покрыто в `agent.js`, `main.js` и `renderer/app.js`
перед их разбиением. `scripts/test-ui.mjs` сам стал монолитом: 2 349 строк, один обработчик CCN 381.

## 7. Вне рефакторинга

- `skills/impeccable/**` — вендорный пакет (Apache 2.0, NOTICE): 11 тыс. строк `live-browser.js`
  с худшими оценками не правим, обновляем целиком из upstream (ADR 0101).
- Bus factor 1 — организационный вопрос, не кода.

## План рефакторинга

Порядок: сначала сеть безопасности, потом дешёвые правки, потом монолиты по одному. Каждый шаг —
отдельный PR в `dev` с зелёным `npm test`; поведение не меняется. Задачи и критерии приёмки —
эпик R в бэклоге.

| Этап | Что | Зачем первым |
|---|---|---|
| R0. Сеть безопасности | покрытие `npm test` (V8 coverage → lcov), базовая линия repowise; характеризующие тесты на `runAgentInner`, IPC-каналы и `openSettings` | без замера разбиение монолитов — вслепую |
| R1. Дешёвые правки | одна таблица классов инструментов; мёртвые экспорты; общий модуль `fs.js`/`shell.js`; общий загрузчик каталогов с кэшем; общий `scripts/lib` (аргументы, `check()`, запуск); логирование вместо пустых `catch`; дополнение к ADR 0015 | малый риск, убирают дубли и противоречия |
| R2. IPC | реестр каналов: одна таблица (имя, схема, обработчик, роль) → регистрация в main и генерация `preload`; `main.js` делится на `electron/ipc/<домен>.js` | снимает 85–96% совместных правок и половину `main.js` |
| R3. Цикл агента | `runAgentInner` → стадии: подготовка запроса, транспорт, цикл инструментов, текстовый протокол, компакция, повторы | самый сложный и самый важный код |
| R4. Renderer | `renderer/app.js` → модули по экранам (`settings`, `multica`, `packages`, `slash`, события); слэш-команды из одного описания с `commands.js` | 5 багфиксов за полгода, 7 тыс. строк |
| R5. Остальное | `tool-runner`, `saveSettings`, Ship (`steward`, `approve`, `runRole`) — таблицы шагов; контракт CLI ↔ CI-шаблон Ship; валидаторы (`validatePolicy`, `validateManifest`, `checkCatalog`, `dataBoundaryReport`) — от схемы; sync I/O main — после замера; `test-ui.mjs` — по наборам | по мере правок этих файлов |

**Цели к концу R4:** средняя оценка здоровья ≥ 6 (сейчас 4.77), горячих файлов ≥ 5 (2.6), нет
функций с CCN > 50 вне вендорного кода, у `agent.js`, `main.js`, `renderer/app.js` есть замер
покрытия.

## Прогресс

Цель ADR 0141 — форма кода по объёму, без вендорного кода и без истории правок, ≥ 8. Пересчёт:
`npm run coverage`, `repowise coverage add coverage/lcov.info`,
`repowise health --recompute --format json > health.json`, `node scripts/code-health.mjs health.json`.

| Дата | Этап | Цель (форма) | repowise (с историей) | Файлов < 6 | Функций CCN > 30 | Покрытие строк |
|---|---|---|---|---|---|---|
| 02.12.2026 | база, R0.1 | 5.67 | 4.41 | 59 | 45 | 45% |
| 02.12.2026 | R1.1, R1.2 | 5.68 | 4.41 | 59 | 45 | 45% |
| 02.12.2026 | R0.3: тесты Electron в замере | 5.76 | 4.48 | 52 | 45 | 64% |
| 02.12.2026 | R2.1, R2.2: IPC по доменам, `main.js` 4 311 → 1 421 | 6.11 | 4.75 | 53 | — | 64% |
| 03.12.2026 | R3.1: цикл агента по стадиям, `runAgentInner` CCN 305 → 39 | 6.23 | 4.84 | 54 | — | 64% |
| 03.12.2026 | R4.1: `renderer/app.js` 7 355 → 2 331 строк, 8 модулей экранов | 6.42 | 4.91 | 64 | — | 65% |
| 03.12.2026 | R4.1: 5 функций экранов CCN 49–90 → < 30 | 6.45 | 4.92 | 64 | 43 | 65% |
| 03.12.2026 | R4.2, R5.1 (часть): таблицы обработчиков, тесты скана качества и стрима, шире замер покрытия | 6.51 | 4.93 | 63 | 40 | 67% |
| 03.12.2026 | R5.1: `runToolCall`, `saveSettings`, `runSteward`, `runRole` — стадии и таблицы; контракт CLI ↔ CI | 6.53 | 4.96 | 62 | 37 | 67% |
| 03.12.2026 | R2.2, R5.2: `chat:start`, `runCli`, рантаймы, валидаторы, ещё 11 функций; сквозные проверки чата и рантаймов в `test:app` | 6.59 | 4.99 | 55 | 20 | 70% |
| 03.12.2026 | R4.3 и остаток CCN > 30: `board.js` по вкладкам, `init`, экраны коннекторов и MCP, сервер MAV, `runStep`, субагенты, Authentik, экспорт Markdown, ноутбуки | 6.89 | 5.17 | 56 | 9 | 70% |
| 03.12.2026 | R0.2, R1.3–R1.6, R5.3, R5.4: общие модули инструментов и скриптов, кэш каталогов, асинхронный I/O main, `test-ui` по разделам; e2e-тест | 7.00 | 5.31 | 56 | 8 | 70% |

### Блокировки main-процесса (R5.3)

`npm run bench:main-io` — сколько main-процесс (а с ним окно) стоит на типовом действии. Данные
во временной папке, репозитории локальные. 03.12.2026, Intel Core Ultra 5 125U, Windows 11, Node 24.19.

| Действие | До, мс | После, мс |
|---|---|---|
| `refreshProfile` (git clone профиля, 3 000 файлов) | 2 635 | 23 |
| `createWorktree` (копия субагента, 3 000 файлов) | 1 202 | 19 |
| `removeWorktree` | 441 | 20 |
| `worktreeChanges` | 437 | 18 |
| `moveToTrash` (папка, 2 000 файлов) | 261 | 14 |
| `spillOutput` (вывод 5 МБ) | 118 | 9 |
| `repoRoot` | 93 | 17 |
| `trustState`, `listTrust` (200 папок), `inspectProject`, `listTrash` | ≤ 9 | ≤ 9 |

**Перед PR (R0.2):** `npm run health:changed` — оценка repowise каждого изменённого JS-файла
сейчас и на `origin/main` (`--base dev` — другая база); падение больше 0.5 — FAIL. На PR этапов
R4.3–R5.4 скрипт поймал две регрессии (`worktree.js` 7.57 → 7.01, `metrics.js` 7.52 → 6.99), обе
исправлены до слияния.

**Расхождения документации (R1.6):** `npm run docs:drift` — `repowise doc-drift --check` с базой
`docs/doc-drift-baseline.json`: 40 разобранных находок, ни одна не дефект — пути в проектах
пользователя (настройки и команды в его папке `.mai-code`), шаблоны имён ADR, примеры в руководстве,
история ADR (не переписывается), вендорный код, файлы вне репозитория (описание API в репозитории
MAS, локальный файл переменных окружения). Новая находка — FAIL.

**Как перепроверить:** `repowise update` после слияния, затем `repowise health --format md` и
`repowise dead-code`; индекс лежит в `.repowise/` (вне git).
