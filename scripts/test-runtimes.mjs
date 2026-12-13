/**
 * Внешние рантаймы (ADR 0029): режим разрешений, сборка команды, запуск без оболочки.
 */
import {
  RUNTIME_PRESETS,
  permissionPlan,
  buildCommand,
  buildDockerCommand,
  spawnPlan,
  escapeCmdArgument,
  startRuntime,
  supportsStdin,
  probeRuntime,
  versionOf,
  compareVersions,
  exportRuntimes,
  importRuntimes,
} from '../electron/lib/runtimes.js';
import { check, pass, fail } from './lib/check.mjs';

const preset = (id, extra = {}) => ({ ...RUNTIME_PRESETS[id], args: [...RUNTIME_PRESETS[id].args], ...extra });
const vars = { prompt: 'сделай', model: 'm', projectDir: '/p', target: '' };

console.log('\n[1] Режим разрешений → флаги CLI');
check('Claude «План» → --permission-mode plan', permissionPlan(preset('claude'), 'plan').args.join(' ') === '--permission-mode plan');
check('Claude «Без вопросов» → bypassPermissions', permissionPlan(preset('claude'), 'bypass').args.includes('bypassPermissions'));
check('Codex «Вручную» → read-only', permissionPlan(preset('codex'), 'manual').args.join(' ') === '--sandbox read-only');
check('Codex «Правки» → workspace-write', permissionPlan(preset('codex'), 'acceptEdits').args.includes('workspace-write'));
check('Gemini «План» на хосте — отказ', permissionPlan(preset('gemini'), 'plan').ok === false);
check('Gemini «Правки» → auto_edit', permissionPlan(preset('gemini'), 'acceptEdits').args.includes('auto_edit'));
check('OpenCode «План» → агент plan', permissionPlan(preset('opencode'), 'plan').args.join(' ') === '--agent plan');
check('OpenCode «Вручную» → агент plan', permissionPlan(preset('opencode'), 'manual').args.join(' ') === '--agent plan');
check('OpenCode «Правки» — запуск без флагов', permissionPlan(preset('opencode'), 'acceptEdits').ok === true && permissionPlan(preset('opencode'), 'acceptEdits').args.length === 0);
check('OpenCode «Без вопросов» → --auto', permissionPlan(preset('opencode'), 'bypass').args.join(' ') === '--auto');
check('рантайм без флагов: отказ со подсказкой про docker', /docker/.test(permissionPlan(preset('herdr'), 'plan').error || ''));
const docker = preset('opencode', { mode: 'docker', image: 'img' });
check('docker «План» — только чтение', permissionPlan(docker, 'plan').readOnly === true);
check('docker «Вручную» — только чтение', permissionPlan(docker, 'manual').readOnly === true);
check('docker «Правки» — запись', permissionPlan(docker, 'acceptEdits').readOnly === false);
check('сменили команду пресета — флаги пресета не применяются', permissionPlan({ ...preset('claude'), command: 'my-claude', permissionArgs: undefined }, 'plan').ok === false);
check('свои флаги в permissionArgs работают', permissionPlan({ command: 'x', permissionArgs: { plan: ['--ro'] } }, 'plan').args[0] === '--ro');

console.log('\n[2] Сборка команды');
const codexPlan = buildCommand(preset('codex'), vars, { modeArgs: ['--sandbox', 'read-only'] });
check('флаги Codex после подкоманды exec', codexPlan.args.join(' ') === 'exec --sandbox read-only сделай', codexPlan.args.join(' '));
const claudePlan = buildCommand(preset('claude'), vars, { modeArgs: ['--permission-mode', 'plan'] });
check('флаги Claude в начале', claudePlan.args.join(' ') === '--permission-mode plan -p сделай', claudePlan.args.join(' '));
const ocPlan = buildCommand(preset('opencode'), vars, { modeArgs: ['--agent', 'plan'] });
check('флаги OpenCode после подкоманды run', ocPlan.args.join(' ') === 'run --agent plan --format json сделай', ocPlan.args.join(' '));
check('Codex через stdin: вместо запроса «-»', buildCommand(preset('codex'), vars, { stdin: true }).args.join(' ') === 'exec -');
check('Claude через stdin: запроса в аргументах нет', !buildCommand(preset('claude'), vars, { stdin: true }).args.includes('сделай'));
check('Claude и Codex умеют stdin', supportsStdin(preset('claude')) && supportsStdin(preset('codex')));
check('OpenCode stdin не объявлял', !supportsStdin(preset('opencode')));
const ro = buildDockerCommand(docker, vars, '/p', { readOnly: true });
check('docker: проект смонтирован :ro', ro.args.includes('/p:/workspace:ro'), ro.args.join(' '));
check('docker: без readOnly — rw', buildDockerCommand(docker, vars, '/p').args.includes('/p:/workspace'));

console.log('\n[3] Запуск без оболочки');
const posix = spawnPlan('claude', ['-p', 'a & b\n%PATH%'], { platform: 'linux' });
check('POSIX: аргументы без изменений', posix.file === 'claude' && posix.args[1] === 'a & b\n%PATH%');
const exe = spawnPlan('codex', ['exec', 'x & y'], { platform: 'win32', resolve: () => 'C:\\bin\\codex.exe' });
check('Windows .exe: без cmd.exe', exe.file.endsWith('codex.exe') && exe.args[1] === 'x & y' && !exe.shim);
const shim = spawnPlan('claude', ['-p', 'a & b | c %PATH% "q"\nвторая строка'], {
  platform: 'win32',
  resolve: () => 'C:\\Users\\u\\AppData\\Roaming\\npm\\claude.cmd',
});
const line = shim.args[3];
check('Windows .cmd: через cmd.exe /d /s /c', shim.args.slice(0, 3).join(' ') === '/d /s /c' && shim.options.windowsVerbatimArguments === true);
check('& экранирован', line.includes('^&') && !/[^^]&/.test(line), line);
check('| экранирован', line.includes('^|'), line);
check('% экранирован', line.includes('^%PATH^%'), line);
check('кавычка в запросе экранирована', line.includes('\\^"q\\^"'), line);
check('перевода строки в командной строке нет', !/\n/.test(line));
check('замена перевода строки отмечена', shim.flattened === true);
const local = spawnPlan('tool', ['a&b'], { platform: 'win32', resolve: () => 'C:\\p\\node_modules\\.bin\\tool.cmd' });
check('node_modules/.bin: двойное экранирование', local.args[3].includes('^^^&'), local.args[3]);
check('escapeCmdArgument("foo bar") как в cross-spawn', escapeCmdArgument('foo bar') === '^"foo^ bar^"', escapeCmdArgument('foo bar'));
check('обратные слеши перед кавычкой удваиваются', escapeCmdArgument('a\\"b') === '^"a\\\\\\^"b^"', escapeCmdArgument('a\\"b'));

const run = (runtime, permissionMode, prompt) =>
  new Promise((resolve) => {
    let out = '';
    startRuntime({
      runtime,
      prompt,
      model: 'm',
      projectDir: process.cwd(),
      permissionMode,
      onData: (t) => {
        out += t;
      },
      onExit: (result) => resolve({ ...result, out }),
    });
  });

console.log('\n[4] Реальный процесс: запрос доходит без искажений');
const tricky = 'первая строка\nвторая & третья | "кавычки" %PATH% $HOME `id`';
const echoArg = {
  name: 'echo',
  command: process.execPath,
  args: ['-e', 'process.stdout.write(JSON.stringify(process.argv[1]))', '{prompt}'],
  permissionArgs: { manual: [] },
};
const a = await run(echoArg, 'manual', tricky);
check('аргументом: текст совпал байт в байт', a.code === 0 && JSON.parse(a.out) === tricky, a.out);
const echoStdin = {
  name: 'stdin',
  command: process.execPath,
  args: ['-e', "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>process.stdout.write(JSON.stringify(s)))", '{prompt}'],
  promptVia: 'stdin',
  stdin: { arg: '' },
  permissionArgs: { manual: [] },
};
const b = await run(echoStdin, 'manual', tricky);
check('через stdin: текст совпал', b.code === 0 && JSON.parse(b.out) === tricky, b.out);
const refused = await run({ name: 'cli', command: process.execPath, args: ['-e', '1'] }, 'plan', 'x');
check('режим без поддержки — процесс не запущен', refused.permissionDenied === true && refused.code === -1);

console.log('[версии и перенос, F7]');
check('версия из вывода --version', versionOf('opencode 0.3.1') === '0.3.1' && versionOf('2.0.14 (Claude Code)') === '2.0.14' && versionOf('v1.2-beta.3') === '1.2-beta.3' && versionOf('нет') === '');
check('сравнение версий', compareVersions('1.10.0', '1.9.9') === 1 && compareVersions('2.0', '2.0.0') === 0 && compareVersions('0.3.1', '0.4') === -1);
const probe = probeRuntime({ command: 'node' });
check('проба настоящего CLI: путь и версия', probe.available && /^\d+\.\d+/.test(probe.version), JSON.stringify(probe));
const old = probeRuntime({ command: 'node', minVersion: '999.0' });
check('старее minVersion — отмечено', old.available && old.outdated === true && /старее нужной 999\.0/.test(old.error), JSON.stringify(old));
const exported = exportRuntimes({ oc: { name: 'OpenCode', command: 'opencode', args: ['run'], env: { OPENAI_API_KEY: 'sk-secret' } } });
check('экспорт: формат и без значений env', exported.format === 'mai-runtimes' && exported.runtimes.oc.env.OPENAI_API_KEY === '' && !JSON.stringify(exported).includes('sk-secret'));
const imp = importRuntimes(
  { format: 'mai-runtimes', runtimes: { oc: { command: 'opencode2', env: { OPENAI_API_KEY: '' } }, fresh: { command: 'x' }, 'bad id': { command: 'y' }, broken: { args: 'run' }, multi: { command: 'a\nrm -rf /' } } },
  { oc: { command: 'opencode', env: { OPENAI_API_KEY: 'sk-mine' } } },
);
check('импорт: новое добавлено, своё оставлено, плохое — с причиной', imp.added.join() === 'fresh' && imp.skipped.join() === 'oc' && imp.runtimes.oc.command === 'opencode' && imp.errors.length === 3, JSON.stringify(imp));
const rep = importRuntimes({ runtimes: { oc: { command: 'opencode2', env: { OPENAI_API_KEY: '' } } } }, { oc: { command: 'opencode', env: { OPENAI_API_KEY: 'sk-mine' } } }, { replace: true });
check('импорт с заменой: команда из файла, свой ключ env сохранён', rep.replaced.join() === 'oc' && rep.runtimes.oc.command === 'opencode2' && rep.runtimes.oc.env.OPENAI_API_KEY === 'sk-mine');
let err = '';
try {
  importRuntimes({ wat: 1 }.wat);
} catch (e) {
  err = e.message;
}
check('не рантаймы — понятная ошибка', /нет рантаймов MAI/.test(err), err);

console.log(`\nИтог: ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
