/**
 * MAI Ship: ресурсы джобы CI — строки job-resources: совместимы с парсером agentic-runners
 * (runners/resources.py, ADR-0003), числа идут атрибутами спана роли (E3.G3).
 */
import { vmstat, jobResources } from '../electron/lib/ship/job-resources.js';

let pass = 0;
let fail = 0;
function check(name, cond, extra = '') {
  if (cond) {
    pass += 1;
    console.log(`  OK   ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${name} ${String(extra).slice(0, 300)}`);
  }
}

// Регулярки — копия PATTERNS из agentic-runners/runners/resources.py: формат принадлежит ему.
const PATTERNS = {
  job_events: /memory\.events: oom_kill=(\d+) oom=\d+ max=(\d+)/m,
  job_mem: /cgroup v2 memory: peak=(\d+)MiB max=(\d+|max)/m,
  host_mem: /host meminfo: MemTotal=(\d+)MiB MemAvailable=(\d+)MiB/m,
  host_vmstat: /host vmstat: oom_kill=(\d+) .*?oom_kill\+(\d+) pswpin\+\d+ pswpout\+(\d+)/m,
  host_psi: /host pressure memory: some avg10=[\d.]+ avg60=[\d.]+ avg300=([\d.]+)/m,
  cpu: /cpu: nproc=(\d+) cpu_count=(\d+) cpu\.max=(\S+ \S+) effective=\S+ loadavg=([\d.]+)/m,
};

const MiB = 1024 * 1024;
const files = (vm) => ({
  '/proc/self/cgroup': '0::/kubepods/pod1/job',
  '/sys/fs/cgroup/kubepods/pod1/job/memory.events': 'low 0\nhigh 0\nmax 3\noom 1\noom_kill 1',
  '/sys/fs/cgroup/kubepods/pod1/job/memory.max': String(4096 * MiB),
  '/sys/fs/cgroup/kubepods/pod1/job/memory.peak': String(1500 * MiB),
  '/sys/fs/cgroup/kubepods/pod1/job/memory.current': String(700 * MiB),
  '/sys/fs/cgroup/kubepods/pod1/job/cpu.max': '200000 100000',
  '/proc/meminfo': 'MemTotal:       16384000 kB\nMemAvailable:    8192000 kB',
  '/proc/vmstat': `oom_kill ${vm.oom}\npswpin ${vm.in}\npswpout ${vm.out}`,
  '/proc/pressure/memory': 'some avg10=0.10 avg60=0.20 avg300=1.25 total=100\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0',
  '/proc/loadavg': '3.50 2.00 1.00 2/300 12345',
});
let state = { oom: 2, in: 10, out: 100 };
const read = (p) => files(state)[p] || '';

console.log('[1] строки job-resources:');
const start = vmstat(read);
check('vmstat в начале', start.oom_kill === 2 && start.pswpout === 100, JSON.stringify(start));
state = { oom: 3, in: 15, out: 160 };
const { lines, attrs } = jobResources(start, { read, cpus: 4 });
const text = lines.join('\n');
check('6 строк, все с префиксом', lines.length === 6 && lines.every((l) => l.startsWith('job-resources: ')), text);
const m = Object.fromEntries(Object.entries(PATTERNS).map(([k, re]) => [k, re.exec(text)]));
check('парсер agentic-runners: все поля найдены', Object.values(m).every(Boolean), Object.entries(m).filter(([, v]) => !v).map(([k]) => k).join(','));
check('память джобы: peak 1500, max 4096', m.job_mem?.[1] === '1500' && m.job_mem?.[2] === '4096');
check('oom джобы и события max', m.job_events?.[1] === '1' && m.job_events?.[2] === '3');
check('дельта хоста за прогон', m.host_vmstat?.[2] === '1' && m.host_vmstat?.[3] === '60', m.host_vmstat?.[0]);
check('PSI avg300 и loadavg', m.host_psi?.[1] === '1.25' && m.cpu?.[4] === '3.50' && m.cpu?.[3] === '200000 100000');

console.log('[2] атрибуты спана');
check('память, oom, дельты, PSI, CPU', attrs['job.mem.peak_mib'] === 1500 && attrs['job.mem.max_mib'] === 4096 && attrs['job.oom_kill'] === 1 && attrs['host.oom_kill_delta'] === 1 && attrs['host.pswpout_delta'] === 60 && attrs['host.psi_mem_some_avg300'] === '1.25' && attrs['job.cpu.nproc'] === 4 && attrs['host.loadavg1'] === '3.50', JSON.stringify(attrs));

console.log('[3] без cgroup и /proc');
check('нет /proc/vmstat — vmstat() = null', vmstat(() => '') === null);
const empty = jobResources(vmstat(() => ''), { read: () => '' });
check('не Linux — ни строк, ни атрибутов', empty.lines.length === 0 && Object.keys(empty.attrs).length === 0, JSON.stringify(empty));
const none = jobResources(null, { read: () => '' });
check('без start и файлов — пусто', none.lines.length === 0 && Object.keys(none.attrs).length === 0, JSON.stringify(none));
const unlimited = jobResources(null, { read: (p) => (p.endsWith('memory.max') ? 'max' : files(state)[p] || ''), cpus: 2 });
check('memory.max = max — так и пишется', /peak=1500MiB max=max/.test(unlimited.lines.join('\n')) && !('job.mem.max_mib' in unlimited.attrs));

console.log(`\nship-job-resources: ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
