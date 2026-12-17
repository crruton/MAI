# 0149. Провайдер OpenAI из `.env`

- **Статус:** accepted
- **Дата:** 2026-12-17
- **Контекст:** провайдер с именем «OpenAI» ходил на OpenRouter и тратил чужой ключ

## Контекст

В `settings.json` провайдер `openai` («OpenAI (Astra)») был создан копией
провайдера `openrouter`: `baseURL = https://openrouter.ai/api/v1` и ключ
OpenRouter `sk-or-v1-…`. Модели назывались `openai/gpt-6.3-astra` — с
префиксом, который нужен OpenRouter и недопустим в OpenAI.

Последствия, которые это вызвало:

1. Запросы «OpenAI» уходили в OpenRouter и списывали деньги с чужого ключа.
2. Ключ OpenRouter имеет собственный лимит ($50). При остатке $2.59 запрос
   падал с `402 This request requires more credits, or fewer max_tokens`: без
   `max_tokens` OpenRouter резервирует 65536 токенов вывода по $40/1M, а это
   $2.62 — больше остатка. Сообщение выглядело как «кончились деньги», хотя
   баланс аккаунта был положительным.
3. Настоящий ключ OpenAI (`sk-proj-…`) лежал в `.env` и не использовался:
   `envProviders()` создавал только `mai`, `agentrouter`, `zai` и `litellm`.

## Решение

Добавить `openai` в реестр провайдеров, который собирается из `.env`, тем же
путём, что `mai`, `agentrouter` и `zai` (ADR 0146).

- `envProviders()` создаёт провайдера `openai`, если `OPENAI_API_KEY`
  начинается с `sk-proj-`. Адрес по умолчанию — `https://api.openai.com/v1`,
  `OPENAI_BASE_URL` его переопределяет.
- Ключ шлюза в `OPENAI_API_KEY` (например `sk-XLdJ…` от LiteLLM) провайдера не
  создаёт: на `api.openai.com` такой ключ отвечает `401`, а шлюзы подключаются
  своими переменными (`LITELLM_*`, ADR 0148). Это защищает от повторения
  истории, когда чужой ключ уходит не на тот хост.
- `STATIC_MODELS.openai` — запасной каталог: `gpt-6.3-astra`, `gpt-6.2-astra`,
  `gpt-6.2-sol`, контекст 1 050 000, `vision: true`. Рабочий список приходит из
  `GET /models` и кэшируется на 5 минут.
- Идентификаторы моделей — без префикса `openai/`: OpenAI отвечает
  `400 is not a valid model ID` на `openai/gpt-6.3-astra`. Префикс
  `провайдер/модель` в ключе списка MAI Code добавляет сам.
- `isOpenAiChatModel()` в `lib/models.js` отбрасывает нечатовые модели: у OpenAI
  в `/v1/models` 94 записи, из них 47 — `tts`, `whisper`, `transcribe`,
  `realtime`, `audio`, `image`, `embedding`, `moderation`, `search-api`.
- Сохранённый в `settings.json` провайдер `openai` главнее `.env`: ключ и адрес
  из окружения его не перетирают (ADR 0146).

## Альтернативы

| Вариант | Плюсы | Минусы | Почему не выбран |
|---|---|---|---|
| Оставить `openai` копией `openrouter` | ничего не менять | запросы уходят не на тот хост и тратят чужой ключ | это и есть дефект |
| Отдельный транспорт для OpenAI | полный паритет | дублирует `chat/completions` | API совместимый |
| Создавать провайдера с любым `OPENAI_API_KEY` | проще код | ключ шлюза уходит на `api.openai.com` и получает 401 | проверка префикса дешевле |
| Каталог моделей только из `/models` | всегда свежий | без сети и ключа список пуст | нужен запасной список |

## Последствия

- Достаточно `OPENAI_API_KEY` (необязательно `OPENAI_BASE_URL`) в
  `%APPDATA%\mai-code\.env` и перезапуска: провайдер и три модели появятся в
  «Кто выполняет».
- `gpt-6.3-astra` в OpenAI не принимает function tools вместе с
  `reasoning_effort` в `/v1/chat/completions` (`400 Function tools with
  reasoning_effort are not supported`). MAI Code переключается на
  `/v1/responses` по первой ошибке (ADR 0026); проверено: `/v1/responses` с
  tools, `reasoning.effort` и историей `function_call`/`function_call_output`
  отвечает `200`.
- `temperature` для `gpt-6.3-astra` принимается только дефолтная; MAI Code её
  не шлёт для `gpt-5+` (`supportsTemperature`, ADR 0058).
- Проверка: `scripts/test-providers-env.mjs` (адрес по умолчанию, каталог,
  модели без префикса, ключ шлюза не создаёт провайдера, приоритет
  сохранённого).

## Ссылки

- `electron/lib/config.js` (`envProviders`, `STATIC_MODELS`)
- `electron/lib/models.js` (`isOpenAiChatModel`)
- `scripts/test-providers-env.mjs`
- `docs/PROVIDERS.md`
- ADR 0026 (второй транспорт), ADR 0031 (шифрование ключей), ADR 0058
  (возможности модели), ADR 0146 (провайдеры из `.env`), ADR 0148 (LiteLLM)
