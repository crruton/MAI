/**
 * Снимки окна для README и ручной проверки вида (MAI_UI_SHOT=папка); в проверки не входят.
 * Вынесено из scripts/test-ui.mjs (R5.4).
 */
import fs from 'node:fs';
import path from 'node:path';

/** @param {import('electron').BrowserWindow} win окно UI-теста */
export async function captureScreens(win) {
  win.setSize(1280, 800);
  await new Promise((r) => setTimeout(r, 300));
  fs.writeFileSync(path.join(process.env.MAI_UI_SHOT, 'main.png'), (await win.webContents.capturePage()).toPNG());
  // Снимок для README: те же элементы, подписи тестовых заглушек — на примеры.
  win.setSize(1424, 880);
  await win.webContents.executeJavaScript(`(() => {
    document.querySelector('#runner-chip .runner-name').textContent = 'MAI · DeepSeek V4.1 Flash';
    document.querySelector('#conn span').textContent = 'MAI подключён';
    document.querySelector('#project-name').textContent = 'Desktop\\\\mai-code';
    const st = document.querySelector('#statusline'); if (st) st.textContent = 'DeepSeek V4.1 Flash · Вручную · ⎇ dev';
    const box = document.querySelector('#sessions');
    const rows = [['Разобрать структуру проекта', '22:31'], ['Обновить зависимости на ветке', '21:05'], ['Тесты для модуля оплаты', 'вчера'], ['Отчёт: куда уходят данные', '22.11']];
    document.querySelector('#toasts')?.replaceChildren();
    box.innerHTML = rows.map(([t, d], i) => '<button class="session' + (i ? '' : ' active') + '" type="button"><span class="session-title">' + t + '</span><span class="session-meta">DeepSeek V4.1 Flash · ' + d + '</span></button>').join('');
  })()`);
  await new Promise((r) => setTimeout(r, 400));
  fs.writeFileSync(path.join(process.env.MAI_UI_SHOT, 'readme.png'), (await win.webContents.capturePage()).toPNG());
  // Панель «Провайдеры» для README — открыта, как пользователь: чип «Кто выполняет» → «Провайдеры…».
  await win.webContents.executeJavaScript(`document.querySelector('#runner-chip').click(); document.querySelector('#runner-pop [data-panel="providers"]')?.click()`);
  await new Promise((r) => setTimeout(r, 600));
  fs.writeFileSync(path.join(process.env.MAI_UI_SHOT, 'providers.png'), (await win.webContents.capturePage()).toPNG());
  await win.webContents.executeJavaScript(`document.querySelector('.modal-backdrop .x')?.click()`);
  win.setSize(1280, 800);
  await win.webContents.executeJavaScript(`document.querySelector('#turn-chip')?.click()`);
  await new Promise((r) => setTimeout(r, 300));
  fs.writeFileSync(path.join(process.env.MAI_UI_SHOT, 'turn-pop.png'), (await win.webContents.capturePage()).toPNG());
  await win.webContents.executeJavaScript(`document.querySelector('#turn-chip')?.click()`);
  for (const [id, file] of [['#runner-chip', 'runner.png'], ['#project-menu-btn', 'project-menu.png'], ['#connections-menu-btn', 'connections-menu.png'], ['#project-btn', 'sidebar-menu.png']]) {
    await win.webContents.executeJavaScript(`document.querySelector('${id}')?.click()`);
    await new Promise((r) => setTimeout(r, 300));
    fs.writeFileSync(path.join(process.env.MAI_UI_SHOT, file), (await win.webContents.capturePage()).toPNG());
    await win.webContents.executeJavaScript(`document.body.click()`);
  }
  await win.webContents.executeJavaScript(`(() => { const i = document.querySelector('#input'); i.focus(); i.value = '/'; i.setSelectionRange(1, 1); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await new Promise((r) => setTimeout(r, 500));
  fs.writeFileSync(path.join(process.env.MAI_UI_SHOT, 'slash.png'), (await win.webContents.capturePage()).toPNG());
  await win.webContents.executeJavaScript(`(() => { const i = document.querySelector('#input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await win.webContents.executeJavaScript(`document.querySelector('#settings-btn').click()`);
  await new Promise((r) => setTimeout(r, 600));
  fs.writeFileSync(path.join(process.env.MAI_UI_SHOT, 'settings.png'), (await win.webContents.capturePage()).toPNG());
  await win.webContents.executeJavaScript(`document.querySelector('.settings-tab[data-tab="Обслуживание"]')?.click()`);
  await new Promise((r) => setTimeout(r, 300));
  fs.writeFileSync(path.join(process.env.MAI_UI_SHOT, 'settings-care.png'), (await win.webContents.capturePage()).toPNG());
  await win.webContents.executeJavaScript(`document.querySelector('.modal-backdrop .x')?.click()`);
}
