# Observability: OpenTelemetry, Loki, Prometheus, Tempo, Grafana, Phoenix

Стек поднимается из `infra/observability/`. Логи и трейсы хранятся **не более
72 часов** (3 дня). Логи и трейсы лежат в **SeaweedFS (S3)**, метрики — в
локальном TSDB Prometheus: нативного S3-бэкенда у Prometheus нет.

## Быстрый старт

```powershell
Copy-Item infra/observability/.env.example infra/observability/.env
npm.cmd run obs:up
npm.cmd run obs:smoke
```

| Сервис | Адрес | Назначение |
|---|---|---|
| Grafana | http://localhost:3001 | Дашборды, Explore |
| Prometheus | http://localhost:9090 | Метрики, 72h |
| Loki | http://localhost:3100 | Логи, 72h |
| Tempo | http://localhost:3200 | Трейсы, 72h |
| Arize Phoenix | http://localhost:6006 | Трейсы и eval UI |
| OTel Collector | `localhost:4317` (gRPC), `localhost:4318` (HTTP) | Приём OTLP |
| SeaweedFS S3 | http://localhost:18333 | Бакеты `loki`, `tempo`, `phoenix` |

Порты SeaweedFS у стека наблюдаемости сдвинуты на `18333/18888/19333`, чтобы не
конфликтовать с основным SeaweedFS приложения (`8333/8888/9333` из
`infra/docker-compose.yml`). Внутри compose-сети сервисы обращаются к
`seaweedfs:8333`.

Grafana: `admin` / `OBS_GRAFANA_PASSWORD` (по умолчанию `admin` — смените).
S3-ключи локального стенда: `mai-code` / `mai-code-secret`
(`infra/observability/seaweedfs-s3.json`).

## Схема

```
приложение / агент / рантайм
   │ OTLP 4317/4318
   ▼
OTel Collector ── traces ──► Tempo ──► SeaweedFS (bucket tempo, 72h)
               ├─ logs   ──► Loki  ──► SeaweedFS (bucket loki, 72h)
               └─ metrics ─► Prometheus :8889 ──► локальный TSDB (72h)
Grafana читает Prometheus + Loki + Tempo.
Phoenix принимает OTLP отдельно и хранит метаданные в Postgres.
```

## Сроки хранения

| Данные | Где задаётся | Значение |
|---|---|---|
| Логи | `loki-config.yaml` → `limits_config.retention_period`, `compactor` | `72h` |
| Трейсы | `tempo.yaml` → `compactor.compaction.block_retention` | `72h` |
| Метрики | `docker-compose.yml` → `--storage.tsdb.retention.time` | `72h` |
| Phoenix | `PHOENIX_DEFAULT_RETENTION_POLICY_DAYS` | `3` |

Loki удаляет старые чанки компактором (интервал 10 минут). Tempo удаляет
блоки при компакции. Prometheus удаляет блоки TSDB по retention.

## Отправка из MAI Code

В приложении: **⚙ Настройки → «Данные и приватность» → OpenTelemetry** → включить и указать endpoint.

Или через окружение:

```powershell
$env:OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:4318"
$env:OTEL_SERVICE_NAME = "mai-code"
```

Если OpenTelemetry в настройках выключен, переменные `OTEL_*` главнее адреса по умолчанию из
настроек — так работает CLI `mai ship` в CI (сервис `mai-ship`). Один trace на MR MAI Ship —
[SHIP.md](SHIP.md#трассировка-mr), ADR 0130.

`electron/lib/telemetry.js` — минимальный OTLP/HTTP-экспортёр без внешних
зависимостей. Он отправляет:

- лог запуска приложения;
- ошибки (`logError`) с маскированием секретов;
- спаны `runtime.run` для каждого запуска внешнего рантайма (одиночного и
  параллельного);
- дерево спанов прогона агента (ADR 0063): `agent.run` → `agent.step` (запрос
  к модели: токены, повторы, запасная модель) → `agent.tool` (инструмент, класс,
  решение PolicyEngine и кто решил, подтверждение) → `agent.subagent`.
  Аргументы и результаты инструментов не отправляются — только метаданные;
- метрики агента (ADR 0094) раз в 15 с в `/v1/metrics`: `mai_agent_runs_total`,
  `mai_tokens_total{model,kind}`, `mai_cost_usd_total{model}`,
  `mai_model_errors_total`, `mai_tool_calls_total{tool,cls,ok}`,
  TTFT и длительность шага модели — гистограммы `mai_model_ttft_seconds` и `mai_model_step_seconds`
  (`_bucket`, `_sum`, `_count`; p95 — `histogram_quantile`, среднее — `_sum / _count`; TTFT — от
  начала шага с повторами до первого чанка ответа, атрибут спана `gen_ai.server.time_to_first_token`),
  `mai_permission_decisions_total{cls,decision,approved}` — на дашборде это строка
  «Агент»: токены и стоимость за сутки, ошибки инструментов и отказы разрешений;
- загрузки навыков (E1.12): `mai_skill_loads_total{skill,ok}` — панель «Навыки: загрузки за сутки»;
- метрики MAI Ship (E3.G1) из спанов trace MR: `mai_ship_mrs_total{outcome,human}`,
  `mai_ship_lead_time_seconds_total`, `mai_ship_cost_usd_total`, `mai_ship_reverts_total`,
  `mai_ship_escalations_total`, `mai_ship_decisions_total{decision,action}`, ревью и steward —
  строка «MAI Ship»: влито за 30 дней, доля без человека, средний lead time, стоимость на MR,
  revert и эскалации. Каждая джоба CI — свой `service_instance_id` (`CI_JOB_ID`), поэтому
  панели суммируют `last_over_time(…[окно])`, а не `increase()`.

Стоимость считается по ценам в `settings.json` (USD за 1 млн токенов):

```json
{ "telemetry": { "pricing": { "openai/gpt-5": { "input": 1.25, "output": 10 } } } }
```

Модели без цены видны только в токенах.

Отправка не блокирует UI: ошибки сети игнорируются.

## Проверка

```powershell
npm.cmd run obs:smoke
```

Скрипт отправляет тестовый trace и лог в OTLP, затем ждёт, пока Tempo вернёт
trace по ID. Если Tempo не отвечает:

```powershell
docker compose -f infra/observability/docker-compose.yml logs tempo otel-collector loki
```

### Результат живого прогона (2026-11-07)

Стек поднят на Docker 29.9.2, все 8 образов скачаны. Проверено:

| Проверка | Результат |
|---|---|
| Grafana `/api/health` | 200 |
| Prometheus `/-/ready` | 200 |
| Loki `/ready` | 200, запрос `{service_name="mai-code-smoke"}` вернул лог smoke-теста |
| Tempo `/ready` | 200, trace `e1d0567de06cdb2f5abcbe147cce27be` найден по ID |
| OTLP `:4318` | traces 200, logs 200 |
| SeaweedFS | бакеты `loki`, `tempo`, `phoenix`; в `tempo` появились данные |
| Phoenix | контейнер запущен, но HTTP на `:6006` не отвечает (см. ниже) |

Phoenix на образе `arizephoenix/phoenix:latest` (v21.0.0) запускается, но
процесс `phoenix.server.main serve` уходит в 80–90 % CPU и не открывает порт,
логи пустые. Добавлен `PYTHONUNBUFFERED=1`, чтобы увидеть вывод при следующем
запуске. Остальной стек от Phoenix не зависит: трейсы и логи идут в Tempo/Loki.

### Уроки запуска

- `minio/mc` больше недоступен в Docker Hub, а `quay.io/minio/mc` отдаёт 401.
  Бакеты создаёт `seaweedfs-init` через `weed shell` из образа SeaweedFS.
- `seaweedfs-init` должен не просто дождаться master, а **проверить, что бакеты
  реально созданы**. Иначе на свежем volume Tempo падает с
  `The specified bucket does not exist`. Скрипт создаёт бакеты в цикле и
  проверяет `s3.bucket.list`; при неудаче контейнер завершается с кодом 1.
- Порты SeaweedFS сдвинуты на `18333/18888/19333`, иначе конфликт с основным
  SeaweedFS приложения.
- Стек тяжёлый: при 5,9 ГБ RAM его нельзя поднимать одновременно с локальным
  Kubernetes-кластером и десятками других контейнеров.

## Arize Phoenix: ограничение

Phoenix — UI и evals для трейсов, а не объектное хранилище. Его метаданные
(проекты, спаны, оценки) живут в Postgres, потому что upstream Phoenix не умеет
хранить их в S3. Трейсы для долгого хранения и поиска идут в Tempo → SeaweedFS.
Для S3-бэкенда именно Phoenix нужен внешний экспортёр/ETL; в текущем стеке его
нет.

## Остановка и очистка

```powershell
npm.cmd run obs:down
docker compose -f infra/observability/docker-compose.yml down -v   # вместе с данными
```

## Ресурсы

Стек рассчитан на локальную машину. Комфортно с 8 ГБ свободной RAM; на 4 ГБ
поднимайте сервисы по частям. Phoenix + Postgres и SeaweedFS + Loki + Tempo +
Prometheus + Grafana вместе занимают заметную часть памяти.

У каждого сервиса задан `mem_limit` (сумма по стеку ≈ 4,0 ГБ), `cpus` и
`pids_limit`, логи ограничены 10 МБ × 3 файла. Проверить фактические лимиты и
запас до памяти демона:

```powershell
npm.cmd run docker:mem
npm.cmd run docker:mem:check
```

Лимит WSL2 должен быть не меньше суммы `mem_limit` одновременно работающих
стеков. Слишком малое значение останавливает Docker. Правило расчёта и порядок
применения — `docs/DEPLOYMENT.md`, раздел 11.
