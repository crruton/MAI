/**
 * IPC и фоновые службы обслуживания: сканер обновлений (N6, ADR 0102), чистильщик старых версий
 * (N7, ADR 0103), границы данных (N2, ADR 0098), Signoff (N1, ADR 0097).
 * register возвращает службы, которые main.js запускает при старте. Перенесено без изменения
 * поведения (ADR 0142).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { app, shell } from 'electron';
import { loadSettings, dataDir } from '../lib/config.js';
import { requireAdmin } from '../lib/auth.js';
import { scanUpdates, scanDue, installArgs } from '../lib/update-scan.js';
import { trackVersion, planCleanup, applyCleanup, formatBytes } from '../lib/cleaner.js';
import { setTrust } from '../lib/trust.js';
import { repoRoot, realPath, createWorktree } from '../lib/worktree.js';
import { skillVersion } from '../lib/skills.js';
import { dataBoundaryReport } from '../lib/data-boundary.js';
import { spawnShell, killTree as killProcessTree } from '../lib/proc.js';
import { runSignoff, testCommandFor } from '../lib/signoff.js';

const worktreesDir = () => path.join(dataDir(), 'worktrees');

/** @param {import('electron').IpcMain} ipc @param {import('../app-context.js').AppContext} ctx */
export function register(ipc, ctx) {
  const { audit, isTrusted, marketplaces, mcp, mcpConfigs, notify, projectOf, scheduleStore } = ctx;
  // ---------- Сканер обновлений (N6, ADR 0102) ----------

  const updateReportFile = () => path.join(dataDir(), 'update-scan.json');
  const readUpdateReport = () => {
    try {
      return JSON.parse(fs.readFileSync(updateReportFile(), 'utf8'));
    } catch {
      return null;
    }
  };
  let updateScanRunning = null;

  /** Скан: npm (только доверенный проект с package.json), навыки, CLI, MAI Code. */
  function runUpdateScan(projectDir) {
    if (updateScanRunning) return updateScanRunning;
    const settings = loadSettings();
    const run = (cmd, args, cwd) => {
      // npm на Windows — .cmd-обёртка; аргументы фиксированные, оболочка безопасна.
      const r = spawnSync(cmd, args, { cwd: cwd || process.cwd(), encoding: 'utf8', windowsHide: true, timeout: 120_000, shell: process.platform === 'win32', maxBuffer: 32 * 1024 * 1024 });
      return { code: r.status ?? -1, stdout: r.stdout || '' };
    };
    const fetchJson = async (url) => {
      const res = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'mai-code-update-scan' }, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    };
    const bundledDir = path.join(app.getAppPath(), 'skills');
    const installedDir = path.join(dataDir(), 'skills');
    let skills = [];
    try {
      skills = fs.readdirSync(bundledDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => ({ name: e.name, bundled: skillVersion(path.join(bundledDir, e.name)), installed: skillVersion(path.join(installedDir, e.name)) }));
    } catch {
      /* нет встроенных навыков */
    }
    const hasPackageJson = Boolean(projectDir) && isTrusted(projectDir) && fs.existsSync(path.join(projectDir, 'package.json'));
    updateScanRunning = scanUpdates({ projectDir, hasPackageJson, appVersion: app.getVersion(), skills, releasesRepo: settings.updateScan?.releasesRepo ?? 'crruton/MAI', run, fetchJson })
      .then((report) => {
        const full = { ...report, projectDir, npmChecked: hasPackageJson };
        fs.writeFileSync(updateReportFile(), JSON.stringify(full, null, 2), 'utf8');
        return full;
      })
      .finally(() => {
        updateScanRunning = null;
      });
    return updateScanRunning;
  }

  ipc.handle('updates:last', () => readUpdateReport());
  ipc.handle('updates:scan', async (_e, payload = {}) => {
    try {
      return { ok: true, report: await runUpdateScan(projectOf(payload)) };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  /**
   * Обновить на ветке (N6): отдельная рабочая копия mai/update-…, npm install
   * выбранных, тесты проекта. В проект ничего не попадает до слияния вручную.
   */
  ipc.handle('updates:apply', async (_e, payload = {}) => {
    requireAdmin();
    const projectDir = projectOf(payload);
    const settings = loadSettings();
    const repo = repoRoot(projectDir);
    if (!repo) return { ok: false, error: 'Папка проекта — не git-репозиторий: обновлять негде, кроме самого проекта' };
    let args;
    try {
      args = installArgs(payload.packages);
    } catch (err) {
      return { ok: false, error: err.message };
    }
    const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 12);
    let wt;
    try {
      wt = createWorktree({ repo, baseDir: path.join(worktreesDir(), path.basename(repo)), id: `deps-${stamp}`, branchPrefix: 'mai/update-' });
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
    if (isTrusted(repo)) setTrust(dataDir(), wt.dir, 'trusted');
    const dir = path.join(wt.dir, path.relative(repo, realPath(projectDir)));
    const install = await signoffExec(dir, `npm ${args.join(' ')}`, { ...settings, signoff: { timeoutMin: 15 } });
    const command = testCommandFor(dir, settings);
    const tests = install.code === 0 && command ? await signoffExec(dir, command, settings) : null;
    audit({ at: new Date().toISOString(), tool: 'updates:apply', source: 'user', cls: 'exec', subject: `${wt.branch}: ${args.slice(1).join(' ')}`.slice(0, 300), decision: 'allow' });
    return {
      ok: install.code === 0 && (!tests || tests.code === 0),
      branch: wt.branch,
      dir,
      installOk: install.code === 0,
      testsRun: Boolean(tests),
      testsOk: tests ? tests.code === 0 : null,
      command,
      output: String((tests || install).output || '').slice(-4000),
    };
  });

  /** Раз в сутки после запуска — тихий скан; уязвимости высокого риска — уведомлением. */
  function scheduleUpdateScan() {
    const settings = loadSettings();
    if (settings.updateScan?.enabled === false) return;
    const timer = setTimeout(async () => {
      if (!scanDue(readUpdateReport()?.at, { intervalHours: Number(settings.updateScan?.intervalHours) || 24 })) return;
      try {
        const report = await runUpdateScan(loadSettings().projectDir);
        const urgent = report.items.filter((i) => i.risk === 'high');
        if (urgent.length) notify('background', { title: `Обновления: ${urgent.length} высокого риска`, body: urgent.slice(0, 3).map((i) => `${i.name}: ${i.note || i.latest}`).join('; ').slice(0, 200) }).catch(() => {});
        // Чистильщик (N7): версия стабильна и есть что освободить (от 100 МБ) — подсказка.
        const plan = cleanupPlan();
        if (plan.stable && plan.bytes >= 100 * 1024 * 1024) notify('background', { title: `Можно освободить ${formatBytes(plan.bytes)}`, body: 'Старые копии, временные файлы и кеши — /cleanup' }).catch(() => {});
      } catch {
        /* сеть или npm недоступны — попробуем при следующем запуске */
      }
    }, Number(process.env.MAI_UPDATE_SCAN_DELAY_MS || 90_000));
    timer.unref?.();
  }

  // ---------- Чистильщик старых версий (N7, ADR 0103) ----------

  const versionFile = () => path.join(dataDir(), 'version-history.json');
  /** С какого момента работает текущая версия: запись при каждой смене версии. */
  function versionHistory() {
    let history = null;
    try {
      history = JSON.parse(fs.readFileSync(versionFile(), 'utf8'));
    } catch {
      /* первый запуск */
    }
    const next = trackVersion(history, app.getVersion());
    if (next !== history) {
      try {
        fs.writeFileSync(versionFile(), JSON.stringify(next, null, 2), 'utf8');
      } catch {
        /* только чтение — план всё равно строится */
      }
    }
    return next;
  }

  function cleanupPlan() {
    const settings = loadSettings();
    const c = settings.cleaner || {};
    let worktrees = [];
    try {
      const base = worktreesDir();
      worktrees = fs.readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory()).flatMap((repo) => fs.readdirSync(path.join(base, repo.name), { withFileTypes: true }).filter((w) => w.isDirectory()).map((w) => ({ dir: path.join(base, repo.name, w.name), branch: w.name })));
    } catch {
      /* рабочих копий нет */
    }
    return planCleanup({ dataDir: dataDir(), tmpDir: os.tmpdir(), history: versionHistory(), marketplaces: settings.marketplaces || [], worktrees, stableDays: c.stableDays ?? 3, previousDays: c.previousDays ?? 14, outputDays: c.outputDays ?? 7 });
  }

  ipc.handle('cleanup:plan', () => cleanupPlan());
  ipc.handle('cleanup:apply', (_e, payload = {}) => {
    requireAdmin();
    // План строится заново: удаляется только то, что в нём есть сейчас.
    const result = applyCleanup(cleanupPlan(), Array.isArray(payload.ids) ? payload.ids : [], { dataDir: dataDir(), tmpDir: os.tmpdir() });
    audit({ at: new Date().toISOString(), tool: 'cleanup', source: 'user', cls: 'delete', subject: `удалено ${result.removed.length}, ${formatBytes(result.bytes)}`, decision: 'allow' });
    return { ok: true, ...result, freed: formatBytes(result.bytes) };
  });

  // ---------- Границы данных (N2, ADR 0098) ----------

  ipc.handle('privacy:report', (_e, payload = {}) => {
    const settings = loadSettings();
    const servers = mcpConfigs(projectOf(payload));
    const mcpList = Object.entries(servers)
      .filter(([, c]) => c && !c.disabled)
      .map(([name, c]) => ({ name, url: c.url || '', transport: c.url ? 'http' : 'stdio', connector: c.connector || '' }));
    const connectors = mcpList.filter((m) => m.connector).map((m) => ({ name: m.name, connected: true }));
    const schedules = scheduleStore().list().map((t) => ({ title: t.title, model: t.model, enabled: t.enabled }));
    return dataBoundaryReport(settings, { mcp: mcpList.filter((m) => !m.connector), connectors, schedules });
  });

  // ---------- Signoff (N1, ADR 0097) ----------

  /** Тесты проекта для signoff: оболочка из настроек, таймаут signoff.timeoutMin (20 мин). */
  function signoffExec(projectDir, command, settings) {
    return new Promise((resolve) => {
      const started = Date.now();
      let output = '';
      let child;
      try {
        child = spawnShell(command, { shell: settings.shell, cwd: projectDir, env: { ...process.env, FORCE_COLOR: '0', CI: '1' } });
      } catch (err) {
        resolve({ code: -1, output: err.message, ms: 0 });
        return;
      }
      const push = (d) => {
        output = `${output}${d}`.slice(-200_000);
      };
      child.stdout?.on('data', push);
      child.stderr?.on('data', push);
      const minutes = Math.max(1, Math.min(120, Number(settings.signoff?.timeoutMin) || 20));
      const timer = setTimeout(() => {
        push(`\n[таймаут ${minutes} мин — тесты остановлены]`);
        killProcessTree(child);
      }, minutes * 60_000);
      child.on('error', (err) => push(`\n${err.message}`));
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code: code ?? -1, output, ms: Date.now() - started });
      });
    });
  }

  ipc.handle('signoff:run', async (_e, payload = {}) => {
    requireAdmin();
    const projectDir = projectOf(payload);
    const settings = loadSettings();
    const git = (args) => {
      const r = spawnSync('git', args, { cwd: projectDir, encoding: 'utf8', windowsHide: true, timeout: 20_000 });
      return { code: r.status ?? -1, stdout: r.stdout || '' };
    };
    const post = ({ owner, repo, sha, state, context, description, targetUrl }) => {
      const args = ['api', '-X', 'POST', `repos/${owner}/${repo}/statuses/${sha}`, '-f', `state=${state}`, '-f', `context=${context}`, '-f', `description=${description}`];
      if (targetUrl) args.push('-f', `target_url=${targetUrl}`);
      const r = spawnSync('gh', args, { cwd: projectDir, encoding: 'utf8', windowsHide: true, timeout: 30_000 });
      if (r.error) return { ok: false, error: /ENOENT/.test(r.error.message) ? 'нет GitHub CLI (gh) — установите и выполните gh auth login' : r.error.message };
      return r.status === 0 ? { ok: true } : { ok: false, error: (r.stderr || r.stdout || `код ${r.status}`).trim().slice(0, 400) };
    };
    const result = await runSignoff({ projectDir, context: payload.context, fail: payload.fail === true, settings, git, exec: (command) => signoffExec(projectDir, command, settings), post });
    audit({ at: new Date().toISOString(), tool: 'signoff', source: 'user', cls: 'external', subject: `${result.context || payload.context || 'signoff'} ${result.state || 'не поставлен'} ${String(result.sha || '').slice(0, 7)}`, decision: result.ok ? 'allow' : 'deny' });
    return result;
  });

  return { scheduleUpdateScan, versionHistory };
}
