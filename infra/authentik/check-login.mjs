#!/usr/bin/env node
/**
 * Живая проверка E4.3 (ADR 0140): вход в Authentik учёткой Keycloak MAI, роли realm → группы.
 * Нужны запущенные infra/keycloak и infra/authentik. Без браузера: HTTP с cookie проходит
 * редирект в Keycloak, форму входа и поток Authentik через API исполнителя потоков.
 *
 *   node infra/authentik/check-login.mjs [--user admin] [--password admin]
 *   AUTHENTIK_URL (http://localhost:9000), MAI_KEYCLOAK_PUBLIC_URL (http://localhost:8080/realms/mai-code)
 */
const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const AK = (process.env.AUTHENTIK_URL || 'http://localhost:9000').replace(/\/$/, '');
const user = opt('--user', 'admin');
const password = opt('--password', 'admin');

const jar = new Map(); // host → Map(name → value)
function store(url, res) {
  const host = new URL(url).host;
  if (!jar.has(host)) jar.set(host, new Map());
  for (const c of res.headers.getSetCookie?.() || []) {
    const [pair] = c.split(';');
    const i = pair.indexOf('=');
    jar.get(host).set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
  }
}
const cookie = (url) => [...(jar.get(new URL(url).host) || new Map())].map(([k, v]) => `${k}=${v}`).join('; ');
async function req(url, { method = 'GET', body, headers = {} } = {}) {
  const res = await fetch(url, { method, body, redirect: 'manual', headers: { cookie: cookie(url), ...headers } });
  store(url, res);
  return res;
}
/** Идёт по редиректам, пока не уйдёт с хоста `stopHost` или не получит 200. */
async function follow(url, { stopHost = '' } = {}) {
  let res;
  for (let i = 0; i < 15; i += 1) {
    res = await req(url);
    const loc = res.headers.get('location');
    if (!loc || res.status < 300 || res.status >= 400) return { url, res };
    url = new URL(loc, url).href;
    if (stopHost && new URL(url).host === stopHost) return { url, res: null };
  }
  throw new Error('слишком много редиректов');
}
const step = (s) => console.log(`  · ${s}`);

async function main() {
  // 1. Authentik → Keycloak.
  let { url, res } = await follow(`${AK}/source/oauth/login/keycloak-mai/`);
  if (!/\/protocol\/openid-connect\/auth/.test(url) && !/login-actions/.test(url)) throw new Error(`нет редиректа в Keycloak: ${url} (${res?.status})`);
  step(`редирект в Keycloak: ${new URL(url).host}`);
  // 2. Форма входа Keycloak.
  const html = await res.text();
  const action = /<form[^>]*id="kc-form-login"[^>]*action="([^"]+)"/.exec(html)?.[1]?.replace(/&amp;/g, '&');
  if (!action) throw new Error('нет формы входа Keycloak');
  let post = await req(action, { method: 'POST', body: new URLSearchParams({ username: user, password, credentialId: '' }), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  let loc = post.headers.get('location');
  if (!loc) throw new Error(`Keycloak не принял вход (${post.status}): ${(await post.text()).match(/kc-feedback-text[^>]*>([^<]+)/)?.[1] || ''}`);
  step('вход в Keycloak принят');
  // 3. Callback Authentik → поток (вход или регистрация источника).
  ({ url } = await follow(new URL(loc, action).href));
  const flow = /\/if\/flow\/([^/?]+)/.exec(url)?.[1];
  step(`поток Authentik: ${flow || url}`);
  if (flow) {
    let api = `${AK}/api/v3/flows/executor/${flow}/?query=${encodeURIComponent(new URL(url).search.slice(1))}`;
    for (let i = 0; i < 10; i += 1) {
      let raw = await req(api, { headers: { accept: 'application/json' } });
      // Исполнитель может перенаправить на себя с исходными параметрами callback — идём следом.
      for (let r = 0; r < 5 && raw.status >= 300 && raw.status < 400 && raw.headers.get('location'); r += 1) {
        api = new URL(raw.headers.get('location'), AK).href;
        raw = await req(api, { headers: { accept: 'application/json' } });
      }
      const text = await raw.text();
      if (!text.startsWith('{')) throw new Error(`исполнитель потока: ${raw.status} ${raw.headers.get('location') || text.slice(0, 200)}`);
      const ch = JSON.parse(text);
      if (ch.component === 'xak-flow-redirect') {
        step('поток завершён');
        break;
      }
      if (['ak-stage-access-denied', 'ak-stage-flow-error'].includes(ch.component) || ch.response_errors) throw new Error(`поток: ${JSON.stringify(ch).slice(0, 300)}`);
      // Поля, которые просит поток (обычно username — уже заполнен из Keycloak).
      const fields = Object.fromEntries((ch.fields || []).map((f) => [f.field_key, f.initial_value || (f.field_key === 'username' ? user : '')]));
      step(`шаг ${ch.component}${Object.keys(fields).length ? `: ${Object.keys(fields).join(', ')}` : ''}`);
      const r = await req(api, { method: 'POST', body: JSON.stringify({ component: ch.component, ...fields }), headers: { 'content-type': 'application/json', accept: 'application/json', 'x-authentik-csrf': jar.get(new URL(AK).host)?.get('authentik_csrf') || '' } });
      const next = await r.json().catch(() => ({}));
      if (next.component === 'xak-flow-redirect') {
        step('поток завершён');
        break;
      }
    }
  }
  // 4. Кто вошёл.
  const me = await (await req(`${AK}/api/v3/core/users/me/`, { headers: { accept: 'application/json' } })).json();
  const u = me.user;
  if (!u?.username) throw new Error(`в Authentik не вошли: ${JSON.stringify(me).slice(0, 200)}`);
  const groups = (u.groups || []).map((g) => g.name);
  console.log(`Вошли в Authentik как ${u.username} (${u.email || 'без email'}); группы: ${groups.join(', ') || 'нет'}`);
  // Что видно пользователю в «My applications» (E4.8 и далее — приложения витрины).
  const apps = await (await req(`${AK}/api/v3/core/applications/?page_size=100`, { headers: { accept: 'application/json' } })).json();
  const visible = (apps.results || []).map((a) => `${a.name} → ${a.launch_url || a.meta_launch_url || '—'}`);
  console.log(`Витрина: ${visible.length ? visible.join('; ') : 'пусто'}`);
  if (args.includes('--expect-app') && !(apps.results || []).some((a) => a.slug === opt('--expect-app', ''))) throw new Error(`в витрине нет приложения ${opt('--expect-app', '')}`);
  return { ok: true, username: u.username, email: u.email, groups, apps: (apps.results || []).map((a) => a.slug) };
}

main().then(
  (r) => {
    process.exitCode = r.ok ? 0 : 1;
  },
  (err) => {
    console.error(`check-login: ${err.message}`);
    process.exitCode = 1;
  },
);
