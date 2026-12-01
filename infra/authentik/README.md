# Authentik: шлюз витрины приложений

Дата актуальности: 01.12.2026. ADR 0140: Authentik — витрина и прокси, Keycloak MAI — единственный
IdP. Вход в Authentik — кнопкой «Keycloak MAI»; роли realm Keycloak становятся группами Authentik
с теми же именами (по ним `access.groups` манифеста приложения, [MARKETPLACE](../../docs/MARKETPLACE.md)).

## Запуск

Сначала Keycloak (`infra/keycloak`), затем Authentik:

```powershell
docker compose -f infra/keycloak/docker-compose.yml up -d
docker compose -f infra/authentik/docker-compose.yml up -d
```

Порт 8080 занят — Keycloak на другом порту, и Authentik ходит туда же:

```powershell
$env:KC_PORT = "8081"
docker compose -f infra/keycloak/docker-compose.yml up -d
$env:MAI_KEYCLOAK_PUBLIC_URL = "http://localhost:8081/realms/mai-code"
$env:MAI_KEYCLOAK_INTERNAL_URL = "http://host.docker.internal:8081/realms/mai-code"
docker compose -f infra/authentik/docker-compose.yml up -d
```

Authentik — <http://localhost:9000>, администратор `akadmin`, пароль `AUTHENTIK_BOOTSTRAP_PASSWORD`
(по умолчанию `change-me`).

## Что настраивает blueprint

`blueprints/keycloak-mai.yaml` применяется при старте:

- источник OIDC `keycloak-mai` (клиент `authentik` в realm `mai-code`, секрет —
  `MAI_KEYCLOAK_CLIENT_SECRET`), привязка к существующему пользователю по email;
- маппинг групп: claim `groups` (роли realm) → группы Authentik;
- кнопка источника на странице входа.

## Проверка входа

```powershell
node infra/authentik/check-login.mjs --user admin --password admin
```

Скрипт проходит вход как браузер: Authentik → Keycloak → форма входа → поток Authentik, — и
печатает пользователя и его группы. Проверено 01.12.2026 на чистых томах: `admin` → группа
`admin`, `guest` → `guest`.

## Память

| Сервис | `mem_limit` | Занято после входа |
|---|---|---|
| server | 1 ГБ | ~580 МБ |
| worker | 768 МБ | ~420 МБ |
| postgres | 256 МБ | ~80 МБ |

Redis с версии 2025.10 не нужен.

## Перед публикацией

Смените `AUTHENTIK_SECRET_KEY`, `AUTHENTIK_BOOTSTRAP_PASSWORD`, `AUTHENTIK_BOOTSTRAP_TOKEN`,
`AUTHENTIK_DB_PASSWORD` и секрет клиента `authentik` в Keycloak (`MAI_KEYCLOAK_CLIENT_SECRET`).

## Остановка

```powershell
docker compose -f infra/authentik/docker-compose.yml down       # данные остаются
docker compose -f infra/authentik/docker-compose.yml down -v    # вместе с томом
```
