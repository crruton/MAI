/**
 * Безголовый режим (CC12.1, CC12.2, ADR 0077): `mai -p "задача"` без окна —
 * для скриптов и CI. Здесь только разбор флагов и форматирование вывода;
 * сам прогон — в main (те же runAgent, политика, хуки, сессии).
 *
 *   mai -p "задача" [--mode dontAsk|acceptEdits|plan|bypass|manual]
 *       [--output text|json|stream-json] [--model провайдер/модель]
 *       [--kind code|task] [--cwd папка] [--max-turns N] [--allow "правило"]…
 *
 * Модуль не зависит от Electron.
 */

const MODES = ['manual', 'acceptEdits', 'plan', 'dontAsk', 'bypass'];
const OUTPUTS = ['text', 'json', 'stream-json'];

export const CLI_HELP = `MAI Code — запуск агента без окна.

  mai -p "задача" [флаги]
  echo "задача" | mai -p -

Флаги:
  -p, --print <текст>   задача (\`-\` — прочитать из stdin)
  --mode <режим>        dontAsk (по умолчанию: только по правилам allow),
                        acceptEdits, plan, bypass (только доверенная папка), manual
  --output <формат>     text (ответ), json (итог одним объектом),
                        stream-json (события по строке JSON + итог)
  --model <ключ>        провайдер/модель, по умолчанию — активная в приложении
  --kind code|task      вид чата: код или задача
  --cwd <папка>         папка проекта, по умолчанию — текущая
  --max-turns <N>       предел шагов агента
  --allow <правило>     разрешить на этот запуск, например "run_shell(npm test*)"
  -h, --help            эта справка

Спросить в CLI некого: всё, что не разрешено режимом и правилами, отклоняется.
Коды выхода: 0 — готово, 1 — ошибка прогона, 2 — неверные флаги.`;

/** Это запуск CLI? Флаг `--cli`, `-p`/`--print` или `--help` вместе с `--cli`. */
export function isCliInvocation(argv = []) {
  return argv.includes('--cli') || argv.includes('-p') || argv.includes('--print') || argv.some((a) => a.startsWith('--print='));
}

/** Значение из списка допустимых или ошибка с текстом message. */
const oneOf = (allowed, message) => (v) => {
  if (!allowed.includes(v)) throw new Error(message(v));
  return v;
};

/** Флаги со значением: имя → (opts, value). Синонимы — отдельными ключами. */
const VALUE_FLAGS = {
  '--print': (opts, v) => {
    if (v === '-') opts.fromStdin = true;
    else opts.prompt = v;
  },
  '--mode': (opts, v) => {
    opts.mode = oneOf(MODES, (x) => `--mode: ${x} — нужно одно из ${MODES.join(', ')}`)(v);
  },
  '--output': (opts, v) => {
    opts.output = oneOf(OUTPUTS, (x) => `--output: ${x} — нужно text, json или stream-json`)(v);
  },
  '--model': (opts, v) => {
    opts.model = v;
  },
  '--kind': (opts, v) => {
    opts.kind = oneOf(['code', 'task'], () => '--kind: code или task')(v);
  },
  '--cwd': (opts, v) => {
    opts.cwd = v;
  },
  '--max-turns': (opts, v) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > 200) throw new Error('--max-turns: целое от 1 до 200');
    opts.maxTurns = n;
  },
  '--allow': (opts, v) => {
    opts.allow.push(v);
  },
};
VALUE_FLAGS['-p'] = VALUE_FLAGS['--print'];
VALUE_FLAGS['--output-format'] = VALUE_FLAGS['--output'];

// Флаги Chromium/Electron (--no-sandbox, --user-data-dir=…) и путь приложения пропускаем.
const IGNORED = /^--(no-sandbox|disable-gpu|user-data-dir|ozone-platform|headless|enable-logging|inspect)/;

/**
 * Разбор флагов. Неизвестный флаг или неверное значение — `error`.
 * @returns {{ help?: boolean, error?: string, prompt?: string, fromStdin?: boolean, mode, output, model, kind, cwd, maxTurns, allow }}
 */
export function parseCliArgs(argv = [], { cwd = process.cwd() } = {}) {
  const opts = { mode: 'dontAsk', output: 'text', model: '', kind: 'code', cwd, maxTurns: 0, allow: [], prompt: '', fromStdin: false };
  const args = [...argv];
  try {
    for (let i = 0; i < args.length; i += 1) {
      const eq = /^(--[a-z-]+)=(.*)$/s.exec(args[i]);
      const flag = eq ? eq[1] : args[i];
      if (flag === '-h' || flag === '--help') return { ...opts, help: true };
      if (flag === '--cli' || (!Object.hasOwn(VALUE_FLAGS, flag) && (IGNORED.test(flag) || !flag.startsWith('-')))) continue;
      if (!Object.hasOwn(VALUE_FLAGS, flag)) throw new Error(`неизвестный флаг ${flag}`);
      const value = eq ? eq[2] : args[i + 1];
      if (!eq) {
        if (value === undefined || (value.startsWith('--') && value !== '-')) throw new Error(`${flag}: нужно значение`);
        i += 1;
      }
      VALUE_FLAGS[flag](opts, value);
    }
  } catch (err) {
    return { ...opts, error: err.message };
  }
  if (!opts.prompt && !opts.fromStdin) return { ...opts, error: 'нет задачи: -p "текст" или -p - и текст в stdin' };
  return opts;
}

/** Событие агента → строка stream-json (без больших полей, как видит UI). */
export function streamLine(event) {
  const { type, ...rest } = event || {};
  return JSON.stringify({ type, ...rest });
}

/** Итог прогона для --output json и последней строки stream-json. */
export function resultObject({ ok, answer = '', error = '', sessionId = '', model = '', mode = '', usage = null, durationMs = 0, denied = [] }) {
  return {
    type: 'result',
    ok,
    result: ok ? answer : '',
    ...(error ? { error } : {}),
    session_id: sessionId,
    model,
    mode,
    duration_ms: durationMs,
    ...(usage ? { usage } : {}),
    ...(denied.length ? { denied } : {}),
  };
}
