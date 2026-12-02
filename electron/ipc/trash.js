/** IPC: корзина (CW1.4, ADR 0044; ADR 0142). */
import path from 'node:path';
import { dataDir } from '../lib/config.js';
import { requireAdmin } from '../lib/auth.js';
import { listTrash, restoreFromTrash, purgeTrash } from '../lib/trash.js';

const trashDir = () => path.join(dataDir(), 'trash');

/** @param {import('electron').IpcMain} ipc @param {import('../app-context.js').AppContext} ctx */
export function register(ipc, { audit }) {
  ipc.handle('trash:list', () => ({ items: listTrash(trashDir()), dir: trashDir() }));
  ipc.handle('trash:restore', (_e, payload = {}) => {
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
  ipc.handle('trash:purge', (_e, payload = {}) => ({ ok: true, removed: purgeTrash(trashDir(), { id: payload.id || null, all: payload.all === true }) }));
}
