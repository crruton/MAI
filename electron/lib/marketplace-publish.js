/**
 * Публикация приложения витрины по манифесту (E4.5, ADR 0140). Без Electron.
 *
 *   renderK8s(manifest, { domain, namespace }) — Deployment, Service и Ingress (лимиты, пробы из health);
 *   publishToAuthentik(manifest, { url, token, domain, fetch, dryRun }) — proxy-provider (forward auth),
 *     application (slug = name) и привязки к группам access.groups: приложение видят только они.
 * Повторная публикация обновляет то же, что создала первая (поиск по slug и имени provider).
 */

const PROVIDER_PREFIX = 'mai-app-';

/** Адрес приложения: <name>.<domain>. */
export const appHost = (manifest, domain) => `${manifest.name}.${String(domain).replace(/^\.+/, '')}`;

/** Манифесты k8s (YAML-документы через ---). */
export function renderK8s(m, { domain, namespace = 'mai-apps' } = {}) {
  if (!domain) throw new Error('нужен домен витрины (domain)');
  const labels = `app.kubernetes.io/name: ${m.name}\n    app.kubernetes.io/part-of: mai-marketplace\n    mai.dev/data-class: ${m.dataClass}`;
  const host = appHost(m, domain);
  const mem = m.resources?.memory || '256Mi';
  const cpu = m.resources?.cpu || '100m';
  const probe = `httpGet:\n              path: ${m.health.path}\n              port: ${m.health.port}\n            timeoutSeconds: ${m.health.timeoutSeconds || 5}`;
  return [
    `apiVersion: apps/v1
kind: Deployment
metadata:
  name: ${m.name}
  namespace: ${namespace}
  labels:
    ${labels}
  annotations:
    mai.dev/owner: ${m.owner.email}
    mai.dev/expires: "${m.expires}"
spec:
  replicas: 1
  selector:
    matchLabels:
      app.kubernetes.io/name: ${m.name}
  template:
    metadata:
      labels:
        ${labels.replace(/\n {4}/g, '\n        ')}
    spec:
      automountServiceAccountToken: false
      securityContext:
        runAsNonRoot: true
        seccompProfile:
          type: RuntimeDefault
      containers:
        - name: app
          image: ${m.image}
          ports:
            - containerPort: ${m.health.port}
          resources:
            requests:
              cpu: ${cpu}
              memory: ${mem}
            limits:
              memory: ${mem}
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities:
              drop: [ALL]
          readinessProbe:
            ${probe}
          livenessProbe:
            ${probe}
            initialDelaySeconds: 10`,
    `apiVersion: v1
kind: Service
metadata:
  name: ${m.name}
  namespace: ${namespace}
spec:
  selector:
    app.kubernetes.io/name: ${m.name}
  ports:
    - port: 80
      targetPort: ${m.health.port}`,
    `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: ${m.name}
  namespace: ${namespace}
  annotations:
    # Вход — через Authentik (forward auth, провайдер ${PROVIDER_PREFIX}${m.name}).
    mai.dev/auth: authentik-forward-auth
spec:
  rules:
    - host: ${host}
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: ${m.name}
                port:
                  number: 80`,
  ].join('\n---\n') + '\n';
}

/** Клиент API Authentik: GET/POST/PATCH, ошибка — с телом ответа. */
function client({ url, token, fetch: f = globalThis.fetch }) {
  const base = `${String(url).replace(/\/$/, '')}/api/v3`;
  return async (method, path, body) => {
    const res = await f(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    if (!res.ok) throw new Error(`Authentik ${method} ${path.split('?')[0]}: ${res.status} ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : null;
  };
}

const first = (r) => (r?.results || [])[0] || null;

/** Стандартные потоки авторизации и выхода — без них провайдер не создать. */
async function standardFlows(api) {
  const flow = async (slug) => first(await api('GET', `/flows/instances/?slug=${slug}`))?.pk;
  const authz = await flow('default-provider-authorization-implicit-consent');
  const invalidation = await flow('default-provider-invalidation-flow');
  if (!authz || !invalidation) throw new Error('нет стандартных потоков авторизации и выхода в Authentik');
  return { authz, invalidation };
}

/** Proxy-provider (forward auth) приложения: найти по имени, создать или обновить. */
async function upsertProvider(api, { name, flows, external, steps, dryRun }) {
  const body = { name, authorization_flow: flows.authz, invalidation_flow: flows.invalidation, external_host: external, mode: 'forward_single' };
  const found = first(await api('GET', `/providers/proxy/?name=${encodeURIComponent(name)}`));
  steps.push(found ? `обновить провайдер ${name}` : `создать провайдер ${name}`);
  if (dryRun) return found;
  return found ? api('PATCH', `/providers/proxy/${found.pk}/`, body) : api('POST', '/providers/proxy/', body);
}

/** Приложение Authentik (slug = name): найти, создать или обновить. */
async function upsertApplication(api, m, { provider, external, steps, dryRun }) {
  const body = {
    name: m.title,
    slug: m.name,
    group: 'Приложения MAI',
    meta_launch_url: external,
    meta_description: `${m.description || ''}${m.description ? ' · ' : ''}владелец ${m.owner.email}, до ${m.expires}`.slice(0, 500),
    meta_publisher: m.owner.name || m.owner.email,
    open_in_new_tab: true,
    // all — пользователь должен пройти хотя бы одну привязку группы, иначе приложение видно всем.
    policy_engine_mode: 'any',
    ...(provider?.pk ? { provider: provider.pk } : {}),
  };
  // Не списком: /core/applications/ показывает только доступные токену приложения, а владелец
  // токена (akadmin) к ним не привязан — повторная публикация не находила своё приложение.
  let app = null;
  try {
    app = await api('GET', `/core/applications/${m.name}/`);
  } catch (err) {
    if (!/: 404 /.test(err.message)) throw err;
  }
  steps.push(app ? `обновить приложение ${m.name}` : `создать приложение ${m.name}`);
  if (dryRun) return app;
  return app ? api('PATCH', `/core/applications/${m.name}/`, body) : api('POST', '/core/applications/', body);
}

/** Все привязки приложения; фильтр group= API привязок не применяет — сверка в коде. */
const appBindings = async (api, app) => (await api('GET', `/policies/bindings/?target=${app.pk}&page_size=200`))?.results || [];

/** Открыть приложение группам манифеста; недостающие группы создаются. Возвращает имена групп. */
async function bindGroups(api, names, { app, steps, dryRun }) {
  const groups = [];
  const existing = !dryRun && app?.pk ? await appBindings(api, app) : [];
  for (const name of names) {
    let g = first(await api('GET', `/core/groups/?name=${encodeURIComponent(name)}`));
    if (!g) {
      steps.push(`создать группу ${name} (свяжется с группой Keycloak при входе, name_link)`);
      if (!dryRun) g = await api('POST', '/core/groups/', { name });
    }
    groups.push(name);
    if (!g?.pk || !app?.pk) continue;
    // Сначала открываем новым группам, потом закрываем старым: у приложения без привязок
    // Authentik показывает его всем.
    if (!existing.some((b) => b.group === g.pk)) {
      steps.push(`открыть приложение группе ${name}`);
      if (!dryRun) await api('POST', '/policies/bindings/', { target: app.pk, group: g.pk, order: 0, enabled: true, negate: false, timeout: 30 });
    }
  }
  return groups;
}

/** Группы, убранные из манифеста, закрываются: привязки только из манифеста. */
async function unbindRemovedGroups(api, groups, { app, steps }) {
  for (const b of await appBindings(api, app)) {
    if (b.group && !groups.includes(b.group_obj?.name)) {
      steps.push(`закрыть приложение группе ${b.group_obj?.name || b.group}`);
      await api('DELETE', `/policies/bindings/${b.pk}/`);
    }
  }
}

/**
 * Публикация в Authentik. Возвращает { steps, application, provider, groups }.
 * dryRun — только план (чтение, без записи).
 */
export async function publishToAuthentik(m, { url, token, domain, fetch, dryRun = false } = {}) {
  if (!url || !token) throw new Error('нужны адрес и токен API Authentik');
  const api = client({ url, token, fetch });
  const steps = [];
  const flows = await standardFlows(api);
  const external = `https://${appHost(m, domain)}`;
  const providerName = `${PROVIDER_PREFIX}${m.name}`;
  const provider = await upsertProvider(api, { name: providerName, flows, external, steps, dryRun });
  const app = await upsertApplication(api, m, { provider, external, steps, dryRun });
  const groups = await bindGroups(api, m.access.groups, { app, steps, dryRun });
  if (!dryRun && app?.pk) await unbindRemovedGroups(api, groups, { app, steps });
  return { steps, application: m.name, provider: providerName, groups, url: external };
}
