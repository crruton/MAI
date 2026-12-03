import { normalizeRoots } from '../workroots.js';

/**
 * Общее для встроенных инструментов (R1.3): схема функции и рабочие папки чата.
 */

/** Схема инструмента в формате function calling; required — только если задан. */
export function toolSchema({ name, description, properties = {}, required }) {
  const parameters = { type: 'object', properties };
  if (required) parameters.required = required;
  return { type: 'function', function: { name, description, parameters } };
}

/** Рабочие папки чата (ADR 0045): папка проекта и добавленные `@имя`. */
export function workRoots(ctx) {
  return ctx?.roots || normalizeRoots(ctx?.projectDir || process.cwd());
}
