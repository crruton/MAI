/**
 * Проверка каталога пакетов команды (ADR 0111).
 *
 * Каталог — `mai-marketplace.json` в корне репозитория и пакеты в `catalog/<имя>/`
 * (формат ADR 0037, 0042). Проверка не исполняет код пакетов: только читает файлы.
 * Ошибка не пускает каталог в `dev`; предупреждение печатается и не валит проверку.
 */
import fs from 'node:fs';
import path from 'node:path';
import { CATALOG } from './marketplace.js';
import { MANIFEST, NAME_RE } from './packages.js';
import { validateRoles } from './catalog-roles.js';

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
export const POLICY_FILE = 'catalog/catalog-policy.json';
/**
 * Запрещённые хосты и названия команды — не в публичном репозитории (их список сам их раскрывает):
 * локальный файл вне git и переменные окружения (секреты CI). Публичный файл — только общие правила.
 */
const LOCAL_POLICY_FILE = 'catalog/catalog-policy.local.json';

const csv = (value) => String(value || '').split(',').map((s) => s.trim()).filter(Boolean);

/** Правила проверки: публичный файл + локальный файл + MAI_CATALOG_DENY_HOSTS / MAI_CATALOG_DENY_TERMS. */
export function loadPolicy(root, env = process.env) {
  const parts = [readJson(path.join(root, POLICY_FILE)) || {}, readJson(path.join(root, LOCAL_POLICY_FILE)) || {}, { denyHosts: csv(env.MAI_CATALOG_DENY_HOSTS), denyTerms: csv(env.MAI_CATALOG_DENY_TERMS) }];
  const merge = (key) => [...new Set(parts.flatMap((p) => (Array.isArray(p[key]) ? p[key].map(String) : [])))];
  return { denyHosts: merge('denyHosts'), allowEmails: merge('allowEmails'), denyTerms: merge('denyTerms') };
}
const TEXT_EXT = new Set(['.md', '.txt', '.json', '.yaml', '.yml', '.py', '.sh', '.js', '.mjs', '.cjs', '.ts', '.css', '.html', '.tpl', '.tf', '.hcl', '']);
// S10, E1.11 (ADR 0138, дополняет 0111): SKILL.md не длиннее 300 строк, справка — в references/.
const MAX_SKILL_LINES = 300;

/** Настоящие токены. Плейсхолдеры вида `glpat-xxxxxxxx` и `sk-...` не считаются. */
const SECRET_PATTERNS = [
  ['GitLab-токен', /glpat-(?!x{6,})[A-Za-z0-9_-]{20,}/],
  ['GitHub-токен', /\b(?:ghp|gho|ghs|github_pat)_[A-Za-z0-9_]{30,}/],
  ['ключ API', /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{32,}/],
  ['токен Multica', /\bmul_[A-Za-z0-9]{20,}/],
  ['AWS-ключ', /\bAKIA[0-9A-Z]{16}\b/],
  ['приватный ключ', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['Slack-токен', /\bxox[abpr]-[A-Za-z0-9-]{10,}/],
];
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** Frontmatter `---` … `---`: только ключи верхнего уровня `ключ: значение`. */
export function frontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(String(text || ''));
  if (!match) return null;
  const data = {};
  let last = null;
  for (const line of match[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (kv) {
      last = kv[1];
      data[last] = kv[2].replace(/^["']|["']$/g, '').trim();
    } else if (last && /^\s+\S/.test(line)) {
      data[last] = `${data[last]} ${line.trim()}`.trim();
    }
  }
  for (const key of Object.keys(data)) if (/^[>|]-?$/.test(data[key].split(' ')[0])) data[key] = data[key].replace(/^[>|]-?\s*/, '');
  return data;
}

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

function hostRe(host) {
  return new RegExp(`(?:^|[^A-Za-z0-9-])(?:[A-Za-z0-9-]+\\.)*${host.replace(/\./g, '\\.')}\\b`, 'i');
}

function emailAllowed(email, allow) {
  const lower = email.toLowerCase();
  return allow.some((rule) => (rule.startsWith('*@') ? lower.endsWith(rule.slice(1).toLowerCase()) : lower === rule.toLowerCase()));
}

/** Имена навыков из фраз «навык `имя`», «скилл `имя`», «скиллу `имя`». */
export function skillRefs(text) {
  return [...String(text).matchAll(/(?:скилл|навык)[а-яё]*\s+`([a-z][a-z0-9-]+)`/gi)].map((m) => m[1]);
}

/** Поиск секретов, запрещённых хостов и email в тексте одного файла. */
export function scanText(text, { denyHosts = [], allowEmails = [], denyTerms = [] } = {}) {
  const found = [];
  for (const [label, re] of SECRET_PATTERNS) if (re.test(text)) found.push(label);
  for (const host of denyHosts) if (hostRe(host).test(text)) found.push(`внутренний хост ${host}`);
  const lower = text.toLowerCase();
  for (const term of denyTerms) if (term && lower.includes(String(term).toLowerCase())) found.push(`внутреннее название «${term}»`);
  for (const email of text.match(EMAIL_RE) || []) {
    if (!emailAllowed(email, allowEmails)) found.push(`email ${email}`);
  }
  return [...new Set(found)];
}

/** Запись каталога: semver, описание, source внутри catalog/. @returns папка пакета или null */
function entryDir(root, entry, name, errors) {
  if (!SEMVER_RE.test(String(entry.version || ''))) errors.push(`${name}: версия «${entry.version || ''}» не semver`);
  if (!entry.description) errors.push(`${name}: нет description`);
  const source = String(entry.source || '');
  const dir = path.resolve(root, source);
  const rel = path.relative(root, dir);
  if (!source || rel.startsWith('..') || path.isAbsolute(rel) || !rel.replace(/\\/g, '/').startsWith('catalog/')) {
    errors.push(`${name}: source должен быть папкой внутри catalog/`);
    return null;
  }
  return dir;
}

/** Манифест пакета совпадает с записью каталога, есть владелец и лицензия. */
function manifestErrors(manifest, entry, name) {
  const errors = [];
  if (manifest.name !== name) errors.push(`${name}: в ${MANIFEST} имя «${manifest.name}»`);
  if (manifest.version !== entry.version) errors.push(`${name}: в каталоге ${entry.version}, в ${MANIFEST} ${manifest.version}`);
  if (!manifest.owner) errors.push(`${name}: в ${MANIFEST} нет owner`);
  if (!manifest.license) errors.push(`${name}: в ${MANIFEST} нет license`);
  return errors;
}

/** Frontmatter навыка: имя папки, описание, версия пакета, владелец. */
function frontmatterErrors(fm, at, skillName, version) {
  const errors = [];
  if (fm.name !== skillName) errors.push(`${at}: name во frontmatter «${fm.name || ''}»`);
  if (!fm.description) errors.push(`${at}: нет description`);
  if (!SEMVER_RE.test(fm.version || '')) errors.push(`${at}: version «${fm.version || ''}» не semver`);
  else if (fm.version !== version) errors.push(`${at}: version ${fm.version} ≠ версии пакета ${version}`);
  if (!fm.owner) errors.push(`${at}: нет owner`);
  return errors;
}

/** Навык пакета: SKILL.md, frontmatter, размер, лицензия заимствованного. Ссылки на навыки — в out.refs. */
function checkSkill(skillDir, at, version, out) {
  const file = path.join(skillDir, 'SKILL.md');
  if (!fs.existsSync(file)) {
    out.errors.push(`${at}: нет SKILL.md`);
    return;
  }
  const text = fs.readFileSync(file, 'utf8');
  for (const ref of skillRefs(text)) out.refs.push({ from: at, ref });
  const fm = frontmatter(text);
  if (!fm) {
    out.errors.push(`${at}: нет frontmatter`);
    return;
  }
  out.errors.push(...frontmatterErrors(fm, at, path.basename(skillDir), version));
  const lines = text.split('\n').length;
  if (lines > MAX_SKILL_LINES) out.errors.push(`${at}: SKILL.md ${lines} строк > ${MAX_SKILL_LINES} — вынесите справку в references/ (ADR 0138)`);
  if (fs.existsSync(path.join(skillDir, 'UPSTREAM.md')) && !fs.existsSync(path.join(skillDir, 'LICENSE'))) out.errors.push(`${at}: есть UPSTREAM.md, нет LICENSE`);
}

/** Текстовые файлы пакета — через политику сканирования (секреты, внутренние адреса). */
function scanPackageFiles(root, dir, scan, errors) {
  for (const file of walk(dir)) {
    if (!TEXT_EXT.has(path.extname(file).toLowerCase()) || path.basename(file) === 'LICENSE') continue;
    for (const problem of scanText(fs.readFileSync(file, 'utf8'), scan)) errors.push(`${path.relative(root, file).replace(/\\/g, '/')}: ${problem}`);
  }
}

/** Пакет каталога целиком: запись, манифест, навыки, файлы. */
function checkPackage(root, entry, name, scan, out) {
  const dir = entryDir(root, entry, name, out.errors);
  if (!dir) return;
  const manifest = readJson(path.join(dir, MANIFEST));
  if (!manifest) {
    out.errors.push(`${name}: нет ${MANIFEST} в ${String(entry.source || '')}`);
    return;
  }
  out.errors.push(...manifestErrors(manifest, entry, name));
  const skillsDir = path.join(dir, 'skills');
  const skillDirs = fs.existsSync(skillsDir) ? fs.readdirSync(skillsDir, { withFileTypes: true }).filter((e) => e.isDirectory()) : [];
  if (skillDirs.length === 0) out.warnings.push(`${name}: в пакете нет навыков`);
  for (const skill of skillDirs) {
    out.skills += 1;
    checkSkill(path.join(skillsDir, skill.name), `${name}/${skill.name}`, manifest.version, out);
  }
  scanPackageFiles(root, dir, scan, out.errors);
}

/**
 * @param {string} root корень репозитория с `mai-marketplace.json`
 * @returns {{ errors: string[], warnings: string[], packages: number, skills: number }}
 */
export function checkCatalog(root, { env = process.env } = {}) {
  const out = { errors: [], warnings: [], skills: 0, refs: [] };
  const index = readJson(path.join(root, CATALOG));
  if (!index || !Array.isArray(index.packages)) return { errors: [`${CATALOG}: нет списка packages`], warnings: out.warnings, packages: 0, skills: 0 };
  const scan = loadPolicy(root, env);
  const seen = new Set();
  for (const [i, entry] of index.packages.entries()) {
    const name = String(entry?.name || '');
    if (!NAME_RE.test(name)) {
      out.errors.push(`${CATALOG}: packages[${i}]: неверное имя «${name}»`);
      continue;
    }
    if (seen.has(name)) out.errors.push(`${CATALOG}: packages[${i}]: пакет ${name} повторяется`);
    seen.add(name);
    checkPackage(root, entry, name, scan, out);
  }
  // Ссылки «навык `имя`» — на навык каталога или встроенный навык MAI (`skills/` в корне).
  const builtin = fs.existsSync(path.join(root, 'skills')) ? fs.readdirSync(path.join(root, 'skills')) : [];
  const known = new Set([...seen, ...builtin]);
  out.errors.push(...validateRoles(index).map((e) => `${CATALOG}: ${e}`));
  for (const { from, ref } of out.refs) if (!known.has(ref)) out.errors.push(`${from}: ссылка на навык «${ref}», которого нет в каталоге`);
  return { errors: out.errors, warnings: out.warnings, packages: seen.size, skills: out.skills };
}
