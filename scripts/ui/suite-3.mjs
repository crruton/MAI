/**
 * UI-тест, набор 3: разделы [17]–[23] (R5.4). Запускается из scripts/test-ui.mjs в общем
 * окне и с общими заглушками IPC; разделы идут по порядку и опираются на состояние окна после
 * предыдущих. Каждый раздел — своя функция; общее между разделами — в `shared`.
 */

/** [17] Вопрос агента и карточка плана в ленте (CC1.7, CC1.8) */
async function section17(shared) {
  const { answers, check, path, root, win } = shared;
    console.log('\n[17] Вопрос агента и карточка плана в ленте (CC1.7, CC1.8)');
    await win.loadFile(path.join(root, 'renderer', 'index.html'));
    // Ждём конца init(): подписка на события идёт после загрузки моделей и сессий.
    for (let i = 0; i < 50; i += 1) {
      const ready = await win.webContents.executeJavaScript(`document.querySelectorAll('#mode-select option').length > 0 && document.querySelectorAll('.session').length > 0`);
      if (ready) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    await new Promise((r) => setTimeout(r, 300));
    win.webContents.send('chat:event', {
      type: 'question',
      id: 'q-1',
      kind: 'questions',
      questions: [
        {
          question: 'Какую базу взять?',
          header: 'База',
          options: [
            { label: 'Postgres', description: 'уже есть в infra', recommended: true },
            { label: 'SQLite', recommended: false },
          ],
        },
      ],
    });
    await new Promise((r) => setTimeout(r, 400));
    const card = await win.webContents.executeJavaScript(`(() => {
      const c = document.querySelector('.question-card');
      if (!c) return { found: false };
      const first = c.querySelector('.question-option');
      return {
        found: true,
        inFeed: Boolean(c.closest('#messages')),
        modal: Boolean(document.querySelector('.modal-backdrop')),
        firstText: first?.textContent || '',
        firstRecommended: first?.classList.contains('recommended'),
        firstPicked: first?.classList.contains('picked'),
      };
    })()`);
    check('вопрос показан карточкой в ленте, не модалкой', card.found && card.inFeed && !card.modal, JSON.stringify(card));
    check('рекомендованный вариант первым, с бейджем', card.firstRecommended && /Рекомендуется/.test(card.firstText), JSON.stringify(card));
    check('рекомендованный выбран заранее', card.firstPicked === true);
    await win.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
    await new Promise((r) => setTimeout(r, 300));
    const q1 = answers.find((a) => a.id === 'q-1');
    check('Enter отвечает рекомендованным', q1?.answer?.answers?.[0] === 'Postgres', JSON.stringify(q1));
    check('карточка закрылась', await win.webContents.executeJavaScript(`!document.querySelector('.question-card')`));

    win.webContents.send('chat:event', {
      type: 'question',
      id: 'q-2',
      kind: 'questions',
      questions: [{ question: 'Где хранить?', options: [{ label: 'диск', recommended: true }, { label: 'S3' }] }],
    });
    await new Promise((r) => setTimeout(r, 300));
    await win.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true }))`);
    await new Promise((r) => setTimeout(r, 200));
    await win.webContents.executeJavaScript(`document.querySelector('.question-card .btn.primary').click()`);
    await new Promise((r) => setTimeout(r, 300));
    check('клавиша 2 выбирает второй вариант', answers.find((a) => a.id === 'q-2')?.answer?.answers?.[0] === 'S3', JSON.stringify(answers));

    win.webContents.send('chat:event', {
      type: 'question',
      id: 'p-1',
      kind: 'plan',
      plan: '# План\n\n1. Добавить кэш',
      alternatives: [
        { title: 'Кэш в памяти', risk: 'low' },
        { title: 'Redis', risk: 'medium', pros: 'общий для процессов' },
      ],
      recommended: 1,
    });
    await new Promise((r) => setTimeout(r, 400));
    const planCard = await win.webContents.executeJavaScript(`(() => {
      const c = document.querySelector('.plan-card');
      if (!c) return { found: false };
      const alts = [...c.querySelectorAll('.plan-alt')];
      return {
        found: true,
        planRendered: Boolean(c.querySelector('.plan-text h1')),
        recommendedTitle: alts.find((a) => a.classList.contains('recommended'))?.querySelector('b')?.textContent || '',
        pickedTitle: alts.find((a) => a.classList.contains('picked'))?.querySelector('b')?.textContent || '',
        buttons: [...c.querySelectorAll('.question-foot .btn')].map((b) => b.textContent),
      };
    })()`);
    check('карточка плана в ленте, план отрисован', planCard.found && planCard.planRendered, JSON.stringify(planCard));
    check('рекомендованная альтернатива подсвечена и выбрана', planCard.recommendedTitle === 'Redis' && planCard.pickedTitle === 'Redis', JSON.stringify(planCard));
    check('кнопки выполнения и доработки', planCard.buttons.some((t) => /принимать правки/.test(t)) && planCard.buttons.some((t) => /Доработать/.test(t)), JSON.stringify(planCard.buttons));
    await win.webContents.executeJavaScript(`(() => {
      const area = document.querySelector('.plan-card .approve-feedback');
      area.value = 'добавь тесты';
      area.dispatchEvent(new Event('input', { bubbles: true }));
      [...document.querySelectorAll('.plan-card .question-foot .btn')].find((b) => /Доработать/.test(b.textContent)).click();
    })()`);
    await new Promise((r) => setTimeout(r, 300));
    const p1 = answers.find((a) => a.id === 'p-1');
    check('«Доработать» уходит с замечаниями', p1?.answer?.action === 'revise' && p1?.answer?.feedback === 'добавь тесты', JSON.stringify(p1));
}

/** [18] Задачи агента, очередь, живой вывод, клавиши (CC1.5, CC7.4–CC7.6) */
async function section18(shared) {
  const { check, win } = shared;
    console.log('\n[18] Задачи агента, очередь, живой вывод, клавиши (CC1.5, CC7.4–CC7.6)');
    win.webContents.send('chat:event', {
      type: 'todos',
      todos: [
        { content: 'Прочитать код', status: 'completed' },
        { content: 'Добавить тест', activeForm: 'Добавляю тест', status: 'in_progress' },
        { content: 'Обновить docs', status: 'pending' },
      ],
    });
    await new Promise((r) => setTimeout(r, 300));
    const todos = await win.webContents.executeJavaScript(`(() => {
      const box = document.querySelector('#todos');
      return {
        visible: box && !box.hidden,
        head: box?.querySelector('.todos-head')?.textContent || '',
        items: [...(box?.querySelectorAll('.todo') || [])].map((li) => li.className + ':' + li.textContent),
      };
    })()`);
    check('панель задач видна', todos.visible === true, JSON.stringify(todos));
    check('счётчик выполненных', /1 из 3/.test(todos.head), todos.head);
    check('задача в работе — в форме «делаю»', todos.items.some((t) => t.includes('todo-in_progress') && t.includes('Добавляю тест')), JSON.stringify(todos.items));
    check('выполненная отмечена', todos.items.some((t) => t.includes('todo-completed')));

    win.webContents.send('chat:event', { type: 'queued:returned', items: [{ id: 'x', text: 'не успел уйти' }] });
    await new Promise((r) => setTimeout(r, 300));
    check('невзятое из очереди вернулось в поле ввода', (await win.webContents.executeJavaScript(`document.querySelector('#input').value`)) === 'не успел уйти');
    await win.webContents.executeJavaScript(`document.querySelector('#input').value = ''`);

    const modeBefore = await win.webContents.executeJavaScript(`document.querySelector('#mode-select').value`);
    await win.webContents.executeJavaScript(`(() => {
      const input = document.querySelector('#input');
      input.focus();
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
    })()`);
    await new Promise((r) => setTimeout(r, 400));
    const modeAfter = await win.webContents.executeJavaScript(`document.querySelector('#mode-select').value`);
    check('Shift+Tab переключает режим', modeBefore !== modeAfter, `${modeBefore} → ${modeAfter}`);
    check('Shift+Tab не выбирает недоступный режим', modeAfter !== 'bypass', modeAfter);


    win.webContents.send('chat:event', { type: 'tool_progress', id: 'tc-live', text: 'сборка 42%\n' });
    win.webContents.send('chat:event', {
      type: 'done',
      messages: [
        { role: 'user', content: 'собери' },
        { role: 'assistant', content: null, tool_calls: [{ id: 'tc-live', type: 'function', function: { name: 'run_shell', arguments: JSON.stringify({ command: 'npm run build' }) } }] },
      ],
    });
    await new Promise((r) => setTimeout(r, 300));
    const live = await win.webContents.executeJavaScript(`(() => {
      const pre = document.querySelector('.tool-live');
      return { text: pre?.textContent || '', open: Boolean(pre?.closest('.tool-card.open')) };
    })()`);
    check('живой вывод в раскрытой карточке', /сборка 42%/.test(live.text) && live.open, JSON.stringify(live));
    await win.webContents.executeJavaScript(`(() => {
      const input = document.querySelector('#input');
      input.value = '';
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    })()`);
    check('↑ в пустом поле возвращает последнее сообщение', (await win.webContents.executeJavaScript(`document.querySelector('#input').value`)) === 'собери');
}

/** [19] Слэш-команды и @файл (CC7.7–CC7.9) */
async function section19(shared) {
  const { check, expandCalls, win } = shared;
    console.log('\n[19] Слэш-команды и @файл (CC7.7–CC7.9)');
    const type = (text) =>
      win.webContents.executeJavaScript(`(() => {
        const input = document.querySelector('#input');
        input.focus();
        input.value = ${JSON.stringify(text)};
        input.setSelectionRange(input.value.length, input.value.length);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
    const key = (k) =>
      win.webContents.executeJavaScript(`document.querySelector('#input').dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, bubbles: true, cancelable: true }))`);
    const menu = () =>
      win.webContents.executeJavaScript(`(() => {
        const box = document.querySelector('#suggest');
        return { open: box && !box.hidden, items: [...(box?.querySelectorAll('.suggest-item') || [])].map((b) => b.textContent), active: box?.querySelector('.active')?.textContent || '' };
      })()`);
    await type('/re');
    await new Promise((r) => setTimeout(r, 300));
    let m = await menu();
    check('/ открывает меню команд', m.open && m.items.some((t) => t.startsWith('/review')), JSON.stringify(m));
    check('команда проекта помечена', m.items.some((t) => t.includes('/review') && t.includes('проект')), JSON.stringify(m.items));
    await type('/');
    await new Promise((r) => setTimeout(r, 200));
    await key('ArrowDown');
    m = await menu();
    check('стрелка вниз двигает выбор', m.active.startsWith('/clear'), m.active);
    await type('/rev');
    await new Promise((r) => setTimeout(r, 200));
    await key('Tab');
    await new Promise((r) => setTimeout(r, 100));
    check('Tab подставляет команду с пробелом для аргумента', (await win.webContents.executeJavaScript(`document.querySelector('#input').value`)) === '/review ');
    await type('/review src/app.js');
    await key('Enter');
    await new Promise((r) => setTimeout(r, 400));
    check('своя команда разворачивается через commands:expand', expandCalls.some((c) => c.name === 'review' && c.args === 'src/app.js'), JSON.stringify(expandCalls));

    await type('/help');
    await key('Enter'); // выбрать из меню
    await new Promise((r) => setTimeout(r, 200));
    if (!(await win.webContents.executeJavaScript(`Boolean(document.querySelector('.help-table'))`))) {
      await key('Enter');
      await new Promise((r) => setTimeout(r, 300));
    }
    const help = await win.webContents.executeJavaScript(`[...document.querySelectorAll('.help-row code')].map((c) => c.textContent)`);
    check('/help показывает команды', help.includes('/review <путь>') && help.includes('/init'), JSON.stringify(help));
    await win.webContents.executeJavaScript(`document.querySelector('.modal-backdrop .x')?.click()`);

    await type('посмотри @sr');
    await new Promise((r) => setTimeout(r, 450));
    m = await menu();
    check('@ ищет файлы проекта', m.open && m.items.includes('src/app.js'), JSON.stringify(m));
    await key('ArrowDown');
    await key('Enter');
    await new Promise((r) => setTimeout(r, 150));
    check('Enter подставляет путь, а не отправляет', (await win.webContents.executeJavaScript(`document.querySelector('#input').value`)) === 'посмотри @src/app.js ');
    await type('');
  return { m };
}

/** [20] Контекст, компакция, стоимость (CC5.1–CC5.5) */
async function section20(shared) {
  const { check, win } = shared;
    console.log('\n[20] Контекст, компакция, стоимость (CC5.1–CC5.5)');
    win.webContents.send('chat:event', { type: 'context', used: 112000, window: 128000, exact: true });
    await new Promise((r) => setTimeout(r, 200));
    const meterInfo = await win.webContents.executeJavaScript(`(() => { const m = document.querySelector('#context-meter'); return { hidden: m.hidden, text: m.textContent, cls: m.className, title: m.title }; })()`);
    check('индикатор контекста виден', !meterInfo.hidden && meterInfo.text === 'контекст 88%', JSON.stringify(meterInfo));
    check('у порога — красный', /ctx-high/.test(meterInfo.cls));
    check('в подсказке токены из окна', /112K из 128K/.test(meterInfo.title), meterInfo.title);
    win.webContents.send('chat:event', {
      type: 'done',
      messages: [
        { role: 'compaction', content: '**Сделано:** база', messages: 8, auto: true },
        { role: 'user', content: 'дальше' },
        { role: 'assistant', content: 'ок', model: 'test-model', usage: { input: 1200, output: 300, cached: 800, total: 1500 } },
      ],
    });
    await new Promise((r) => setTimeout(r, 300));
    const compactCard = await win.webContents.executeJavaScript(`document.querySelector('.compaction-card summary')?.textContent || ''`);
    check('карточка компакции в ленте', /автоматически сжат: 8 сообщений/.test(compactCard), compactCard);
    const usage = await win.webContents.executeJavaScript(`document.querySelector('.msg-usage')?.textContent || ''`);
    check('токены шага в шапке ответа', /↑1K ↓300/.test(usage), usage);
    const typeCmd = async (text) => {
      await win.webContents.executeJavaScript(`(() => { const i = document.querySelector('#input'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); })()`);
      await win.webContents.executeJavaScript(`document.querySelector('#input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))`);
      await new Promise((r) => setTimeout(r, 400));
    };
    await typeCmd('/context');
    const ctx = await win.webContents.executeJavaScript(`[...document.querySelectorAll('.context-row')].map((r) => r.textContent)`);
    check('/context показывает части', ctx.some((t) => t.includes('Результаты инструментов')), JSON.stringify(ctx));
    await win.webContents.executeJavaScript(`document.querySelector('.modal-backdrop .x')?.click()`);
    await typeCmd('/cost');
    const cost = await win.webContents.executeJavaScript(`[...document.querySelectorAll('.context-row')].map((r) => r.textContent).join(' | ')`);
    check('/cost показывает токены и кэш', /1 шагов · ↑1K \(кэш 800\) ↓300/.test(cost), cost);
    check('без цены — честно «цена не задана»', /цена не задана/.test(cost), cost);
    await win.webContents.executeJavaScript(`document.querySelector('.modal-backdrop .x')?.click()`);
}

/** [21] Откат к сообщению (CC6.1) */
async function section21(shared) {
  const { check, rewindCalls, win } = shared;
    console.log('\n[21] Откат к сообщению (CC6.1)');
    await win.webContents.executeJavaScript(`document.querySelector('.session')?.click()`);
    await new Promise((r) => setTimeout(r, 600));
    const btn = await win.webContents.executeJavaScript(`(() => { const b = document.querySelector('.msg-user .rewind-btn'); return { found: Boolean(b), edited: b?.classList.contains('edited') }; })()`);
    check('у своего сообщения есть кнопка отката', btn.found, JSON.stringify(btn));
    check('сообщение с правками отмечено', btn.edited === true);
    await win.webContents.executeJavaScript(`document.querySelector('.msg-user .rewind-btn').click()`);
    await new Promise((r) => setTimeout(r, 400));
    const rw = await win.webContents.executeJavaScript(`(() => {
      const m = document.querySelector('.rewind-modal');
      return {
        found: Boolean(m),
        files: [...(m?.querySelectorAll('.rewind-file') || [])].map((f) => f.textContent),
        recommended: m?.querySelector('.recommended')?.dataset.mode || '',
        note: m?.textContent.includes('run_shell') || false,
      };
    })()`);
    check('окно отката с файлами', rw.found && rw.files.length === 2 && rw.files.some((t) => t.includes('удалить')), JSON.stringify(rw));
    check('рекомендовано «Код и диалог»', rw.recommended === 'both', rw.recommended);
    check('честно про run_shell', rw.note === true);
    await win.webContents.executeJavaScript(`document.querySelector('.rewind-modal .recommended').click()`);
    await new Promise((r) => setTimeout(r, 400));
    check('откат вызван с режимом both и номером сообщения', rewindCalls.some((c) => c.mode === 'both' && c.turn === 0 && c.sessionId === 'test-session'), JSON.stringify(rewindCalls));
    check('текст сообщения вернулся в поле ввода', (await win.webContents.executeJavaScript(`document.querySelector('#input').value`)) === 'Покажи отчёт');
}

/** [22] Чаты по проекту, поиск, /resume, редактирование, # в память (CC6.3–CC6.7, CC4.3) */
async function section22(shared) {
  const { chatStarts, check, m, memoryAppends, rewindCalls, root, sessionListCalls, win } = shared;
    console.log('\n[22] Чаты по проекту, поиск, /resume, редактирование, # в память (CC6.3–CC6.7, CC4.3)');
    const lastList = () => sessionListCalls.at(-1) || {};
    check('список чатов — по текущему проекту', lastList().projectDir === root, JSON.stringify(lastList()));
    await win.webContents.executeJavaScript(`document.querySelector('#sessions-scope').click()`);
    await new Promise((r) => setTimeout(r, 200));
    check('«все проекты» снимает фильтр', lastList().projectDir === '', JSON.stringify(lastList()));
    await win.webContents.executeJavaScript(`(() => { const s = document.querySelector('#sessions-search'); s.value = 'отчёт'; s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await new Promise((r) => setTimeout(r, 450));
    check('поиск уходит в main', lastList().query === 'отчёт', JSON.stringify(lastList()));
    check('фрагмент совпадения в списке', (await win.webContents.executeJavaScript(`document.querySelector('.session-match')?.textContent || ''`)).includes('фрагмент'));

    await win.webContents.executeJavaScript(`document.querySelector('.session').click()`);
    await new Promise((r) => setTimeout(r, 600));
    await win.webContents.executeJavaScript(`document.querySelector('.msg-user .edit-btn').click()`);
    await new Promise((r) => setTimeout(r, 200));
    const editing = await win.webContents.executeJavaScript(`({ value: document.querySelector('#input').value, banner: !document.querySelector('#edit-banner').hidden, marked: Boolean(document.querySelector('.msg-user.editing')) })`);
    check('✎ кладёт текст в поле и показывает плашку', editing.value === 'Покажи отчёт' && editing.banner && editing.marked, JSON.stringify(editing));
    const rewindsBefore = rewindCalls.length;
    await win.webContents.executeJavaScript(`(() => { const i = document.querySelector('#input'); i.value = 'Покажи отчёт за неделю'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()`);
    await new Promise((r) => setTimeout(r, 500));
    check('отправка правки сначала откатывает диалог', rewindCalls.slice(rewindsBefore).some((c) => c.mode === 'conversation' && c.turn === 0), JSON.stringify(rewindCalls.slice(rewindsBefore)));
    check('затем уходит новый текст', chatStarts.some((c) => c.displayText === 'Покажи отчёт за неделю'), JSON.stringify(chatStarts.map((c) => c.displayText)));

    await win.webContents.executeJavaScript(`(() => { const i = document.querySelector('#input'); i.value = '# тесты запускать через npm.cmd'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()`);
    await new Promise((r) => setTimeout(r, 300));
    const rec = await win.webContents.executeJavaScript(`document.querySelector('.remember-modal .recommended')?.dataset.scope || ''`);
    check('# открывает «Запомнить?», рекомендована память проекта', rec === 'project', rec);
    await win.webContents.executeJavaScript(`document.querySelector('.remember-modal .recommended').click()`);
    await new Promise((r) => setTimeout(r, 300));
    check('строка ушла в память, а не агенту', memoryAppends.some((m) => m.text === 'тесты запускать через npm.cmd' && m.scope === 'project') && !chatStarts.some((c) => /npm\.cmd/.test(c.text)), JSON.stringify(memoryAppends));
}

/** [23] Хуки: /hooks и карточка Stop (ADR 0035) */
async function section23(shared) {
  const { check, win } = shared;
    console.log('\n[23] Хуки: /hooks и карточка Stop (ADR 0035)');
    await win.webContents.executeJavaScript(`(() => { const i = document.querySelector('#input'); i.value = '/hooks'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()`);
    await new Promise((r) => setTimeout(r, 400));
    const hookRows = await win.webContents.executeJavaScript(`[...document.querySelectorAll('.hook-row')].map((r) => r.textContent)`);
    check('/hooks показывает хуки с источником', hookRows.some((t) => t.includes('PreToolUse · write_file') && t.includes('node check.js') && t.includes('проект')), JSON.stringify(hookRows));
    await win.webContents.executeJavaScript(`document.querySelector('.modal-backdrop .x')?.click()`);
    win.webContents.send('chat:event', { type: 'done', messages: [{ role: 'user', content: 'сделай' }, { role: 'hook', event: 'Stop', content: '[Хук Stop, раунд 1] Работа не принята: тесты не запускались' }] });
    await new Promise((r) => setTimeout(r, 300));
    const hookCard = await win.webContents.executeJavaScript(`document.querySelector('.hook-card')?.textContent || ''`);
    check('замечание хука — отдельной карточкой, не репликой пользователя', /Хук Stop/.test(hookCard) && /тесты не запускались/.test(hookCard), hookCard);
}

/** @param {object} shared окно, заглушки и журналы вызовов из scripts/test-ui.mjs */
export async function run(shared) {
  for (const section of [section17, section18, section19, section20, section21, section22, section23]) Object.assign(shared, (await section(shared)) || {});
}
