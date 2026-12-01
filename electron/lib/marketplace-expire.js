/**
 * Снятие с публикации (E4.7, ADR 0140). Без Electron.
 *
 * Реестр опубликованного — деплойменты витрины в k8s (`app.kubernetes.io/part-of=mai-marketplace`)
 * с аннотациями `mai.dev/expires` и `mai.dev/owner`, их ставит renderK8s.
 *   срок истёк                      → disable: приложение убирается из Authentik, replicas 0;
 *   срок истекает за warnDays       → warn;
 *   владельца нет среди активных    → warn-owner (не выключаем: владелец мог ещё не входить);
 *   нет срока или владельца в аннотациях → warn (опубликовано в обход шаблона).
 */

const DAY = 86_400_000;

/** Деплойменты из `kubectl get deploy -o json` → [{ name, namespace, owner, expires, replicas }]. */
export function appsFromDeployments(json) {
  return (json?.items || [])
    .filter((d) => d?.metadata?.labels?.['app.kubernetes.io/part-of'] === 'mai-marketplace')
    .map((d) => ({
      name: d.metadata.name,
      namespace: d.metadata.namespace || '',
      owner: d.metadata.annotations?.['mai.dev/owner'] || '',
      expires: d.metadata.annotations?.['mai.dev/expires'] || '',
      replicas: Number(d.spec?.replicas ?? 1),
    }));
}

/**
 * План: [{ name, action: disable|warn|warn-owner|ok, reason }].
 * activeOwners — Set email активных пользователей или null (проверка владельца выключена).
 */
export function planExpiry(apps, { today = new Date().toISOString().slice(0, 10), warnDays = 14, activeOwners = null } = {}) {
  const now = Date.parse(today);
  return apps.map((a) => {
    if (!a.expires || !a.owner) return { name: a.name, action: 'warn', reason: `нет ${!a.expires ? 'срока' : 'владельца'} в аннотациях — опубликовано в обход шаблона` };
    const exp = Date.parse(a.expires);
    if (Number.isNaN(exp)) return { name: a.name, action: 'warn', reason: `неверный срок «${a.expires}»` };
    if (a.expires < today) return { name: a.name, action: 'disable', reason: `срок ${a.expires} истёк`, owner: a.owner, already: a.replicas === 0 };
    const left = Math.ceil((exp - now) / DAY);
    if (left <= warnDays) return { name: a.name, action: 'warn', reason: `срок ${a.expires} — через ${left} дн.; продление — MR с новым expires`, owner: a.owner };
    if (activeOwners && !activeOwners.has(a.owner.toLowerCase())) return { name: a.name, action: 'warn-owner', reason: `владельца ${a.owner} нет среди активных пользователей — назначьте нового в mai-app.yaml`, owner: a.owner };
    return { name: a.name, action: 'ok', reason: `до ${a.expires}`, owner: a.owner };
  });
}

export function formatExpiry(plan) {
  const count = (x) => plan.filter((p) => p.action === x).length;
  return `Витрина: выключить ${count('disable')}, предупредить ${count('warn') + count('warn-owner')}, в порядке ${count('ok')}`;
}
