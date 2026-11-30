/**
 * MAI Ship: ресурсы джобы CI (E3.G3, дополнение ADR 0130). Без Electron.
 *
 * Формат строк `job-resources:` — тот же, что печатают шарды santinel и pytest-рантайм
 * agentic-runners (`runtime/agentic_runtime/telemetry.py`), поэтому снимок `job_resources`
 * agentic-runners (`runners/resources.py`, ADR-0003) разбирает и джобы MAI Ship. Те же числа
 * идут атрибутами спана роли: в trace MR видно, сколько памяти и CPU стоил шаг агента.
 * Читаются только файлы cgroup v2 своего процесса и /proc хоста; не Linux — пусто.
 */
import fs from 'node:fs';
import os from 'node:os';

const MiB = 1024 * 1024;

const readFile = (p) => {
  try {
    return fs.readFileSync(p, 'utf8').trim();
  } catch {
    return '';
  }
};

const kv = (text) => {
  const out = {};
  for (const line of String(text).split('\n')) {
    const parts = line.trim().split(/\s+/);
    if (parts.length >= 2) out[parts[0].replace(/:$/, '')] = parts[1];
  }
  return out;
};

function cgroupDir(read) {
  const line = read('/proc/self/cgroup').split('\n').find((l) => l.startsWith('0::'));
  const rel = line ? line.slice(3) : '/';
  return `/sys/fs/cgroup${rel !== '/' ? rel : ''}`;
}

/** Счётчики /proc/vmstat — снимок в начале джобы для дельты в конце; нет /proc — null. */
export function vmstat(read = readFile) {
  const text = read('/proc/vmstat');
  if (!text) return null;
  const v = kv(text);
  return Object.fromEntries(['oom_kill', 'pswpin', 'pswpout'].map((k) => [k, Number(v[k] || 0)]));
}

/**
 * Строки и показатели в конце джобы. `start` — vmstat() в начале.
 * Возвращает { lines: string[], attrs: {} } — атрибуты с префиксом `job.`/`host.` для спана.
 */
export function jobResources(start = null, { read = readFile, cpus = os.cpus().length } = {}) {
  const cg = cgroupDir(read);
  const ev = kv(read(`${cg}/memory.events`));
  const mx = read(`${cg}/memory.max`);
  const peak = read(`${cg}/memory.peak`);
  const cur = read(`${cg}/memory.current`);
  const mem = kv(read('/proc/meminfo'));
  const psi = read('/proc/pressure/memory').split('\n').filter(Boolean);
  const cpuMax = read(`${cg}/cpu.max`) || 'max 100000';
  const load = read('/proc/loadavg');
  const lines = [];
  const attrs = {};
  const digits = (s) => /^\d+$/.test(s);
  if (Object.keys(ev).length) {
    lines.push(`job-resources: cgroup v2 memory.events: oom_kill=${ev.oom_kill || 0} oom=${ev.oom || 0} max=${ev.max || 0} high=${ev.high || 0}`);
    attrs['job.oom_kill'] = Number(ev.oom_kill || 0);
    attrs['job.mem.max_events'] = Number(ev.max || 0);
  }
  if (peak || cur) {
    const maxS = digits(mx) ? `${Math.floor(Number(mx) / MiB)}MiB` : 'max';
    lines.push(`job-resources: cgroup v2 memory: peak=${Math.floor(Number(peak || 0) / MiB)}MiB max=${maxS} current=${Math.floor(Number(cur || 0) / MiB)}MiB`);
    attrs['job.mem.peak_mib'] = Math.floor(Number(peak || 0) / MiB);
    if (digits(mx)) attrs['job.mem.max_mib'] = Math.floor(Number(mx) / MiB);
  }
  if (Object.keys(mem).length) {
    lines.push(`job-resources: host meminfo: MemTotal=${Math.floor(Number(mem.MemTotal || 0) / 1024)}MiB MemAvailable=${Math.floor(Number(mem.MemAvailable || 0) / 1024)}MiB`);
  }
  const now = start ? vmstat(read) : null;
  if (now) {
    const d = Object.fromEntries(Object.keys(now).map((k) => [k, now[k] - (start[k] || 0)]));
    lines.push(`job-resources: host vmstat: oom_kill=${now.oom_kill} pswpin=${now.pswpin} pswpout=${now.pswpout} (за прогон: oom_kill+${d.oom_kill} pswpin+${d.pswpin} pswpout+${d.pswpout})`);
    attrs['host.oom_kill_delta'] = d.oom_kill;
    attrs['host.pswpout_delta'] = d.pswpout;
  }
  if (psi.length) {
    lines.push(`job-resources: host pressure memory: ${psi[0]}${psi[1] ? ` | ${psi[1]}` : ''}`);
    const m = /avg300=([\d.]+)/.exec(psi[0]);
    if (m) attrs['host.psi_mem_some_avg300'] = m[1];
  }
  if (load) {
    lines.push(`job-resources: cpu: nproc=${cpus} cpu_count=${cpus} cpu.max=${cpuMax} effective=${cpus} loadavg=${load}`);
    attrs['job.cpu.nproc'] = cpus;
    attrs['host.loadavg1'] = load.split(/\s+/)[0];
  }
  return { lines, attrs };
}
