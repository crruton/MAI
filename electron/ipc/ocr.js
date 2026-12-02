/** IPC: распознавание текста на изображениях (ADR 0142). */
import { ocrStatus } from '../lib/ocr.js';
import { recognizeAttachment } from '../lib/attachments.js';

export function register(ipc) {
  ipc.handle('ocr:status', async (_e, payload) => {
    try {
      const status = await ocrStatus(undefined, { force: Boolean(payload?.force) });
      const { config, ...rest } = status;
      return { ok: true, ...rest, language: config.language, model: config.model };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  ipc.handle('ocr:recognize', async (_e, payload) => {
    try {
      const { projectDir, path: target, language, engine } = payload || {};
      const result = await recognizeAttachment({ projectDir, path: target, language, engine });
      return { ok: true, ...result };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });
}
