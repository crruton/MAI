/**
 * Разбор Markdown в блоки для экспорта.
 *
 * Это не полноценный парсер: нужны только те конструкции, которые реально
 * встречаются в ответах агента. Один проход по строкам, без рекурсии.
 * См. ADR 0025.
 *
 * Блоки:
 *   { type: 'heading', level, text }
 *   { type: 'paragraph', text }
 *   { type: 'list', ordered, items: [{ text, level }] }
 *   { type: 'code', lang, text }
 *   { type: 'table', header: string[], rows: string[][] }
 *   { type: 'quote', text }
 *   { type: 'rule' }
 */

/** Убирает инлайн-разметку, оставляя читаемый текст. */
function stripInline(text) {
  return String(text)
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1') // картинка → её подпись
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1') // ссылка → её текст
    .replace(/`([^`]+)`/g, '$1') // код в строке
    .replace(/(\*\*|__)(.+?)\1/g, '$2') // жирный
    .replace(/(\*|_)(.+?)\1/g, '$2') // курсив
    .replace(/~~(.+?)~~/g, '$1') // зачёркнутый
    .trim();
}

/** Делит строку таблицы на ячейки, уважая экранированную черту. */
function splitRow(line) {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells = [];
  let current = '';
  for (let i = 0; i < trimmed.length; i += 1) {
    const char = trimmed[i];
    if (char === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i += 1;
      continue;
    }
    if (char === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  cells.push(current.trim());
  return cells;
}

/** Строка-разделитель таблицы: |---|:--:|---| */
function isTableDivider(line) {
  return /^\s*\|?[\s:-]*-[\s|:-]*\|?\s*$/.test(line) && line.includes('-');
}

const LIST_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const startsTable = (lines, index) => lines[index].includes('|') && index + 1 < lines.length && isTableDivider(lines[index + 1]);

/**
 * Читатели блоков: (lines, index) → [блок, следующий index] или null, если строка
 * не начинает такой блок. Порядок важен: первый подошедший забирает строки.
 */
const BLOCK_READERS = [
  // Блок кода: ``` или ~~~; после языка может идти что угодно (```js title=a) — это не текст.
  function code(lines, index) {
    const fence = lines[index].match(/^\s*(```|~~~)\s*([\w+-]*)/);
    if (!fence) return null;
    const marker = fence[1];
    const body = [];
    let i = index + 1;
    while (i < lines.length && !lines[i].trim().startsWith(marker)) body.push(lines[i++]);
    return [{ type: 'code', lang: fence[2] || '', text: body.join('\n') }, i + 1]; // +1 — закрывающая черта
  },
  // Заголовок: # … ######
  function heading(lines, index) {
    const m = lines[index].match(/^\s*(#{1,6})\s+(.*)$/);
    return m ? [{ type: 'heading', level: m[1].length, text: stripInline(m[2]) }, index + 1] : null;
  },
  // Горизонтальная линия.
  function rule(lines, index) {
    return /^\s*([-*_])\s*(\1\s*){2,}$/.test(lines[index]) ? [{ type: 'rule' }, index + 1] : null;
  },
  // Таблица: строка с чертами, затем разделитель.
  function table(lines, index) {
    if (!startsTable(lines, index)) return null;
    const header = splitRow(lines[index]).map(stripInline);
    const rows = [];
    let i = index + 2;
    while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(splitRow(lines[i++]).map(stripInline));
    return [{ type: 'table', header, rows }, i];
  },
  // Цитата: > текст
  function quote(lines, index) {
    if (!/^\s*>/.test(lines[index])) return null;
    const body = [];
    let i = index;
    while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''));
    return [{ type: 'quote', text: stripInline(body.join(' ')) }, i];
  },
  // Список: -, *, + или 1.
  function list(lines, index) {
    const first = lines[index].match(LIST_ITEM);
    if (!first) return null;
    const items = [];
    let i = index;
    for (let item; i < lines.length && (item = lines[i].match(LIST_ITEM)); i += 1) {
      // Уровень вложенности: два пробела или табуляция на шаг.
      const indent = item[1].replace(/\t/g, '  ').length;
      items.push({ text: stripInline(item[3]), level: Math.min(3, Math.floor(indent / 2)) });
    }
    return [{ type: 'list', ordered: /\d/.test(first[2]), items }, i];
  },
];

/** Начинает ли строка не-абзацный блок — тогда абзац на ней заканчивается. */
function breaksParagraph(lines, index) {
  const line = lines[index];
  return /^\s*(#{1,6})\s+/.test(line) || /^\s*(```|~~~)/.test(line) || /^\s*>/.test(line) || LIST_ITEM.test(line) || startsTable(lines, index);
}

/** Абзац: подряд идущие строки до пустой или до начала другого блока. */
function readParagraph(lines, index) {
  const paragraph = [];
  let i = index;
  while (i < lines.length && lines[i].trim() && !breaksParagraph(lines, i)) paragraph.push(lines[i++].trim());
  return [paragraph.length ? { type: 'paragraph', text: stripInline(paragraph.join(' ')) } : null, i];
}

/**
 * Разбирает Markdown в массив блоков.
 * @param {string} markdown
 * @returns {Array<object>}
 */
function parseMarkdown(markdown) {
  const lines = String(markdown || '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let index = 0;
  while (index < lines.length) {
    // Пустая строка — граница блоков.
    if (!lines[index].trim()) {
      index += 1;
      continue;
    }
    let read = null;
    for (const reader of BLOCK_READERS) if ((read = reader(lines, index))) break;
    const [block, next] = read || readParagraph(lines, index);
    if (block) blocks.push(block);
    index = Math.max(next, index + 1); // каждый шаг продвигается хотя бы на строку
  }
  return blocks;
}

/**
 * Markdown → простой текст. Заголовки без решёток, таблицы через табуляцию.
 * @param {string} markdown
 * @returns {string}
 */
function markdownToText(markdown) {
  const blocks = parseMarkdown(markdown);
  const out = [];
  for (const block of blocks) {
    if (block.type === 'heading') {
      out.push(block.text.toUpperCase());
      out.push('');
    } else if (block.type === 'paragraph') {
      out.push(block.text);
      out.push('');
    } else if (block.type === 'code') {
      out.push(block.text);
      out.push('');
    } else if (block.type === 'quote') {
      out.push(`  ${block.text}`);
      out.push('');
    } else if (block.type === 'rule') {
      out.push('-'.repeat(40));
      out.push('');
    } else if (block.type === 'list') {
      block.items.forEach((item, i) => {
        const marker = block.ordered ? `${i + 1}.` : '-';
        out.push(`${'  '.repeat(item.level)}${marker} ${item.text}`);
      });
      out.push('');
    } else if (block.type === 'table') {
      out.push(block.header.join('\t'));
      for (const row of block.rows) out.push(row.join('\t'));
      out.push('');
    }
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

export { parseMarkdown, markdownToText, stripInline };
