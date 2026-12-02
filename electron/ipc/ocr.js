/** IPC: распознавание текста на изображениях (ADR 0142). */
import { ocrStatus } from '../lib/ocr.js';
import { recognizeAttachment } from '../lib/attachments.js';

// Каналы домена: объявляются при загрузке, регистрируются в register() через guardIpc.
const handlers = [];
const handle = (channel, fn) => handlers.push([channel, fn]);

handle('ocr:status', async (_e, payload) => {
  try {
    const status = await ocrStatus(undefined, { force: Boolean(payload?.force) });
    const { config, ...rest } = status;
    return { ok: true, ...rest, language: config.language, model: config.model };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
});

handle('ocr:recognize', async (_e, payload) => {
  try {
    const { projectDir, path: target, language, engine } = payload || {};
    const result = await recognizeAttachment({ projectDir, path: target, language, engine });
    return { ok: true, ...result };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
});

/** @param {import('electron').IpcMain} ipc @param {import('../app-context.js').AppContext} ctx */
export function register(ipc) {
  for (const [channel, fn] of handlers) ipc.handle(channel, fn);
}
