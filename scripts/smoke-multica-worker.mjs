#!/usr/bin/env node
/**
 * Дымовая проверка воркера Multica (E2.6, ADR 0139) на настоящем MAI без окна: задача Multica
 * (CLI подменён) → настоящий `mai -p` на поддельной модели → файл проекта исправлен, итог в
 * комментарии, статус in_review.
 *
 *   node scripts/smoke-multica-worker.mjs        (Linux: под xvfb-run)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { runWorkerOnce } from '../electron/lib/multica-worker.js';
import { runMai } from './multica-worker.mjs';

let pass = 0;
let fail = 0;
function check(name, cond, extra = '') {
  if (cond) {
    pass += 1;
    console.log(`  OK   ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${name} ${String(extra).slice(0, 600)}`);
  }
}

process.env.ELECTRON_DISABLE_SANDBOX = '1';
process.env.MAI_NO_SANDBOX = '1';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mai-smoke-worker-'));
const data = path.join(tmp, 'data');
const project = path.join(tmp, 'project');
fs.mkdirSync(data, { recursive: true });
fs.mkdirSync(project, { recursive: true });
fs.writeFileSync(path.join(project, 'greeting.txt'), 'Привет, мир\n');

// Модель: прочитать файл (правка без чтения запрещена), переписать, ответить итогом.
const toolCall = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
let sawTask = false;
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    if (!req.url.includes('/chat/completions')) return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"data":[]}');
    const msgs = JSON.parse(body || '{}').messages || [];
    const prompt = msgs.filter((m) => m.role === 'user').map((m) => String(m.content || '')).join('\n');
    if (/MAI-42/.test(prompt) && /Анна: восклицательный знак/.test(prompt)) sawTask = true;
    const steps = msgs.filter((m) => m.role === 'tool').length;
    const reply = steps === 0 ? { tool_calls: [toolCall('c0', 'read_file', { path: 'greeting.txt' })] } : steps === 1 ? { tool_calls: [toolCall('c1', 'write_file', { path: 'greeting.txt', content: 'Привет, мир!\n' })] } : { content: 'Сделано: greeting.txt — добавлен восклицательный знак.' };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const chunk = (delta, finish = null) => `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 0, model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    if (reply.tool_calls) {
      res.write(chunk({ role: 'assistant', tool_calls: reply.tool_calls.map((t, i) => ({ index: i, ...t })) }));
      res.write(chunk({}, 'tool_calls'));
    } else {
      res.write(chunk({ role: 'assistant', content: reply.content }));
      res.write(chunk({}, 'stop'));
    }
    res.end('data: [DONE]\n\n');
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ providers: { fake: { name: 'Fake', baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'sk-test', models: [{ id: 'm', label: 'm' }] } }, activeModel: 'fake/m' }));

const calls = [];
const exec = (args) => {
  const line = args.join(' ');
  calls.push(line);
  if (/issue list/.test(line)) return JSON.stringify([{ id: 'u42', identifier: 'MAI-42', title: 'Приветствие', description: 'Добавь восклицательный знак в greeting.txt', status: 'todo' }]);
  if (/comment list/.test(line)) return JSON.stringify([{ author_name: 'Анна', content: 'восклицательный знак в конце' }]);
  return '{}';
};
const report = await runWorkerOnce({ agent: 'mai-dev', projectDir: project, exec, runMai: (p, o) => runMai(p, { ...o, userDataDir: data }), mode: 'acceptEdits' });
server.close();

check('задача взята и отдана на ревью', report.taken.join() === 'MAI-42' && report.done.join() === 'MAI-42', JSON.stringify(report));
check('модель получила задачу из Multica с комментарием', sawTask);
check('MAI без окна исправил файл проекта', fs.readFileSync(path.join(project, 'greeting.txt'), 'utf8') === 'Привет, мир!\n', fs.readFileSync(path.join(project, 'greeting.txt'), 'utf8'));
check('итог агента — комментарием в задаче', calls.some((c) => /comment add u42 --content \*\*MAI · готово[\s\S]*greeting\.txt — добавлен/.test(c)), calls.join('\n'));
check('статусы: in_progress → in_review', calls.findIndex((c) => /issue status u42 in_progress/.test(c)) < calls.findIndex((c) => /issue status u42 in_review/.test(c)) && calls.some((c) => /issue status u42 in_review/.test(c)));
fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\nsmoke-multica-worker: ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
