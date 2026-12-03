#!/usr/bin/env node
/**
 * Какие изменения настроек требуют роли admin (electron/lib/settings-admin.js, R5.1).
 * Каждое правило: изменение требует admin, то же значение или маска «***» — нет.
 */
import { settingsNeedAdmin } from '../electron/lib/settings-admin.js';

let pass = 0;
let fail = 0;
function check(name, cond) {
  if (cond) pass += 1;
  else fail += 1;
  console.log(`  ${cond ? 'OK  ' : 'FAIL'} ${name}`);
}
const need = (patch, current = {}) => settingsNeedAdmin(patch, current);

console.log('[1] Обычные настройки — без admin');
check('температура, тема, модель', !need({ temperature: 0.3, theme: 'light', activeModel: 'a/b' }));
check('пустое изменение и null', !need({}) && !need(null, null));

console.log('\n[2] Ключи, расширяющие права, — admin при любом значении');
for (const key of ['projectDir', 'providers', 'infra', 'repowise', 'runtimes', 'auth', 'guardrails', 'telemetry', 'marketplaces', 'webSearch']) {
  check(key, need({ [key]: { x: 1 } }));
}
check('protectedBranches — даже пустой список', need({ protectedBranches: [] }));
check('пустое значение ключа — без admin (как раньше)', !need({ providers: null, telemetry: undefined }));

console.log('\n[3] Сравнение с текущим значением');
check('allowOutsideProject: включить — admin', need({ allowOutsideProject: true }, { allowOutsideProject: false }));
check('allowOutsideProject: то же — нет', !need({ allowOutsideProject: true }, { allowOutsideProject: true }));
check('secretFilter: mask → off — admin', need({ secretFilter: 'off' }, { secretFilter: 'mask' }));
check('secretFilter: пусто = mask — нет', !need({ secretFilter: '' }, {}));
check('shell: auto → pwsh — admin', need({ shell: 'pwsh' }, {}));
check('shell: то же — нет', !need({ shell: 'auto' }, { shell: 'auto' }));

console.log('\n[4] Уведомления наружу');
check('webhook: новый адрес — admin', need({ notifications: { webhookUrl: 'https://hook' } }, {}));
check('webhook: маска *** — нет', !need({ notifications: { webhookUrl: '***' } }, { notifications: { webhookUrl: 'https://hook' } }));
check('webhook: прежний адрес — нет', !need({ notifications: { webhookUrl: 'https://hook' } }, { notifications: { webhookUrl: 'https://hook' } }));
check('webhook: стереть пустой строкой при пустом — нет', !need({ notifications: { webhookUrl: '', enabled: true } }, {}));
const channel = { id: 'c1', type: 'telegram', chatId: '42', kinds: ['done'] };
check('канал: новый токен — admin', need({ notifications: { channels: [{ ...channel, token: 'secret' }] } }, { notifications: { channels: [channel] } }));
check('канал: токен под маской, остальное то же — нет', !need({ notifications: { channels: [{ ...channel, token: '***' }] } }, { notifications: { channels: [{ ...channel, token: 'old' }] } }));
check('канал: сменился chat_id — admin', need({ notifications: { channels: [{ ...channel, chatId: '43' }] } }, { notifications: { channels: [channel] } }));
check('канал: удалён — admin', need({ notifications: { channels: [] } }, { notifications: { channels: [channel] } }));

console.log('\n[5] Браузер и песочница');
check('сайты без вопросов: добавлен — admin', need({ browserSites: { allow: ['a.org'], block: [] } }, { browserSites: { allow: [] } }));
check('сайты под запретом: только block — нет', !need({ browserSites: { allow: [], block: ['b.org'] } }, {}));
check('песочница: выключить — admin', need({ shellSandbox: { mode: 'off' } }, { shellSandbox: { mode: 'docker' } }));
check('песочница: то же — нет', !need({ shellSandbox: { mode: 'docker' } }, { shellSandbox: { mode: 'docker' } }));

console.log(`\nsettings-admin: ${pass} OK, ${fail} FAIL`);
process.exitCode = fail ? 1 : 0;
