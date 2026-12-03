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

/** Обязательные и лишние поля, version, name, title. */
function shapeErrors(m) {
  const errors = [...REQUIRED.filter((key) => m[key] === undefined).map((key) => `нет поля ${key}`), ...Object.keys(m).filter((key) => !KNOWN.has(key)).map((key) => `лишнее поле ${key}`)];
  if (m.version !== undefined && m.version !== 1) errors.push('version: 1');
  if (m.name !== undefined && !NAME_RE.test(String(m.name))) errors.push('name: латиница в нижнем регистре, цифры и дефис, 3–40 символов');
  if (m.title !== undefined && (String(m.title).length < 3 || String(m.title).length > 80)) errors.push('title: 3–80 символов');
  return errors;
}

/** Владелец и заместитель: адреса людей, заместитель — другой человек. */
function ownerErrors(owner) {
  const errors = [];
  if (!EMAIL_RE.test(String(owner?.email || ''))) errors.push('owner.email: адрес человека-владельца');
  if (owner?.backup !== undefined && !EMAIL_RE.test(String(owner.backup))) errors.push('owner.backup: адрес');
  if (owner?.backup && owner.backup === owner.email) errors.push('owner.backup: не тот же, что владелец');
  return errors;
}

/** Образ: формат, без latest, реестр организации. */
function imageError(value, harbor) {
  const image = String(value);
  const registry = image.split('/')[0];
  if (!IMAGE_RE.test(image)) return 'image: <harbor>/<проект>/<репозиторий>:<тег> или @sha256';
  if (/:latest$/.test(image)) return 'image: тег latest запрещён — закрепите версию или digest';
  if (harbor.length && !harbor.includes(registry)) return `image: реестр ${registry} — не Harbor организации (${harbor.join(', ')})`;
  return '';
}

/** Доступ: группы IdP, без повторов; данным restricted — не «для всех». */
function accessErrors(access, dataClass) {
  const groups = access?.groups;
  if (!Array.isArray(groups) || !groups.length) return ['access.groups: хотя бы одна группа IdP'];
  const errors = [];
  if (groups.some((g) => !GROUP_RE.test(String(g)))) errors.push('access.groups: имена групп IdP');
  if (new Set(groups).size !== groups.length) errors.push('access.groups: повторы');
  if (dataClass === 'restricted' && groups.some((g) => BROAD_GROUPS.has(String(g).toLowerCase()))) errors.push('access.groups: данным restricted нельзя группу «для всех»');
  return errors;
}

/** Срок: дата в будущем, не дальше года. */
function expiresError(value, today) {
  const d = String(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d))) return 'expires: дата YYYY-MM-DD';
  if (d <= today) return `expires: срок ${d} уже прошёл`;
  if (Date.parse(d) - Date.parse(today) > 366 * 86_400_000) return 'expires: не дальше года от сегодня — продление новым MR';
  return '';
}

function healthErrors(health) {
  const errors = [];
  if (!String(health?.path || '').startsWith('/')) errors.push('health.path: путь от /');
  const port = Number(health?.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) errors.push('health.port: 1–65535');
  return errors;
}

function resourceErrors(resources) {
  const errors = [];
  if (resources?.memory !== undefined && !/^[0-9]+(Mi|Gi)$/.test(String(resources.memory))) errors.push('resources.memory: например 256Mi');
  if (resources?.cpu !== undefined && !/^[0-9]+m?$/.test(String(resources.cpu))) errors.push('resources.cpu: например 100m');
  return errors;
}

/**
 * Ошибки манифеста. opts: today (YYYY-MM-DD), harbor — разрешённые хосты реестра (пусто — любой).
 */
export function validateManifest(m, { today = new Date().toISOString().slice(0, 10), harbor = [] } = {}) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return ['манифест — объект'];
  const given = (key) => m[key] !== undefined;
  return [
    ...shapeErrors(m),
    ...(given('owner') ? ownerErrors(m.owner) : []),
    given('image') ? imageError(m.image, harbor) : '',
    given('dataClass') && !DATA_CLASSES.includes(m.dataClass) ? `dataClass: ${DATA_CLASSES.join(', ')}` : '',
    ...(given('access') ? accessErrors(m.access, m.dataClass) : []),
    given('expires') ? expiresError(m.expires, today) : '',
    ...(given('health') ? healthErrors(m.health) : []),
    ...resourceErrors(m.resources),
  ].filter(Boolean);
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
