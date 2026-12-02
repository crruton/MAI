/** IPC: корзина (CW1.4, ADR 0044; ADR 0142). */
import path from 'node:path';
import { dataDir } from '../lib/config.js';
import { requireAdmin } from '../lib/auth.js';
import { listTrash, restoreFromTrash, purgeTrash } from '../lib/trash.js';

// Каналы домена: объявляются при загрузке, регистрируются в register() через guardIpc.
const handlers = [];
const handle = (channel, fn) => handlers.push([channel, fn]);
// Контекст main-процесса (ADR 0142): задаётся в register() до регистрации каналов.
let audit;

const trashDir = () => path.join(dataDir(), 'trash');

handle('trash:list', () => ({ items: listTrash(trashDir()), dir: trashDir() }));
handle('trash:restore', (_e, payload = {}) => {
  try {
    // Восстановить своё может любой; заменить то, что уже лежит на месте, — только admin.
    if (payload.overwrite === true) requireAdmin();
    const meta = restoreFromTrash(trashDir(), payload.id, { overwrite: payload.overwrite === true });
    audit({ at: new Date().toISOString(), tool: 'trash:restore', source: 'user', cls: 'write', subject: meta.original, decision: 'allow' });
    return { ok: true, item: meta };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
});
handle('trash:purge', (_e, payload = {}) => ({ ok: true, removed: purgeTrash(trashDir(), { id: payload.id || null, all: payload.all === true }) }));

/** @param {import('electron').IpcMain} ipc @param {import('../app-context.js').AppContext} ctx */
export function register(ipc, ctx) {
  ({ audit } = ctx);
  for (const [channel, fn] of handlers) ipc.handle(channel, fn);
}
