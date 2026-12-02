/** IPC: встроенная документация (ADR 0142). */
import { listDocs, readDoc, searchDocs } from '../lib/docs.js';

// Каналы домена: объявляются при загрузке, регистрируются в register() через guardIpc.
const handlers = [];
const handle = (channel, fn) => handlers.push([channel, fn]);

handle('docs:list', () => listDocs());
handle('docs:read', (_e, relative) => readDoc(relative));
handle('docs:search', (_e, query) => searchDocs(query));

/** @param {import('electron').IpcMain} ipc @param {import('../app-context.js').AppContext} ctx */
export function register(ipc) {
  for (const [channel, fn] of handlers) ipc.handle(channel, fn);
}
