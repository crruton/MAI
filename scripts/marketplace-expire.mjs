#!/usr/bin/env node
/**
 * Снятие приложений витрины с публикации (E4.7, ADR 0140) — по расписанию CI:
 *   node scripts/marketplace-expire.mjs [--apply] [--from-json deployments.json] [--warn-days 14]
 * Без --from-json деплойменты читаются `kubectl get deploy -n <ns> -o json` (KUBECONFIG_MARKETPLACE).
 * --apply: истёкшее — приложение удаляется из Authentik (AUTHENTIK_URL, AUTHENTIK_TOKEN), деплоймент
 * масштабируется до 0 (без --from-json). Код 1 — есть что выключить, а --apply не задан.
 */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { appsFromDeployments, planExpiry, formatExpiry } from '../electron/lib/marketplace-expire.js';

const args = process.argv.slice(2);
const opt = (n, d = '') => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const env = process.env;
const ns = env.MAI_MARKETPLACE_NAMESPACE || 'mai-apps';
const kube = (a) => execFileSync('kubectl', [...(env.KUBECONFIG_MARKETPLACE ? ['--kubeconfig', env.KUBECONFIG_MARKETPLACE] : []), ...a], { encoding: 'utf8' });

async function authentik(method, path) {
  const res = await fetch(`${env.AUTHENTIK_URL.replace(/\/$/, '')}/api/v3${path}`, { method, headers: { authorization: `Bearer ${env.AUTHENTIK_TOKEN}`, accept: 'application/json' } });
  if (!res.ok && res.status !== 404) throw new Error(`Authentik ${method} ${path}: ${res.status}`);
  return res.status === 204 || res.status === 404 ? null : res.json();
}

async function main() {
  const fromJson = opt('--from-json');
  const apps = appsFromDeployments(JSON.parse(fromJson ? fs.readFileSync(fromJson, 'utf8') : kube(['-n', ns, 'get', 'deploy', '-l', 'app.kubernetes.io/part-of=mai-marketplace', '-o', 'json'])));
  let activeOwners = null;
  if (env.AUTHENTIK_URL && env.AUTHENTIK_TOKEN) {
    const users = (await authentik('GET', '/core/users/?is_active=true&page_size=500'))?.results || [];
    activeOwners = new Set(users.map((u) => String(u.email || '').toLowerCase()).filter(Boolean));
  }
  const plan = planExpiry(apps, { today: env.MAI_MANIFEST_TODAY || undefined, warnDays: Number(opt('--warn-days', 14)), activeOwners });
  for (const p of plan.filter((x) => x.action !== 'ok')) console.log(`${p.action.padEnd(10)} ${p.name}: ${p.reason}`);
  console.log(formatExpiry(plan));
  const disable = plan.filter((p) => p.action === 'disable');
  if (!args.includes('--apply')) return disable.length ? 1 : 0;
  for (const p of disable) {
    if (env.AUTHENTIK_URL && env.AUTHENTIK_TOKEN) {
      await authentik('DELETE', `/core/applications/${p.name}/`);
      const prov = (await authentik('GET', `/providers/proxy/?name=mai-app-${p.name}`))?.results?.[0];
      if (prov) await authentik('DELETE', `/providers/proxy/${prov.pk}/`);
    }
    if (!fromJson) kube(['-n', ns, 'scale', `deployment/${p.name}`, '--replicas=0']);
    console.log(`выключено: ${p.name} (${p.reason}); владелец ${p.owner}`);
  }
  return 0;
}

main().then(
  (code) => (process.exitCode = code),
  (err) => {
    console.error(`marketplace-expire: ${err.message}`);
    process.exitCode = 1;
  },
);
