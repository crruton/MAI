import fs from 'node:fs';
import path from 'node:path';

/**
 * Минимальный парсер OpenSpec-изменений.
 *
 * Полный CLI OpenSpec не требуется: приложению нужны название изменения,
 * краткое описание и список задач из tasks.md. Формат намеренно простой,
 * чтобы синхронизация работала и без установленного openspec.
 */

function firstHeading(text, fallback) {
  const match = /^#\s+(.+)$/m.exec(text || '');
  return match ? match[1].replace(/[`*_]/g, '').trim() : fallback;
}

function firstParagraph(text) {
  const lines = String(text || '').split(/\r?\n/);
  const out = [];
  for (const line of lines) {
    const value = line.trim();
    if (!value) {
      if (out.length) break;
      continue;
    }
    if (value.startsWith('#') || value.startsWith('- ') || value.startsWith('|')) {
      if (out.length) break;
      continue;
    }
    out.push(value);
  }
  return out.join(' ').slice(0, 600);
}

function slug(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

export function openspecRoot(projectDir) {
  return path.join(projectDir || '', 'openspec');
}

export function listChanges(projectDir) {
  const root = openspecRoot(projectDir);
  const changesDir = path.join(root, 'changes');
  if (!fs.existsSync(changesDir)) return [];
  const changes = [];
  for (const entry of fs.readdirSync(changesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(changesDir, entry.name);
    const proposalFile = path.join(dir, 'proposal.md');
    const tasksFile = path.join(dir, 'tasks.md');
    const proposal = fs.existsSync(proposalFile) ? fs.readFileSync(proposalFile, 'utf8') : '';
    const tasksText = fs.existsSync(tasksFile) ? fs.readFileSync(tasksFile, 'utf8') : '';
    const tasks = [];
    const lines = tasksText.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const match = /^\s*[-*]\s+\[( |x|X)\]\s+(.+)$/.exec(lines[i]);
      if (!match) continue;
      // Пометка статуса Multica (E2.5) — не часть текста: иначе изменился бы id и маркер задачи.
      const { text, note } = splitStatusNote(match[2].trim());
      tasks.push({
        id: slug(text) || `task-${i + 1}`,
        text,
        note,
        done: match[1].toLowerCase() === 'x',
        line: i + 1,
        outgoing: outgoingNotes(lines, i),
      });
    }
    changes.push({
      name: entry.name,
      dir,
      title: firstHeading(proposal, entry.name),
      summary: firstParagraph(proposal.replace(/^#.*$/m, '')),
      tasks,
    });
  }
  return changes.sort((a, b) => a.name.localeCompare(b.name));
}

/*
 * Статусы и комментарии Multica ↔ OpenSpec (E2.5, ADR 0135).
 *
 * Пометка в строке задачи: `- [ ] 1.2 Текст · _Multica: в работе (MAI-12), комментариев 3_`.
 * MAI ставит и снимает её сам; при разборе она отрезается — id задачи и маркер не меняются.
 * Строка `> @multica: текст` под задачей — комментарий в Multica; после отправки MAI меняет
 * её на `> @multica ✓ текст`.
 */
const NOTE_RE = /\s+·\s+_Multica: ([^_]*)_\s*$/;
const OUTGOING_RE = /^\s*>\s*@multica:\s*(.+?)\s*$/;
const SENT_PREFIX = '@multica ✓';

export function splitStatusNote(text) {
  const m = NOTE_RE.exec(text);
  return m ? { text: text.slice(0, m.index).trim(), note: m[1].trim() } : { text, note: '' };
}

/** Неотправленные комментарии `> @multica: …` сразу под задачей (до следующей задачи). */
function outgoingNotes(lines, taskIndex) {
  const out = [];
  for (let j = taskIndex + 1; j < lines.length; j += 1) {
    if (/^\s*[-*]\s+\[( |x|X)\]/.test(lines[j]) || /^#/.test(lines[j])) break;
    const m = OUTGOING_RE.exec(lines[j]);
    if (m) out.push({ line: j + 1, text: m[1] });
  }
  return out;
}

const STATUS_LABELS = [
  [/^(in[_ -]?progress|doing|started|active)$/i, 'в работе'],
  [/^(in[_ -]?review|review)$/i, 'на ревью'],
  [/^blocked$/i, 'заблокирована'],
];

/**
 * Состояние задач по задачам Multica с маркером: { change, taskId, issue, id, status, comments }.
 * comments — число комментариев (если известно).
 */
export function taskStatesFromIssues(issues = [], comments = new Map()) {
  const states = [];
  for (const issue of issues || []) {
    const marker = parseTaskMarker(issue?.description);
    if (!marker) continue;
    states.push({ ...marker, issue: issue.key || issue.id || '', id: issue.id || '', status: String(issue.status || '').trim(), comments: comments.get(issue.id)?.length || 0 });
  }
  return states;
}

/** Что показать в задаче: галочка и пометка. Галочка только ставится (ADR 0089). */
export function plannedState(task, state) {
  const done = DONE.test(state.status);
  const cancelled = CANCELLED.test(state.status);
  const key = state.issue ? ` (${state.issue})` : '';
  let label = '';
  if (task.done && !done && !cancelled) label = `переоткрыта в Multica: ${STATUS_LABELS.find(([re]) => re.test(state.status))?.[1] || state.status || 'открыта'}${key}`;
  else if (cancelled) label = `отменена${key}`;
  else if (!done) {
    const s = STATUS_LABELS.find(([re]) => re.test(state.status));
    if (s) label = `${s[1]}${key}`;
  }
  if (state.comments && !done) label = `${label || `открыта${key}`}, комментариев ${state.comments}`;
  return { done: task.done || done, note: label };
}

/**
 * Применить состояния Multica к tasks.md: галочки «готово», пометки «в работе», «на ревью»,
 * «заблокирована», «отменена», «переоткрыта». Отчёт: marked (галочки), noted (пометки
 * изменены), already, missing.
 */
export function applyTaskStates(projectDir, states = [], { dryRun = false } = {}) {
  const report = { marked: [], noted: [], already: [], missing: [], reopened: [] };
  const changes = new Map(listChanges(projectDir).map((c) => [c.name, c]));
  const byChange = new Map();
  for (const s of states) {
    if (!byChange.has(s.change)) byChange.set(s.change, []);
    byChange.get(s.change).push(s);
  }
  for (const [name, list] of byChange) {
    const change = changes.get(name);
    if (!change) {
      for (const s of list) report.missing.push(`${name}:${s.taskId}`);
      continue;
    }
    const file = path.join(change.dir, 'tasks.md');
    const raw = fs.readFileSync(file, 'utf8');
    const eol = raw.includes('\r\n') ? '\r\n' : '\n';
    const lines = raw.split(/\r?\n/);
    let dirty = false;
    for (const s of list) {
      const task = change.tasks.find((t) => t.id === s.taskId);
      if (!task) {
        report.missing.push(`${name}:${s.taskId}`);
        continue;
      }
      const want = plannedState(task, s);
      const label = `${name}: ${task.text}${s.issue ? ` (${s.issue})` : ''}`;
      if (want.done === task.done && want.note === task.note) {
        report.already.push(label);
        continue;
      }
      const index = task.line - 1;
      let line = lines[index].replace(NOTE_RE, '');
      if (want.done && !task.done) {
        line = line.replace(/\[( |x|X)\]/, '[x]');
        report.marked.push(label);
      }
      if (want.note !== task.note) report.noted.push(`${label}: ${want.note || 'пометка снята'}`);
      if (/^переоткрыта/.test(want.note)) report.reopened.push(label);
      lines[index] = want.note ? `${line} · _Multica: ${want.note}_` : line;
      dirty = true;
    }
    if (dirty && !dryRun) {
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, lines.join(eol), 'utf8');
      fs.renameSync(tmp, file);
    }
  }
  return report;
}

/**
 * Файл комментариев Multica изменения: генерируется целиком, правки руками затираются.
 * byTask — [{ task, issue, comments: [{ author, created_at, content }] }].
 */
export function renderCommentsFile(changeName, byTask = []) {
  const parts = [`# Комментарии Multica — ${changeName}`, '', '<!-- Файл генерирует MAI (E2.5): «Статусы → tasks.md». Ответить — строкой `> @multica: текст` под задачей в tasks.md. -->', ''];
  for (const t of byTask) {
    if (!t.comments.length) continue;
    parts.push(`## ${t.task}${t.issue ? ` (${t.issue})` : ''}`, '');
    for (const c of t.comments) {
      const body = String(c.content || '').replace(/\r?\n/g, '\n  ');
      parts.push(`- **${c.author || 'участник'}**, ${String(c.created_at || '').slice(0, 16).replace('T', ' ')}: ${body}`);
    }
    parts.push('');
  }
  return parts.join('\n');
}

/** Отметить отправленный комментарий в tasks.md: `> @multica: x` → `> @multica ✓ x`. */
export function markSent(text, lineNumbers = []) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  for (const n of lineNumbers) {
    const i = n - 1;
    if (lines[i] && OUTGOING_RE.test(lines[i])) lines[i] = lines[i].replace(/@multica:\s*/, `${SENT_PREFIX} `);
  }
  return lines.join(eol);
}

export function taskMarker(changeName, taskId) {
  return `<!-- openspec:${changeName}:${taskId} -->`;
}

/** Маркер из описания задачи Multica → { change, taskId } или null. */
export function parseTaskMarker(text) {
  const match = /<!--\s*openspec:([^:\s]+):([^\s]+?)\s*-->/.exec(String(text || ''));
  return match ? { change: match[1], taskId: match[2] } : null;
}

const DONE = /^(done|completed|complete|closed|resolved)$/i;
const CANCELLED = /^(cancel+ed|canceled|wontfix|duplicate)$/i;

/**
 * Статусы задач Multica → обновления tasks.md (F14, ADR 0089).
 * Только задачи с маркером OpenSpec. «Готово» → [x]; отменённые и прочие
 * статусы галочку не ставят (о них — в отчёте).
 */
export function statusUpdatesFromIssues(issues = []) {
  const updates = [];
  const cancelled = [];
  for (const issue of issues || []) {
    const marker = parseTaskMarker(issue?.description);
    if (!marker) continue;
    const status = String(issue.status || '').trim();
    if (DONE.test(status)) updates.push({ ...marker, done: true, issue: issue.key || issue.id || '' });
    else if (CANCELLED.test(status)) cancelled.push({ ...marker, issue: issue.key || issue.id || '' });
  }
  return { updates, cancelled };
}

/**
 * Применить галочки к tasks.md: задача ищется по id (как в listChanges), а не
 * по номеру строки — строки могли сдвинуться. Запись — через временный файл,
 * переводы строк сохраняются. Возвращает { marked, already, missing }.
 */
export function applyTaskStatuses(projectDir, updates = [], { dryRun = false } = {}) {
  const report = { marked: [], already: [], missing: [] };
  const byChange = new Map();
  for (const u of updates) {
    if (!byChange.has(u.change)) byChange.set(u.change, []);
    byChange.get(u.change).push(u);
  }
  const changes = new Map(listChanges(projectDir).map((c) => [c.name, c]));
  for (const [name, list] of byChange) {
    const change = changes.get(name);
    if (!change) {
      for (const u of list) report.missing.push(`${name}:${u.taskId}`);
      continue;
    }
    const file = path.join(change.dir, 'tasks.md');
    const raw = fs.readFileSync(file, 'utf8');
    const eol = raw.includes('\r\n') ? '\r\n' : '\n';
    const lines = raw.split(/\r?\n/);
    let dirty = false;
    for (const u of list) {
      const task = change.tasks.find((t) => t.id === u.taskId);
      if (!task) {
        report.missing.push(`${name}:${u.taskId}`);
        continue;
      }
      const label = `${name}: ${task.text}${u.issue ? ` (${u.issue})` : ''}`;
      if (task.done === Boolean(u.done)) {
        report.already.push(label);
        continue;
      }
      const index = task.line - 1;
      lines[index] = lines[index].replace(/\[( |x|X)\]/, u.done ? '[x]' : '[ ]');
      report.marked.push(label);
      dirty = true;
    }
    if (dirty && !dryRun) {
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, lines.join(eol), 'utf8');
      fs.renameSync(tmp, file);
    }
  }
  return report;
}
