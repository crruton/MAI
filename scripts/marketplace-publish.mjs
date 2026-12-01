#!/usr/bin/env node
/**
 * Публикация приложения в витрину по манифесту (E4.5, ADR 0140):
 *   node scripts/marketplace-publish.mjs mai-app.yaml [--k8s-out k8s/] [--k8s-only] [--dry-run]
 * Переменные: AUTHENTIK_URL, AUTHENTIK_TOKEN (API), MAI_MARKETPLACE_DOMAIN (домен витрины),
 * MAI_HARBOR_HOSTS (реестры организации). Сначала проверка манифеста — ошибка останавливает всё.
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkManifestText } from '../electron/lib/app-manifest.js';
import { renderK8s, publishToAuthentik } from '../electron/lib/marketplace-publish.js';

const args = process.argv.slice(2);
const opt = (n, d = '') => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const env = process.env;

async function main() {
  const file = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--k8s-out') || 'mai-app.yaml';
  const harbor = String(env.MAI_HARBOR_HOSTS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const { manifest, errors } = checkManifestText(fs.readFileSync(file, 'utf8'), { harbor, today: env.MAI_MANIFEST_TODAY || undefined });
  if (errors.length) {
    for (const e of errors) console.log(`ошибка: ${e}`);
    return 1;
  }
  const domain = env.MAI_MARKETPLACE_DOMAIN || 'apps.localhost';
  const out = opt('--k8s-out');
  if (out) {
    fs.mkdirSync(out, { recursive: true });
    const target = path.join(out, `${manifest.name}.yaml`);
    fs.writeFileSync(target, renderK8s(manifest, { domain, namespace: env.MAI_MARKETPLACE_NAMESPACE || 'mai-apps' }));
    console.log(`k8s: ${target}`);
  }
  // --k8s-only: только манифесты k8s (джоба деплоя) — публикация в Authentik после rollout.
  if (args.includes('--k8s-only')) return 0;
  if (!env.AUTHENTIK_URL || !env.AUTHENTIK_TOKEN) {
    console.log('Authentik: AUTHENTIK_URL и AUTHENTIK_TOKEN не заданы — публикация пропущена');
    return 0;
  }
  const r = await publishToAuthentik(manifest, { url: env.AUTHENTIK_URL, token: env.AUTHENTIK_TOKEN, domain, dryRun: args.includes('--dry-run') });
  for (const s of r.steps) console.log(`  · ${s}`);
  console.log(`Витрина: «${manifest.title}» → ${r.url}; группы: ${r.groups.join(', ')}${args.includes('--dry-run') ? ' (dry-run)' : ''}`);
  return 0;
}

main().then(
  (code) => (process.exitCode = code),
  (err) => {
    console.error(`marketplace-publish: ${err.message}`);
    process.exitCode = 1;
  },
);
