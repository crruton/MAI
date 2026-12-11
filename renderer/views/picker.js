/**
 * Список выбора вместо нативного `<select>` (ADR 0145).
 *
 * В окне без системной полосы (`titleBarStyle: 'hidden'`, ADR 0022) на Windows
 * нативный список `<select>` открывается через раз: клик по стрелке иногда
 * только ставит фокус, а следующий клик закрывает всю панель. Поэтому список
 * рисуем сами — кнопки внутри страницы, без отдельного окна ОС: он открывается
 * всегда, листается колесом и ищется по части названия (у OpenRouter бывает
 * больше двухсот моделей).
 *
 * Разметка: `field` — кнопка с `.pick-value` и `.pick-caret` внутри,
 * `list` — пустой контейнер рядом с ней (скрыт атрибутом `hidden`).
 */

/** Открытые списки: одновременно открыт только один. */
const opened = new Set();

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text != null) element.textContent = text;
  return element;
}

/** Закрыть открытые списки (кроме `except`). */
export function closePickers(except = null) {
  for (const picker of [...opened]) {
    if (picker !== except) picker.close();
  }
}

/**
 * @param {object} config
 * @param {HTMLElement} config.field кнопка-поле
 * @param {HTMLElement} config.list контейнер списка
 * @param {(value: string) => void} config.onPick выбор пункта
 * @param {boolean} [config.searchable] показывать поиск (для длинных списков)
 * @param {string} [config.searchPlaceholder]
 */
export function createPicker({ field, list, onPick, searchable = false, searchPlaceholder = 'Поиск…' }) {
  const valueNode = field.querySelector('.pick-value');
  const items = [];
  let value = '';
  let query = '';
  let open = false;

  const filtered = () => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) => `${item.label} ${item.group || ''} ${item.value}`.toLowerCase().includes(q));
  };

  /** Кнопки-пункты, доступные для клавиатуры. */
  const options = () => [...list.querySelectorAll('.pick-option')].filter((option) => !option.disabled);

  function syncField() {
    const hit = items.find((item) => item.value === value);
    valueNode.textContent = hit ? hit.label : value || '—';
    field.title = hit ? `${hit.group ? `${hit.group}: ` : ''}${hit.label}` : '';
  }

  function render() {
    list.replaceChildren();
    if (!open) return;

    if (searchable && items.length > 8) {
      const search = node('input', 'pick-search');
      search.type = 'search';
      search.placeholder = searchPlaceholder;
      search.value = query;
      search.setAttribute('aria-label', searchPlaceholder);
      search.addEventListener('input', () => {
        query = search.value;
        render();
        // Фокус остаётся в поиске: перерисовка пересоздаёт поле.
        list.querySelector('.pick-search')?.focus();
      });
      list.append(search);
    }

    const visible = filtered();
    if (!visible.length) {
      list.append(node('div', 'pick-empty', 'Ничего не найдено'));
      return;
    }

    let group = null;
    for (const item of visible) {
      if (item.group && item.group !== group) {
        group = item.group;
        list.append(node('div', 'pick-group', group));
      }
      const option = node('button', 'pick-option');
      option.type = 'button';
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', String(item.value === value));
      option.dataset.value = item.value;
      option.append(node('span', 'pick-name', item.label));
      if (item.hint) option.append(node('small', null, item.hint));
      if (item.disabled) option.disabled = true;
      option.addEventListener('click', (event) => {
        event.stopPropagation();
        pick(item.value);
      });
      list.append(option);
    }
  }

  function pick(next) {
    value = next;
    syncField();
    close();
    onPick?.(next);
  }

  function show() {
    closePickers(picker);
    open = true;
    opened.add(picker);
    query = '';
    list.hidden = false;
    field.setAttribute('aria-expanded', 'true');
    render();
    if (searchable && items.length > 8) list.querySelector('.pick-search')?.focus();
    else options()[0]?.focus();
  }

  function close() {
    open = false;
    opened.delete(picker);
    list.hidden = true;
    list.replaceChildren();
    field.setAttribute('aria-expanded', 'false');
  }

  const picker = {
    update(nextItems, nextValue) {
      items.splice(0, items.length, ...(nextItems || []));
      if (nextValue != null) value = nextValue;
      syncField();
      if (open) render();
    },
    show,
    close,
    isOpen: () => open,
  };

  field.addEventListener('click', (event) => {
    // Панель «Кто выполняет» не должна закрываться от клика по своему полю.
    event.stopPropagation();
    if (open) close();
    else show();
  });

  // Клик внутри списка не закрывает ни список, ни панель.
  list.addEventListener('click', (event) => event.stopPropagation());

  list.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      close();
      field.focus();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const all = options();
    if (!all.length) return;
    const at = all.indexOf(document.activeElement);
    const next = event.key === 'ArrowDown' ? Math.min(at + 1, all.length - 1) : Math.max(at - 1, 0);
    (all[at === -1 ? 0 : next] || all[0]).focus();
  });

  field.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (!open) show();
    }
  });

  // Клик мимо поля и списка — список закрыть. Панель закрывает closeMenus.
  document.addEventListener('click', (event) => {
    if (!open) return;
    if (field.contains(event.target) || list.contains(event.target)) return;
    close();
  });

  return picker;
}
