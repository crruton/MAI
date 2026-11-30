# 0130. MAI Ship: один trace на MR

- **Статус:** accepted
- **Дата:** 2026-12-01
- **Контекст:** [бэклог командной работы](../BACKLOG-TEAM.md) E3.G3; ADR 0063 (трассировка агента), 0012 (OTel), 0108 (Ship в CI), 0122 (steward), 0129 (локальный steward)

## Контекст

Жизнь MR в MAI Ship проходит через разные процессы: `/ship` и `/fix-ci` в MAI на машине
разработчика, роли review / approve / steward в джобах CI (каждая — новый процесс), merge в
GitLab. По ADR 0063 у каждого прогона агента свой `traceId`, у ролей CI спанов не было вовсе.
Ответить по Tempo на вопрос «на что ушло время MR и что делали агенты» было нельзя.

Передать контекст (W3C `traceparent`) между этими процессами нечем: GitLab не пробрасывает его в
джобы, а на момент `/ship` MR ещё не существует.

## Решение

`traceId` не передаётся, а вычисляется одинаково везде из **ключа MR**:

```text
<хост GitLab>/<путь проекта-источника в нижнем регистре>#<ветка-источник>
traceId    = sha256("mai-ship:trace:" + ключ)[0..32]
rootSpanId = sha256("mai-ship:root:"  + ключ)[0..16]
```

| Где | Откуда ключ |
|---|---|
| `/ship`, `/fix-ci` в MAI | `git remote get-url origin` и текущая ветка — **после** прогона (`/ship` может создать ветку) |
| роли в CI | `CI_SERVER_URL`, `CI_MERGE_REQUEST_SOURCE_PROJECT_PATH`, `CI_MERGE_REQUEST_SOURCE_BRANCH_NAME` |
| `mai ship … --mr` вне CI, `mai ship trace` | API: `references.full` или проект-источник MR (форк — свой путь) |

Дерево спанов:

- `ship.mr` — корень, от `created_at` до `merged_at` MR; id из ключа. Отправляет новая роль
  `mai ship trace` в джобе `ship:trace` на merge-коммите основной ветки (`getCommitMrs`), только
  при заданном `OTEL_EXPORTER_OTLP_ENDPOINT`. Приходит последним — Tempo достраивает дерево.
- `ship.review`, `ship.approve`, `ship.steward` — спан роли (сервис `mai-ship`): статус,
  причина пропуска, решение approver'а, число находок, pipeline. Агент steward (`agent.run` →
  `agent.step` → `agent.tool`, ADR 0063) вложен в `ship.steward`.
- `agent.run` прогона `/ship` и `/fix-ci` (сервис `mai-code`) — ребёнок `ship.mr`. Спаны
  копятся в памяти (`createBufferedTracer`) и уходят после прогона с traceId MR.

Модуль `electron/lib/ship/trace.js` без Electron. Телеметрия выключена — ничего не меняется.

Попутно: адрес коллектора по умолчанию из настроек (`127.0.0.1:4318`) больше не перекрывает
`OTEL_EXPORTER_OTLP_ENDPOINT`, если телеметрия в настройках не включена (иначе в CI спаны
уходили бы в никуда); CLI `mai ship` завершается через `process.exitCode`, чтобы успеть
отправить спаны (на Windows `process.exit()` сразу после `fetch` ронял процесс).

### Дополнение 01.12.2026: ресурсы джобы

В CI роль в конце печатает строки `job-resources:` (cgroup v2 памяти и CPU джобы, vmstat и PSI
хоста) в формате santinel и pytest-рантайма agentic-runners — их разбирает снимок
`job_resources` agentic-runners (ADR-0003 там), сверено с его `runners/resources.py`. Те же числа
— атрибуты спана роли (`job.mem.peak_mib`, `job.oom_kill`, `host.psi_mem_some_avg300`,
`host.loadavg1`…): в trace видно, сколько стоил шаг агента. Модуль `ship/job-resources.js`;
вне Linux строк нет. Вне CI — `MAI_SHIP_JOB_RESOURCES=1`.

### Дополнение 01.12.2026: метрики потока (E3.G1)

Корень `ship.mr` несёт факты MR (`report.mrEntry`): решение и режим approver'а, апрувы людей,
расход, revert, эскалацию, lead time. `metrics.js` считает из спанов Ship счётчики `mai_ship_*`
(ADR 0094), CLI отправляет их до выхода; ресурс джобы — `service.instance.id = ci-job-<id>`.
Дашборд — строка «MAI Ship» (`last_over_time`: серии джоб короткие).

## Альтернативы

| Вариант | Плюсы | Минусы | Почему не выбран |
|---|---|---|---|
| `traceparent` в описании MR или CI-переменной | Стандарт W3C | MR ещё нет на `/ship`; описание правит человек; переменные pipeline не задать из MR | Хрупко, нужен API-запись |
| traceId из `project_id` + `iid` | Уникален навсегда | Номер MR неизвестен до создания: `/ship` не попадает в trace | Теряется первый шаг |
| Span links вместо общего trace | Каждый процесс со своим trace | В Tempo не видно одним деревом | Не отвечает критерию E3.G3 |
| Корень от вебхука merge | Точное время | Нужен сервис (E3.H5) | Пока CI-модель (ADR 0108) |

## Последствия

- В Tempo один trace на MR: поиск по `traceId` (`mai ship trace --mr <ссылка> --print-id`) или
  TraceQL `{ span.ship.mr.iid = 7 }`.
- Новый MR из той же ветки после merge попадёт в тот же trace — ветки после merge обычно
  удаляются; принято.
- Merge не в основную ветку корень не создаёт (джоба `ship:trace` — только `CI_DEFAULT_BRANCH`).
- Проверки: `scripts/test-ship-trace.mjs` (31: ключ из remote / CI / API совпадает, id, буфер,
  сквозной прогон CLI с фейковыми GitLab и OTLP), раздел UI-теста `/fix-ci`. На живом Tempo
  не проверено.
