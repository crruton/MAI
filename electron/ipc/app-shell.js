/**
 * IPC: действия с системой — открыть файл или ссылку, показать в папке, буфер обмена, фокус окна.
 * Перенесено из main.js без изменения поведения (ADR 0142).
 */
import fs from 'node:fs';
import { shell, clipboard } from 'electron';
import { dataDir } from '../lib/config.js';

// Каналы домена: объявляются при загрузке, регистрируются в register() через guardIpc.
const handlers = [];
const handle = (channel, fn) => handlers.push([channel, fn]);
// Контекст main-процесса (ADR 0142): задаётся в register() до регистрации каналов.
let getMainWindow, createWindow;

// ---------- прочее ----------

handle('app:openPath', async (_e, target) => {
  // shell.openPath запускает файл ассоциированной программой — это исполнение.
  // Окну нужно только открывать папки, поэтому файлы не открываем (ADR 0028).
  if (!target) return false;
  try {
    if (!fs.statSync(target).isDirectory()) return false;
  } catch {
    return false;
  }
  await shell.openPath(target);
  return true;
});
handle('app:showItem', (_e, target) => {
  if (target) shell.showItemInFolder(target);
  return true;
});
handle('app:openExternal', async (_e, url) => {
  if (!/^https?:\/\//i.test(url || '')) return false;
  await shell.openExternal(url);
  return true;
});
handle('app:dataDir', () => dataDir());

// В песочнице preload нет модуля clipboard — запись идёт через main (A2.5).
handle('app:clipboard', (_e, text) => {
  clipboard.writeText(String(text ?? '').slice(0, 5_000_000));
  return true;
});

handle('app:focusMain', () => {
  if (getMainWindow() && !getMainWindow().isDestroyed()) {
    if (getMainWindow().isMinimized()) getMainWindow().restore();
    getMainWindow().show();
    getMainWindow().focus();
    return true;
  }
  createWindow();
  return true;
});

/** @param {import('electron').IpcMain} ipc @param {import('../app-context.js').AppContext} ctx */
export function register(ipc, ctx) {
  ({ getMainWindow, createWindow } = ctx);
  for (const [channel, fn] of handlers) ipc.handle(channel, fn);
}
