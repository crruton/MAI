# Приватный каталог навыков

Шаблон репозитория для организационных навыков MAI Code (E1.13, ADR 0111). Сюда — то, что нельзя
класть в публичный каталог MAI: внутренние адреса, имена команд, свои трекеры, порядок
эскалации. Формат тот же, что у публичного каталога, поэтому MAI подключает его по адресу.

## Создать

1. Создайте приватный репозиторий в своём GitLab или GitHub.
2. Скопируйте в него содержимое этой папки (вместе со скрытыми `.gitlab-ci.yml` и `.github/`).
3. Замените `org-example` своим навыком или удалите его. Укажите в `catalog/catalog-policy.json`
   домен организации в `allowEmails`.

## Добавить навык

Один навык — один пакет:

```text
catalog/<имя>/mai-package.json          name, version, description, owner, license
catalog/<имя>/skills/<имя>/SKILL.md     frontmatter: name, description, version, owner
```

Добавьте запись в `mai-marketplace.json` (`name`, `version`, `description`,
`source: catalog/<имя>`). Версия пакета, записи и frontmatter совпадают (semver). Длинный навык
(больше 300 строк) — справку в `references/` рядом с `SKILL.md`.

Проверка — та же, что в CI:

```bash
git clone --depth 1 https://github.com/crruton/MAI.git /tmp/mai
node /tmp/mai/scripts/catalog-check.mjs .
```

Секреты (токены, ключи) проверка не пропускает и в приватном каталоге.

## Подключить в MAI

`/packages` → «Каталоги» → адрес репозитория, например `git@gitlab.example.com:platform/mai-skills.git`
или `https://gitlab.example.com/platform/mai-skills.git`. MAI клонирует каталог обычным `git`:
доступ — ваши SSH-ключи или сохранённые учётные данные git, токены в MAI не вводятся. Навыки
ставятся из списка каталога; «Обновить» подтягивает новые версии.

Для команды — адрес каталога в профиле команды (`mai-team.json`, поле `marketplaces`, ADR 0118),
тогда он подключается всем участникам.
