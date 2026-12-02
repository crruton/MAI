/**
 * IPC: плановые задачи (CW5.1, ADR 0050). Сам запуск задачи и таймер — в main.js (runScheduled,
 * startScheduler): они общие с безголовым запуском. Перенесено без изменения поведения (ADR 0142).
 */
import { loadSettings } from '../lib/config.js';
import { describeSchedule, nextRunAt } from '../lib/scheduler.js';

// Каналы домена: объявляются при загрузке, регистрируются в register() через guardIpc.
const handlers = [];
const handle = (channel, fn) => handlers.push([channel, fn]);
// Контекст main-процесса (ADR 0142): задаётся в register() до регистрации каналов.
let audit, isTrusted, scheduleStore, scheduledRunning, runScheduled;

function scheduleView() {
  const now = new Date();
  return {
    tasks: scheduleStore()
      .list()
      .map((t) => ({ ...t, description: describeSchedule(t.schedule), nextRun: t.enabled ? nextRunAt(t.schedule, now, t.lastRun)?.toISOString() || null : null, running: scheduledRunning.has(t.id) })),
  };
}

handle('schedule:list', () => scheduleView());
handle('schedule:runs', (_e, id) => scheduleStore().runs(id || null, 30));
/** Создать или изменить задачу. Задача работает без пользователя — только admin. */
handle('schedule:save', (_e, payload = {}) => {
  try {
    const projectDir = payload.projectDir || loadSettings().projectDir;
    if (!projectDir || !isTrusted(projectDir)) throw new Error('Плановая задача — только в доверенной папке');
    const task = scheduleStore().save({ ...payload, projectDir });
    audit({ at: new Date().toISOString(), tool: 'schedule:save', source: 'user', cls: 'external', subject: `${task.title} · ${describeSchedule(task.schedule)}`, decision: 'allow' });
    return { ok: true, task, ...scheduleView() };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
});
handle('schedule:remove', (_e, id) => {
  scheduleStore().remove(String(id));
  return { ok: true, ...scheduleView() };
});
handle('schedule:runNow', async (_e, id) => {
  const task = scheduleStore().get(String(id));
  if (!task) return { ok: false, error: 'Задача не найдена' };
  return runScheduled(task, { reason: 'manual' });
});

/** @param {import('electron').IpcMain} ipc @param {import('../app-context.js').AppContext} ctx */
export function register(ipc, ctx) {
  ({ audit, isTrusted, scheduleStore, scheduledRunning, runScheduled } = ctx);
  for (const [channel, fn] of handlers) ipc.handle(channel, fn);
}
