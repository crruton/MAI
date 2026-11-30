/**
 * MAI Ship: kill-switch (E3.B5). Одна проверка для всех ролей — review, approve, steward и
 * локального steward (/fix-ci).
 *
 * Три рубильника, по убыванию охвата:
 *   1. CI-переменная `MAI_SHIP_DISABLED` на группе или проекте (GitLab сам наследует переменную
 *      группы в проекты) — выключает Ship целиком;
 *   2. `enabled: false` в `.mai-code/ship.yaml` target branch — выключает Ship в репозитории;
 *   3. метка `ship::paused` на MR (её же ставит `@mai stop`) — пауза агентов на одном MR.
 * Каждый запуск читает переменные, ship.yaml и метки заново, поэтому выключение действует на
 * следующем событии без перезапуска чего-либо.
 */
export const PAUSED_LABEL = 'ship::paused';

// Те же значения, что в правиле CI-шаблона ci/mai-ship.gitlab-ci.yml.
const TRUTHY = new Set(['true', '1', 'yes', 'on']);

/** `MAI_SHIP_DISABLED`: true/1/yes/on (без учёта регистра и пробелов) — выключено. */
export function flagOn(value) {
  return TRUTHY.has(String(value ?? '').trim().toLowerCase());
}

/**
 * Выключен ли Ship. `label: false` — не смотреть на метку MR (steward сам разбирает
 * `@mai stop` / `@mai resume`). Возвращает { off, source: 'variable'|'config'|'label'|'', reason }.
 */
export function shipOff({ env = {}, shipCfg = {}, labels = [], label = true } = {}) {
  if (flagOn(env.MAI_SHIP_DISABLED)) return { off: true, source: 'variable', reason: 'Ship выключен: переменная MAI_SHIP_DISABLED' };
  if (shipCfg && shipCfg.enabled === false) return { off: true, source: 'config', reason: 'Ship выключен: enabled: false в ship.yaml' };
  if (label && Array.isArray(labels) && labels.includes(PAUSED_LABEL)) return { off: true, source: 'label', reason: `Ship выключен: метка ${PAUSED_LABEL} на MR` };
  return { off: false, source: '', reason: '' };
}
