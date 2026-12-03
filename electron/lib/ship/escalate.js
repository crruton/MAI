/**
 * MAI Ship: эскалация к человеку (E3.F4, ADR 0123). Без Electron.
 *
 * Когда approver решил «нужен человек» или «заблокировано», MR назначается владельцам изменённых
 * файлов по CODEOWNERS target branch, а в канал из `ship.yaml` (`notify`) уходит уведомление.
 * Повтор того же решения по тому же SHA никого не дёргает второй раз.
 */
import { globToRegExp } from '../tools/fs.js';
import { normalizeChannel, channelRequest } from '../notify.js';

const CODEOWNERS_PATHS = ['CODEOWNERS', '.gitlab/CODEOWNERS', 'docs/CODEOWNERS'];

/** Шаблон CODEOWNERS (как в .gitignore) → RegExp пути от корня. */
export function ownerPatternRe(pattern) {
  let p = String(pattern).trim();
  // Маска — по исходному шаблону: префикс «**/» ниже добавляем сами.
  const wildcard = /[*?]/.test(p);
  const anchored = p.startsWith('/');
  if (anchored) p = p.slice(1);
  const dir = p.endsWith('/');
  if (dir) p = `${p}**`;
  // Без «/» внутри — имя в любой папке; с «/» — путь от корня.
  if (!anchored && !p.replace(/\/\*\*$/, '').includes('/')) p = `**/${p}`;
  const re = globToRegExp(p).source;
  // Шаблон-папка без «/» в конце тоже покрывает файлы внутри неё.
  return new RegExp(dir || wildcard ? re : `${re.replace(/\$$/, '')}(?:/.*)?$`);
}

/**
 * Разбор CODEOWNERS: секции `[Имя]` и `^[Имя]` (необязательная), комментарии, владельцы
 * `@user`, `@group/sub`, email.
 * @returns {Array<{ section: string, optional: boolean, re: RegExp, owners: string[] }>}
 */
export function parseCodeowners(text) {
  const rules = [];
  let section = '';
  let optional = false;
  let sectionOwners = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/(^|\s)#.*$/, '').trim();
    if (!line) continue;
    const head = /^(\^)?\[([^\]]+)\](?:\[\d+\])?\s*(.*)$/.exec(line);
    if (head) {
      optional = Boolean(head[1]);
      section = head[2].trim();
      sectionOwners = head[3].split(/\s+/).filter(Boolean);
      continue;
    }
    const [pattern, ...owners] = line.split(/\s+/);
    rules.push({ section, optional, re: ownerPatternRe(pattern), owners: owners.length ? owners : sectionOwners });
  }
  return rules;
}

/** Владельцы файлов: в каждой секции побеждает последнее совпадение, секции объединяются. */
export function ownersFor(rules, files) {
  const owners = new Set();
  const sections = [...new Set(rules.map((r) => r.section))];
  for (const file of files) {
    for (const s of sections) {
      const hit = rules.filter((r) => r.section === s && r.re.test(file)).pop();
      if (hit && !hit.optional) for (const o of hit.owners) owners.add(o);
    }
  }
  return [...owners];
}

/** Канал уведомлений Ship: тип из ship.yaml, секреты — из переменных CI. */
export function shipChannel(notify = {}, env = {}) {
  const type = notify.channel || 'none';
  if (type === 'none') return null;
  if (type === 'telegram') return normalizeChannel({ type, token: env.SHIP_NOTIFY_TELEGRAM_TOKEN, chatId: env.SHIP_NOTIFY_TELEGRAM_CHAT });
  return normalizeChannel({ type, url: env.SHIP_NOTIFY_WEBHOOK_URL });
}

/** Тип события уведомления по действию approver'а. */
function eventFor(action) {
  return { needs_human: 'needs_human', block: 'blocked' }[action] || '';
}

/** Первый найденный CODEOWNERS в target-ветке или null. */
async function codeownersText(gitlab, project, branch) {
  for (const p of CODEOWNERS_PATHS) {
    const text = await gitlab.getFile(project, p, branch);
    if (text != null) return text;
  }
  return null;
}

/** Владельцы-люди изменённых файлов (не группы), кроме автора MR и самого бота → { id, name }. */
async function ownerUsers({ gitlab, text, files, mr, self, errors }) {
  const author = mr.author?.username || '';
  const names = ownersFor(parseCodeowners(text), files)
    .filter((o) => o.startsWith('@') && !o.slice(1).includes('/'))
    .map((o) => o.slice(1))
    .filter((u) => u !== author && u !== self);
  const ids = [];
  for (const name of names) {
    try {
      const found = await gitlab.findUser(name);
      if (found?.id) ids.push({ id: found.id, name });
    } catch (err) {
      errors.push(`@${name}: ${err.message}`);
    }
  }
  return ids;
}

/** Назначить ревьюеров; GitLab Free принимает одного — тогда первого. @returns имена назначенных */
async function assignReviewers({ gitlab, project, iid, ids, errors }) {
  if (!ids.length) return [];
  try {
    await gitlab.setReviewers(project, iid, ids.map((x) => x.id));
    return ids.map((x) => x.name);
  } catch {
    try {
      await gitlab.setReviewers(project, iid, [ids[0].id]);
      return [ids[0].name];
    } catch (err) {
      errors.push(`ревьюеры: ${err.message}`);
      return [];
    }
  }
}

/** Уведомление в канал из ship.yaml (notify.events; по умолчанию needs_human и blocked). */
async function notifyChannel({ shipCfg, env, event, mr, iid, result, reviewers, doFetch, errors }) {
  const channel = shipChannel(shipCfg.notify, env);
  const wanted = Array.isArray(shipCfg.notify?.events) ? shipCfg.notify.events : ['needs_human', 'blocked'];
  if (!channel || !wanted.includes(event)) return false;
  const blocked = event === 'blocked';
  const title = `${mr.title || `MR !${iid}`} — ${blocked ? 'заблокирован' : 'нужен человек'}`;
  const body = `${result.reason}${reviewers.length ? ` · ревьюеры: ${reviewers.map((r) => `@${r}`).join(', ')}` : ''}${mr.web_url ? ` · ${mr.web_url}` : ''}`;
  const req = channelRequest(channel, { kind: blocked ? 'MAI Ship · заблокировано' : 'MAI Ship · нужен человек', title, body });
  try {
    const res = await doFetch(req.url, { ...req.init, signal: AbortSignal.timeout ? AbortSignal.timeout(15_000) : undefined });
    if (!res?.ok) errors.push(`уведомление: HTTP ${res?.status}`);
    return Boolean(res?.ok);
  } catch (err) {
    errors.push(`уведомление: ${err.message}`);
    return false;
  }
}

/**
 * @param {{ gitlab, project, iid, mr, files: string[], result, previous?: object|null, sha: string,
 *           shipCfg: object, env?: object, fetch?: Function, self?: string }} o
 * @returns {Promise<{ reviewers: string[], notified: boolean, skipped?: string, errors: string[] }>}
 */
export async function escalate({ gitlab, project, iid, mr, files, result, previous = null, sha, shipCfg = {}, env = {}, fetch: doFetch = globalThis.fetch, self = '' }) {
  const out = { reviewers: [], notified: false, errors: [] };
  const event = eventFor(result.action);
  if (!event) return { ...out, skipped: 'не эскалация' };
  // То же решение по тому же SHA уже было — людей второй раз не зовём.
  if (previous && previous.sha === sha && previous.action === result.action) return { ...out, skipped: 'уже сообщено по этому SHA' };
  if (result.action === 'needs_human' && !(mr.reviewers || []).length) {
    const text = await codeownersText(gitlab, project, mr.target_branch);
    if (text != null) {
      const ids = await ownerUsers({ gitlab, text, files, mr, self, errors: out.errors });
      out.reviewers = await assignReviewers({ gitlab, project, iid, ids, errors: out.errors });
    }
  }
  out.notified = await notifyChannel({ shipCfg, env, event, mr, iid, result, reviewers: out.reviewers, doFetch, errors: out.errors });
  return out;
}
