/**
 * Использование навыков (E1.12, ADR 0133): по локальным сессиям — сколько раз навык загружал агент
 * (`load_skill`) и вызывал пользователь (`/навык`), в скольких чатах, с каким исходом и когда в
 * последний раз; «мёртвые» — доступные навыки без единого использования за период.
 *
 * Только чтение сессий на этой машине: наружу ничего не уходит. Модуль не зависит от Electron.
 */

const NOT_FOUND_RE = /^Навык «.+» не найден/;

/** Аргументы вызова инструмента (JSON строкой или объектом). */
function argsOf(call) {
  const raw = call?.function?.arguments;
  if (raw && typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw || '{}');
  } catch {
    return {};
  }
}

/**
 * Использование в одной сессии: [{ skill, by: 'agent'|'user', ok, at }].
 * `known` — имена доступных навыков в нижнем регистре: по ним узнаются вызовы `/навык`.
 */
export function sessionUsage(session, known = new Set()) {
  const out = [];
  const messages = session?.messages || [];
  const results = new Map();
  for (const m of messages) if (m?.role === 'tool' && m.tool_call_id) results.set(m.tool_call_id, String(m.content || ''));
  const at = session?.updatedAt || session?.createdAt || '';
  for (const m of messages) {
    if (m?.role === 'assistant') {
      for (const call of m.tool_calls || []) {
        if (call?.function?.name !== 'load_skill') continue;
        const a = argsOf(call);
        if (!a.name || a.file) continue; // файл навыка — не отдельная загрузка
        const result = results.get(call.id);
        out.push({ skill: String(a.name).toLowerCase(), by: 'agent', ok: result == null ? true : !NOT_FOUND_RE.test(result), at: m.at || at });
      }
    } else if (m?.role === 'user') {
      const text = String(m.display || (typeof m.content === 'string' ? m.content : '') || '');
      const cmd = /^\/([a-z0-9][a-z0-9_-]*)/i.exec(text.trim());
      if (cmd && known.has(cmd[1].toLowerCase())) out.push({ skill: cmd[1].toLowerCase(), by: 'user', ok: true, at: m.at || at });
    }
  }
  return out;
}

/**
 * Сводка за `days` дней. sessions — [{ id, updatedAt, run?: { status }, messages }];
 * skills — [{ name, scope }] доступных навыков.
 */
export function skillUsage({ sessions = [], skills = [], days = 30, now = Date.now() } = {}) {
  const since = now - days * 86_400_000;
  const known = new Set(skills.map((s) => String(s.name).toLowerCase()));
  const stats = new Map();
  for (const session of sessions) {
    const updated = Date.parse(session?.updatedAt || session?.createdAt || '') || 0;
    if (updated && updated < since) continue;
    const failed = session?.run?.status === 'error';
    const seenHere = new Set();
    for (const u of sessionUsage(session, known)) {
      const s = stats.get(u.skill) || { name: u.skill, loads: 0, byUser: 0, sessions: 0, notFound: 0, failedRuns: 0, lastAt: '', available: known.has(u.skill) };
      if (u.by === 'agent') s.loads += 1;
      else s.byUser += 1;
      if (!u.ok) s.notFound += 1;
      if (!seenHere.has(u.skill)) {
        seenHere.add(u.skill);
        s.sessions += 1;
        if (failed) s.failedRuns += 1;
      }
      if (String(u.at) > s.lastAt) s.lastAt = String(u.at);
      stats.set(u.skill, s);
    }
  }
  const used = [...stats.values()].sort((a, b) => b.loads + b.byUser - (a.loads + a.byUser) || a.name.localeCompare(b.name));
  const dead = skills.filter((s) => !stats.has(String(s.name).toLowerCase())).map((s) => ({ name: s.name, scope: s.scope || '' })).sort((a, b) => a.name.localeCompare(b.name));
  return {
    days,
    sessions: sessions.length,
    used,
    dead,
    // Агент звал навык, которого нет: опечатка, удалённый или переименованный навык.
    missing: used.filter((s) => !s.available).map((s) => s.name),
  };
}
