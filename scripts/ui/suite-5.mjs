/**
 * UI-тест, набор 5: разделы [39]–[53] (R5.4). Запускается из scripts/test-ui.mjs в общем
 * окне и с общими заглушками IPC; разделы идут по порядку и опираются на состояние окна после
 * предыдущих. Каждый раздел — своя функция; общее между разделами — в `shared`.
 */

/** [39] /commit и /review (ADR 0059) */
async function section39(shared) {
  const { chatStarts, check, win } = shared;
    console.log('\n[39] /commit и /review (ADR 0059)');
    const slash = async (text) => {
      await win.webContents.executeJavaScript(`(() => { const i = document.querySelector('#input'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()`);
      await new Promise((r) => setTimeout(r, 400));
      return chatStarts.at(-1);
    };
    const commit = await slash('/commit только тесты');
    check('/commit: смотреть diff, без push и секретов, подтверждение', /git diff/.test(commit?.text) && /Не делай `git push`/.test(commit?.text) && /секретами/.test(commit?.text) && /только тесты/.test(commit?.text) && commit?.displayText === '/commit только тесты', JSON.stringify(commit)?.slice(0, 300));
    const review = await slash('/review 42');
    check('/review 42: gh pr diff 42, только чтение, файл:строка', /gh pr diff 42/.test(review?.text) && /файлы не меняй/.test(review?.text) && /`файл:строка`/.test(review?.text));
    const local = await slash('/review');
    check('/review без номера — git diff HEAD', /git diff HEAD/.test(local?.text));
  return { slash };
}

/** [40] Проекты (ADR 0065) */
async function section40(shared) {
  const { check, kindCalls, projCalls, win } = shared;
    console.log('\n[40] Проекты (ADR 0065)');
    await win.webContents.executeJavaScript(`document.querySelector('#projects-btn').click()`);
    await new Promise((r) => setTimeout(r, 500));
    const prow = await win.webContents.executeJavaScript(`document.querySelector('.project-row')?.textContent || ''`);
    check('проект в списке: папки, вид, коннекторы', /Отчётность/.test(prow) && /\/p\/reports \+ ещё 1/.test(prow) && /Задача/.test(prow) && /gmail/.test(prow), prow);
    const kindFrom = kindCalls.length;
    await win.webContents.executeJavaScript(`document.querySelector('.project-open').click()`);
    // Q8.3: ждём сами вызовы, а не фиксированную паузу — под нагрузкой 500 мс не хватало.
    const opened = () => projCalls.some((c) => c.type === 'activate' && c.id === 'pr1') && kindCalls.slice(kindFrom).some((c) => c.kind === 'task' && !c.sessionId);
    for (let waited = 0; !opened() && waited < 5000; waited += 100) await new Promise((r) => setTimeout(r, 100));
    check('«Открыть» — проект в main и вид «Задача» для нового чата', opened(), JSON.stringify({ projCalls, kindCalls: kindCalls.slice(kindFrom) }));
    await win.webContents.executeJavaScript(`document.querySelector('.project-new').click()`);
    await new Promise((r) => setTimeout(r, 300));
    await win.webContents.executeJavaScript(`document.querySelector('.project-pick').click()`);
    await new Promise((r) => setTimeout(r, 200));
    await win.webContents.executeJavaScript(`document.querySelector('.project-add-dir').click()`);
    await new Promise((r) => setTimeout(r, 200));
    await win.webContents.executeJavaScript(`(() => { document.querySelector('.project-name-input').value = 'Новый'; document.querySelector('.project-instructions').value = 'правила'; document.querySelector('.project-kind').value = 'code'; document.querySelector('.project-sandbox').value = 'docker'; document.querySelector('.project-save').click(); })()`);
    await new Promise((r) => setTimeout(r, 400));
    const savedProject = projCalls.find((c) => c.type === 'save');
    check('новый проект: папки из диалога, инструкции, вид', savedProject?.name === 'Новый' && savedProject.primaryDir === '/p/new-main' && savedProject.extraDirs.join() === '/p/new-extra' && savedProject.instructions === 'правила' && savedProject.kind === 'code' && savedProject.sandbox === 'docker', JSON.stringify(savedProject));
    await win.webContents.executeJavaScript(`document.querySelector('.modal-backdrop .x')?.click()`);
}

/** [41] Онбординг: роль → набор → коннекторы → пример (ADR 0070) */
async function section41(shared) {
  const { check, roleCalls, savedSettings, win } = shared;
    console.log('\n[41] Онбординг: роль → набор → коннекторы → пример (ADR 0070)');
    const ui = (code) => win.webContents.executeJavaScript(code);
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    await ui(`(() => { const i = document.querySelector('#input'); i.value = '/onboarding'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()`);
    await wait(500);
    const roleCards = await ui(`[...document.querySelectorAll('.role-card')].map((c) => c.dataset.role + ':' + c.classList.contains('installed')).join()`);
    check('/onboarding: карточки ролей, установленный отмечен', roleCards === 'developer:false,finance:true', roleCards);
    await ui(`document.querySelector('.role-card[data-role=developer]').click()`);
    await wait(400);
    const step2 = await ui(`document.querySelector('.onboarding-installed')?.textContent || ''`);
    check('выбор роли ставит набор и показывает, что в нём', roleCalls.join() === 'developer' && /навыков 1, команд 1/.test(step2), step2);
    const roleToasts = await ui(`[...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' | ')`);
    check('мастер сообщает о навыках команды для роли (E1.7)', /Навыки команды для роли: code-review, tdd/.test(roleToasts), roleToasts);
    await ui(`document.querySelector('.onboarding-connect').click()`);
    await wait(500);
    const shown = await ui(`[...document.querySelectorAll('.connector')].map((c) => c.dataset.id).join()`);
    check('«Подключить коннекторы» — только коннекторы роли', shown === 'linear,github', shown);
    const doneSave = savedSettings.findLast((s) => s.onboarding);
    check('закрытие мастера запоминает «пройден» и роль', doneSave?.onboarding?.done === true && doneSave.onboarding.role === 'developer', JSON.stringify(doneSave));
    await ui(`document.querySelector('.modal-backdrop .x')?.click()`);
    await ui(`(() => { const i = document.querySelector('#input'); i.value = '/onboarding'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()`);
    await wait(500);
    await ui(`document.querySelector('.role-card[data-role=finance]').click()`);
    await wait(400);
    const noConn = await ui(`!document.querySelector('.onboarding-connect')`);
    await ui(`document.querySelector('.onboarding-next').click()`);
    await wait(200);
    await ui(`[...document.querySelectorAll('.onboarding-example')][0].click()`);
    await wait(200);
    const inputText = await ui(`document.querySelector('#input').value`);
    const modalGone = await ui(`!document.querySelector('.role-cards, .onboarding-examples')`);
    check('роль без коннекторов; пример задачи — в поле ввода, мастер закрыт', noConn && inputText === 'Сверь выписку банка с реестром' && modalGone, JSON.stringify({ noConn, inputText, modalGone }));
  return { ui, wait };
}

/** [42] MCP: ресурсы @сервер:uri и промпты /mcp__… (ADR 0071) */
async function section42(shared) {
  const { check, ui, wait } = shared;
    console.log('\n[42] MCP: ресурсы @сервер:uri и промпты /mcp__… (ADR 0071)');
    await ui(`(() => { const i = document.querySelector('#input'); i.value = 'смотри @sch'; i.setSelectionRange(i.value.length, i.value.length); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await wait(500);
    const resItems = await ui(`[...document.querySelectorAll('#suggest .suggest-item')].map((b) => b.textContent).join('|')`);
    check('@ подсказывает ресурс MCP', resItems === 'db:db://schema', resItems);
    await ui(`(() => { const i = document.querySelector('#input'); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })); })()`);
    await wait(200);
    check('выбор вставляет @сервер:uri', (await ui(`document.querySelector('#input').value`)) === 'смотри @db:db://schema ');
    await ui(`(() => { const i = document.querySelector('#input'); i.value = '/mcp__'; i.setSelectionRange(6, 6); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await wait(400);
    const promptItem = await ui(`document.querySelector('#suggest .suggest-item')?.textContent || ''`);
    check('промпт MCP в списке команд с аргументами и меткой', /\/mcp__db__review/.test(promptItem) && /<file> \[focus\]/.test(promptItem) && /MCP$/.test(promptItem), promptItem);
    await ui(`(() => { const i = document.querySelector('#input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
}

/** [43] Чаты: имя, копия, файл, точки отката (ADR 0073) */
async function section43(shared) {
  const { check, sessCalls, ui, wait } = shared;
    console.log('\n[43] Чаты: имя, копия, файл, точки отката (ADR 0073)');
    await ui(`[...document.querySelectorAll('.session')].find((s) => s.textContent.includes('Тестовый диалог'))?.click()`);
    await wait(500);
    await ui(`document.querySelector('.session.active .session-rename').click()`);
    await wait(200);
    await ui(`(() => { const i = document.querySelector('.rename-input'); i.value = 'Отчёт за март'; document.querySelector('.rename-save').click(); })()`);
    await wait(300);
    check('✎ — переименование уходит в main', sessCalls.some((c) => c.type === 'rename' && c.id === 'test-session' && c.title === 'Отчёт за март'), JSON.stringify(sessCalls));
    await ui(`(() => { const i = document.querySelector('#input'); i.value = '/rename Новое имя'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()`);
    await wait(400);
    check('/rename с именем — без окна', sessCalls.some((c) => c.type === 'rename' && c.title === 'Новое имя'));
    await ui(`document.querySelector('.session.active .session-fork').click()`);
    await wait(500);
    check('⑂ — копия чата', sessCalls.some((c) => c.type === 'fork' && c.id === 'test-session'));
    await ui(`(() => { document.activeElement?.blur(); for (let k = 0; k < 2; k += 1) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); })()`);
    await wait(300);
    const points = await ui(`[...document.querySelectorAll('.rewind-point')].map((b) => b.textContent).join('|')`);
    check('двойной Esc — список точек отката, правки отмечены', points === '✎ Покажи отчёт', points);
    await ui(`document.querySelector('.modal-backdrop .x')?.click()`);
    await wait(200);
    await ui(`document.querySelector('#export-chat').click()`);
    await wait(300);
    await ui(`[...document.querySelectorAll('.export-picker button')].find((b) => b.textContent.startsWith('Файл чата MAI'))?.click()`);
    await wait(300);
    check('«Скачать чат» → файл чата MAI', sessCalls.some((c) => c.type === 'export' && c.id === 'test-session'), JSON.stringify(sessCalls));
}

/** [44] Тема: светлая, тёмная, как в системе (ADR 0074) */
async function section44(shared) {
  const { check, fs, nativeTheme, savedSettings, ui, wait, win } = shared;
    console.log('\n[44] Тема: светлая, тёмная, как в системе (ADR 0074)');
    const bgNow = () => ui(`getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()`);
    nativeTheme.themeSource = 'light';
    await wait(300);
    const lightBg = await bgNow();
    if (process.env.MAI_SHOT) {
      win.webContents.invalidate();
      await wait(1000);
      fs.writeFileSync(process.env.MAI_SHOT, (await win.webContents.capturePage()).toPNG());
    }
    nativeTheme.themeSource = 'dark';
    await wait(300);
    const darkBg = await bgNow();
    check('светлая и тёмная палитры по prefers-color-scheme', lightBg === '#f6f7fb' && darkBg === '#0f1117', `${lightBg} ${darkBg}`);
    await ui(`document.querySelector('#settings-btn').click()`);
    await wait(500);
    const themeOptions = await ui(`(() => { const t = document.querySelector('.theme-select'); const v = [...t.options].map((o) => o.value).join(); t.value = 'system'; [...document.querySelectorAll('.modal button')].find((b) => b.textContent === 'Сохранить').click(); return v; })()`);
    await wait(400);
    check('настройка «Тема» сохраняется', themeOptions === 'dark,light,system' && savedSettings.at(-1)?.theme === 'system', `${themeOptions} ${savedSettings.at(-1)?.theme}`);
    check('поле «Модель для Плана» сохраняется', savedSettings.at(-1)?.planModel === '', JSON.stringify(savedSettings.at(-1)?.planModel));
    const ns = savedSettings.at(-1)?.notifications;
    check('уведомления: по умолчанию все виды на рабочем столе, каналов нет', ns?.enabled === true && ns.desktop.length === 6 && Array.isArray(ns.channels) && ns.channels.length === 0, JSON.stringify(ns));
    // Канал Telegram: добавить, заполнить, сохранить; у MAX — поля бота и адресата.
    await ui(`document.querySelector('#settings-btn').click()`);
    await wait(500);
    const chanFields = await ui(`(() => {
      document.querySelector('.channel-add').click();
      const row = document.querySelector('.notify-channel:last-child');
      const typeSel = row.querySelector('.channel-type');
      const types = [...typeSel.options].map((o) => o.value).join();
      typeSel.value = 'max';
      typeSel.dispatchEvent(new Event('change'));
      const maxFields = [...row.querySelectorAll('[data-field]')].map((i) => i.dataset.field).join();
      typeSel.value = 'telegram';
      typeSel.dispatchEvent(new Event('change'));
      row.querySelector('[data-field=token]').value = '123:ABC';
      row.querySelector('[data-field=chatId]').value = '-100500';
      [...document.querySelectorAll('.modal button')].find((b) => b.textContent === 'Сохранить').click();
      return { types, maxFields };
    })()`);
    await wait(400);
    const savedChan = savedSettings.at(-1)?.notifications?.channels?.[0];
    check('каналы: Telegram, MAX, WhatsApp, Rocket.Chat, webhook; у MAX — токен, адресат, адрес API', chanFields.types === 'telegram,max,whatsapp,rocketchat,webhook' && chanFields.maxFields === 'token,chatId,target,apiBase', JSON.stringify(chanFields));
    check('канал Telegram сохраняется с токеном, chat_id и событиями', savedChan?.type === 'telegram' && savedChan.token === '123:ABC' && savedChan.chatId === '-100500' && savedChan.kinds.join() === 'done,error,scheduled' && savedChan.enabled === true, JSON.stringify(savedChan));
}

/** [45] Статусная строка, !команда, доступность (ADR 0074) */
async function section45(shared) {
  const { chatStarts, check, directCalls, savedSettings, ui, wait } = shared;
    console.log('\n[45] Статусная строка, !команда, доступность (ADR 0074)');
    await wait(300);
    await ui(`document.querySelector('.modal-backdrop .x')?.click()`);
    await wait(300);
    const status = await ui(`(() => { const s = document.querySelector('#statusline'); return { role: s.getAttribute('role'), text: s.textContent, branch: Boolean(s.querySelector('.status-branch')), mode: Boolean(s.querySelector('.status-mode')) }; })()`);
    check('статусная строка: модель · режим · ветка, role=status', status.role === 'status' && /⎇ dev/.test(status.text) && status.mode, JSON.stringify(status));
    await ui(`document.querySelector('#settings-btn').click()`);
    await wait(500);
    await ui(`(() => { document.querySelector('.statusline-item[data-item=context]').checked = true; document.querySelector('.statusline-item[data-item=cost]').checked = false; [...document.querySelectorAll('.modal button')].find((b) => b.textContent === 'Сохранить').click(); })()`);
    await wait(400);
    check('состав строки сохраняется', JSON.stringify(savedSettings.at(-1)?.statusLine) === JSON.stringify(['model', 'mode', 'branch', 'context']), JSON.stringify(savedSettings.at(-1)?.statusLine));
    await ui(`(() => { const i = document.querySelector('#input'); i.value = '!npm test'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()`);
    await wait(500);
    check('!команда уходит в main без модели', directCalls.length === 1 && directCalls[0].command === 'npm test' && chatStarts.every((c) => c.text !== '!npm test'), JSON.stringify(directCalls));
    await ui(`(() => { const i = document.querySelector('#input'); i.value = ''; })()`);
    // Окно: dialog с подписью, фокус внутри, Esc закрывает и возвращает фокус.
    await ui(`document.querySelector('#settings-btn').focus(); document.querySelector('#settings-btn').click()`);
    await wait(500);
    const dlg = await ui(`(() => { const m = document.querySelector('.modal'); const id = m.getAttribute('aria-labelledby'); return { role: m.getAttribute('role'), modal: m.getAttribute('aria-modal'), title: document.getElementById(id)?.textContent, inside: m.contains(document.activeElement) }; })()`);
    check('окно — role=dialog, aria-modal, подпись, фокус внутри', dlg.role === 'dialog' && dlg.modal === 'true' && dlg.title === 'Настройки' && dlg.inside, JSON.stringify(dlg));
    await ui(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await wait(200);
    const after = await ui(`({ open: Boolean(document.querySelector('.modal-backdrop')), focus: document.activeElement?.id })`);
    check('Esc закрывает окно, фокус возвращается на кнопку', !after.open && after.focus === 'settings-btn', JSON.stringify(after));
    const labels = await ui(`['settings-btn', 'attach', 'send', 'stop'].every((id) => document.getElementById(id)?.getAttribute('aria-label'))`);
    check('кнопки-значки подписаны для читалок экрана', labels === true);
}

/** [47] «Запомнить?» после прогона (F4, ADR 0084) */
async function section47(shared) {
  const { check, memoryAppends, ui, wait, win } = shared;
    console.log('\n[47] «Запомнить?» после прогона (F4, ADR 0084)');
    const curSession = await ui(`document.querySelector('.session.active')?.textContent ? 'test-session' : ''`);
    win.webContents.send('chat:event', { type: 'memory:suggest', sessionId: 'test-session', text: 'Тесты запускай через npm test -- --watch=false' });
    await wait(300);
    const memBar = await ui(`document.querySelector('.memory-suggest')?.textContent || ''`);
    check('плашка «Запомнить?» с уроком и тремя кнопками', /Запомнить: «Тесты запускай через npm test/.test(memBar) && /В проект/.test(memBar) && /Глобально/.test(memBar) && /Нет/.test(memBar), `${curSession} ${memBar}`);
    const before = memoryAppends.length;
    await ui(`document.querySelector('.memory-suggest-project').click()`);
    await wait(300);
    check('«В проект» — в память проекта, плашка уходит', memoryAppends.length === before + 1 && memoryAppends.at(-1).scope === 'project' && /npm test/.test(memoryAppends.at(-1).text) && (await ui(`!document.querySelector('.memory-suggest')`)), JSON.stringify(memoryAppends.at(-1)));
    win.webContents.send('chat:event', { type: 'memory:suggest', sessionId: 'другой-чат', text: 'x' });
    await wait(200);
    check('урок чужого чата не показывается', await ui(`!document.querySelector('.memory-suggest')`));
}

/** [46] Git: /pr, /security-review, /worktree (ADR 0076) */
async function section46(shared) {
  const { check, slash, ui, wait, wtCalls } = shared;
    console.log('\n[46] Git: /pr, /security-review, /worktree (ADR 0076)');
    const sec = await slash('/security-review 7');
    check('/security-review 7: gh pr diff, только чтение, путь атаки и уверенность', /gh pr diff 7/.test(sec?.text) && /файлы не меняй/.test(sec?.text) && /путь атаки/.test(sec?.text) && /уверенность/.test(sec?.text), sec?.text?.slice(0, 200));
    const pr = await slash('/pr для релиза');
    check('/pr: шаблон репозитория, не пушить в защищённую, без merge', /pull_request_template/.test(pr?.text) && /в защищённую ветку не пушь/.test(pr?.text) && /Не мерджи PR/.test(pr?.text) && /для релиза/.test(pr?.text), pr?.text?.slice(0, 200));
    const ship = await slash('/ship MAI-42');
    check('/ship: проверки до push, коммит отдельной командой (атрибуция), Draft, без merge (E3.C1)', /Красное не пушь/.test(ship?.text) && /не склеивай через && или ;/.test(ship?.text) && /glab mr create --draft/.test(ship?.text) && /gh pr create --draft/.test(ship?.text) && /Draft не снимай/.test(ship?.text) && /to-mr/.test(ship?.text) && /MAI-42/.test(ship?.text) && ship?.displayText === '/ship MAI-42', ship?.text?.slice(0, 300));
    await ui(`(() => { const i = document.querySelector('#input'); i.value = '/worktree'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()`);
    await wait(500);
    const wtRows = await ui(`[...document.querySelectorAll('.worktree-row')].map((r) => r.querySelector('b').textContent + ':' + Boolean(r.querySelector('.worktree-remove'))).join('|')`);
    check('/worktree: основная папка и копии, убрать — только копию', wtRows === 'основная папка:false|mai/wt-fix:true', wtRows);
    await ui(`(() => { document.querySelector('.worktree-name').value = 'new task'; document.querySelector('.worktree-create').click(); })()`);
    await wait(600);
    check('«Создать и открыть» — новая копия, чат в ней', wtCalls.some((c) => c.type === 'create' && c.name === 'new task'), JSON.stringify(wtCalls));
    await ui(`(() => { const i = document.querySelector('#input'); i.value = ''; })()`);
}

/** [48] Агент схем: diff и «Применить» (F10, ADR 0086) */
async function section48(shared) {
  const { BrowserWindow, check, diagramApplies, path, renderCalls, root, wait } = shared;
    console.log('\n[48] Агент схем: diff и «Применить» (F10, ADR 0086)');
    const arch = new BrowserWindow({ show: false, width: 1300, height: 900, webPreferences: { preload: path.join(root, 'electron', 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
    await arch.loadFile(path.join(root, 'renderer', 'board.html'), { query: { board: 'architecture' } });
    await wait(1500);
    const archUi = (code) => arch.webContents.executeJavaScript(code);
    const pumlShown = await archUi(`document.querySelector('#diagram .puml-svg')?.textContent || ''`);
    check('схема архитектуры — SVG из PlantUML (ADR 0127), без mermaid', /PUML-OK/.test(pumlShown) && renderCalls.some((c) => /@startuml/.test(c.text) && c.format === 'svg') && !(await archUi(`Boolean(window.mermaid) || Boolean(document.querySelector('script[src*=mermaid]'))`)), pumlShown + JSON.stringify(renderCalls.slice(0, 1)));
    await archUi(`(() => { const i = document.querySelector('#diagram-agent-input'); i.value = 'добавь Redis'; document.querySelector('[data-act=diagram-agent-send]').click(); })()`);
    await wait(600);
    const prop = await archUi(`(() => { const p = document.querySelector('.diagram-proposal'); return p ? { text: p.textContent, add: Boolean(p.querySelector('.diff-add')), apply: Boolean(p.querySelector('[data-act=diagram-apply]')) } : null; })()`);
    check('ответ агента — предложение с diff и кнопками, модель не тронута', prop && /\+1 −0/.test(prop.text) && prop.add && prop.apply && diagramApplies.length === 0, JSON.stringify(prop));
    await archUi(`document.querySelector('[data-act=diagram-apply]').click()`);
    await wait(500);
    const archAfter = await archUi(`document.querySelector('.diagram-proposal')?.textContent || ''`);
    check('«Применить» — запись с отпечатком базы, статус «применено»', diagramApplies.length === 1 && diagramApplies[0].baseHash === 'h1' && /redis/.test(JSON.stringify(diagramApplies[0].proposal)) && /применено/.test(archAfter) && !(await archUi(`Boolean(document.querySelector('[data-act=diagram-apply]'))`)), JSON.stringify(diagramApplies));
    arch.destroy();
}

/** [49] Автосинхронизация хранилища (F12, ADR 0087) */
async function section49(shared) {
  const { BrowserWindow, check, path, root, savedSettings, syncNowCalls, wait } = shared;
    console.log('\n[49] Автосинхронизация хранилища (F12, ADR 0087)');
    const store = new BrowserWindow({ show: false, width: 1300, height: 900, webPreferences: { preload: path.join(root, 'electron', 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
    await store.loadFile(path.join(root, 'renderer', 'board.html'), { query: { board: 'storage' } });
    await wait(1200);
    const storeUi = (code) => store.webContents.executeJavaScript(code);
    await storeUi(`document.querySelector('[data-act=storage-tab][data-tab=infra]')?.click()`);
    await wait(600);
    const manual = await storeUi(`document.querySelector('.auto-sync-status')?.textContent || ''`);
    check('по умолчанию выключено — «вручную»', /вручную/.test(manual) && !(await storeUi(`document.querySelector('#infra-auto-sync').checked`)), manual);
    const syncSavedFrom = savedSettings.length;
    await storeUi(`document.querySelector('#infra-auto-sync').click()`);
    await wait(900);
    check('флажок сохраняет infra.autoSync', savedSettings.slice(syncSavedFrom).some((p) => p.infra?.autoSync === true), JSON.stringify(savedSettings.slice(syncSavedFrom)));
    const line = await storeUi(`document.querySelector('.auto-sync-status')?.textContent || ''`);
    check('состояние очереди: повтор, правок, ошибка', /ошибка, повтор/.test(line) && /правок в очереди: 2/.test(line) && /connection refused/.test(line), line);
    await storeUi(`document.querySelector('[data-act=infra-sync-now]').click()`);
    await wait(500);
    const synced = await storeUi(`document.querySelector('.auto-sync-status')?.textContent || ''`);
    check('«Синхронизировать сейчас» — прогон и «синхронизировано»', syncNowCalls.length === 1 && /синхронизировано/.test(synced), synced);
  return { store, storeUi };
}

/** [49a] Доска «Качество»: использование навыков (E1.12) */
async function section49a(shared) {
  const { BrowserWindow, check, path, root, skillUsageCalls, wait } = shared;
    console.log('\n[49a] Доска «Качество»: использование навыков (E1.12)');
    const qual = new BrowserWindow({ show: false, width: 1300, height: 900, webPreferences: { preload: path.join(root, 'electron', 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
    await qual.loadFile(path.join(root, 'renderer', 'board.html'), { query: { board: 'quality' } });
    await wait(1200);
    const qualText = await qual.webContents.executeJavaScript(`document.querySelector('.skill-usage')?.innerText || ''`);
    check('карточка «Навыки за 30 дней»: использовались, без использования, не найдены', /Навыки за 30 дней/.test(qualText) && /агент: 5 · вручную: 2 · чатов: 4/.test(qualText) && /Без использования: grilling, to-mr/.test(qualText) && /нет в каталоге/.test(qualText), qualText);
    check('запрос за 30 дней по папке проекта', skillUsageCalls.some((p) => p.days === 30), JSON.stringify(skillUsageCalls));
    qual.destroy();
}

/** [50] Repowise: MCP-сервер и перезапуск (F13, ADR 0088) */
async function section50(shared) {
  const { check, store, storeUi, wait } = shared;
    console.log('\n[50] Repowise: MCP-сервер и перезапуск (F13, ADR 0088)');
    await storeUi(`document.querySelector('[data-act=storage-tab][data-tab=repowise]')?.click()`);
    await wait(700);
    const rwCard = await storeUi(`document.querySelector('.repowise-mcp')?.textContent.replace(/\\s+/g, ' ') || ''`);
    check('карточка MCP: отвечает, перезапусков и причина', /отвечает/.test(rwCard) && /перезапусков: 1/.test(rwCard) && /таймаут ask/.test(rwCard), rwCard);
    await storeUi(`document.querySelector('[data-act=repowise-restart]').click()`);
    await wait(700);
    const rwCard2 = await storeUi(`document.querySelector('.repowise-mcp')?.textContent || ''`);
    check('«Перезапустить» — вызов и обновлённый счётчик', shared.rwRestarts === 2 && /перезапусков: 2/.test(rwCard2), rwCard2);
    store.destroy();
}

/** [51] Multica: статусы обратно в tasks.md (F14, ADR 0089) */
async function section51(shared) {
  const { check, externalOpens, multicaLinks, multicaProjectCalls, multicaPulls, multicaTargets, ui, wait } = shared;
    console.log('\n[51] Multica: статусы обратно в tasks.md (F14, ADR 0089)');
    await ui(`document.querySelector('[data-panel=multica]').click()`);
    await wait(700);
    const pullBtn = await ui(`Boolean(document.querySelector('.modal-backdrop .multica-pull'))`);
    check('в панели Multica — «Статусы → tasks.md»', pullBtn);
    check('в панели Multica — «Состав из профиля» (E2.4)', await ui(`document.querySelector('.modal-backdrop .multica-roster')?.textContent === 'Состав из профиля'`));
    await ui(`document.querySelector('.modal-backdrop .multica-pull').click()`);
    await wait(500);
    const pullToasts = await ui(`[...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' | ')`);
    check('вызов с папкой проекта и отчёт: отмечено, отменено', multicaPulls.length === 1 && multicaPulls[0] && /отмечено 1/.test(pullToasts) && /Отменены в Multica/.test(pullToasts), `${JSON.stringify(multicaPulls)} ${pullToasts}`);
    const wsState = await ui(`(() => { const ws = document.querySelector('.modal-backdrop .multica-ws'); const pr = document.querySelector('.modal-backdrop .multica-project'); return { ws: ws?.value, wsCount: ws?.options.length, prOptions: [...(pr?.options || [])].map((o) => o.value).join(',') }; })()`);
    check('Multica: workspace проекта выбран, проекты workspace загружены (E2.3)', wsState.ws === 'ws-team' && wsState.wsCount === 3 && wsState.prOptions === ',pr-mai' && multicaProjectCalls.includes('ws-team'), JSON.stringify(wsState));
    await ui(`(() => { const pr = document.querySelector('.modal-backdrop .multica-project'); pr.value = 'pr-mai'; document.querySelector('.modal-backdrop .multica-save-target').click(); })()`);
    await wait(400);
    const savedToasts = await ui(`[...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' | ')`);
    check('«Сохранить для проекта»: workspace, проект, scope project и подсказка про git', multicaTargets.length === 1 && multicaTargets[0].workspaceId === 'ws-team' && multicaTargets[0].projectId === 'pr-mai' && multicaTargets[0].scope === 'project' && multicaTargets[0].projectDir && /закоммитьте/.test(savedToasts), `${JSON.stringify(multicaTargets)} ${savedToasts}`);
    await ui(`(() => { const ws = document.querySelector('.modal-backdrop .multica-ws'); ws.value = 'ws-own'; ws.dispatchEvent(new Event('change')); })()`);
    await wait(400);
    const ownProjects = await ui(`[...document.querySelector('.modal-backdrop .multica-project').options].map((o) => o.value).join(',')`);
    check('смена workspace перезагружает проекты', ownProjects === '' && multicaProjectCalls.includes('ws-own'), ownProjects);
    // Ссылка на проект в Web UI (ADR 0143): slug workspace, а не UUID в пути.
    check('в панели Multica — «Открыть проект»', await ui(`document.querySelector('.modal-backdrop .multica-open-project')?.textContent === 'Открыть проект'`));
    await ui(`document.querySelector('.modal-backdrop .multica-open-project').click()`);
    await wait(400);
    check('«Открыть проект»: ссылка собрана и открыта в браузере', multicaLinks.length === 1 && multicaLinks[0] && externalOpens.includes('http://127.0.0.1:13000/mai-code/projects/pr-mai'), `${JSON.stringify(multicaLinks)} ${JSON.stringify(externalOpens)}`);
    await ui(`document.querySelector('.modal-backdrop .multica-open-project').click()`);
    await wait(400);
    const linkErr = await ui(`[...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' | ')`);
    check('без slug — понятная ошибка, браузер не открывается', /slug workspace/.test(linkErr) && externalOpens.length === 1, linkErr);
    await ui(`document.querySelector('.modal-backdrop .x')?.click()`);
    await ui(`document.querySelector('#auth-btn')?.click()`);
    await wait(500);
    const teamLine = await ui(`document.querySelector('.modal-backdrop .auth-team')?.textContent || ''`);
    check('«Доступ»: профиль команды от организации — каталоги, MCP, AGENTS.md, workspace (E2.2)', teamLine.includes('Профиль команды «acme-team» (задан организацией): каталоги mai-team, MCP docs, AGENTS.md команды, workspace Multica ws-team'), teamLine);
    await ui(`document.querySelector('.modal-backdrop .x')?.click()`);
    await wait(200);
    await ui(`document.querySelector('[data-panel=multica]').click()`);
    await wait(600);
    await ui(`document.querySelector('.modal-backdrop .x')?.click()`);
}

/** [52] Калибратор архитектуры и PRD (F15, ADR 0090) */
async function section52(shared) {
  const { BrowserWindow, check, path, root, wait } = shared;
    console.log('\n[52] Калибратор архитектуры и PRD (F15, ADR 0090)');
    const cal = new BrowserWindow({ show: false, width: 1300, height: 900, webPreferences: { preload: path.join(root, 'electron', 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
    await cal.loadFile(path.join(root, 'renderer', 'board.html'), { query: { board: 'architecture' } });
    await wait(1200);
    const calUi = (code) => cal.webContents.executeJavaScript(code);
    await calUi(`document.querySelector('[data-act=arch-tab][data-tab=calibration]').click()`);
    await wait(500);
    const calPrev = await calUi(`document.querySelector('.calibration')?.textContent || ''`);
    check('вкладка «Калибровка» — прошлый отчёт из артефакта', /Прошлый отчёт/.test(calPrev) && /Нет SSO/.test(calPrev), calPrev.slice(0, 200));
    await calUi(`document.querySelector('[data-act=calibrate]').click()`);
    await wait(600);
    const calErr = await calUi(`(() => { const e = document.querySelector('.calibration-error'); return e ? { text: e.textContent, retry: Boolean(e.querySelector('[data-act=calibrate]')), log: document.querySelector('.calibration-log')?.open } : null; })()`);
    check('ошибка — сообщение, «Повторить» и открытый журнал, отчёт на месте', calErr && /180 с/.test(calErr.text) && calErr.retry && calErr.log && /Нет SSO/.test(await calUi(`document.querySelector('.calibration').textContent`)), JSON.stringify(calErr));
    await calUi(`document.querySelector('.calibration-error [data-act=calibrate]').click()`);
    await wait(600);
    const calOk = await calUi(`(() => ({ rows: document.querySelectorAll('.calibration-row').length, diff: document.querySelector('.calibration-diff')?.textContent || '', fresh: [...document.querySelectorAll('.calibration-row')].filter((r) => /новое/.test(r.textContent)).length, tab: document.querySelector('[data-tab=calibration]').textContent, gone: document.querySelector('.calibration').textContent.includes('Ушли: Кто админ') }))()`);
    check('повтор — таблица находок, сравнение и «новое»', calOk.rows === 2 && /новых 1/.test(calOk.diff) && /ушло 1/.test(calOk.diff) && calOk.fresh === 1 && /Калибровка · 2/.test(calOk.tab) && calOk.gone, JSON.stringify(calOk));
    cal.destroy();
}

/** [53] «Проект в отдельной папке» вместо «песочницы» (F16, ADR 0091) */
async function section53(shared) {
  const { ui } = shared;
    console.log('\n[53] «Проект в отдельной папке» вместо «песочницы» (F16, ADR 0091)');
    const names = await ui(`({ btn: document.querySelector('#new-project-btn').title, docker: document.querySelector('[data-panel=sandbox]').textContent.trim() })`);
  return { names };
}

/** @param {object} shared окно, заглушки и журналы вызовов из scripts/test-ui.mjs */
export async function run(shared) {
  for (const section of [section39, section40, section41, section42, section43, section44, section45, section47, section46, section48, section49, section49a, section50, section51, section52, section53]) Object.assign(shared, (await section(shared)) || {});
}
