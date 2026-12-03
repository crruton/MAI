/**
 * UI-тест, набор 2: разделы [11]–[16] (R5.4). Запускается из scripts/test-ui.mjs в общем
 * окне и с общими заглушками IPC; разделы идут по порядку и опираются на состояние окна после
 * предыдущих. Каждый раздел — своя функция; общее между разделами — в `shared`.
 */

/** [11] Панель «Память»: действия версий */
async function section11(shared) {
  const { check, memoryCalls, win } = shared;
    console.log('\n[11] Панель «Память»: действия версий');
    const memoryActions = await win.webContents.executeJavaScript(`(async () => {
      const body = document.querySelector('.modal-body');
      const items = [...body.querySelectorAll('.list-item')];
      const first = items[0];
      const showBtn = [...first.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Показать');
      showBtn.click();
      await new Promise((r) => setTimeout(r, 400));
      const areaAfterShow = body.querySelectorAll('textarea')[0].value;
      const globalBtn = [...body.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Версии глобальной');
      globalBtn.click();
      await new Promise((r) => setTimeout(r, 300));
      const emptyHint = body.innerText.includes('Версий пока нет');
      const projectBtn = [...body.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Версии проекта');
      projectBtn.click();
      await new Promise((r) => setTimeout(r, 300));
      const backItems = body.querySelectorAll('.list-item').length;
      return { areaAfterShow, emptyHint, backItems };
    })()`);
    check('«Показать» загрузило текст версии в поле', memoryActions.areaAfterShow === 'текст версии 2', memoryActions.areaAfterShow);
    check('пустая история глобальной объяснена', memoryActions.emptyHint === true, JSON.stringify(memoryActions));
    check('переключение обратно на проект работает', memoryActions.backItems === 2, String(memoryActions.backItems));

    const memorySave = await win.webContents.executeJavaScript(`(async () => {
      const foot = document.querySelector('.modal-foot');
      const save = [...foot.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Сохранить');
      save.click();
      await new Promise((r) => setTimeout(r, 500));
      return { stillOpen: Boolean(document.querySelector('.modal-body')) };
    })()`);
    check('сохранение не закрывает окно (история обновляется)', memorySave.stillOpen === true);
    check('сохранение вызвало memory:save для проекта', memoryCalls.some((c) => c.channel === 'save' && c.scope === 'project'), JSON.stringify(memoryCalls));
    check('сохранение вызвало memory:save для глобальной', memoryCalls.some((c) => c.channel === 'save' && c.scope === 'global'), JSON.stringify(memoryCalls));
    check('«Показать» вызвало memory:version', memoryCalls.some((c) => c.channel === 'version' && c.version === 2), JSON.stringify(memoryCalls));
    check('сохранение передало projectDir', memoryCalls.filter((c) => c.channel === 'save').every((c) => Boolean(c.projectDir)), JSON.stringify(memoryCalls));
}

/** [12] Индикатор суммарного размера вложений */
async function section12(shared) {
  const { check, win } = shared;
    console.log('\n[12] Индикатор суммарного размера вложений');
    const attachTotal = await win.webContents.executeJavaScript(`(() => {
      const box = document.querySelector('#attachments');
      if (!box) return { found: false };
      // Пустое состояние: блок скрыт, индикатора нет.
      return {
        found: true,
        hiddenWhenEmpty: box.hidden === true,
        totalWhenEmpty: box.querySelectorAll('.attachment-total').length,
      };
    })()`);
    check('блок вложений найден', attachTotal.found === true);
    check('пустой блок вложений скрыт', attachTotal.hiddenWhenEmpty === true, JSON.stringify(attachTotal));
    check('без вложений индикатора нет', attachTotal.totalWhenEmpty === 0, JSON.stringify(attachTotal));
}

/** [13] Меню «Скачать» у ответа и у чата */
async function section13(shared) {
  const { check, exportCalls, win } = shared;
    console.log('\n[13] Меню «Скачать» у ответа и у чата');
    // Загружаем сессию с ответом агента: так меню рисуется настоящим кодом.
    const exportUi = await win.webContents.executeJavaScript(`(async () => {
      const chatBtn = document.querySelector("#export-chat");
      const sessions = document.querySelectorAll("#sessions .session");
      if (sessions.length) sessions[0].click();
      await new Promise((r) => setTimeout(r, 600));
      const host = document.querySelector("#messages");
      const menu = host.querySelector(".msg-export");
      const buttons = menu ? [...menu.querySelectorAll("button")].map((b) => b.textContent.trim()) : [];
      return {
        chatBtn: Boolean(chatBtn),
        chatBtnText: chatBtn ? chatBtn.textContent.trim() : "",
        sessions: sessions.length,
        menuFound: Boolean(menu),
        buttons,
        headFound: Boolean(host.querySelector(".msg-head")),
        assistantCount: host.querySelectorAll(".msg-assistant").length,
      };
    })()`);
    check('кнопка «Скачать чат» есть', exportUi.chatBtn === true);
    check('подпись кнопки чата', exportUi.chatBtnText.includes('Скачать'), exportUi.chatBtnText);
    check('сессия с ответом загрузилась', exportUi.assistantCount > 0, JSON.stringify(exportUi));
    check('меню у ответа отрисовано', exportUi.menuFound === true, JSON.stringify(exportUi));
    check('четыре формата в меню', exportUi.buttons.length === 4, JSON.stringify(exportUi.buttons));
    check('форматы MD, TXT, DOCX, XLSX', ['MD', 'TXT', 'DOCX', 'XLSX'].every((f) => exportUi.buttons.includes(f)), JSON.stringify(exportUi.buttons));
    check('имя модели и меню в одной строке', exportUi.headFound === true);

    // Клик по формату должен вызвать IPC с нужным форматом и текстом ответа.
    const exportClick = await win.webContents.executeJavaScript(`(async () => {
      const menu = document.querySelector("#messages .msg-export");
      if (!menu) return { clicked: false };
      const docx = [...menu.querySelectorAll("button")].find((b) => b.textContent.trim() === "DOCX");
      if (!docx) return { clicked: false };
      docx.click();
      await new Promise((r) => setTimeout(r, 400));
      return { clicked: true, label: docx.textContent.trim() };
    })()`);
    check('клик по DOCX выполнен', exportClick.clicked === true, JSON.stringify(exportClick));
    check('IPC export:message вызван', exportCalls.some((c) => c.channel === 'message'), JSON.stringify(exportCalls));
    check('формат передан верно', exportCalls.some((c) => c.channel === 'message' && c.format === 'docx'), JSON.stringify(exportCalls));
    check('текст ответа передан', exportCalls.some((c) => c.channel === 'message' && String(c.markdown || '').includes('Отчёт')), JSON.stringify(exportCalls));

    // Кнопка «Скачать чат» открывает меню выбора формата.
    const chatMenu = await win.webContents.executeJavaScript(`(async () => {
      const btn = document.querySelector("#export-chat");
      btn.click();
      await new Promise((r) => setTimeout(r, 300));
      const picker = document.querySelector(".export-picker");
      const items = picker ? [...picker.querySelectorAll("button")].map((b) => b.textContent.trim()) : [];
      return { found: Boolean(picker), items };
    })()`);
    check('меню форматов чата открылось', chatMenu.found === true, JSON.stringify(chatMenu));
    check('меню чата: четыре формата и файл чата MAI', chatMenu.items.length === 5 && chatMenu.items[4].startsWith('Файл чата MAI'), JSON.stringify(chatMenu.items));

    const chatPick = await win.webContents.executeJavaScript(`(async () => {
      const picker = document.querySelector(".export-picker");
      const md = picker ? [...picker.querySelectorAll("button")].find((b) => b.textContent.trim() === "Markdown") : null;
      if (!md) return { picked: false };
      md.click();
      await new Promise((r) => setTimeout(r, 400));
      return { picked: true, pickerGone: !document.querySelector(".export-picker") };
    })()`);
    check('формат чата выбран', chatPick.picked === true, JSON.stringify(chatPick));
    check('меню закрылось после выбора', chatPick.pickerGone === true, JSON.stringify(chatPick));
    check('IPC export:chat вызван', exportCalls.some((c) => c.channel === 'chat'), JSON.stringify(exportCalls));
    check('чат передан списком сообщений', exportCalls.some((c) => c.channel === 'chat' && Array.isArray(c.messages) && c.messages.length >= 2), JSON.stringify(exportCalls));
}

/** [14] Запрос разрешения: рекомендованный ответ и правила (ADR 0027) */
async function section14(shared) {
  const { approvals, check, win } = shared;
    console.log('\n[14] Запрос разрешения: рекомендованный ответ и правила (ADR 0027)');
    win.webContents.send('chat:event', {
      type: 'approval',
      id: 'appr-1',
      tool: 'run_shell',
      name: 'run_shell',
      cls: 'exec',
      summary: 'git push origin dev',
      risk: 'high',
      why: 'необратимая операция git',
      recommended: 'deny',
      suggestions: ['run_shell(git push*)'],
    });
    await new Promise((r) => setTimeout(r, 400));
    const modal1 = await win.webContents.executeJavaScript(`(() => {
      const m = document.querySelector('.approval-card');
      if (!m) return { found: false };
      const rec = m.querySelector('.approve-option.recommended');
      return {
        found: true,
        recommended: rec?.textContent || '',
        focused: document.activeElement === rec,
        risk: m.querySelector('.risk-badge')?.className || '',
        options: [...m.querySelectorAll('.approve-option')].map((b) => b.textContent),
      };
    })()`);
    check('модалка запроса открыта', modal1.found === true, JSON.stringify(modal1));
    check('высокий риск: рекомендовано «Нет»', /Нет/.test(modal1.recommended) && /Рекомендуется/.test(modal1.recommended), JSON.stringify(modal1));
    check('рекомендованная кнопка в фокусе', modal1.focused === true, JSON.stringify(modal1));
    check('бейдж высокого риска', /risk-high/.test(modal1.risk), modal1.risk);
    check('три варианта ответа', modal1.options.length === 3, JSON.stringify(modal1.options));
    check('вариант 2 показывает правило', modal1.options.some((t) => t.includes('run_shell(git push*)')), JSON.stringify(modal1.options));
    const scopes = await win.webContents.executeJavaScript(`[...document.querySelectorAll('.approval-card .approve-scope option')].map((o) => o.value)`);
    check('запомнить: чат, проект (только у меня), все чаты', scopes.join(',') === 'session,local,global', JSON.stringify(scopes));

    await win.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true }))`);
    await new Promise((r) => setTimeout(r, 300));
    const a1 = approvals.find((a) => a.id === 'appr-1');
    check('клавиша 2: разрешено с правилом на чат', a1?.allow === true && a1?.remember === 'session' && a1?.rules?.[0] === 'run_shell(git push*)', JSON.stringify(a1));

    win.webContents.send('chat:event', {
      type: 'approval',
      id: 'appr-2',
      tool: 'write_file',
      cls: 'write',
      summary: 'Записать файл ../a.js',
      risk: 'medium',
      why: 'файл вне папки проекта',
      decisionSource: 'classifier',
      recommended: 'allow',
      suggestions: [],
    });
    await new Promise((r) => setTimeout(r, 400));
    const modal2 = await win.webContents.executeJavaScript(`(() => {
      const m = document.querySelector('.approval-card');
      const rec = m?.querySelector('.approve-option.recommended');
      const area = m?.querySelector('.approve-feedback');
      if (area) area.value = 'сначала прочитай файл';
      return { recommended: rec?.textContent || '', options: m ? m.querySelectorAll('.approve-option').length : 0 };
    })()`);
    check('средний риск: рекомендовано «Да»', /^1Да/.test(modal2.recommended), JSON.stringify(modal2));
    check('без подсказки правила — два варианта', modal2.options === 2, JSON.stringify(modal2));
    const why2 = await win.webContents.executeJavaScript(`document.querySelector('.approval-card .approve-why')?.textContent || ''`);
    check('решение «Авто» видно в карточке', why2 === 'Авто спрашивает: файл вне папки проекта.', why2);
    await win.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: '3', bubbles: true }))`);
    await new Promise((r) => setTimeout(r, 300));
    const a2 = approvals.find((a) => a.id === 'appr-2');
    check('клавиша 3: отказ с пояснением', a2?.allow === false && a2?.feedback === 'сначала прочитай файл', JSON.stringify(a2));
    check('карточка запроса закрыта', await win.webContents.executeJavaScript(`!document.querySelector('.approval-card')`));
}

/** [14b] Запрос в ленте с diff и заголовки карточек инструментов (CC7.1–CC7.3) */
async function section14b(shared) {
  const { approvals, check, win } = shared;
    console.log('\n[14b] Запрос в ленте с diff и заголовки карточек инструментов (CC7.1–CC7.3)');
    win.webContents.send('chat:event', {
      type: 'approval',
      id: 'appr-3',
      tool: 'edit_file',
      cls: 'write',
      summary: 'Изменить файл src/a.js',
      risk: 'medium',
      recommended: 'allow',
      suggestions: ['write_file(src/**)', 'edit_file(src/**)'],
      diff: { added: 1, removed: 1, lines: [{ type: '@', text: '@@ строка 1 @@' }, { type: '-', text: 'old()' }, { type: '+', text: 'new()' }] },
    });
    await new Promise((r) => setTimeout(r, 400));
    const feedCard = await win.webContents.executeJavaScript(`(() => {
      const c = document.querySelector('.approval-card');
      return {
        found: Boolean(c),
        inFeed: Boolean(c?.closest('#messages')),
        modal: Boolean(c?.closest('.modal')),
        del: c?.querySelector('.diff-del .diff-text')?.textContent || '',
        add: c?.querySelector('.diff-add .diff-text')?.textContent || '',
        stats: c?.querySelector('.diff-stats')?.textContent || '',
      };
    })()`);
    check('запрос — карточкой в ленте, без модалки', feedCard.found && feedCard.inFeed && !feedCard.modal, JSON.stringify(feedCard));
    check('diff показан: было и стало', feedCard.del === 'old()' && feedCard.add === 'new()', JSON.stringify(feedCard));
    check('счётчики +1 −1', /\+1/.test(feedCard.stats) && /−1/.test(feedCard.stats), feedCard.stats);
    await win.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true }))`);
    await new Promise((r) => setTimeout(r, 300));
    check('клавиша 1 разрешила', approvals.find((x) => x.id === 'appr-3')?.allow === true);

    // Живые карточки рисуются через requestAnimationFrame, а в скрытом окне он не идёт:
    // результат приходит событием, отрисовку делает done.
    win.webContents.send('chat:event', { type: 'tool_result', id: 'tc-1', name: 'edit_file', ok: true, content: 'Изменено', diff: { added: 3, removed: 1, lines: [{ type: '+', text: 'x' }] } });
    win.webContents.send('chat:event', {
      type: 'done',
      messages: [
        { role: 'user', content: 'правь' },
        {
          role: 'assistant',
          content: null,
          tool_calls: [
            { id: 'tc-1', type: 'function', function: { name: 'edit_file', arguments: JSON.stringify({ path: 'src/deep/main.js', old_string: 'a', new_string: 'b' }) } },
            { id: 'tc-2', type: 'function', function: { name: 'run_shell', arguments: JSON.stringify({ command: 'npm test' }) } },
          ],
        },
      ],
    });
    await new Promise((r) => setTimeout(r, 400));
    const titles = await win.webContents.executeJavaScript(`[...document.querySelectorAll('.tool-head')].map((h) => h.querySelector('.tool-name').textContent + ' ' + h.querySelector('.tool-args').textContent)`);
    check('Edit с файлом и счётчиками', titles.some((t) => t === 'Edit deep/main.js +3 −1'), JSON.stringify(titles));
    check('Bash с командой', titles.some((t) => t === 'Bash npm test'), JSON.stringify(titles));
}

/** [15] Доверие к папке при выборе проекта (ADR 0028) */
async function section15(shared) {
  const { check, trustCalls, win } = shared;
    console.log('\n[15] Доверие к папке при выборе проекта (ADR 0028)');
    // С N9 смена папки — пункт меню кнопки проекта.
    await win.webContents.executeJavaScript(`document.querySelector('#project-btn').click(); document.querySelector('#project-pick').click()`);
    await new Promise((r) => setTimeout(r, 600));
    const trustModal = await win.webContents.executeJavaScript(`(() => {
      const m = document.querySelector('.trust-modal');
      if (!m) return { found: false };
      const rec = m.querySelector('.recommended');
      return {
        found: true,
        recommended: rec?.dataset.trust || '',
        focused: document.activeElement === rec,
        items: [...m.querySelectorAll('.trust-list li')].map((li) => li.textContent),
        badge: document.querySelector('#project-trust')?.textContent || '',
      };
    })()`);
    check('окно доверия открыто после выбора папки', trustModal.found === true, JSON.stringify(trustModal));
    check('при плагинах и MCP рекомендовано «Ограниченно»', trustModal.recommended === 'restricted', JSON.stringify(trustModal));
    check('рекомендованный ответ в фокусе', trustModal.focused === true);
    check('найденное перечислено', trustModal.items.some((t) => t.includes('плагины')) && trustModal.items.some((t) => t.includes('fs')), JSON.stringify(trustModal.items));
    check('значок «не доверена» у папки', trustModal.badge === 'не доверена', trustModal.badge);
    await win.webContents.executeJavaScript(`document.querySelector('.trust-modal [data-trust="restricted"]').click()`);
    await new Promise((r) => setTimeout(r, 400));
    check('решение сохранено через trust:set', trustCalls.some((c) => c.state === 'restricted'), JSON.stringify(trustCalls));
    check(
      'значок «ограниченно» у папки',
      (await win.webContents.executeJavaScript(`document.querySelector('#project-trust')?.textContent`)) === 'ограниченно',
    );
}

/** [16] Песочница, CSP и экранирование данных проекта (A2.5) */
async function section16(shared) {
  const { check, clipboardCalls, errors, loadBoards, path, root, win } = shared;
    console.log('\n[16] Песочница, CSP и экранирование данных проекта (A2.5)');
    const csp = await win.webContents.executeJavaScript(
      `document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content || ''`,
    );
    check('CSP задан в главном окне', /script-src 'self'/.test(csp) && /object-src 'none'/.test(csp), csp);
    const copied = await win.webContents.executeJavaScript(`window.mai.clipboard.writeText('скопировано').then(() => true)`);
    check('буфер обмена через main работает в песочнице', copied === true && clipboardCalls.includes('скопировано'), JSON.stringify(clipboardCalls));
    const crafted = loadBoards(root);
    crafted.delivery.tasks = [
      { id: 't1', title: 'задача', column: 'backlog', status: 'backlog', priority: '<img src=x id=pwned onerror="window.__pwned=1">' },
    ];
    shared.craftedBoards = crafted;
    await win.loadFile(path.join(root, 'renderer', 'board.html'), { query: { board: 'delivery' } });
    await new Promise((r) => setTimeout(r, 1200));
    const xss = await win.webContents.executeJavaScript(`(() => ({
      injected: Boolean(document.getElementById('pwned')),
      ran: window.__pwned === 1,
      text: document.body.innerText.includes('<img src=x'),
      csp: Boolean(document.querySelector('meta[http-equiv="Content-Security-Policy"]')),
    }))()`);
    check('разметка из boards.json не стала элементом', xss.injected === false, JSON.stringify(xss));
    check('скрипт из boards.json не выполнен', xss.ran === false);
    check('приоритет показан как текст', xss.text === true, JSON.stringify(xss));
    check('CSP задан в окне досок', xss.csp === true);
    shared.craftedBoards = null;
    const cspErrors = errors.filter((e) => /Content Security Policy|Refused to/i.test(e));
    check('нет нарушений CSP за весь прогон', cspErrors.length === 0, cspErrors.join(' | '));
}

/** @param {object} shared окно, заглушки и журналы вызовов из scripts/test-ui.mjs */
export async function run(shared) {
  for (const section of [section11, section12, section13, section14, section14b, section15, section16]) Object.assign(shared, (await section(shared)) || {});
}
