/**
 * UI-тест, набор 1: разделы [1]–[10] (R5.4). Запускается из scripts/test-ui.mjs в общем
 * окне и с общими заглушками IPC; разделы идут по порядку и опираются на состояние окна после
 * предыдущих. Каждый раздел — своя функция; общее между разделами — в `shared`.
 */

/** [1] Селектор режимов в DOM */
async function section1(shared) {
  const { check, win } = shared;
    console.log('\n[1] Селектор режимов в DOM');
    // С N9 режим — в окне чипа хода: открываем его, как пользователь.
    await win.webContents.executeJavaScript(`document.querySelector('#turn-chip')?.click()`);
    await new Promise((r) => setTimeout(r, 200));
    const info = await win.webContents.executeJavaScript(`(() => {
      const sel = document.querySelector('#mode-select');
      if (!sel) return { found: false };
      const rect = sel.getBoundingClientRect();
      const style = getComputedStyle(sel);
      return {
        found: true,
        options: [...sel.options].map((o) => ({ value: o.value, text: o.text })),
        value: sel.value,
        visible: rect.width > 0 && rect.height > 0,
        display: style.display,
        visibility: style.visibility,
        opacity: style.opacity,
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        inViewport: rect.top >= 0 && rect.bottom <= window.innerHeight,
      };
    })()`);

    check('элемент #mode-select существует', info.found === true);
    check('селектор виден (есть размеры)', info.visible === true, JSON.stringify(info));
    check('display не none', info.display !== 'none', info.display);
    check('visibility не hidden', info.visibility !== 'hidden', info.visibility);
    check('opacity не 0', info.opacity !== '0', info.opacity);
    check('селектор в пределах окна', info.inViewport === true, JSON.stringify(info));
    check('опций 5', info.options?.length === 5, JSON.stringify(info.options));
    await win.webContents.executeJavaScript(`document.body.click()`);
    check(
      'подписи режимов на месте',
      info.options?.map((o) => o.text).join(',') === 'Вручную,Принимать правки,План,Только разрешённое,⚠ Без вопросов',
      JSON.stringify(info.options),
    );
    const bypassDisabled = await win.webContents.executeJavaScript(
      `document.querySelector('#mode-select option[value="bypass"]')?.disabled === true`,
    );
    check('«Без вопросов» недоступен, если main пометил disabled', bypassDisabled === true);
    check('выбран manual', info.value === 'manual', info.value);
}

/** [1b] Контраст раскрытого списка */
async function section1b(shared) {
  const { check, win } = shared;
    console.log('\n[1b] Контраст раскрытого списка');
    const contrast = await win.webContents.executeJavaScript(`(() => {
      const lum = (rgb) => {
        const m = /rgba?\\(([^)]+)\\)/.exec(rgb || '');
        if (!m) return null;
        const [r, g, b, a = 1] = m[1].split(',').map((v) => parseFloat(v));
        if (a === 0) return null;
        const f = (c) => {
          const s = c / 255;
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      const sel = document.querySelector('#mode-select');
      const opt = sel.options[0];
      const os = getComputedStyle(opt);
      const ss = getComputedStyle(sel);
      const bg = lum(os.backgroundColor);
      const fg = lum(os.color);
      return {
        colorScheme: getComputedStyle(document.documentElement).colorScheme,
        optionBg: os.backgroundColor,
        optionColor: os.color,
        selectBg: ss.backgroundColor,
        contrast: bg === null || fg === null ? null : Math.round(((Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05)) * 100) / 100,
      };
    })()`);
    check('color-scheme dark', /dark/.test(contrast.colorScheme || ''), contrast.colorScheme);
    check('фон опции не прозрачный', contrast.optionBg !== 'rgba(0, 0, 0, 0)', contrast.optionBg);
    check(
      'контраст текста опции ≥ 4.5',
      typeof contrast.contrast === 'number' && contrast.contrast >= 4.5,
      JSON.stringify(contrast),
    );
    check('фон селектора совпадает с фоном опции', contrast.selectBg === contrast.optionBg, JSON.stringify(contrast));
}

/** [2] API моста доступен */
async function section2(shared) {
  const { check, win } = shared;
    console.log('\n[2] API моста доступен');
    const bridge = await win.webContents.executeJavaScript(`(() => ({
      hasMai: typeof window.mai === 'object',
      hasPermissions: typeof window.mai?.permissions === 'object',
      hasModes: typeof window.mai?.permissions?.modes === 'function',
      hasSet: typeof window.mai?.permissions?.set === 'function',
      hasOcr: typeof window.mai?.ocr === 'object',
      hasOcrStatus: typeof window.mai?.ocr?.status === 'function',
      hasOcrRecognize: typeof window.mai?.ocr?.recognize === 'function',
    }))()`);
    check('window.mai есть', bridge.hasMai === true);
    check('window.mai.permissions есть', bridge.hasPermissions === true);
    check('permissions.modes — функция', bridge.hasModes === true);
    check('permissions.set — функция', bridge.hasSet === true);
    check('window.mai.ocr есть', bridge.hasOcr === true);
    check('ocr.status — функция', bridge.hasOcrStatus === true);
    check('ocr.recognize — функция', bridge.hasOcrRecognize === true);
}

/** [3] Переключение режима через UI */
async function section3(shared) {
  const { check, win } = shared;
    console.log('\n[3] Переключение режима через UI');
    const switched = await win.webContents.executeJavaScript(`(async () => {
      const sel = document.querySelector('#mode-select');
      sel.value = 'plan';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 300));
      return { value: sel.value, hasPlanClass: sel.classList.contains('mode-plan') };
    })()`);
    check('значение переключилось на plan', switched.value === 'plan', switched.value);
    check('класс mode-plan применён', switched.hasPlanClass === true);
}

/** [4] Ошибки в консоли */
async function section4(shared) {
  const { check, errors } = shared;
    console.log('\n[4] Ошибки в консоли');
    const real = errors.filter((e) => !/Autofill|DevTools|Electron Security/i.test(e));
    check('нет ошибок JS', real.length === 0, real.join(' | '));
}

/** [5] Голосовой ввод и настройки MAS */
async function section5(shared) {
  const { check, win } = shared;
    console.log('\n[5] Голосовой ввод и настройки MAS');
    const mic = await win.webContents.executeJavaScript(`(() => {
      const b = document.querySelector('#mic');
      if (!b) return { found: false };
      const r = b.getBoundingClientRect();
      return {
        found: true,
        visible: r.width > 0 && r.height > 0,
        disabled: b.disabled,
        label: b.getAttribute('aria-label'),
        title: b.getAttribute('title'),
      };
    })()`);
    check('кнопка #mic существует', mic.found === true);
    check('кнопка #mic видна', mic.visible === true, JSON.stringify(mic));
    check('кнопка #mic активна', mic.disabled === false);
    check(
      'подсказка упоминает MAS',
      /MAS/.test(mic.title || '') && mic.label === 'Голосовой ввод',
      JSON.stringify(mic),
    );

    const masSettings = await win.webContents.executeJavaScript(`(async () => {
      document.querySelector('#settings-btn').click();
      await new Promise((r) => setTimeout(r, 500));
      const body = document.querySelector('.modal-body');
      if (!body) return { open: false };
      // С N9 настройки — вкладками: голос на своей.
      document.querySelector('.settings-tab[data-tab="Голос и OCR"]')?.click();
      const text = body.innerText;
      const raw = body.textContent;
      const inputs = [...body.querySelectorAll('input')].map((i) => i.value);
      const buttons = [...body.querySelectorAll('button')].map((b) => b.innerText.trim());
      return {
        open: true,
        hasGroup: raw.includes('Голос — распознавание речи') && raw.includes('Движок'),
        hasHint: text.includes('кнопка микрофона'),
        hasToken: /api-token/.test(text),
        hasUrl: inputs.includes('http://127.0.0.1:8765'),
        hasModel: inputs.includes('gigaam-v3-e2e-ctc'),
        hasCheckButton: buttons.includes('Проверить связь'),
      };
    })()`);
    check('окно настроек открылось', masSettings.open === true);
    check('раздел MAS есть', masSettings.hasGroup === true, JSON.stringify(masSettings));
    check('подсказка про микрофон есть', masSettings.hasHint === true);
    check('адрес MAS по умолчанию', masSettings.hasUrl === true);
    check('модель по умолчанию', masSettings.hasModel === true);
    check('кнопка проверки связи есть', masSettings.hasCheckButton === true);
    check('подсказка про api-token есть', masSettings.hasToken === true);
}

/** [6] Полоса заголовка и drag-регионы (ADR 0022) */
async function section6(shared) {
  const { check, win } = shared;
    console.log('\n[6] Полоса заголовка и drag-регионы (ADR 0022)');
    const titlebar = await win.webContents.executeJavaScript(`(() => {
      const bar = document.querySelector('.topbar');
      const row = document.querySelector('.topbar-row-main');
      const btn = document.querySelector('.topbar button');
      const sel = document.querySelector('.topbar .pick-list');
      const cs = getComputedStyle(bar);
      const rs = getComputedStyle(row);
      return {
        barRegion: cs.webkitAppRegion || cs.getPropertyValue('-webkit-app-region'),
        btnRegion: btn ? getComputedStyle(btn).getPropertyValue('-webkit-app-region') : null,
        selRegion: sel ? getComputedStyle(sel).getPropertyValue('-webkit-app-region') : null,
        rowPaddingRight: parseFloat(rs.paddingRight) || 0,
        barHeight: Math.round(bar.getBoundingClientRect().height),
      };
    })()`);
    check('верхняя панель тянет окно', titlebar.barRegion === 'drag', JSON.stringify(titlebar));
    check('кнопки панели не тянут окно', titlebar.btnRegion === 'no-drag', JSON.stringify(titlebar));
    check('списки панели не тянут окно', titlebar.selRegion === 'no-drag', JSON.stringify(titlebar));
    check('есть отступ под кнопки окна', titlebar.rowPaddingRight >= 16, JSON.stringify(titlebar));
    check('панель не ниже полосы заголовка', titlebar.barHeight >= 36, JSON.stringify(titlebar));
}

/** [7] Переменные полосы заголовка */
async function section7(shared) {
  const { check, win } = shared;
    console.log('\n[7] Переменные полосы заголовка');
    const envVars = await win.webContents.executeJavaScript(`(() => {
      const probe = document.createElement('div');
      probe.style.cssText = 'position:fixed;left:0;top:0;width:env(titlebar-area-width, 0px);height:env(titlebar-area-height, 0px)';
      document.body.appendChild(probe);
      const rect = probe.getBoundingClientRect();
      probe.remove();
      return { width: Math.round(rect.width), height: Math.round(rect.height) };
    })()`);
    check('env(titlebar-area-width) определён', envVars.width > 0, JSON.stringify(envVars));
    check('env(titlebar-area-height) = 36', envVars.height === 36, JSON.stringify(envVars));
}

/** [8] Кнопки окна не накрывают кнопки панели */
async function section8(shared) {
  const { check, win } = shared;
    console.log('\n[8] Кнопки окна не накрывают кнопки панели');
    const overlap = await win.webContents.executeJavaScript(`(() => {
      const probe = document.createElement('div');
      probe.style.cssText = 'position:fixed;left:0;top:0;width:env(titlebar-area-width, 0px);height:env(titlebar-area-height, 0px)';
      document.body.appendChild(probe);
      const area = probe.getBoundingClientRect();
      probe.remove();
      // Область кнопок окна: справа от titlebar-area-width, высотой titlebar-area-height.
      const buttons = { left: area.width, top: 0, right: window.innerWidth, bottom: area.height };
      const hits = [];
      for (const node of document.querySelectorAll('.topbar button, .topbar select')) {
        const r = node.getBoundingClientRect();
        const intersects = r.left < buttons.right && r.right > buttons.left
          && r.top < buttons.bottom && r.bottom > buttons.top;
        if (intersects) hits.push((node.id || node.textContent || '').trim().slice(0, 20));
      }
      return {
        areaWidth: Math.round(area.width),
        areaHeight: Math.round(area.height),
        hits,
      };
    })()`);
    check('область кнопок окна определена', overlap.areaWidth > 0 && overlap.areaHeight > 0, JSON.stringify(overlap));
    check('ни один элемент панели не под кнопками окна', overlap.hits.length === 0, JSON.stringify(overlap));
}

/** [9] Окно досок: drag-регионы */
async function section9(shared) {
  const { check, issueSyncCalls, path, root, win } = shared;
    console.log('\n[9] Окно досок: drag-регионы');
    await win.loadFile(path.join(root, 'renderer', 'board.html'), { query: { board: 'delivery' } });
    await new Promise((r) => setTimeout(r, 1200));
    const boardBar = await win.webContents.executeJavaScript(`(() => {
      const bar = document.querySelector('.board-topbar');
      if (!bar) return { found: false };
      const tab = bar.querySelector('.tab');
      const cs = getComputedStyle(bar);
      return {
        found: true,
        barRegion: cs.getPropertyValue('-webkit-app-region'),
        tabRegion: tab ? getComputedStyle(tab).getPropertyValue('-webkit-app-region') : null,
        paddingRight: parseFloat(cs.paddingRight) || 0,
      };
    })()`);
    check('панель досок найдена', boardBar.found === true);
    check('панель досок тянет окно', boardBar.barRegion === 'drag', JSON.stringify(boardBar));
    check('вкладки досок не тянут окно', boardBar.tabRegion === 'no-drag', JSON.stringify(boardBar));
    check('у панели досок есть отступ под кнопки окна', boardBar.paddingRight >= 16, JSON.stringify(boardBar));
    const shipCards = await win.webContents.executeJavaScript(`(() => [...document.querySelectorAll('.ship-card')].map((c) => c.innerText.replace(/\\s+/g, ' ').trim()))()`);
    check('доска «Доставка»: карточки MR MAI Ship', shipCards.length === 3 && /пауза/.test(shipCards[2]) && /нужен человек/.test(shipCards[0]) && /pipeline ✗/.test(shipCards[0]) && /blocking/.test(shipCards[0]) && /require_human/.test(shipCards[0]) && /\$0\.42/.test(shipCards[0]) && /ещё не оценил/.test(shipCards[1]), JSON.stringify(shipCards));
    await win.webContents.executeJavaScript(`document.querySelector('[data-act=ship-sync-issues]')?.click()`);
    await new Promise((r) => setTimeout(r, 400));
    const syncToast = await win.webContents.executeJavaScript(`[...document.querySelectorAll('.toast, #toast, .toasts > *')].map((n) => n.textContent).join(' | ')`);
    check('«Задачи Multica»: вызов синхронизации и итог (E3.C4)', issueSyncCalls.length === 1 && /MAI-1 → done/.test(syncToast), `${issueSyncCalls.length} ${syncToast}`);
}

/** [10] Панель «Память»: версии и откат */
async function section10(shared) {
  const { check, path, root, win } = shared;
    console.log('\n[10] Панель «Память»: версии и откат');
    await win.loadFile(path.join(root, 'renderer', 'index.html'));
    await new Promise((r) => setTimeout(r, 2000));
    const memoryPanel = await win.webContents.executeJavaScript(`(async () => {
      const btn = document.querySelector('[data-panel="memory"]');
      if (!btn) return { found: false };
      btn.click();
      await new Promise((r) => setTimeout(r, 600));
      const body = document.querySelector('.modal-body');
      if (!body) return { found: true, open: false };
      const buttons = [...body.querySelectorAll('button')].map((b) => b.innerText.trim());
      const areas = [...body.querySelectorAll('textarea')].map((t) => t.value);
      const items = [...body.querySelectorAll('.list-item')].map((i) => i.innerText.replace(/\\s+/g, ' ').trim());
      return {
        found: true,
        open: true,
        buttons,
        areas,
        items,
        title: document.querySelector('.modal-head h2')?.innerText || '',
        // Индикатор предела (CC4.5): длинный текст — предупреждение.
        meter: (() => {
          const area = body.querySelectorAll('textarea')[0];
          const before = body.querySelector('.memory-meter-project')?.textContent || '';
          area.value = 'x'.repeat(12050);
          area.dispatchEvent(new Event('input'));
          const node = body.querySelector('.memory-meter-project');
          const after = { text: node?.textContent || '', over: node?.classList.contains('over') };
          area.value = 'память проекта';
          area.dispatchEvent(new Event('input'));
          return { before, after };
        })(),
      };
    })()`);
    check('индикатор памяти: размер из предела, сверх — предупреждение', /^14 из 12000 символов в промпте$/.test(memoryPanel.meter?.before) && memoryPanel.meter?.after?.over && /только первые 12000/.test(memoryPanel.meter?.after?.text), JSON.stringify(memoryPanel.meter));
    check('кнопка панели «Память» найдена', memoryPanel.found === true);
    check('окно памяти открылось', memoryPanel.open === true, JSON.stringify(memoryPanel));
    check('заголовок окна памяти', memoryPanel.title === 'Память (memory.md)', memoryPanel.title);
    check('два поля памяти', memoryPanel.areas?.length === 2, JSON.stringify(memoryPanel.areas));
    check('поле проекта заполнено', memoryPanel.areas?.[0] === 'память проекта', memoryPanel.areas?.[0]);
    check('поле глобальной заполнено', memoryPanel.areas?.[1] === 'глобальная память', memoryPanel.areas?.[1]);
    check(
      'кнопки версий есть',
      memoryPanel.buttons?.includes('Версии проекта') && memoryPanel.buttons?.includes('Версии глобальной'),
      JSON.stringify(memoryPanel.buttons),
    );
    check('история проекта показана по умолчанию', memoryPanel.items?.length === 2, JSON.stringify(memoryPanel.items));
    check(
      'в истории есть номер версии и пометка',
      /v2/.test(memoryPanel.items?.[0] || '') && /текущая/.test(memoryPanel.items?.[0] || ''),
      JSON.stringify(memoryPanel.items),
    );
    check(
      'у версии есть действия',
      /Показать/.test(memoryPanel.items?.[0] || '') && /Откатить/.test(memoryPanel.items?.[0] || ''),
      JSON.stringify(memoryPanel.items),
    );
}

/** @param {object} shared окно, заглушки и журналы вызовов из scripts/test-ui.mjs */
export async function run(shared) {
  for (const section of [section1, section1b, section2, section3, section4, section5, section6, section7, section8, section9, section10]) Object.assign(shared, (await section(shared)) || {});
}
