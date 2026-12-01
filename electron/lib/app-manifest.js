/**
 * Манифест приложения витрины MAI (E4.4): проверка по infra/marketplace/app-manifest.schema.json
 * плюс правила, которые схема не выражает (срок не дальше года, тег latest, restricted — не для
 * широких групп). Без Electron.
 */
import { parse as parseYaml } from 'yaml';

export const REQUIRED = ['version', 'name', 'title', 'owner', 'image', 'dataClass', 'access', 'expires', 'health'];
export const DATA_CLASSES = ['public', 'internal', 'confidential', 'restricted'];
const KNOWN = new Set([...REQUIRED, 'description', 'resources', 'source']);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NAME_RE = /^[a-z][a-z0-9-]{1,38}[a-z0-9]$/;
const IMAGE_RE = /^[a-z0-9.-]+(:[0-9]+)?\/[a-z0-9._/-]+(@sha256:[a-f0-9]{64}|:[A-Za-z0-9._-]+)$/;
const GROUP_RE = /^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,63}$/;
// Группы «для всех»: приложению с restricted-данными их давать нельзя.
const BROAD_GROUPS = new Set(['all', 'everyone', 'users', 'mai-users', 'employees']);

/**
 * Ошибки манифеста. opts: today (YYYY-MM-DD), harbor — разрешённые хосты реестра (пусто — любой).
 */
export function validateManifest(m, { today = new Date().toISOString().slice(0, 10), harbor = [] } = {}) {
  const errors = [];
  if (!m || typeof m !== 'object' || Array.isArray(m)) return ['манифест — объект'];
  for (const key of REQUIRED) if (m[key] === undefined) errors.push(`нет поля ${key}`);
  for (const key of Object.keys(m)) if (!KNOWN.has(key)) errors.push(`лишнее поле ${key}`);
  if (m.version !== undefined && m.version !== 1) errors.push('version: 1');
  if (m.name !== undefined && !NAME_RE.test(String(m.name))) errors.push('name: латиница в нижнем регистре, цифры и дефис, 3–40 символов');
  if (m.title !== undefined && (String(m.title).length < 3 || String(m.title).length > 80)) errors.push('title: 3–80 символов');
  if (m.owner !== undefined) {
    if (!EMAIL_RE.test(String(m.owner?.email || ''))) errors.push('owner.email: адрес человека-владельца');
    if (m.owner?.backup !== undefined && !EMAIL_RE.test(String(m.owner.backup))) errors.push('owner.backup: адрес');
    if (m.owner?.backup && m.owner.backup === m.owner.email) errors.push('owner.backup: не тот же, что владелец');
  }
  if (m.image !== undefined) {
    const image = String(m.image);
    if (!IMAGE_RE.test(image)) errors.push('image: <harbor>/<проект>/<репозиторий>:<тег> или @sha256');
    else if (/:latest$/.test(image)) errors.push('image: тег latest запрещён — закрепите версию или digest');
    else if (harbor.length && !harbor.includes(image.split('/')[0])) errors.push(`image: реестр ${image.split('/')[0]} — не Harbor организации (${harbor.join(', ')})`);
  }
  if (m.dataClass !== undefined && !DATA_CLASSES.includes(m.dataClass)) errors.push(`dataClass: ${DATA_CLASSES.join(', ')}`);
  const groups = m.access?.groups;
  if (m.access !== undefined) {
    if (!Array.isArray(groups) || !groups.length) errors.push('access.groups: хотя бы одна группа IdP');
    else {
      if (groups.some((g) => !GROUP_RE.test(String(g)))) errors.push('access.groups: имена групп IdP');
      if (new Set(groups).size !== groups.length) errors.push('access.groups: повторы');
      if (m.dataClass === 'restricted' && groups.some((g) => BROAD_GROUPS.has(String(g).toLowerCase()))) errors.push('access.groups: данным restricted нельзя группу «для всех»');
    }
  }
  if (m.expires !== undefined) {
    const d = String(m.expires);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d))) errors.push('expires: дата YYYY-MM-DD');
    else if (d <= today) errors.push(`expires: срок ${d} уже прошёл`);
    else if (Date.parse(d) - Date.parse(today) > 366 * 86_400_000) errors.push('expires: не дальше года от сегодня — продление новым MR');
  }
  if (m.health !== undefined) {
    if (!String(m.health?.path || '').startsWith('/')) errors.push('health.path: путь от /');
    const port = Number(m.health?.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) errors.push('health.port: 1–65535');
  }
  if (m.resources?.memory !== undefined && !/^[0-9]+(Mi|Gi)$/.test(String(m.resources.memory))) errors.push('resources.memory: например 256Mi');
  if (m.resources?.cpu !== undefined && !/^[0-9]+m?$/.test(String(m.resources.cpu))) errors.push('resources.cpu: например 100m');
  return errors;
}

/** Текст YAML/JSON → { manifest, errors }. */
export function checkManifestText(text, opts) {
  let manifest;
  try {
    manifest = parseYaml(String(text));
  } catch (err) {
    return { manifest: null, errors: [`YAML: ${String(err.message).split('\n')[0]}`] };
  }
  return { manifest, errors: validateManifest(manifest, opts) };
}
