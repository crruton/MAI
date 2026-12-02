import { evaluate, classifyTool } from '../electron/lib/policy.js';
import {
  normalizeMode,
  modePrompt,
  PERMISSION_MODES,
  DEFAULT_PERMISSION_MODE,
  MODE_INFO,
} from '../electron/lib/permissions.js';

let pass = 0;
let fail = 0;
function check(name, cond, extra = '') {
  if (cond) {
    pass += 1;
    console.log(`  OK   ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${name} ${extra}`);
  }
}

// Решение — рабочий движок policy.evaluate (ADR 0027), классы — его таблица. Раньше тест проверял
// упрощённый decide() из permissions.js, которым приложение не пользовалось (R1.1).
const decide = ({ mode, tool }) => evaluate({ mode, tool, subject: tool === 'run_shell' ? 'npm test' : 'src/a.js' });
const isWriteTool = (t) => classifyTool(t) === 'write';
const isShellTool = (t) => classifyTool(t) === 'exec';
const isReadTool = (t) => classifyTool(t) === 'read';
// В «Плане» agent.js скрывает всё, что не чтение.
const hiddenToolsForMode = (mode) =>
  new Set(normalizeMode(mode) === 'plan' ? ['write_file', 'edit_file', 'run_shell', 'memory_append', 'read_file', 'grep'].filter((t) => !isReadTool(t)) : []);

console.log('\n[1] Нормализация режима');
check('manual проходит', normalizeMode('manual') === 'manual');
check('старое auto → bypass (миграция)', normalizeMode('auto') === 'bypass');
check('bypass проходит', normalizeMode('bypass') === 'bypass');
check('dontAsk проходит', normalizeMode('dontAsk') === 'dontAsk');
check('acceptEdits проходит', normalizeMode('acceptEdits') === 'acceptEdits');
check('plan проходит', normalizeMode('plan') === 'plan');
check('мусор → manual', normalizeMode('hack') === DEFAULT_PERMISSION_MODE);
check('пусто → manual', normalizeMode('') === DEFAULT_PERMISSION_MODE);
check('null → manual', normalizeMode(null) === DEFAULT_PERMISSION_MODE);
check('все режимы описаны', PERMISSION_MODES.every((id) => MODE_INFO[id]?.label));

console.log('\n[2] Классификация инструментов');
check('write_file — запись', isWriteTool('write_file'));
check('edit_file — запись', isWriteTool('edit_file'));
check('run_shell — команда', isShellTool('run_shell'));
check('read_file — чтение', isReadTool('read_file'));
check('grep — чтение', isReadTool('grep'));
check('mcp__x__y — не запись', !isWriteTool('mcp__x__y'));

console.log('\n[3] Режим «Вручную»: спрашивает про всё опасное');
for (const tool of ['write_file', 'edit_file', 'run_shell', 'mcp__server__tool']) {
  const d = decide({ mode: 'manual', tool: tool });
  check(`manual + ${tool} → ask`, d.action === 'ask', JSON.stringify(d));
}
for (const tool of ['read_file', 'list_files', 'grep', 'load_skill']) {
  const d = decide({ mode: 'manual', tool: tool });
  check(`manual + ${tool} → allow (чтение)`, d.action === 'allow', JSON.stringify(d));
}

console.log('\n[4] Режим «Без вопросов»: разрешает без вопроса');
for (const tool of ['write_file', 'edit_file', 'run_shell', 'mcp__server__tool']) {
  const d = decide({ mode: 'bypass', tool: tool });
  check(`bypass + ${tool} → allow`, d.action === 'allow', JSON.stringify(d));
}
check('bypass — только для admin', MODE_INFO.bypass.adminOnly === true);
check('bypass помечен предупреждением', MODE_INFO.bypass.warning === true);

console.log('\n[4a] Режим «Только разрешённое»: отказ без вопроса');
for (const tool of ['write_file', 'run_shell', 'mcp__server__tool']) {
  const d = decide({ mode: 'dontAsk', tool: tool });
  check(`dontAsk + ${tool} → deny`, d.action === 'deny', JSON.stringify(d));
}
check('dontAsk + read_file → allow', decide({ mode: 'dontAsk', tool: 'read_file' }).action === 'allow');

console.log('\n[5] Режим «Принимать правки»');
check('acceptEdits + write_file → allow', decide({ mode: 'acceptEdits', tool: 'write_file' }).action === 'allow');
check('acceptEdits + edit_file → allow', decide({ mode: 'acceptEdits', tool: 'edit_file' }).action === 'allow');
check('acceptEdits + run_shell → ask', decide({ mode: 'acceptEdits', tool: 'run_shell' }).action === 'ask');
check('acceptEdits + mcp → ask', decide({ mode: 'acceptEdits', tool: 'mcp__s__t' }).action === 'ask');
check('acceptEdits + read_file → allow', decide({ mode: 'acceptEdits', tool: 'read_file' }).action === 'allow');

console.log('\n[6] Режим «План»: запрещает изменения');
for (const tool of ['write_file', 'edit_file', 'run_shell', 'mcp__server__tool']) {
  const d = decide({ mode: 'plan', tool: tool });
  check(`plan + ${tool} → deny`, d.action === 'deny', JSON.stringify(d));
  check(`plan + ${tool}: есть причина`, Boolean(d.reason), JSON.stringify(d));
}
check('plan + read_file → allow', decide({ mode: 'plan', tool: 'read_file' }).action === 'allow');
check('plan + grep → allow', decide({ mode: 'plan', tool: 'grep' }).action === 'allow');

console.log('\n[7] Скрытие инструментов в режиме «План»');
const hidden = hiddenToolsForMode('plan');
check('write_file скрыт', hidden.has('write_file'));
check('edit_file скрыт', hidden.has('edit_file'));
check('run_shell скрыт', hidden.has('run_shell'));
check('read_file не скрыт', !hidden.has('read_file'));
check('в manual ничего не скрыто', hiddenToolsForMode('manual').size === 0);
check('в bypass ничего не скрыто', hiddenToolsForMode('bypass').size === 0);
check('в acceptEdits ничего не скрыто', hiddenToolsForMode('acceptEdits').size === 0);

console.log('\n[8] Промпт режима');
check('plan упоминает альтернативы', /альтернатив/i.test(modePrompt('plan')));
check('plan запрещает изменения', /не меняешь файлы/i.test(modePrompt('plan')));
check('bypass упоминает guardrails', /guardrails/i.test(modePrompt('bypass')));
check('dontAsk про правила', /правил/i.test(modePrompt('dontAsk')));
check('acceptEdits про команды', /команды/i.test(modePrompt('acceptEdits')));
check('manual про подтверждение', /подтвержда/i.test(modePrompt('manual')));
check('промпт не пустой для всех', PERMISSION_MODES.every((m) => modePrompt(m).length > 50));

console.log('\n[9] Неизвестный режим не открывает доступ');
const unknown = decide({ mode: 'superuser', tool: 'write_file' });
check('неизвестный режим → ask, не allow', unknown.action === 'ask', JSON.stringify(unknown));

console.log(`\nИтог: ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
