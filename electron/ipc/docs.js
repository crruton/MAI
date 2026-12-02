/** IPC: встроенная документация (ADR 0142). */
import { listDocs, readDoc, searchDocs } from '../lib/docs.js';

export function register(ipc) {
  ipc.handle('docs:list', () => listDocs());
  ipc.handle('docs:read', (_e, relative) => readDoc(relative));
  ipc.handle('docs:search', (_e, query) => searchDocs(query));
}
