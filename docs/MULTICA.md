# Multica

Multica — self-hosted workspace, где задачи назначаются AI-агентам. MAI Code
использует её как доску задач, а OpenSpec — как источник спецификаций.

## Что синхронизируется

Из `openspec/changes/<name>/tasks.md` берутся незавершённые задачи `- [ ]`.
Для каждой задачи создаётся issue:

- заголовок: `[OpenSpec] <change>: <текст задачи>`;
- описание: название изменения, краткое описание, файл и строка;
- маркер `<!-- openspec:<change>:<task> -->` для идемпотентности.

Повторный запуск находит issue по маркеру и обновляет заголовок и описание.
Завершённые задачи `- [x]` пропускаются.

## Локальный запуск

Официальный установщик для Windows:

```powershell
# Только CLI
irm https://raw.githubusercontent.com/multica-ai/multica/main/scripts/install.ps1 | iex

# CLI + self-hosted сервер
$env:MULTICA_MODE="with-server"
irm https://raw.githubusercontent.com/multica-ai/multica/main/scripts/install.ps1 | iex
```

Установщик кладёт CLI в `%USERPROFILE%\.multica\bin` и добавляет эту папку в
пользовательский PATH. Уже запущенное приложение PATH не видит: перезапустите
MAI Code или нажмите **Установить CLI** в панели Multica (после установки
приложение ищет CLI и в `%USERPROFILE%\.multica\bin`).

Сервер разворачивается официальным compose-файлом:

```powershell
cd $env:USERPROFILE\.multica\server
Copy-Item .env.example .env
# задайте JWT_SECRET, POSTGRES_PASSWORD и свободные порты
docker compose -f docker-compose.selfhost.yml up -d
```

В этом репозитории есть упрощённый `infra/multica/docker-compose.yml` для
демонстрации, но для реальной работы используйте официальный
`docker-compose.selfhost.yml`.

Сервисы (значения по умолчанию; порты можно изменить в `.env`):

| Что | Переменная | Адрес |
|---|---|---|
| Web UI | `FRONTEND_PORT` | http://localhost:3000 |
| API | `PORT` / `BACKEND_PORT` | http://localhost:8080 |

Без `RESEND_API_KEY` код входа можно взять из базы self-host:

```powershell
docker exec multica-postgres-1 psql -U multica -d multica -tAc `
  "select code from verification_code order by created_at desc limit 1;"
```

Для детерминированного локального входа задайте `APP_ENV=development` и
`MULTICA_DEV_VERIFICATION_CODE=888888`. Не используйте это на публичном сервере.

## CLI

```powershell
multica config set server_url http://localhost:8080
multica config set app_url http://localhost:3000
multica login          # браузерный OAuth
# или вход по PAT:
multica login --token mul_...
multica auth status
multica issue list --limit 20
```

`multica setup self-host --server-url ... --app-url ...` делает то же самое
интерактивно. Если браузер недоступен, создайте PAT: Web UI → **Settings →
Tokens** → **Create token**, затем `multica login --token mul_...`.

В приложении настройки Multica:

```json
{
  "multica": {
    "url": "http://localhost:8080",
    "appUrl": "http://localhost:3000",
    "workspaceId": "",
    "workspaceSlug": "",
    "command": "multica"
  }
}
```

## Синхронизация

В приложении: панель **Multica** → **Синхронизировать OpenSpec**.

Или из терминала:

```powershell
npm.cmd run multica:sync
```

Обратно: **Статусы → tasks.md** (или `node scripts/multica-sync.mjs --pull`) —
задачи, закрытые в Multica (`done`, `completed`, `closed`), отмечаются `[x]` в
`tasks.md`. Отменённые в Multica перечисляются в отчёте, галочку не получают;
локальную галочку синхронизация не снимает (ADR 0089).

Состояние из Multica видно и в незакрытых задачах (ADR 0135): в строке появляется пометка
`· _Multica: в работе (MAI-12), комментариев 2_` — «в работе», «на ревью», «заблокирована»,
«отменена», а для локально закрытой, но снова открытой в Multica задачи — «переоткрыта в Multica».
Комментарии открытых задач — в `openspec/changes/<изменение>/multica-comments.md`. Ответить из
репозитория — строкой под задачей в `tasks.md`:

```markdown
- [ ] 1.2 Роли из токена
  > @multica: нужен тестовый realm
```

«Синхронизировать OpenSpec» отправит её комментарием в задачу и пометит `> @multica ✓ …`.

## MAI выполняет задачи Multica (ADR 0139)

Заведите в Multica агента для MAI (например, `mai-dev`) и назначайте ему задачи. На машине с
папкой проекта и настроенным MAI запустите воркер:

```powershell
npm.cmd run multica:worker -- --agent mai-dev --project C:workapp --allow "run_shell(npm test*)"
```

Воркер раз в минуту берёт задачи агента в статусе `todo`, ставит `in_progress`, выполняет их
`mai -p` без окна и пишет итог комментарием. Успех — `in_review` (проверяет человек), сбой —
`blocked` с причиной. Режим по умолчанию — `dontAsk`: агент делает только разрешённое правилами
`--allow`; `--mode acceptEdits` разрешает правки файлов. `--once` — один проход, `--dry-run` —
только показать задачи.

## Состав workspace из профиля команды (ADR 0136)

В профиле команды (`mai-team.json`) можно описать участников, проекты и squads:

```json
"multica": {
  "workspaceId": "team",
  "members": [{ "email": "anna@example.com", "role": "admin" }],
  "projects": [{ "title": "MAI", "repos": ["https://github.com/org/mai"] }],
  "squads": [{ "name": "backend", "leader": "mai-dev", "members": [{ "agent": "mai-dev" }, { "member": "anna@example.com" }] }]
}
```

Панель **Multica** → **Состав из профиля** (admin) показывает план — кого пригласить, какие
проекты и squads создать, кого добавить в squads — и применяет его после подтверждения.
Лишних участников и проекты CLI удалять не умеет: они перечисляются в отчёте. Убрать лишних
из squads — `"prune": true`.

## Workspace и проект для репозитория

Задачи одного репозитория идут в один workspace и проект Multica у всей команды
(ADR 0112). Панель **Multica** → «Этот проект»: выберите workspace и проект, затем
«Где хранить» и **Сохранить для проекта**.

| Где хранить | Файл | Кому действует |
|---|---|---|
| для команды | `.mai-code/settings.json` → `multica` | всем, кто клонировал репозиторий; закоммитьте файл |
| только у меня | `.mai-code/settings.local.json` → `multica` | вам; файл попадает в `.mai-code/.gitignore` |

```json
{ "multica": { "workspaceId": "8a4f83ea-…", "projectId": "…" } }
```

Порядок: личный файл → файл проекта → «Workspace по умолчанию» в настройках MAI. Файлы
проекта читаются только в доверенной папке. MAI передаёт workspace флагом
`--workspace-id` в каждом вызове CLI и не меняет workspace по умолчанию профиля;
проект — флагом `--project` в `issue list` и `issue create`. Скрипт
`npm.cmd run multica:sync` берёт workspace из переменной `MULTICA_WORKSPACE_ID`
(её читает сам CLI).

Не проверено на живом сервере: формат ответа `workspace list` и `project list`.
Если список пуст или пришла ошибка, id можно вписать в файл вручную.

### Ссылка на проект в Web UI

Кнопка **Открыть проект** в панели **Multica** открывает страницу проекта этой
папки: `<Web UI>/<slug workspace>/projects/<id проекта>` (ADR 0143). Заполните
поле **Slug workspace** — это часть адреса Web UI, например `mai-code` в
`http://localhost:3000/mai-code/issues`.

Почему slug, а не UUID: маршрут Multica разбирает первый сегмент как slug. UUID
в этом месте даёт страницу «Рабочее пространство недоступно» (проверено на
Multica 0.14.0). Если slug не задан, кнопка показывает ошибку и браузер не
открывает.

## MR и задачи

Ключ задачи в заголовке MR (`[MAI-42] …` — так пишет `/ship`) или в ветке (`mai-42-кратко`)
связывает MR с задачей. Слитый MR переводит задачу в `done`, открытый — в `in_review`. Статус
только продвигается вперёд: `blocked`, `cancelled` и `done` меняет человек. Запуск — кнопка
«Задачи Multica» на доске «Доставка»; автоматически при опросе MR —
`"multica": { "mrSync": "auto" }` в настройках ([ADR 0128](adr/0128-ship-mr-i-zadachi-multica.md)).

## Навыки

Навыки каталога команды отдаются в workspace кнопкой **Навыки → Multica** или
`npm.cmd run multica:skills` — см. [каталог](CATALOG.md) и ADR 0113.

## Почему CLI, а не REST

Multica — Go-сервер с REST API, но публичная документация описывает CLI
(`multica issue create/list/update`). Внутренний REST может меняться между
версиями. Клиент `electron/lib/multica.js` изолирован: если появится стабильный
API, заменить нужно только этот файл.

## Проверено в этой среде

- CLI v0.8.0 установлен официальным скриптом.
- Self-host backend и frontend подняты официальным compose; `/health` — 200.
- Вход по PAT, `multica auth status`, `multica issue create`, `multica issue list`
  выполнены успешно.
- Кириллица в выводе больше не превращается в «кракозябры»: клиент декодирует
  буфер как UTF-8, затем cp866/cp1251.

## Ограничения

- Нужен установленный и авторизованный CLI.
- Обратно из Multica приходит только «готово» → `[x]`; «в работе» и переоткрытие
  в `tasks.md` не отражаются.
- Дубликаты возможны, если вручную удалить маркер из описания.
- Задачи, созданные до выбора проекта, к проекту не привязываются: `issue update` проект не меняет.
- Локальная Multica и MAI Code не обмениваются вложениями и комментариями.
- Телеметрия Multica включена по умолчанию; отключается `DO_NOT_TRACK=1`
  на backend.
- Без PAT или браузерного OAuth доска недоступна; API-ключи и пароли в
  настройках не хранятся.

## Формат задач (ASD-STE100)

- Одна инструкция на предложение.
- Активный залог.
- Короткие предложения.
- Без идиом и жаргона.
- Глагол в начале: «Добавить», «Проверить», «Удалить».

Плохо: «Надо бы прикрутить, чтобы оно само синкалось».
Хорошо: «Добавить синхронизацию задач. Проверить повторный запуск. Обновить документацию.»
