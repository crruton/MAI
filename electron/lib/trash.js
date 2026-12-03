/**
 * Корзина приложения (бэклог CW1.4, ADR 0044).
 *
 * Агент не удаляет файлы пользователя: `delete_file` переносит файл или папку
 * в `<данные>/trash/<id>/`, рядом — `meta.json` с исходным путём. Восстановить —
 * в окне «Корзина» (`/trash`). Старше 30 дней — удаляется при следующем удалении.
 *
 * Модуль не зависит от Electron.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { removeTree, removeTreeAsync } from './remove-tree.js';

const TRASH_DAYS = 30;
const ID_RE = /^[0-9]{13}-[0-9a-f]{8}$/;

/** Размер и число файлов; обход — без блокировки main-процесса (R5.3). */
async function sizeOf(target) {
  const stat = await fs.promises.lstat(target);
  if (!stat.isDirectory()) return { bytes: stat.size, files: 1 };
  let bytes = 0;
  let files = 0;
  for (const entry of await fs.promises.readdir(target)) {
    const inner = await sizeOf(path.join(target, entry));
    bytes += inner.bytes;
    files += inner.files;
  }
  return { bytes, files };
}

/** Переносит в корзину. rename, а между дисками — копия и удаление. Асинхронно: папка на тысячи файлов не держит окно. */
export async function moveToTrash(target, trashDir, { projectDir = '' } = {}) {
  const source = path.resolve(target);
  if (!fs.existsSync(source)) throw new Error(`Не найдено: ${source}`);
  const { bytes, files } = await sizeOf(source);
  const id = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const dir = path.join(trashDir, id);
  await fs.promises.mkdir(dir, { recursive: true });
  const stored = path.join(dir, path.basename(source));
  try {
    await fs.promises.rename(source, stored);
  } catch (err) {
    if (err.code !== 'EXDEV') {
      await removeTreeAsync(dir);
      throw err;
    }
    await fs.promises.cp(source, stored, { recursive: true });
    await removeTreeAsync(source);
  }
  // order — для порядка удалений в одну миллисекунду.
  const meta = { id, original: source, name: path.basename(source), projectDir, deletedAt: new Date().toISOString(), order: Number(process.hrtime.bigint() % 1_000_000_000_000n), bytes, files, dir: (await fs.promises.stat(stored)).isDirectory() };
  await fs.promises.writeFile(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');
  purgeTrash(trashDir);
  return meta;
}

export function listTrash(trashDir) {
  let entries = [];
  try {
    entries = fs.readdirSync(trashDir);
  } catch {
    return [];
  }
  const items = [];
  for (const id of entries) {
    if (!ID_RE.test(id)) continue;
    try {
      items.push(JSON.parse(fs.readFileSync(path.join(trashDir, id, 'meta.json'), 'utf8')));
    } catch {
      /* битая запись — пропускаем */
    }
  }
  return items.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt) || (b.order || 0) - (a.order || 0));
}

/** Возвращает на место. Если там уже что-то есть — только с `overwrite`. */
export function restoreFromTrash(trashDir, id, { overwrite = false } = {}) {
  if (!ID_RE.test(String(id))) throw new Error('Неверный id');
  const dir = path.join(trashDir, id);
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
  const stored = path.join(dir, meta.name);
  if (fs.existsSync(meta.original)) {
    if (!overwrite) throw new Error(`На месте уже есть ${meta.original}`);
    removeTree(meta.original);
  }
  fs.mkdirSync(path.dirname(meta.original), { recursive: true });
  try {
    fs.renameSync(stored, meta.original);
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    fs.cpSync(stored, meta.original, { recursive: true });
  }
  removeTree(dir);
  return meta;
}

/** Окончательно удаляет: одну запись, всё или старше TRASH_DAYS. */
export function purgeTrash(trashDir, { id = null, all = false, days = TRASH_DAYS, now = Date.now() } = {}) {
  let removed = 0;
  for (const item of listTrash(trashDir)) {
    const old = now - Date.parse(item.deletedAt) > days * 86_400_000;
    if (all || item.id === id || (!id && old)) {
      removeTree(path.join(trashDir, item.id));
      removed += 1;
    }
  }
  return removed;
}
