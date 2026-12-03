/**
 * Доска: инфраструктура (R4.3). Перенесено из renderer/board.js без изменения поведения.
 */
import { $, BOARD, api, esc, loadInfra, render, state, toast } from '../board.js';

/* ---------- infra ---------- */

export function storageInfra() {
  const cfg = state.settings?.infra || {};
  const status = state.infraStatus;
  const result = state.infraResult;
  const card = (name, item) => {
    const ok = item?.ok;
    return `<div class="status-card">
      <div class="name">${esc(name)} ${ok ? '<span class="badge green">доступно</span>' : '<span class="badge red">недоступно</span>'}</div>
      <div class="detail">${esc(item?.error || (item?.version ? `${item.version}${item.pgvector ? ` · pgvector ${item.pgvector}` : ''}` : item?.status ? `HTTP ${item.status}` : 'не проверялось'))}</div>
    </div>`;
  };

  return `
    <div class="split">
      <div class="card">
        <div class="card-head"><h2>Подключения</h2><button class="btn small" data-act="infra-probe">Проверить</button></div>
        <div class="form">
          <div class="field"><label>Postgres URL</label><input class="input" id="infra-postgres" value="${esc(cfg.postgresUrl || '')}" /></div>
          <div class="field"><label>Vault адрес</label><input class="input" id="infra-vault" value="${esc(cfg.vaultAddr || '')}" /></div>
          <div class="field"><label>Vault token</label><input class="input" id="infra-vault-token" type="password" placeholder="${cfg.vaultTokenSet || cfg.vaultToken ? 'сохранён (оставьте ***)' : 'токен'}" /></div>
          <div class="field"><label>SeaweedFS filer URL</label><input class="input" id="infra-seaweed" value="${esc(cfg.seaweedUrl || '')}" /></div>
          <div class="form-row">
            <div class="field"><label>Модель эмбеддингов</label><input class="input" id="infra-embed-model" value="${esc(cfg.embeddingModel || 'bge-m3')}" /></div>
            <div class="field"><label>Размерность</label><input class="input" id="infra-dimension" type="number" value="${esc(cfg.dimension || 1024)}" /></div>
          </div>
          <div class="form-actions">
            <button class="btn primary" data-act="infra-save">Сохранить</button>
          </div>
        </div>
        <p class="muted" style="margin:12px 0 0">
          Приложение работает и без этих сервисов: источник истины — локальные файлы в
          <span class="mono">.mai-code/artifacts</span>. Postgres/pgvector даёт полнотекстовый и векторный поиск,
          Vault — хранение ключей, SeaweedFS — резервную копию блобов.
        </p>
      </div>

      <div>
        <div class="card">
          <div class="card-head"><h2>Состояние</h2><span class="hint">${status ? 'проверено' : 'нажмите «Проверить»'}</span></div>
          <div class="status-grid">
            ${card('Postgres + pgvector', status?.postgres)}
            ${card('Vault', status?.vault)}
            ${card('SeaweedFS', status?.seaweed)}
          </div>
          ${status?.error ? `<p class="muted" style="margin:10px 0 0">${esc(status.error)}</p>` : ''}
        </div>

        <div class="card">
          <div class="card-head"><h2>Синхронизация</h2></div>
          <div class="head-actions">
            <button class="btn primary" data-act="infra-sync">Залить артефакты</button>
            <button class="btn ghost" data-act="infra-push">Ключи → Vault</button>
            <button class="btn ghost" data-act="infra-pull">Ключи ← Vault</button>
          </div>
          <label class="hint-text auto-sync-toggle"><input type="checkbox" id="infra-auto-sync" data-act="infra-auto-sync" ${cfg.autoSync ? 'checked' : ''} /> Автосинхронизация: правки артефактов уходят в Postgres и SeaweedFS в фоне (ключи Vault — только вручную)</label>
          ${autoSyncLine()}
          ${result ? `<pre class="output" style="margin-top:10px">${esc(JSON.stringify(result, null, 2))}</pre>` : ''}
        </div>

        <div class="card">
          <div class="card-head"><h2>Поиск в Postgres</h2></div>
          <div class="inline-form">
            <input class="input" id="infra-query" placeholder="Например: как хранятся версии навыков" />
            <button class="btn" data-act="infra-search">Искать</button>
          </div>
          ${
            state.remoteResults
              ? `<div class="list" style="margin-top:10px">${(state.remoteResults.results || [])
                  .map(
                    (item) => `<div class="list-item">
                      <div class="grow">
                        <div class="title">${esc(item.name || item.id)}</div>
                        <div class="sub">${esc(item.kind || '')} · v${esc(item.version ?? '—')} · score ${Number(item.score || 0).toFixed(3)}</div>
                        <div class="issue-detail">${esc(String(item.snippet || '').slice(0, 400))}</div>
                      </div>
                    </div>`,
                  )
                  .join('') || '<div class="empty-note">Ничего не найдено</div>'}</div>`
              : ''
          }
        </div>
      </div>
    </div>`;
}

const SYNC_STATES = { idle: 'ждёт правок', pending: 'изменения в очереди', running: 'синхронизация…', ok: 'синхронизировано', retry: 'ошибка, повтор', error: 'ошибка' };

/** Строка состояния автосинхронизации (F12). */
function autoSyncLine() {
  const s = state.syncStatus;
  if (!state.settings?.infra?.autoSync) return '<p class="muted auto-sync-status" style="margin:6px 0 0">Синхронизация выполняется вручную.</p>';
  if (!s) return '<p class="muted auto-sync-status" style="margin:6px 0 0">Состояние загружается…</p>';
  if (!s.enabled) return '<p class="muted auto-sync-status" style="margin:6px 0 0">Включено, но не задан ни Postgres, ни SeaweedFS.</p>';
  const badge = s.state === 'ok' ? 'green' : s.state === 'error' || s.state === 'retry' ? 'red' : '';
  const time = (iso) => (iso ? new Date(iso).toLocaleTimeString() : '');
  const parts = [`<span class="badge ${badge}">${esc(SYNC_STATES[s.state] || s.state)}</span>`];
  if (s.changes) parts.push(`правок в очереди: ${s.changes}`);
  if (s.nextAt) parts.push(`следующая попытка в ${esc(time(s.nextAt))}`);
  if (s.lastOkAt) parts.push(`последняя успешная — ${esc(time(s.lastOkAt))}`);
  if (s.lastError && s.state !== 'ok') parts.push(`<span class="err-text">${esc(s.lastError)}</span>`);
  return `<div class="auto-sync-status" style="margin:6px 0 0; display:flex; gap:8px; flex-wrap:wrap; align-items:center">${parts.join(' · ')}
    <button class="btn small ghost" data-act="infra-sync-now">Синхронизировать сейчас</button></div>`;
}

let syncPoll = null;
/** Опрос состояния очереди, пока открыта вкладка «Инфраструктура». */
export async function pollSyncStatus() {
  clearTimeout(syncPoll);
  if (BOARD !== 'storage' || state.storageTab !== 'infra') return;
  try {
    const next = await api.infra.syncStatus({ projectDir: state.projectDir });
    const changed = JSON.stringify(next) !== JSON.stringify(state.syncStatus);
    state.syncStatus = next;
    if (changed) {
      const box = document.querySelector('.auto-sync-status');
      if (box) box.outerHTML = autoSyncLine();
      else render();
    }
  } catch {
    /* окно закрывается */
  }
  syncPoll = setTimeout(pollSyncStatus, 3000);
}

export async function toggleAutoSync(on) {
  try {
    state.settings = await api.settings.save({ infra: { autoSync: on } });
    toast(on ? 'Автосинхронизация включена' : 'Автосинхронизация выключена', 'ok');
  } catch (err) {
    toast(err.message, 'err');
  }
  state.syncStatus = null;
  render();
  pollSyncStatus();
}

export async function syncNow() {
  try {
    state.syncStatus = await api.infra.syncNow({ projectDir: state.projectDir });
    toast(state.syncStatus.state === 'ok' ? 'Синхронизировано' : `Не удалось: ${state.syncStatus.lastError || 'ошибка'}`, state.syncStatus.state === 'ok' ? 'ok' : 'err');
  } catch (err) {
    toast(err.message, 'err');
  }
  render();
}

export async function saveInfra() {
  const patch = {
    postgresUrl: $('#infra-postgres')?.value.trim() || '',
    vaultAddr: $('#infra-vault')?.value.trim() || '',
    seaweedUrl: $('#infra-seaweed')?.value.trim() || '',
    embeddingModel: $('#infra-embed-model')?.value.trim() || 'bge-m3',
    dimension: Number($('#infra-dimension')?.value || 1024),
  };
  const token = $('#infra-vault-token')?.value.trim();
  if (token && token !== '***') patch.vaultToken = token;
  try {
    state.settings = await api.settings.save({ infra: patch });
    toast('Настройки инфраструктуры сохранены', 'ok');
    state.infraStatus = null;
    await loadInfra();
  } catch (err) {
    toast(err.message, 'err');
  }
}

export async function syncInfra() {
  toast('Синхронизирую…');
  try {
    const payload = await api.infra.sync({ projectDir: state.projectDir });
    state.infraResult = payload;
    const result = payload.result || payload;
    const parts = [];
    if (result.postgres) parts.push(`Postgres: ${result.postgres.ok ? `${result.postgres.versions} версий` : result.postgres.error}`);
    if (result.seaweed) parts.push(`SeaweedFS: ${result.seaweed.ok ? `${result.seaweed.uploaded} файлов` : result.seaweed.error}`);
    if (result.vault) parts.push(`Vault: ${result.vault.ok ? 'ключи сохранены' : result.vault.error}`);
    toast(parts.join(' · ') || payload.error || 'Нечего синхронизировать', payload.ok ? 'ok' : 'err');
    render();
  } catch (err) {
    toast(err.message, 'err');
  }
}

export async function pushSecrets() {
  try {
    const res = await api.infra.pushSecrets();
    toast(res.ok ? 'Ключи отправлены в Vault' : res.error || 'Не удалось отправить ключи', res.ok ? 'ok' : 'err');
  } catch (err) {
    toast(`Vault: ${err.message}`, 'err');
  }
}

export async function pullSecrets() {
  try {
    const res = await api.infra.pullSecrets();
    toast(
      res.ok ? `Загружены провайдеры: ${res.result?.providers?.join(', ') || ''}` : res.error || 'Не удалось загрузить ключи',
      res.ok ? 'ok' : 'err',
    );
    if (res.ok) {
      state.settings = await api.settings.get();
      render();
    }
  } catch (err) {
    toast(`Vault: ${err.message}`, 'err');
  }
}

export async function remoteSearch() {
  const query = $('#infra-query')?.value.trim();
  if (!query) return;
  try {
    const res = await api.infra.search({ projectDir: state.projectDir, query });
    if (!res.ok) {
      toast(res.error || 'Поиск недоступен', 'err');
      return;
    }
    state.remoteResults = res.result;
    render();
  } catch (err) {
    toast(`Поиск: ${err.message}`, 'err');
  }
}
