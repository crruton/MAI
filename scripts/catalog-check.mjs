#!/usr/bin/env node
/**
 * Проверка каталога навыков (ADR 0111) для любого репозитория того же формата — публичного
 * каталога MAI или приватного каталога организации (E1.13, шаблон templates/private-catalog).
 *
 *   node scripts/catalog-check.mjs [папка каталога]      # по умолчанию — текущая папка
 *
 * Код 0 — ошибок нет (предупреждения печатаются), 1 — есть ошибки.
 */
import path from 'node:path';
import { checkCatalog } from '../electron/lib/catalog-check.js';

const root = path.resolve(process.argv[2] || '.');
const { errors, warnings, packages, skills } = checkCatalog(root);
for (const w of warnings) console.log(`предупреждение: ${w}`);
for (const e of errors) console.log(`ошибка: ${e}`);
console.log(`Каталог ${root}: пакетов ${packages}, навыков ${skills}, ошибок ${errors.length}, предупреждений ${warnings.length}`);
process.exitCode = errors.length ? 1 : 0;
