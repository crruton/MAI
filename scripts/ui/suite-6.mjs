/**
 * UI-тест, набор 6: разделы [54]–[65] (R5.4). Запускается из scripts/test-ui.mjs в общем
 * окне и с общими заглушками IPC; разделы идут по порядку и опираются на состояние окна после
 * предыдущих. Каждый раздел — своя функция; общее между разделами — в `shared`.
 */

/** [54] Голос: ошибка на кнопке и повтор записи (F18, ADR 0092) */
async function section54(shared) {
  const { check, ui, voiceSends, wait } = shared;
    console.log('\n[54] Голос: ошибка на кнопке и повтор записи (F18, ADR 0092)');
    await ui(`document.querySelector('#mic').click()`);
    await wait(400);
    const micDown = await ui(`({ cls: document.querySelector('#mic').className, title: document.querySelector('#mic').title, retry: Boolean(document.querySelector('#mic-retry')) })`);
    check('MAS не запущен — ошибка на кнопке с причиной, без «↻»', /error/.test(micDown.cls) && /MAS не запущен/.test(micDown.title) && !micDown.retry, JSON.stringify(micDown));
    shared.voiceUp = true;
    // Синтетический микрофон: тон из генератора вместо устройства.
    await ui(`navigator.mediaDevices.getUserMedia = async () => { const c = new AudioContext(); const o = c.createOscillator(); const d = c.createMediaStreamDestination(); o.connect(d); o.start(); return d.stream; }; true`);
    await ui(`document.querySelector('#mic').click()`);
    await wait(1500);
    const recording = await ui(`document.querySelector('#mic').classList.contains('recording')`);
    await ui(`document.querySelector('#mic').click()`);
    await wait(800);
    const micFail = await ui(`({ cls: document.querySelector('#mic').className, title: document.querySelector('#mic').title, retry: Boolean(document.querySelector('#mic-retry')) })`);
    check('запись есть, распознавание упало — ошибка и «↻»', recording && voiceSends.length === 1 && voiceSends[0] > 44 && /error/.test(micFail.cls) && /HTTP 500/.test(micFail.title) && micFail.retry, JSON.stringify({ recording, voiceSends, micFail }));
    await ui(`document.querySelector('#input').value = ''`);
    await ui(`document.querySelector('#mic-retry').click()`);
    await wait(600);
    const micOk = await ui(`({ cls: document.querySelector('#mic').className, input: document.querySelector('#input').value, retry: Boolean(document.querySelector('#mic-retry')) })`);
    check('«↻» — та же запись, текст в поле, состояние сброшено', voiceSends.length === 2 && voiceSends[1] === voiceSends[0] && micOk.input === 'надиктованный текст' && !/error/.test(micOk.cls) && !micOk.retry, JSON.stringify({ voiceSends, micOk }));
    await ui(`document.querySelector('#input').value = ''`);
}

/** [55] Корпоративный режим: экран «только вход» (F21, ADR 0093) */
async function section55(shared) {
  const { BrowserWindow, check, loginCalls, path, root, wait } = shared;
    console.log('\n[55] Корпоративный режим: экран «только вход» (F21, ADR 0093)');
    shared.corporate = true;
    const corp = new BrowserWindow({ show: false, width: 1100, height: 800, webPreferences: { preload: path.join(root, 'electron', 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
    await corp.loadFile(path.join(root, 'renderer', 'index.html'));
    await wait(1500);
    const corpUi = (code) => corp.webContents.executeJavaScript(code);
    const login0 = await corpUi(`({ screen: Boolean(document.querySelector('.login-only')), text: document.querySelector('.login-only')?.textContent || '', chats: document.querySelectorAll('.session-item').length })`);
    check('без входа — только экран входа с адресом организации', login0.screen && /Вход через Keycloak обязателен/.test(login0.text) && /sso.example/.test(login0.text) && login0.chats === 0, JSON.stringify(login0));
    await corpUi(`document.querySelector('.login-only-button').click()`);
    await wait(500);
    const login1 = await corpUi(`({ status: document.querySelector('.login-only-status').textContent, button: document.querySelector('.login-only-button').textContent, disabled: document.querySelector('.login-only-button').disabled })`);
    check('вход не удался — причина и «Повторить вход»', /не подтвердил вход/.test(login1.status) && login1.button === 'Повторить вход' && !login1.disabled, JSON.stringify(login1));
    await corpUi(`document.querySelector('.login-only-button').click()`);
    await wait(2500);
    const login2 = await corpUi(`({ screen: Boolean(document.querySelector('.login-only')), input: Boolean(document.querySelector('#input')) })`);
    check('после входа — перезагрузка и обычное окно', loginCalls.length === 2 && !login2.screen && login2.input, JSON.stringify({ loginCalls: loginCalls.length, login2 }));
    corp.destroy();
    shared.corporate = false;
}

/** [56] /signoff — тесты и статус коммита (N1, ADR 0097) */
async function section56(shared) {
  const { check, signoffCalls, ui, wait } = shared;
    console.log('\n[56] /signoff — тесты и статус коммита (N1, ADR 0097)');
    const slashCmd = (text) => ui(`(() => { const i = document.querySelector('#input'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()`);
    await slashCmd('/signoff');
    await wait(700);
    const so1 = await ui(`({ title: document.querySelector('.modal-backdrop .modal h2, .modal-backdrop .modal-title')?.textContent || document.querySelector('.modal-backdrop')?.textContent.slice(0, 60), verdict: document.querySelector('.signoff-verdict')?.textContent || '', log: document.querySelector('.signoff-log')?.textContent || '' })`);
    check('тесты упали — ✗ с причиной и вывод тестов', signoffCalls[0]?.fail === false && signoffCalls[0].context === '' && /✗ Тесты не прошли/.test(so1.verdict) && /FAIL test-x.mjs/.test(so1.log), JSON.stringify(so1));
    await ui(`document.querySelector('.modal-backdrop .x')?.click()`);
    await slashCmd('/signoff fail lint');
    await wait(700);
    const so2 = await ui(`document.querySelector('.signoff-verdict')?.textContent || ''`);
    check('/signoff fail lint — failure на acme/demo', signoffCalls[1]?.fail === true && signoffCalls[1].context === 'lint' && /✓ signoff\/lint = failure на acme\/demo@abcdef1/.test(so2), `${JSON.stringify(signoffCalls[1])} ${so2}`);
    await ui(`document.querySelector('.modal-backdrop .x')?.click()`);
    await ui(`document.querySelector('#input').value = ''`);
  return { slashCmd };
}

/** [57] /privacy — куда уходят данные (N2, ADR 0098) */
async function section57(shared) {
  const { check, slashCmd, ui, wait } = shared;
    console.log('\n[57] /privacy — куда уходят данные (N2, ADR 0098)');
    await slashCmd('/privacy');
    await wait(600);
    const priv = await ui(`({ verdict: document.querySelector('.privacy-verdict')?.textContent || '', items: [...document.querySelectorAll('.privacy-finding')].map((f) => f.className + '|' + f.textContent), list: [...document.querySelectorAll('.privacy-checklist li')].map((l) => l.textContent) })`);
    check('итог, находки по уровням и чек-лист', /Наружу: 1/.test(priv.verdict) && priv.items.length === 3 && /level-fail.*наружу.*OpenAI.*Выберите локальную/.test(priv.items[0]) && priv.list[0].startsWith('✗') && priv.list[1].startsWith('✓'), JSON.stringify(priv));
    await ui(`document.querySelector('.modal-backdrop .x')?.click()`);
    await ui(`document.querySelector('#input').value = ''`);
}

/** [58] Локальные модели в один клик (N4, ADR 0100) */
async function section58(shared) {
  const { check, localAdds, ui, wait } = shared;
    console.log('\n[58] Локальные модели в один клик (N4, ADR 0100)');
    await ui(`document.querySelector('[data-panel=providers]').click()`);
    await wait(800);
    const loc = await ui(`({ items: [...document.querySelectorAll('.local-model')].map((i) => i.textContent), add: document.querySelectorAll('.local-add').length, hint: document.querySelector('.local-models-hint')?.textContent || '' })`);
    check('найдены Ollama (2 модели, «Добавить») и LM Studio без моделей', loc.items.length === 2 && /Ollama.*2 моделей.*qwen3:8b/.test(loc.items[0]) && /нет моделей/.test(loc.items[1]) && loc.add === 1 && /текстовый протокол/.test(loc.hint), JSON.stringify(loc));
    await ui(`document.querySelector('.local-add').click()`);
    await wait(600);
    check('«Добавить» — провайдер ollama', localAdds.length === 1 && localAdds[0].id === 'ollama', JSON.stringify(localAdds));
    await ui(`document.querySelector('.modal-backdrop .x')?.click()`);
}

/** [59] /updates — обновления по риску и ветка с тестами (N6, ADR 0102) */
async function section59(shared) {
  const { check, slashCmd, ui, updateApplies, wait } = shared;
    console.log('\n[59] /updates — обновления по риску и ветка с тестами (N6, ADR 0102)');
    await slashCmd('/updates');
    await wait(600);
    const up0 = await ui(`document.querySelector('.updates-head')?.textContent || ''`);
    check('отчёта нет — подсказка «Проверить сейчас»', /Проверить сейчас/.test(up0), up0);
    await ui(`document.querySelector('.updates-scan').click()`);
    await wait(500);
    const up1 = await ui(`({ items: [...document.querySelectorAll('.updates-item')].map((i) => i.textContent), picks: document.querySelectorAll('.updates-pick').length, disabled: document.querySelector('.updates-apply').disabled })`);
    check('уязвимость высокого риска первой; выбрать можно только обновление npm', up1.items.length === 2 && /высокий.*уязвимость: tar/.test(up1.items[0]) && /openai 6.49.0 → 6.50.0/.test(up1.items[1]) && up1.picks === 1 && up1.disabled, JSON.stringify(up1));
    await ui(`(() => { const c = document.querySelector('.updates-pick'); c.checked = true; c.dispatchEvent(new Event('change')); document.querySelector('.updates-apply').click(); })()`);
    await wait(600);
    const up2 = await ui(`document.querySelector('.updates-result')?.textContent || ''`);
    check('«Обновить на ветке» — openai@6.50.0, тесты прошли, проект не тронут', updateApplies[0]?.packages?.[0]?.name === 'openai' && updateApplies[0].packages[0].version === '6.50.0' && /✓ Стабильно: ветка mai\/update-deps/.test(up2) && /\/worktree/.test(up2), `${JSON.stringify(updateApplies)} ${up2}`);
    await ui(`document.querySelector('.modal-backdrop .x')?.click()`);
    await ui(`document.querySelector('#input').value = ''`);
}

/** [60] /cleanup — освободить место (N7, ADR 0103) */
async function section60(shared) {
  const { check, cleanupCalls, slashCmd, ui, wait } = shared;
    console.log('\n[60] /cleanup — освободить место (N7, ADR 0103)');
    await slashCmd('/cleanup');
    await wait(600);
    const cl = await ui(`({ status: document.querySelector('.cleanup-status')?.textContent || '', picks: document.querySelectorAll('.cleanup-pick').length, readonly: document.querySelectorAll('.cleanup-item.readonly').length, total: document.querySelector('.cleanup-total')?.textContent || '' })`);
    check('стабильная версия, удаляемое отмечено, worktree — только показан', /стабильно/.test(cl.status) && cl.picks === 2 && cl.readonly === 1 && /освободится 3,0 МБ/.test(cl.total), JSON.stringify(cl));
    await ui(`(() => { const c = document.querySelectorAll('.cleanup-pick')[1]; c.checked = false; c.dispatchEvent(new Event('change')); document.querySelector('.cleanup-apply').click(); })()`);
    await wait(600);
    check('удаляется только отмеченное', cleanupCalls.length === 1 && cleanupCalls[0].length === 1 && /impeccable-4.8.1/.test(cleanupCalls[0][0]), JSON.stringify(cleanupCalls));
    await ui(`document.querySelector('.modal-backdrop .x')?.click()`);
    await ui(`document.querySelector('#input').value = ''`);
}

/** [60a] Атрибут hidden скрывает элемент */
async function section60a(shared) {
  const { check, ui } = shared;
    console.log('\n[60a] Атрибут hidden скрывает элемент');
    const hiddenShown = await ui(`[...document.querySelectorAll('[hidden]')].filter((n) => getComputedStyle(n).display !== 'none').map((n) => n.id || n.className).slice(0, 5)`);
    check('ни один элемент с hidden не виден (баннер прерванной работы и др.)', hiddenShown.length === 0, JSON.stringify(hiddenShown));
}

/** [61] Строка ввода: чип хода (N9) */
async function section61(shared) {
  const { check, ui, wait } = shared;
    console.log('\n[61] Строка ввода: чип хода (N9)');
    const chip0 = await ui(`({ text: document.querySelector('#turn-chip').textContent.replace(/\\s+/g, ' ').trim(), popHidden: document.querySelector('#turn-pop').hidden, inPop: Boolean(document.querySelector('#turn-pop #mode-select')) && Boolean(document.querySelector('#turn-pop #kind-toggle')), ctxInStatus: Boolean(document.querySelector('.statusbar #context-meter')) && Boolean(document.querySelector('.statusbar #results-btn')), visibleInBar: [...document.querySelectorAll('.composer-actions > *')].filter((e) => !e.hidden && e.offsetParent).map((e) => e.id || e.className).join(',') })`);
    check('в строке ввода: +, микрофон, чип, отправка; режим и вид — в окне чипа; контекст — в строке состояния', /^(Код|Задача) · /.test(chip0.text) && chip0.popHidden && chip0.inPop && chip0.ctxInStatus && !/mode-select|kind-toggle|context-meter/.test(chip0.visibleInBar), JSON.stringify(chip0));
    await ui(`document.querySelector('#turn-chip').click()`);
    await wait(200);
    const chip1 = await ui(`({ open: !document.querySelector('#turn-pop').hidden, expanded: document.querySelector('#turn-chip').getAttribute('aria-expanded') })`);
    check('клик по чипу — окно открыто', chip1.open && chip1.expanded === 'true', JSON.stringify(chip1));
    await ui(`document.querySelector('#kind-toggle [data-kind=task]').click()`);
    await wait(500);
    const chip2 = await ui(`document.querySelector('#turn-chip .turn-kind').textContent`);
    check('«Задача» в окне — чип показывает «Задача»', chip2 === 'Задача', chip2);
    await ui(`document.querySelector('#kind-toggle [data-kind=code]').click()`);
    await wait(400);
    await ui(`document.body.click()`);
    await wait(200);
    check('клик вне окна — закрыто и не видно', await ui(`document.querySelector('#turn-pop').hidden && getComputedStyle(document.querySelector('#turn-pop')).display === 'none' && document.querySelector('#turn-chip').getAttribute('aria-expanded') === 'false'`));
}

/** [62] Шапка: «Кто выполняет» и меню (N9) */
async function section62(shared) {
  const { check, ui, wait } = shared;
    console.log('\n[62] Шапка: «Кто выполняет» и меню (N9)');
    const head0 = await ui(`({ panels: [...document.querySelectorAll('.topbar [data-panel]')].filter((b) => b.offsetParent).map((b) => b.dataset.panel).join(','), runner: document.querySelector('#runner-chip .runner-name').textContent, selectsInPop: Boolean(document.querySelector('#runner-pop #model-select')) && Boolean(document.querySelector('#runner-pop #runtime-select')) })`);
    check('в шапке видны только «?» и «Доступ»; модель и рантайм — в окне «Кто выполняет»', head0.panels === 'docs,auth' && head0.runner === 'test-model' && head0.selectsInPop, JSON.stringify(head0));
    // Свой список моделей (ADR 0145): клик по полю разворачивает список, а не закрывает панель.
    await ui(`document.querySelector('#runner-chip').click()`);
    await wait(200);
    await ui(`document.querySelector('#model-select').click()`);
    await wait(200);
    const pick0 = await ui(`({ list: !document.querySelector('#model-list').hidden, pop: !document.querySelector('#runner-pop').hidden, expanded: document.querySelector('#model-select').getAttribute('aria-expanded'), options: document.querySelectorAll('#model-list .pick-option').length })`);
    check('клик по «Модель» разворачивает список и оставляет панель открытой', pick0.list && pick0.pop && pick0.expanded === 'true' && pick0.options > 0, JSON.stringify(pick0));
    await ui(`document.querySelector('#model-select').click()`);
    await wait(200);
    const pick1 = await ui(`({ list: !document.querySelector('#model-list').hidden, pop: !document.querySelector('#runner-pop').hidden })`);
    check('повторный клик закрывает только список', !pick1.list && pick1.pop, JSON.stringify(pick1));
    await ui(`document.querySelector('#runner-chip').click()`);
    await wait(200);
    await ui(`document.querySelector('#turn-chip').click()`);
    await ui(`document.querySelector('#project-menu-btn').click()`);
    await wait(200);
    const head1 = await ui(`({ menu: getComputedStyle(document.querySelector('#project-menu')).display !== 'none', turn: getComputedStyle(document.querySelector('#turn-pop')).display, items: [...document.querySelectorAll('#project-menu [data-panel]')].map((b) => b.dataset.panel).join(',') })`);
    check('меню «Проект»: доски, данные, AGENTS.md, память, навыки, Multica; окно чипа закрылось', head1.menu && head1.turn === 'none' && head1.items === 'boards,storage,agents,memory,skills,multica', JSON.stringify(head1));
    await ui(`document.querySelector('#connections-menu-btn').click()`);
    await wait(200);
    const head2 = await ui(`({ project: getComputedStyle(document.querySelector('#project-menu')).display, items: [...document.querySelectorAll('#connections-menu [data-panel]')].map((b) => b.dataset.panel).join(',') })`);
    check('«Подключения»: коннекторы, MCP, пакеты, рантаймы, Docker; «Проект» закрылось', head2.project === 'none' && head2.items === 'connectors,mcp,plugins,runtimes,sandbox', JSON.stringify(head2));
    await ui(`document.querySelector('#connections-menu [data-panel=mcp]').click()`);
    await wait(500);
    const head3 = await ui(`({ closed: getComputedStyle(document.querySelector('#connections-menu')).display === 'none', modal: Boolean(document.querySelector('.modal-backdrop')) })`);
    check('пункт меню открывает окно и закрывает меню', head3.closed && head3.modal, JSON.stringify(head3));
    await ui(`document.querySelector('.modal-backdrop .x')?.click()`);
}

/** [63] Настройки вкладками (N9) */
async function section63(shared) {
  const { check, savedSettings, ui, wait } = shared;
    console.log('\n[63] Настройки вкладками (N9)');
    await ui(`document.querySelector('#settings-btn').click()`);
    await wait(600);
    const st0 = await ui(`({ tabs: [...document.querySelectorAll('.settings-tab')].map((b) => b.dataset.tab).join(','), on: document.querySelector('.settings-tab.on')?.dataset.tab, visible: [...document.querySelectorAll('.settings-pane')].filter((p) => getComputedStyle(p).display !== 'none').length })`);
    check('вкладки: основное, уведомления, агент, безопасность, данные, голос, обслуживание, доступ; видна одна', st0.tabs === 'Основное,Уведомления,Агент и браузер,Безопасность,Данные и приватность,Голос и OCR,Обслуживание,Доступ' && st0.on === 'Основное' && st0.visible === 1, JSON.stringify(st0));
    await ui(`document.querySelector('.settings-tab[data-tab="Данные и приватность"]').click()`);
    await wait(200);
    const st1 = await ui(`({ privacy: Boolean(document.querySelector('.settings-pane:not([hidden]) .settings-privacy')), secret: Boolean(document.querySelector('.settings-pane:not([hidden]) .secret-filter-mode')) })`);
    check('«Данные и приватность»: отчёт /privacy и фильтр секретов', st1.privacy && st1.secret, JSON.stringify(st1));
    await ui(`document.querySelector('.settings-tab[data-tab="Обслуживание"]').click()`);
    await wait(300);
    const st2 = await ui(`document.querySelector('.settings-pane:not([hidden])').textContent`);
    check('«Обслуживание»: обновления и место с кнопками', /Обновления \(\/updates\)/.test(st2) && /Освободить место \(\/cleanup\)/.test(st2), st2.slice(0, 200));
    const saved0 = savedSettings.length;
    await ui(`[...document.querySelectorAll('.modal-foot button')].find((b) => /Сохранить/.test(b.textContent))?.click()`);
    await wait(500);
    check('«Сохранить» с другой вкладки сохраняет поля всех вкладок', savedSettings.length === saved0 + 1 && 'secretFilter' in savedSettings.at(-1) && 'shell' in savedSettings.at(-1) && 'voice' in savedSettings.at(-1), JSON.stringify(Object.keys(savedSettings.at(-1) || {})));
    await ui(`document.querySelector('.modal-backdrop .x')?.click()`);
}

/** [64] Боковая панель: проект одной кнопкой, «⤓» у чата (N9) */
async function section64(shared) {
  const { check, ui, wait } = shared;
    console.log('\n[64] Боковая панель: проект одной кнопкой, «⤓» у чата (N9)');
    const sb0 = await ui(`({ visible: [...document.querySelectorAll('.sidebar button')].filter((b) => b.offsetParent && !b.closest('#sessions')).map((b) => b.id || b.className).join(','), exportRow: Boolean(document.querySelector('#sessions .session .session-export')) })`);
    check('в панели видны: новый чат, «этот проект», кнопка проекта; «Скачать чат» — у строки чата', sb0.visible === 'new-chat,sessions-scope,project-btn' && sb0.exportRow, JSON.stringify(sb0));
    await ui(`document.querySelector('#project-btn').click()`);
    await wait(200);
    const sb1 = await ui(`({ open: getComputedStyle(document.querySelector('#sidebar-project-menu')).display !== 'none', items: [...document.querySelectorAll('#sidebar-project-menu .menu-item')].map((b) => b.id).join(',') })`);
    check('меню проекта: сменить папку, проекты, новый проект, доверие', sb1.open && sb1.items === 'project-pick,projects-btn,new-project-btn,project-trust-item', JSON.stringify(sb1));
    await ui(`document.querySelector('#project-trust-item').click()`);
    await wait(600);
    const sb2 = await ui(`({ closed: getComputedStyle(document.querySelector('#sidebar-project-menu')).display === 'none', tab: document.querySelector('.settings-tab.on')?.dataset.tab })`);
    check('«Доверие к папкам…» — настройки на вкладке «Безопасность»', sb2.closed && sb2.tab === 'Безопасность', JSON.stringify(sb2));
    await ui(`document.querySelector('.modal-backdrop .x')?.click()`);
    await wait(200);
    await ui(`document.querySelector('#sessions .session .session-export').click()`);
    await wait(700);
    const sb3 = await ui(`[...document.querySelectorAll('.export-picker button')].map((b) => b.textContent.trim()).length`);
    check('«⤓» у строки чата — меню форматов', sb3 >= 2, sb3);
    await ui(`document.querySelector('.export-picker') && document.body.click(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
}

/** [65] Команды «/» по группам (N9) */
async function section65(shared) {
  const { check, names, ui, wait } = shared;
    console.log('\n[65] Команды «/» по группам (N9)');
    const typeSlash = (v) => ui(`(() => { const i = document.querySelector('#input'); i.focus(); i.value = ${JSON.stringify('X')}; i.setSelectionRange(i.value.length, i.value.length); i.dispatchEvent(new Event('input', { bubbles: true })); })()`.replace('"X"', JSON.stringify(v)));
    await typeSlash('/');
    await wait(500);
    const sl0 = await ui(`({ open: !document.querySelector('#suggest').hidden, groups: [...document.querySelectorAll('#suggest .suggest-group')].map((g) => g.textContent).join(','), items: [...document.querySelectorAll('#suggest .suggest-item code')].map((c) => c.textContent).join(',') })`);
    check('пустой «/»: все команды по группам, свои — отдельно в конце', sl0.open && sl0.groups === 'Чат,Модель и режим,Проект,Свои команды' && sl0.items === '/help,/clear,/mode,/init,/review,/handoff,/mcp__db__review', JSON.stringify(sl0));
    await typeSlash('/cl');
    await wait(400);
    const sl1 = await ui(`({ open: !document.querySelector('#suggest').hidden, groups: [...document.querySelectorAll('#suggest .suggest-group')].map((g) => g.textContent).join(','), items: [...document.querySelectorAll('#suggest .suggest-item code')].map((c) => c.textContent).join(',') })`);
    check('«/cl»: только /clear в группе «Чат»', sl1.open && sl1.items === '/clear' && sl1.groups === 'Чат', JSON.stringify(sl1));
    await ui(`(() => { const i = document.querySelector('#input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await wait(200);

    check('кнопка нового проекта — «в отдельной папке», не изоляция; панель — «Docker»', /отдельной папке/.test(names.btn) && /не изоляция/.test(names.btn) && !/песочниц/i.test(names.btn) && names.docker === 'Docker', JSON.stringify(names));
}

/** @param {object} shared окно, заглушки и журналы вызовов из scripts/test-ui.mjs */
export async function run(shared) {
  for (const section of [section54, section55, section56, section57, section58, section59, section60, section60a, section61, section62, section63, section64, section65]) Object.assign(shared, (await section(shared)) || {});
}
