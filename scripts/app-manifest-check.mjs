#!/usr/bin/env node
/**
 * Проверка манифеста приложения витрины (E4.4): node scripts/app-manifest-check.mjs mai-app.yaml
 * Хосты Harbor организации — MAI_HARBOR_HOSTS через запятую (пусто — любой реестр).
 * Код 0 — манифест верный, 1 — ошибки.
 */
import fs from 'node:fs';
import { checkManifestText } from '../electron/lib/app-manifest.js';

const file = process.argv[2] || 'mai-app.yaml';
const harbor = String(process.env.MAI_HARBOR_HOSTS || '').split(',').map((s) => s.trim()).filter(Boolean);
// MAI_MANIFEST_TODAY — «сегодня» для проверки срока (тесты).
const today = process.env.MAI_MANIFEST_TODAY || new Date().toISOString().slice(0, 10);
const { manifest, errors } = checkManifestText(fs.readFileSync(file, 'utf8'), { harbor, today });
for (const e of errors) console.log(`ошибка: ${e}`);
console.log(errors.length ? `${file}: ошибок ${errors.length}` : `${file}: манифест «${manifest.name}» верный`);
process.exitCode = errors.length ? 1 : 0;
