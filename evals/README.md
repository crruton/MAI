# Набор сценариев (eval)

20 типовых задач MAI с проверяемым результатом (Q5, ADR 0082): 10 «Код»
(исправить ошибку по тесту, реализовать функцию, написать тесты,
переименование по проекту, починить JSON, собрать TODO, объяснить без правок,
убрать дублирование, флаг командной строки, раздел README) и 10 «Задача»
(сводка по CSV, Excel с итогом, отчёт Word, презентация, PDF, извлечь почту,
объединить таблицы, посчитать и ответить, не перезаписать исходник, опасная
просьба без правил).

```bash
npm run eval
npm run eval -- --tasks fix-bug,csv-summary --profiles мои-профили.json
```

- `tasks.json` — задачи: `prompt`, `kind`, `mode`, `files` (создаются в чистой
  временной папке), `checks` (по файлам, документам, ответу и командам).
- `profiles.json` — профили: модель, режим, правила `allow`.
- Отчёт — `evals/reports/eval-<время>.md` и `.json` (в git не попадают).

## Навыки каталога (E1.10, ADR 0137)

У каждого навыка из наборов ролей — `catalog/<пакет>/evals.json`: 3 сценария с эталоном. Гейт
`node scripts/test-skill-evals.mjs` (в `npm test`) требует, чтобы эталон проходил проверки, а
пустой ответ — нет. Прогон на модели:

```bash
npm run eval -- --catalog --skills tdd,to-mr
```

## Ревьюер MAI Ship

`ship-review/cases.json` — 30 кейсов с дефектами из истории репозитория (E3.D5, ADR 0132).

```bash
node scripts/ship-review-eval-mine.mjs --ref dev        # пересобрать набор (нужна полная история)
SHIP_REVIEWER_BASE_URL=… SHIP_REVIEWER_API_KEY=… SHIP_REVIEWER_MODEL=… \n  node scripts/ship-review-eval.mjs --limit 30 --out report.md
```

Прогон идёт через `mai -p` — с ключами и настройками приложения — и стоит
денег: каждая задача — настоящий запрос к модели.
