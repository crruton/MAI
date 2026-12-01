# Витрина приложений MAI

Дата актуальности: 01.12.2026. Эпик E4 [бэклога](BACKLOG-TEAM.md). Архитектура входа —
[ADR 0140](adr/0140-authentik-i-keycloak.md) (accepted: Authentik — шлюз витрины, Keycloak MAI —
IdP). Authentik с входом через Keycloak MAI — [`infra/authentik`](../infra/authentik/README.md) (E4.3);
пайплайн публикации (E4.5) — ещё не сделан.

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
