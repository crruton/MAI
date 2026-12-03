/**
 * UI-тест, набор 4: разделы [23a]–[38] (R5.4). Запускается из scripts/test-ui.mjs в общем
 * окне и с общими заглушками IPC; разделы идут по порядку и опираются на состояние окна после
 * предыдущих. Каждый раздел — своя функция; общее между разделами — в `shared`.
 */

/** [23a] /mr: статус MR MAI Ship в ленте (E3.C2) */
async function section23a(shared) {
  const { chatStarts, check, localFixCalls, win } = shared;
    console.log('\n[23a] /mr: статус MR MAI Ship в ленте (E3.C2)');
    await win.webContents.executeJavaScript(`(() => { const i = document.querySelector('#input'); i.value = '/mr'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()`);
    await new Promise((r) => setTimeout(r, 500));
    const shipFeedText = await win.webContents.executeJavaScript(`document.querySelector('.ship-feed')?.innerText || ''`);
    check("/mr: карточка MR в ленте", /!7/.test(shipFeedText) && /нужен человек/.test(shipFeedText) && /blocking/.test(shipFeedText) && /ещё не оценил/.test(shipFeedText), shipFeedText);
    win.webContents.send('chat:event', { type: 'done', messages: [{ role: 'user', content: 'сделай' }, { role: 'hook', event: 'Stop', content: '[Хук Stop, раунд 1] Работа не принята: тесты не запускались' }, { role: 'assistant', content: 'готово' }] });
    await new Promise((r) => setTimeout(r, 300));
    const feedKept = await win.webContents.executeJavaScript(`document.querySelectorAll('.ship-feed').length`);
    check('/mr: карточка не пропадает после ответа агента', feedKept === 1, String(feedKept));
    const fixBtns = await win.webContents.executeJavaScript(`[...document.querySelectorAll('.ship-feed .ship-fix-btn')].length`);
    check('/mr: «Починить здесь» — только у MR с красным CI или blocking-находкой и не на паузе (E3.B5)', fixBtns === 1, String(fixBtns));
    await win.webContents.executeJavaScript(`document.querySelector('.ship-feed .ship-fix-btn')?.click()`);
    await new Promise((r) => setTimeout(r, 400));
    const fixStart = chatStarts.find((c) => /^\/fix-ci !7/.test(c.displayText || ''));
    check('«Починить здесь»: задача по MR !7 уходит агенту в этот чат (E3.C3)', localFixCalls.some((c) => c.iid === 7) && fixStart && /Почини MR !7/.test(fixStart.text), JSON.stringify(chatStarts.slice(-1).map((c) => c.displayText)));
    check('/fix-ci: прогон помечен для trace MR (E3.G3)', fixStart?.ship === 'fix-ci' && chatStarts.filter((c) => !/^\/(fix-ci|ship)/.test(c.displayText || '')).every((c) => !c.ship), JSON.stringify(chatStarts.map((c) => c.ship || '')));
}

/** [24] Субагенты: /agents и карточка вызова (ADR 0036) */
async function section24(shared) {
  const { check, win } = shared;
    console.log('\n[24] Субагенты: /agents и карточка вызова (ADR 0036)');
    await win.webContents.executeJavaScript(`(() => { const i = document.querySelector('#input'); i.value = '/agents'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()`);
    await new Promise((r) => setTimeout(r, 400));
    const agentRows = await win.webContents.executeJavaScript(`[...document.querySelectorAll('.help-row')].map((r) => r.textContent)`);
    check('/agents показывает типы, источник и инструменты', agentRows.some((t) => t.includes('explore') && t.includes('read_file')) && agentRows.some((t) => t.includes('reviewer') && t.includes('проект') && t.includes('все инструменты')), JSON.stringify(agentRows));
    await win.webContents.executeJavaScript(`document.querySelector('.modal-backdrop .x')?.click()`);
    win.webContents.send('chat:event', { type: 'tool_result', id: 'ag-1', name: 'agent', ok: true, content: '[Субагент explore «найти конфиг»: шагов 2]\n\nнашёл' });
    win.webContents.send('chat:event', {
      type: 'done',
      messages: [
        { role: 'user', content: 'разберись' },
        { role: 'assistant', content: null, tool_calls: [{ id: 'ag-1', type: 'function', function: { name: 'agent', arguments: JSON.stringify({ type: 'explore', description: 'найти конфиг', prompt: 'найди' }) } }] },
      ],
    });
    await new Promise((r) => setTimeout(r, 300));
    const agentTitle = await win.webContents.executeJavaScript(`[...document.querySelectorAll('.tool-head')].map((h) => h.querySelector('.tool-name').textContent + ' ' + h.querySelector('.tool-args').textContent)`);
    check('карточка вызова: «Agent explore найти конфиг»', agentTitle.includes('Agent explore найти конфиг'), JSON.stringify(agentTitle));
}

/** [25] Пакеты: /packages, включение, установка (ADR 0037) */
async function section25(shared) {
  const { check, packageCalls, win } = shared;
    console.log('\n[25] Пакеты: /packages, включение, установка (ADR 0037)');
    await win.webContents.executeJavaScript(`(() => { const i = document.querySelector('#input'); i.value = '/packages'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()`);
    await new Promise((r) => setTimeout(r, 400));
    const pkgRow = await win.webContents.executeJavaScript(`document.querySelector('.package-row')?.textContent || ''`);
    check('пакет с версией, источником и содержимым', /review-kit 1\.2\.0/.test(pkgRow) && /глобальный/.test(pkgRow) && /исполняемый код/.test(pkgRow) && /команд: 2/.test(pkgRow), pkgRow);
    await win.webContents.executeJavaScript(`document.querySelector('.package-row input[type=checkbox]').click()`);
    await new Promise((r) => setTimeout(r, 300));
    check('флажок выключает пакет', packageCalls.some((c) => c.type === 'toggle' && c.name === 'review-kit' && c.enabled === false), JSON.stringify(packageCalls));
    await win.webContents.executeJavaScript(`(() => { const m = document.querySelector('.modal'); const i = m.querySelector('input.package-source'); i.value = 'https://example.com/git-kit.git'; m.querySelector('.package-install').click(); })()`);
    await new Promise((r) => setTimeout(r, 300));
    check('установка из git-URL уходит в main', packageCalls.some((c) => c.type === 'install' && c.from === 'https://example.com/git-kit.git'), JSON.stringify(packageCalls));
    await win.webContents.executeJavaScript(`document.querySelector('.modal-backdrop .x')?.click()`);
}

/** [26] Разрешения: /permissions, уровни, проверка вызова (ADR 0038) */
async function section26(shared) {
  const { check, permCalls, win } = shared;
    console.log('\n[26] Разрешения: /permissions, уровни, проверка вызова (ADR 0038)');
    await win.webContents.executeJavaScript(`(() => { const i = document.querySelector('#input'); i.value = '/permissions'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()`);
    await new Promise((r) => setTimeout(r, 400));
    const permRows = await win.webContents.executeJavaScript(`[...document.querySelectorAll('.perm-row')].map((r) => r.dataset.level + ':' + r.dataset.kind + ':' + r.querySelector('code').textContent)`);
    check('правила всех уровней в панели', ['managed:deny:run_shell(curl *)', 'global:allow:run_shell(npm test)', 'project:allow:run_shell(npm run lint)', 'local:allow:run_shell(make)'].every((r) => permRows.includes(r)), JSON.stringify(permRows));
    const permText = await win.webContents.executeJavaScript(`document.querySelector('.modal')?.textContent || ''`);
    check('файл организации и запрет «Без вопросов» показаны', /managed-settings\.json/.test(permText) && /Без вопросов» запрещён/.test(permText), permText.slice(0, 300));
    const removable = await win.webContents.executeJavaScript(`[...document.querySelectorAll('.perm-row')].filter((r) => r.querySelector('button')).map((r) => r.dataset.level)`);
    check('правила организации и проекта (git) не убираются из панели', !removable.includes('managed') && !removable.includes('project') && removable.includes('local'), JSON.stringify(removable));
    await win.webContents.executeJavaScript(`document.querySelector('.perm-row[data-level=local] button').click()`);
    await new Promise((r) => setTimeout(r, 300));
    check('«Убрать» уходит в main с уровнем local', permCalls.some((c) => c.type === 'rules' && c.scope === 'local' && c.remove?.[0] === 'run_shell(make)'), JSON.stringify(permCalls));
    const localLeft = await win.webContents.executeJavaScript(`document.querySelectorAll('.perm-row[data-level=local]').length`);
    check('список обновился после удаления', localLeft === 0, String(localLeft));
    await win.webContents.executeJavaScript(`(() => { const s = document.querySelector('.perm-subject'); s.value = 'curl https://x'; [...document.querySelectorAll('.modal button')].find((b) => b.textContent === 'Проверить').click(); })()`);
    await new Promise((r) => setTimeout(r, 300));
    const verdict = await win.webContents.executeJavaScript(`(() => { const v = document.querySelector('.perm-verdict'); return v.dataset.action + '|' + v.textContent; })()`);
    check('проверка показывает решение, правило и уровень', /^deny\|запрещено — правило run_shell\(curl \*\) \(организация\)/.test(verdict), verdict);
    check('проверка уходит с инструментом и командой', permCalls.some((c) => c.type === 'explain' && c.tool === 'run_shell' && c.subject === 'curl https://x'), JSON.stringify(permCalls));
    await win.webContents.executeJavaScript(`document.querySelector('.modal-backdrop .x')?.click()`);
}

/** [27] Настройки: песочница команд агента (ADR 0040) */
async function section27(shared) {
  const { check, savedSettings, win } = shared;
    console.log('\n[27] Настройки: песочница команд агента (ADR 0040)');
    await new Promise((r) => setTimeout(r, 200));
    await win.webContents.executeJavaScript(`document.querySelector('#settings-btn').click()`);
    await new Promise((r) => setTimeout(r, 600));
    const box = await win.webContents.executeJavaScript(`(() => {
      const d = document.querySelector('.shell-sandbox-mode');
      if (!d) return { found: false };
      const before = { docker: d.value !== 'off', network: document.querySelector('.shell-sandbox-network').value, options: [...d.options].map((o) => o.value).join() };
      d.value = 'docker';
      document.querySelector('.shell-sandbox-image').value = 'python:3.12-slim';
      document.querySelector('.shell-sandbox-network').value = 'bridge';
      document.querySelector('.shell-sandbox-host').value = 'git *\\n\\n  gh *  ';
      // Браузер агента (ADR 0069): включён по умолчанию, сайты — списком через запятую.
      before.browser = document.querySelector('.browser-enabled')?.checked;
      document.querySelector('.browser-allow').value = 'wikipedia.org,  docs.python.org ';
      document.querySelector('.browser-block').value = 'mybank.ru';
      [...document.querySelectorAll('.modal button')].find((b) => b.textContent === 'Сохранить').click();
      return { found: true, before };
    })()`);
    check('раздел «Команды агента» в настройках', box.found === true, JSON.stringify(box));
    check('по умолчанию выключено, сеть выключена; есть «только в Задаче»', box.before?.docker === false && box.before?.network === 'none' && box.before?.options === 'off,docker,tasks', JSON.stringify(box));
    await new Promise((r) => setTimeout(r, 400));
    const sb = savedSettings.at(-1)?.shellSandbox;
    const bs = savedSettings.at(-1);
    check('браузер агента: включён, сайты без вопросов и под запретом сохраняются', box.before?.browser === true && bs?.browserEnabled === true && bs?.browserSites?.allow?.join('|') === 'wikipedia.org|docs.python.org' && bs?.browserSites?.block?.join('|') === 'mybank.ru', JSON.stringify({ b: box.before?.browser, s: bs?.browserSites }));
    check('сохраняется mode/image/network/hostCommands', sb?.mode === 'docker' && sb?.image === 'python:3.12-slim' && sb?.network === 'bridge' && sb?.hostCommands?.join('|') === 'git *|gh *', JSON.stringify(sb));
    await win.webContents.executeJavaScript(`document.querySelector('.modal-backdrop .x')?.click()`);
}

/** [28] MCP: вход OAuth (ADR 0041) */
async function section28(shared) {
  const { check, mcpCalls, win } = shared;
    console.log('\n[28] MCP: вход OAuth (ADR 0041)');
    await new Promise((r) => setTimeout(r, 200));
    await win.webContents.executeJavaScript(`document.querySelector('[data-panel=mcp]').click()`);
    await new Promise((r) => setTimeout(r, 500));
    const mcpView = await win.webContents.executeJavaScript(`[...document.querySelectorAll('.modal .list-item')].map((i) => ({ title: i.querySelector('.title').textContent, login: i.querySelector('.mcp-login')?.textContent || '', primary: Boolean(i.querySelector('.mcp-login.primary')) }))`);
    const remoteRow = mcpView.find((r) => r.title.startsWith('remote'));
    const localRow = mcpView.find((r) => r.title.startsWith('local'));
    check('HTTP-сервер: «нужен вход» и выделенная кнопка «Войти»', /нужен вход/.test(remoteRow?.title || '') && remoteRow?.login === 'Войти' && remoteRow?.primary, JSON.stringify(mcpView));
    check('stdio-серверу кнопки входа нет', localRow && localRow.login === '', JSON.stringify(mcpView));
    await win.webContents.executeJavaScript(`document.querySelector('.mcp-login').click()`);
    await new Promise((r) => setTimeout(r, 600));
    check('«Войти» уходит в main', mcpCalls.some((c) => c.type === 'login' && c.name === 'remote'), JSON.stringify(mcpCalls));
    const afterLogin = await win.webContents.executeJavaScript(`document.querySelector('.mcp-login')?.textContent || ''`);
    check('после входа — «Выйти»', afterLogin === 'Выйти', afterLogin);
    await win.webContents.executeJavaScript(`document.querySelector('.mcp-login').click()`);
    await new Promise((r) => setTimeout(r, 500));
    check('«Выйти» уходит в main', mcpCalls.some((c) => c.type === 'logout' && c.name === 'remote'), JSON.stringify(mcpCalls));
    const scopeText = await win.webContents.executeJavaScript(`[...document.querySelectorAll('.mcp-scope')].map((e) => e.textContent).join('|')`);
    check('область сервера видна', /глобальный/.test(scopeText) && /только у меня/.test(scopeText), scopeText);
    await win.webContents.executeJavaScript(`(() => {
      const m = document.querySelector('.modal');
      const inputs = m.querySelectorAll('input');
      const byPh = (ph) => [...inputs].find((i) => i.placeholder === ph);
      byPh('filesystem').value = 'mine';
      byPh('npx').value = 'node';
      byPh('-y @modelcontextprotocol/server-filesystem C:\\\\project').value = 'srv.js --flag';
      m.querySelector('.mcp-add-scope').value = 'local';
      [...document.querySelectorAll('.modal button')].find((b) => b.textContent === 'Добавить').click();
    })()`);
    await new Promise((r) => setTimeout(r, 400));
    const saved = mcpCalls.find((c) => c.type === 'saveLocal');
    check('«только у меня» уходит в mcp:saveLocal', saved?.name === 'mine' && saved?.config?.command === 'node' && saved?.config?.args?.join(' ') === 'srv.js --flag', JSON.stringify(saved));
    await win.webContents.executeJavaScript(`document.querySelector('.modal-backdrop .x')?.click()`);
}

/** [29] Каталоги пакетов: обновление и установка (ADR 0042) */
async function section29(shared) {
  const { check, marketCalls, win } = shared;
    console.log('\n[29] Каталоги пакетов: обновление и установка (ADR 0042)');
    await new Promise((r) => setTimeout(r, 200));
    await win.webContents.executeJavaScript(`(() => { const i = document.querySelector('#input'); i.value = '/packages'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()`);
    await new Promise((r) => setTimeout(r, 500));
    const rows = await win.webContents.executeJavaScript(`[...document.querySelectorAll('.market-row')].map((r) => ({ name: r.dataset.package, text: r.textContent, button: r.querySelector('.market-install')?.textContent || '', primary: Boolean(r.querySelector('.market-install.primary')) }))`);
    const row = (n) => rows.find((r) => r.name === n) || {};
    check('каталог и его пакеты показаны', rows.length === 3 && /Пакеты команды/.test(await win.webContents.executeJavaScript(`document.querySelector('.market-head')?.textContent || ''`)), JSON.stringify(rows));
    check('есть обновление — «Обновить» с установленной версией', row('review-kit').button === 'Обновить' && row('review-kit').primary && /установлена 1\.2\.0/.test(row('review-kit').text), JSON.stringify(row('review-kit')));
    check('не установлен — «Установить»', row('docs-kit').button === 'Установить' && !row('docs-kit').primary, JSON.stringify(row('docs-kit')));
    check('актуальный — без кнопки', row('git-kit').button === '' && /установлен/.test(row('git-kit').text), JSON.stringify(row('git-kit')));
    await win.webContents.executeJavaScript(`document.querySelector('.market-row[data-package=review-kit] .market-install').click()`);
    await new Promise((r) => setTimeout(r, 400));
    check('«Обновить» — установка с заменой', marketCalls.some((c) => c.type === 'install' && c.marketplace === 'team' && c.name === 'review-kit' && c.replace === true), JSON.stringify(marketCalls));
    await win.webContents.executeJavaScript(`document.querySelector('.market-row[data-package=docs-kit] .market-install').click()`);
    await new Promise((r) => setTimeout(r, 400));
    check('«Установить» — без замены', marketCalls.some((c) => c.type === 'install' && c.name === 'docs-kit' && c.replace === false), JSON.stringify(marketCalls));
    const updated = await win.webContents.executeJavaScript(`document.querySelectorAll('.market-install').length`);
    check('после установки кнопок не осталось', updated === 0, String(updated));
    await win.webContents.executeJavaScript(`(() => { const i = document.querySelector('.market-url'); i.value = 'https://git.example.com/other.git'; [...document.querySelectorAll('.modal button')].find((b) => b.textContent === 'Добавить').click(); })()`);
    await new Promise((r) => setTimeout(r, 300));
    check('каталог добавляется по адресу', marketCalls.some((c) => c.type === 'add' && c.url === 'https://git.example.com/other.git'), JSON.stringify(marketCalls));
    await win.webContents.executeJavaScript(`document.querySelector('.modal-backdrop .x')?.click()`);
}

/** [30] Корзина: /trash и восстановление (ADR 0044) */
async function section30(shared) {
  const { check, trashCalls, win } = shared;
    console.log('\n[30] Корзина: /trash и восстановление (ADR 0044)');
    await new Promise((r) => setTimeout(r, 200));
    await win.webContents.executeJavaScript(`(() => { const i = document.querySelector('#input'); i.value = '/trash'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()`);
    await new Promise((r) => setTimeout(r, 500));
    const trashRows = await win.webContents.executeJavaScript(`[...document.querySelectorAll('.trash-row')].map((r) => r.textContent)`);
    check('удалённое в списке с путём и размером', trashRows.length === 2 && /\/p\/src\/old\.js/.test(trashRows[0]) && /2\.0 КБ/.test(trashRows[0]) && /файлов: 12/.test(trashRows[1]), JSON.stringify(trashRows));
    await win.webContents.executeJavaScript(`document.querySelector('.trash-row[data-id="1700000000000-aaaaaaaa"] .trash-restore').click()`);
    await new Promise((r) => setTimeout(r, 400));
    check('«Восстановить» уходит в main', trashCalls.some((c) => c.type === 'restore' && c.id === '1700000000000-aaaaaaaa' && c.overwrite === false), JSON.stringify(trashCalls));
    check('список обновился', (await win.webContents.executeJavaScript(`document.querySelectorAll('.trash-row').length`)) === 1);
    await win.webContents.executeJavaScript(`document.querySelector('.modal-backdrop .x')?.click()`);
}

/** [31] Рабочие папки чата (ADR 0045) */
async function section31(shared) {
  const { check, dirCalls, win } = shared;
    console.log('\n[31] Рабочие папки чата (ADR 0045)');
    win.webContents.send('chat:event', { type: 'saved', sessionId: 's-dirs' });
    win.webContents.send('chat:event', { type: 'done', sessionId: 's-dirs', messages: [] });
    await new Promise((r) => setTimeout(r, 500));
    const bar = await win.webContents.executeJavaScript(`(() => { const b = document.querySelector('#work-dirs'); return { hidden: b.hidden, text: b.textContent, chips: [...b.querySelectorAll('.work-dir')].map((c) => c.textContent) }; })()`);
    check('строка папок видна у чата', bar.hidden === false && dirCalls.some((c) => c.type === 'dirs' && c.sessionId === 's-dirs'), JSON.stringify(bar));
    check('только доп. папки и пропавшая, без дубля проекта', !bar.chips.includes('proj') && bar.chips.some((c) => c.startsWith('@Документы')) && bar.chips.some((c) => /old \(нет на диске\)/.test(c)), JSON.stringify(bar.chips));
    await win.webContents.executeJavaScript(`document.querySelector('.work-dir-add').click()`);
    await new Promise((r) => setTimeout(r, 400));
    const afterAdd = await win.webContents.executeJavaScript(`[...document.querySelectorAll('#work-dirs .work-dir')].map((c) => c.textContent)`);
    check('«＋ папка» — выбор в main и обновление', dirCalls.some((c) => c.type === 'add' && c.sessionId === 's-dirs') && afterAdd.some((c) => c.startsWith('@Финансы')), JSON.stringify(afterAdd));
    await win.webContents.executeJavaScript(`document.querySelector('.work-dir[data-dir="/home/u/Документы"] .work-dir-remove').click()`);
    await new Promise((r) => setTimeout(r, 400));
    const afterRemove = await win.webContents.executeJavaScript(`[...document.querySelectorAll('#work-dirs .work-dir')].map((c) => c.textContent)`);
    check('× убирает доступ', dirCalls.some((c) => c.type === 'remove' && c.dir === '/home/u/Документы') && !afterRemove.some((c) => c.startsWith('@Документы')), JSON.stringify(afterRemove));
}

/** [32] «Код / Задача» (ADR 0046) */
async function section32(shared) {
  const { check, kindCalls, win } = shared;
    console.log('\n[32] «Код / Задача» (ADR 0046)');
    const kindState = () => win.webContents.executeJavaScript(`({ active: document.querySelector('#kind-toggle .kind-btn.active')?.dataset.kind, placeholder: document.querySelector('#input').placeholder })`);
    let k = await kindState();
    check('по умолчанию — «Код»', k.active === 'code', JSON.stringify(k));
    await win.webContents.executeJavaScript(`document.querySelector('#kind-toggle [data-kind=task]').click()`);
    await new Promise((r) => setTimeout(r, 300));
    k = await kindState();
    check('«Задача»: кнопка активна, подсказка про документы', k.active === 'task' && /документами/.test(k.placeholder), JSON.stringify(k));
    check('выбор уходит в main для текущего чата', kindCalls.some((c) => c.kind === 'task' && c.sessionId === 's-dirs'), JSON.stringify(kindCalls));
    await win.webContents.executeJavaScript(`document.querySelector('#kind-toggle [data-kind=code]').click()`);
    await new Promise((r) => setTimeout(r, 300));
    check('обратно в «Код»', (await kindState()).active === 'code');
}

/** [33] Результаты чата (ADR 0047) */
async function section33(shared) {
  const { check, resultCalls, win } = shared;
    console.log('\n[33] Результаты чата (ADR 0047)');
    win.webContents.send('chat:event', { type: 'done', sessionId: 's-dirs', messages: [] });
    await new Promise((r) => setTimeout(r, 500));
    const resBtn = await win.webContents.executeJavaScript(`(() => { const b = document.querySelector('#results-btn'); return { hidden: b.hidden, text: b.textContent }; })()`);
    check('кнопка «Результаты · 3»', resBtn.hidden === false && resBtn.text === '📄 Результаты · 3', JSON.stringify(resBtn));
    await win.webContents.executeJavaScript(`document.querySelector('#results-btn').click()`);
    await new Promise((r) => setTimeout(r, 400));
    const rrows = await win.webContents.executeJavaScript(`[...document.querySelectorAll('.result-row')].map((r) => ({ name: r.querySelector('.result-name').textContent, text: r.textContent, open: Boolean(r.querySelector('.result-open')) }))`);
    check('статусы и размер', /создан · 2\.0 КБ/.test(rrows[0]?.text) && /удалён · в корзине/.test(rrows[2]?.text), JSON.stringify(rrows));
    check('«Открыть» только у документа', rrows[0].open && !rrows[1].open && !rrows[2].open, JSON.stringify(rrows));
    await win.webContents.executeJavaScript(`document.querySelector('.result-row .result-name').click()`);
    await new Promise((r) => setTimeout(r, 300));
    check('превью текста', (await win.webContents.executeJavaScript(`document.querySelector('.result-preview').textContent`)) === '# Отчёт за квартал');
    await win.webContents.executeJavaScript(`document.querySelector('.result-open').click(); document.querySelectorAll('.result-show')[1].click();`);
    await new Promise((r) => setTimeout(r, 300));
    check('«Открыть» и «В папке» уходят в main с чатом и путём', resultCalls.some((c) => c.type === 'open' && c.file === '/p/отчёт.md' && c.sessionId === 's-dirs') && resultCalls.some((c) => c.type === 'show' && c.file === '/p/run.bat'), JSON.stringify(resultCalls));
    await win.webContents.executeJavaScript(`document.querySelector('.modal-backdrop .x')?.click()`);
}

/** [34] Отправка через коннектор: превью (ADR 0048) */
async function section34(shared) {
  const { approvals, check, win } = shared;
    console.log('\n[34] Отправка через коннектор: превью (ADR 0048)');
    win.webContents.send('chat:event', {
      type: 'approval',
      id: 'appr-send',
      tool: 'mcp__gmail__send_email',
      name: 'mcp__gmail__send_email',
      cls: 'send',
      summary: 'Отправка через mcp__gmail__send_email',
      args: JSON.stringify({ to: 'boss@example.com', subject: 'Отчёт', body: 'Добрый день!\nОтчёт во вложении.' }, null, 2),
      risk: 'high',
      why: 'отправка от вашего имени спрашивается всегда',
      recommended: 'deny',
      suggestions: [],
    });
    await new Promise((r) => setTimeout(r, 400));
    const sendCard = await win.webContents.executeJavaScript(`(() => { const c = document.querySelector('.approval-card'); return { body: c?.querySelector('.approve-send-body')?.textContent || '', options: c ? c.querySelectorAll('.approve-option').length : 0, rec: c?.querySelector('.approve-option.recommended')?.textContent || '', cls: c?.querySelector('.approve-class')?.textContent || '' }; })()`);
    check('что уйдёт — открыто, по полям', /to: boss@example\.com/.test(sendCard.body) && /subject: Отчёт/.test(sendCard.body) && /Отчёт во вложении/.test(sendCard.body), JSON.stringify(sendCard));
    check('«Да, и не спрашивать» нет; рекомендуется «Нет»', sendCard.options === 2 && /Нет/.test(sendCard.rec), JSON.stringify(sendCard));
    check('класс — отправка от вашего имени', sendCard.cls === 'отправка от вашего имени', sendCard.cls);
    await win.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await new Promise((r) => setTimeout(r, 300));
    check('Esc — отказ', approvals.some((a) => a.id === 'appr-send' && a.allow === false), JSON.stringify(approvals.filter((a) => a.id === 'appr-send')));
}

/** [35] Плановые задачи: /schedule (ADR 0050) */
async function section35(shared) {
  const { check, schedCalls, win } = shared;
    console.log('\n[35] Плановые задачи: /schedule (ADR 0050)');
    await win.webContents.executeJavaScript(`(() => { const i = document.querySelector('#input'); i.value = '/schedule'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()`);
    await new Promise((r) => setTimeout(r, 500));
    const srow = await win.webContents.executeJavaScript(`document.querySelector('.schedule-row')?.textContent || ''`);
    check('задача с расписанием и последним запуском', /Сводка/.test(srow) && /по будням в 09:00/.test(srow) && /готово/.test(srow), srow);
    await win.webContents.executeJavaScript(`document.querySelector('.schedule-row .schedule-run').click()`);
    await new Promise((r) => setTimeout(r, 400));
    check('«Запустить» — в main', schedCalls.some((c) => c.type === 'run' && c.id === 't1'), JSON.stringify(schedCalls));
    await win.webContents.executeJavaScript(`document.querySelector('.schedule-row input[type=checkbox]').click()`);
    await new Promise((r) => setTimeout(r, 300));
    check('флажок выключает задачу', schedCalls.some((c) => c.type === 'save' && c.id === 't1' && c.enabled === false), JSON.stringify(schedCalls));
    await win.webContents.executeJavaScript(`[...document.querySelectorAll('.schedule-row button')].find((b) => b.textContent === 'Журнал').click()`);
    await new Promise((r) => setTimeout(r, 300));
    check('журнал запусков', /Сводка готова/.test(await win.webContents.executeJavaScript(`document.querySelector('.schedule-log')?.textContent || ''`)));
    await win.webContents.executeJavaScript(`(() => {
      document.querySelector('.schedule-title').value = 'Почта';
      document.querySelector('.schedule-prompt-input').value = 'Разбери входящие';
      document.querySelector('.schedule-type').value = 'daily';
      document.querySelector('.schedule-time').value = '07:30';
      document.querySelector('.schedule-add').click();
    })()`);
    await new Promise((r) => setTimeout(r, 400));
    const added = schedCalls.find((c) => c.type === 'save' && c.title === 'Почта');
    check('новая задача: каждый день в 07:30, вид «Задача»', added?.schedule?.type === 'daily' && added.schedule.time === '07:30' && added.schedule.days.length === 7 && added.kind === 'task' && added.prompt === 'Разбери входящие', JSON.stringify(added));
    await win.webContents.executeJavaScript(`document.querySelector('.modal-backdrop .x')?.click()`);
}

/** [36] Прерванная работа: «Продолжить» (ADR 0051) */
async function section36(shared) {
  const { chatStarts, check, win } = shared;
    console.log('\n[36] Прерванная работа: «Продолжить» (ADR 0051)');
    await win.webContents.executeJavaScript(`loadSession('s-int')`).catch(() => null);
    await new Promise((r) => setTimeout(r, 500));
    let banner = await win.webContents.executeJavaScript(`(() => { const b = document.querySelector('#run-banner'); return { hidden: b.hidden, text: b.textContent }; })()`);
    if (banner.hidden) {
      // loadSession не в глобальной области — открываем через событие уведомления.
      win.webContents.send('chat:event', { type: 'scheduled:open', sessionId: 's-int' });
      await new Promise((r) => setTimeout(r, 500));
      banner = await win.webContents.executeJavaScript(`(() => { const b = document.querySelector('#run-banner'); return { hidden: b.hidden, text: b.textContent }; })()`);
    }
    check('плашка «Работа прервалась» с прогрессом задач', banner.hidden === false && /Работа прервалась/.test(banner.text) && /сделано 1 из 3 задач/.test(banner.text), JSON.stringify(banner));
    const startsBefore = chatStarts.length;
    await win.webContents.executeJavaScript(`document.querySelector('.run-continue').click()`);
    await new Promise((r) => setTimeout(r, 500));
    const cont = chatStarts.slice(startsBefore)[0];
    check('«Продолжить» отправляет агенту просьбу продолжить без повторов', cont && /Продолжи с того места/.test(cont.text) && /не повторяй выполненные шаги/.test(cont.text) && cont.displayText === 'Продолжить прерванную работу' && cont.sessionId === 's-int', JSON.stringify(cont));
    check('текущий шаг в заголовке задач', /сейчас: Свести/.test(await win.webContents.executeJavaScript(`document.querySelector('.todos-head')?.textContent || ''`)));
    check('плашка скрыта после продолжения', await win.webContents.executeJavaScript(`document.querySelector('#run-banner').hidden`));
}

/** [37] Каталог коннекторов (ADR 0052) */
async function section37(shared) {
  const { boardOpens, check, connCalls, localCalls, win } = shared;
    console.log('\n[37] Каталог коннекторов (ADR 0052)');
    await win.webContents.executeJavaScript(`(() => { const i = document.querySelector('#input'); i.value = '/connectors'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()`);
    await new Promise((r) => setTimeout(r, 500));
    const cards = await win.webContents.executeJavaScript(`[...document.querySelectorAll('.connector:not(.local)')].map((c) => ({ id: c.dataset.id, text: c.textContent, token: Boolean(c.querySelector('.connector-token')), add: Boolean(c.querySelector('.connector-add')), remove: Boolean(c.querySelector('.connector-remove')) }))`);
    const connCard = (id) => cards.find((c) => c.id === id) || {};
    check('карточки каталога', cards.length === 4 && /Вход через браузер/.test(connCard('linear').text) && connCard('linear').add, JSON.stringify(cards));
    check('токен — поле только у токенных', connCard('github').token && !connCard('linear').token);
    check('подключённый — «нужен вход» и «Отключить»', /нужен вход/.test(connCard('notion').text) && connCard('notion').remove && !connCard('notion').add);
    check('коннектор организации помечен', /от организации/.test(connCard('1c').text));
    await win.webContents.executeJavaScript(`(() => { const c = document.querySelector('.connector[data-id=github]'); c.querySelector('.connector-token').value = 'ghp_x'; c.querySelector('.connector-add').click(); })()`);
    await new Promise((r) => setTimeout(r, 500));
    check('токен уходит в main при подключении', connCalls.some((c) => c.type === 'add' && c.id === 'github' && c.token === 'ghp_x'), JSON.stringify(connCalls));
    await win.webContents.executeJavaScript(`document.querySelector('.connector[data-id=linear] .connector-add').click()`);
    await new Promise((r) => setTimeout(r, 500));
    check('OAuth-коннектор подключается без токена', connCalls.some((c) => c.type === 'add' && c.id === 'linear' && !c.token));
    const linearAfter = await win.webContents.executeJavaScript(`document.querySelector('.connector[data-id=linear]').textContent`);
    check('после подключения — «подключён»', /подключён/.test(linearAfter), linearAfter);
    // Локальные коннекторы (CW3.3, ADR 0072).
    const locals = await win.webContents.executeJavaScript(`[...document.querySelectorAll('.connector.local')].map((c) => c.dataset.id + ':' + c.querySelector('.badge').textContent + ':' + c.querySelector('.local-action').textContent).join('|')`);
    check('локальные — карточками в том же окне', locals === 'repowise:выключен:Включить|multica:не настроен:Установить|postgres:работает:Настроить', locals);
    await win.webContents.executeJavaScript(`document.querySelector('.connector.local[data-id=repowise] .local-action').click()`);
    await new Promise((r) => setTimeout(r, 400));
    const rwAfter = await win.webContents.executeJavaScript(`document.querySelector('.connector.local[data-id=repowise]').textContent`);
    check('«Включить» Repowise — сразу здесь', localCalls.join() === 'repowise:true' && /работает/.test(rwAfter) && /Выключить/.test(rwAfter), `${localCalls} ${rwAfter}`);
    await win.webContents.executeJavaScript(`document.querySelector('.connector.local[data-id=postgres] .local-action').click()`);
    await new Promise((r) => setTimeout(r, 300));
    check('«Настроить» хранилище — окно «Хранилища» на вкладке infra', boardOpens.some((b) => b.board === 'storage' && b.focus === 'tab:infra'), JSON.stringify(boardOpens));
    await win.webContents.executeJavaScript(`document.querySelector('.modal-backdrop .x')?.click()`);
}

/** [38] Глубина рассуждений в поле ввода (ADR 0058) */
async function section38(shared) {
  const { chatStarts, check, win } = shared;
    console.log('\n[38] Глубина рассуждений в поле ввода (ADR 0058)');
    win.webContents.send('chat:event', { type: 'done', sessionId: 's-dirs', messages: [] });
    await new Promise((r) => setTimeout(r, 400));
    const eff = await win.webContents.executeJavaScript(`(() => { const s = document.querySelector('#effort-select'); return { hidden: s.hidden, options: [...s.options].filter((o) => !o.hidden).map((o) => o.value) }; })()`);
    check('переключатель виден у модели с глубиной', eff.hidden === false && eff.options.join() === ',low,medium,high', JSON.stringify(eff));
    await win.webContents.executeJavaScript(`(() => { const s = document.querySelector('#effort-select'); s.value = 'high'; s.dispatchEvent(new Event('change')); const i = document.querySelector('#input'); i.value = 'подумай глубоко'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()`);
    await new Promise((r) => setTimeout(r, 500));
    check('глубина уходит с запросом', chatStarts.at(-1)?.effort === 'high', JSON.stringify(chatStarts.at(-1)));
}

/** @param {object} shared окно, заглушки и журналы вызовов из scripts/test-ui.mjs */
export async function run(shared) {
  for (const section of [section23a, section24, section25, section26, section27, section28, section29, section30, section31, section32, section33, section34, section35, section36, section37, section38]) Object.assign(shared, (await section(shared)) || {});
}
