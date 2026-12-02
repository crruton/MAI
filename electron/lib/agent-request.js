/**
 * Сборка запроса к модели на один ход (R3.1): активная часть истории с обрезкой-страховкой,
 * картинки из вложений и read_file, текстовый протокол инструментов, маскировка секретов.
 * Вынесено из runAgentInner (agent.js) без изменения поведения.
 *
 * Картинки прикрепляются к той же обрезанной копии, из которой собран запрос: индексы сообщений
 * должны совпадать (бэклог F1). Уведомления показываются один раз за прогон — флаги в `notices`.
 */
import { activeHistory, trimLimitFor } from './context.js';
import { attachImages, attachToolImages } from './vision.js';
import { textToolsPrompt, toTextProtocol } from './text-tools.js';
import { maskMessages, filterNotice } from './secret-filter.js';
import { sanitizeMessages } from './text-safe.js';
import { trimMessages, toApiMessage, TRIM_NOTE } from './agent.js';

/** Флаги уведомлений на весь прогон. */
export function createNotices() {
  return { trim: false, image: false, secret: '' };
}

/** Сообщения запроса. Режим фильтра «block» и новые секреты — исключение `secretBlocked`. */
export function buildRequest({ history, contextWindow, projectDir, withImages, textTools, system, tools, secretFilter, notices, emit }) {
  // Модель видит сводку и сообщения после последней компакции; обрезка — страховка.
  const trimmed = trimMessages(activeHistory(history), trimLimitFor(contextWindow));
  // Обрезка — последняя страховка, но не молчаливая (ADR 0131).
  if (trimmed.includes(TRIM_NOTE) && !notices.trim) {
    notices.trim = true;
    emit({ type: 'notice', text: 'Контекст переполнен: часть ранних шагов не передана модели. Текущая задача сохранена; выполните /compact, чтобы сжать историю в сводку.' });
  }
  let api = trimmed.map(toApiMessage);
  if (withImages) {
    const attached = attachImages(api, trimmed, projectDir);
    api = attached.messages;
    // Картинки из read_file (CC1.3) — после результатов шага; индексы ещё совпадают.
    api = attachToolImages(api, trimmed).messages;
    if (attached.skipped && !notices.image) {
      notices.image = true;
      emit({ type: 'notice', text: `Изображений не передано: ${attached.skipped} (тип, размер или лимит запроса).` });
    }
  }
  // Текстовый протокол: вызовы и результаты — текстом, инструменты — в системном промпте.
  const request = textTools ? [{ role: 'system', content: `${system}\n\n${textToolsPrompt(tools.map((t) => t.schema))}` }, ...toTextProtocol(api)] : [{ role: 'system', content: system }, ...api];
  // Секреты — знаками [СКРЫТО:…] до отправки; уведомление — когда появились новые.
  const masked = maskMessages(request, secretFilter);
  // Одиночные суррогаты (обрезка посреди эмодзи) шлюз отвергает с 400 (ADR 0107).
  const safe = sanitizeMessages(masked);
  const notice = filterNotice(secretFilter.found(), secretFilter.mode);
  if (notice && notice !== notices.secret) {
    notices.secret = notice;
    if (secretFilter.mode === 'block') throw Object.assign(new Error(notice), { secretBlocked: true });
    emit({ type: 'notice', text: notice });
  }
  return safe;
}
