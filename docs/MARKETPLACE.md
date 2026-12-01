# Витрина приложений MAI

Дата актуальности: 01.12.2026. Эпик E4 [бэклога](BACKLOG-TEAM.md). Архитектура входа —
[ADR 0140](adr/0140-authentik-i-keycloak.md) (accepted: Authentik — шлюз витрины, Keycloak MAI —
IdP). Authentik с входом через Keycloak MAI — [`infra/authentik`](../infra/authentik/README.md) (E4.3).

## Манифест приложения

Приложение публикуется MR с файлом `mai-app.yaml` в корне его репозитория. Схема —
[`infra/marketplace/app-manifest.schema.json`](../infra/marketplace/app-manifest.schema.json),
пример — [`infra/marketplace/mai-app.example.yaml`](../infra/marketplace/mai-app.example.yaml).

| Поле | Что | Правило |
|---|---|---|
| `name` | имя для адреса, k8s и Authentik | латиница, цифры, дефис, 3–40 |
| `title`, `description` | плитка витрины | 3–80 символов, описание до 500 |
| `owner.email` | человек, который отвечает | не агент и не группа; `backup` — замена |
| `image` | образ в Harbor организации | `<harbor>/<проект>/<репозиторий>:<тег>` или `@sha256`; `latest` запрещён |
| `dataClass` | класс данных | `public`, `internal`, `confidential`, `restricted` |
| `access.groups` | кому доступно | группы IdP; данным `restricted` — не «для всех» |
| `expires` | срок жизни | не дальше года; продление — новым MR |
| `health` | проверка живости | `path` от `/`, `port` |
| `resources` | память и CPU | по умолчанию `256Mi` и `100m` |

Проверка:

```bash
node scripts/app-manifest-check.mjs mai-app.yaml
```

Хосты Harbor организации — `MAI_HARBOR_HOSTS` через запятую: образ из другого реестра — ошибка.

## Публикация (E4.5)

Репозиторий приложения подключает CI-шаблон [`ci/marketplace-publish.gitlab-ci.yml`](../ci/marketplace-publish.gitlab-ci.yml):

| Когда | Джоба | Что делает |
|---|---|---|
| MR и основная ветка | `marketplace:check` | проверка `mai-app.yaml` |
| MR и основная ветка | `marketplace:dockerfile`, `marketplace:image-scan` | hadolint; Trivy — CRITICAL, для `confidential` и `restricted` ещё HIGH |
| слияние | `marketplace:deploy` | Deployment, Service, Ingress (`<name>.<домен>`) в namespace `mai-apps`, ожидание rollout |
| после деплоя | `marketplace:publish` | proxy-провайдер (forward auth), приложение и привязки к `access.groups` в Authentik |

Вручную — тот же скрипт:

```powershell
$env:AUTHENTIK_URL = "http://localhost:9000"; $env:AUTHENTIK_TOKEN = "…"; $env:MAI_MARKETPLACE_DOMAIN = "apps.example.com"
node scripts/marketplace-publish.mjs mai-app.yaml --k8s-out k8s   # --dry-run — только план
```

Приложение видят только группы `access.groups`: смена групп сначала открывает новым, потом
закрывает старым (у приложения без привязок Authentik показывает его всем).

## Агент-поставщик (E4.6)

Навык каталога `marketplace-publish` (роль developer) ведёт агента от проекта до MR: проверяет
Dockerfile (не root, порт больше 1024, health), заполняет `mai-app.yaml` по шаблону, гоняет
`app-manifest-check` и `marketplace-publish --dry-run`, подключает CI-шаблон и открывает MR навыком
`to-mr`. Владельца-человека агент не выдумывает и токены CI не создаёт.

## Снятие с публикации (E4.7)

По расписанию (`MAI_MARKETPLACE_EXPIRE=true`) — `node scripts/marketplace-expire.mjs --apply`:
срок истёк — приложение убирается из Authentik, деплоймент масштабируется до 0; срок через 14 дней
и меньше или владельца нет среди активных пользователей — предупреждение в логе. Продление — MR
с новым `expires`.

## Каталог навыков (E4.8)

Плитка «Каталог навыков» — blueprint `infra/authentik/blueprints/skill-catalog.yaml`, ссылка на
`catalog/` MAI (`MAI_SKILL_CATALOG_URL`), видна всем, кто вошёл.

## Проверено 01.12.2026

Вживую в Docker (Keycloak + Authentik): вход через Keycloak; публикация тестового приложения —
его видит `guest`, не видит `admin`; смена группы и повторная публикация; снятие просроченного —
приложение пропало из витрины; плитка каталога. Манифесты k8s — kubeconform (Kubernetes 1.31).
CI-цепочка целиком на GitLab с кластером не прогонялась.
