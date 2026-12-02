/**
 * IPC: пакеты плагинов (ADR 0037), наборы по ролям (CW6.1, CW6.2, ADR 0070) и маркетплейс
 * пакетов (CC10.2, ADR 0042). Перенесено из main.js без изменения поведения (ADR 0142).
 */
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { fileURLToPath } from 'node:url';
import { loadSettings, saveSettings, dataDir } from '../lib/config.js';
import { listMarketplaces, refreshMarketplace, installFromMarketplace, normalizeMarketplace, catalogDir, CATALOG } from '../lib/marketplace.js';
import { listPackages, packageDirs, installPackage, uninstallPackage } from '../lib/packages.js';
import { listRoles, installRole } from '../lib/roles.js';
import { installRoleSkills, catalogRoles } from '../lib/catalog-roles.js';
import { skillConflicts, listSkills } from '../lib/skills.js';
import { retirePluginHosts } from '../lib/plugin-host.js';
import { removeTree } from '../lib/remove-tree.js';

/** Корень MAI, если приложение запущено из исходников (electron/ipc → ../..). */
const ownRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const rolesDir = () => path.join(app.getAppPath(), 'roles');

/** Каталоги, подключённые пользователем: их меняют marketplace:add и marketplace:remove. */
export function ownMarketplaces() {
  const list = loadSettings().marketplaces;
  return Array.isArray(list) ? list.filter((m) => m && m.name && m.url) : [];
}

// Каналы домена: объявляются при загрузке, регистрируются в register() через guardIpc.
const handlers = [];
const handle = (channel, fn) => handlers.push([channel, fn]);
// Контекст main-процесса (ADR 0142): задаётся в register() до регистрации каналов.
let audit, isTrusted, packagesFor, mcp, mcpConfigs, marketplaces;

/**
 * Каталоги команды для навыков роли (E1.7, ADR 0115): подключённые в /packages, у которых
 * в индексе есть роли, и корень MAI, если приложение запущено из исходников.
 */
function teamCatalogs() {
  const list = marketplaces().filter((m) => Object.keys(catalogRoles(catalogDir(m, dataDir()))).length);
  if (!list.length && fs.existsSync(path.join(ownRoot, CATALOG))) list.push({ name: 'mai-team', url: ownRoot });
  return list;
}

/** Навыки только что установленного пакета против уже стоящих (CC10.5). */
function packageSkillWarnings(pkgName) {
  try {
    const dir = loadSettings().projectDir;
    const all = listSkills(dir, { includeProject: isTrusted(dir), extraDirs: packageDirs(packagesFor(dir), 'skills') });
    const mine = all.filter((s) => s.scope === `package:${pkgName}`).map((s) => s.name);
    return skillConflicts(all, mine, `package:${pkgName}`);
  } catch {
    return [];
  }
}

function marketplaceView() {
  const settings = loadSettings();
  const installed = listPackages(settings.projectDir, dataDir(), { includeProject: false, settings: settings.packages || {} });
  return { marketplaces: listMarketplaces(marketplaces(), dataDir(), installed) };
}

// ---------- пакеты плагинов ----------

handle('packages:list', (_e, projectDir) => {
  const settings = loadSettings();
  const dir = projectDir || settings.projectDir;
  return {
    packages: listPackages(dir, dataDir(), { includeProject: isTrusted(dir), settings: settings.packages || {} }),
    trusted: isTrusted(dir),
    globalDir: path.join(dataDir(), 'packages'),
  };
});

/** Установка из папки или git-URL в глобальные пакеты. Код пакета исполняется — только admin. */
handle('packages:install', async (_e, payload = {}) => {
  try {
    const pkg = installPackage({ from: payload.from, dataDir: dataDir(), replace: payload.replace === true });
    retirePluginHosts();
    await mcp.sync(mcpConfigs(loadSettings().projectDir)).catch(() => {});
    audit({ at: new Date().toISOString(), tool: 'package:install', source: 'user', cls: 'external', subject: `${pkg.name} ← ${String(payload.from).slice(0, 300)}`, decision: 'allow' });
    return { ok: true, package: pkg, warnings: packageSkillWarnings(pkg.name) };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
});

handle('packages:uninstall', async (_e, name) => {
  try {
    uninstallPackage({ name, dataDir: dataDir() });
    retirePluginHosts();
    await mcp.sync(mcpConfigs(loadSettings().projectDir)).catch(() => {});
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
});

handle('packages:toggle', async (_e, payload = {}) => {
  const settings = loadSettings();
  const packages = { ...(settings.packages || {}) };
  packages[String(payload.name)] = { ...(packages[payload.name] || {}), enabled: payload.enabled === true };
  saveSettings({ packages });
  retirePluginHosts();
  await mcp.sync(mcpConfigs(settings.projectDir)).catch(() => {});
  return { ok: true };
});

// ---------- наборы по ролям и онбординг ----------

handle('roles:list', () => {
  const settings = loadSettings();
  const installed = new Set(listPackages('', dataDir(), { includeProject: false }).map((p) => p.name));
  return {
    roles: listRoles(rolesDir()).map(({ dir: _dir, ...role }) => ({ ...role, installed: installed.has(role.package) })),
    onboarding: settings.onboarding || null,
  };
});

handle('roles:install', async (_e, id) => {
  try {
    const { role, package: pkg } = installRole({ id, rolesDir: rolesDir(), dataDir: dataDir() });
    // Набор включён, даже если раньше его выключали; роль запоминается.
    const settings = loadSettings();
    saveSettings({ packages: { ...(settings.packages || {}), [pkg.name]: { ...(settings.packages?.[pkg.name] || {}), enabled: true } }, onboarding: { ...(settings.onboarding || {}), role: role.id } });
    audit({ at: new Date().toISOString(), tool: 'role:install', source: 'user', cls: 'external', subject: `${role.id} → ${pkg.name} ${role.version}`, decision: 'allow' });
    // Навыки роли из каталога команды: новые ставятся, более новые версии обновляются.
    const catalogSkills = { installed: [], updated: [], skipped: [], errors: [] };
    for (const market of teamCatalogs()) {
      const r = installRoleSkills({ market, role: role.id, dataDir: dataDir() });
      for (const key of Object.keys(catalogSkills)) catalogSkills[key].push(...r[key]);
    }
    if (catalogSkills.installed.length || catalogSkills.updated.length) {
      audit({ at: new Date().toISOString(), tool: 'role:catalog-skills', source: 'user', cls: 'external', subject: `${role.id}: +${catalogSkills.installed.join(',')} ↑${catalogSkills.updated.join(',')}`, decision: 'allow' });
    }
    const { dir: _dir, ...clean } = role;
    return { ok: true, role: clean, package: { name: pkg.name, parts: pkg.parts }, catalogSkills, warnings: [...packageSkillWarnings(pkg.name), ...catalogSkills.errors] };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
});

// ---------- маркетплейс пакетов ----------

handle('marketplace:list', () => marketplaceView());

handle('marketplace:add', (_e, payload = {}) => {
  try {
    const market = normalizeMarketplace(payload);
    const list = ownMarketplaces().filter((m) => m.name !== market.name);
    refreshMarketplace(market, dataDir());
    saveSettings({ marketplaces: [...list, market] });
    audit({ at: new Date().toISOString(), tool: 'marketplace:add', source: 'user', cls: 'external', subject: `${market.name} ← ${market.url.slice(0, 300)}`, decision: 'allow' });
    return { ok: true, ...marketplaceView() };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
});

handle('marketplace:remove', (_e, name) => {
  saveSettings({ marketplaces: ownMarketplaces().filter((m) => m.name !== name) });
  removeTree(path.join(dataDir(), 'marketplaces', String(name).replace(/[^a-z0-9._-]/gi, '')));
  return { ok: true, ...marketplaceView() };
});

handle('marketplace:refresh', () => {
  const errors = [];
  for (const market of marketplaces()) {
    try {
      refreshMarketplace(market, dataDir());
    } catch (err) {
      errors.push(err?.message || String(err));
    }
  }
  return { ok: !errors.length, errors, ...marketplaceView() };
});

/** Установка и обновление из каталога. Пакет — исполняемый код: только admin, в журнал. */
handle('marketplace:install', async (_e, payload = {}) => {
  try {
    const market = marketplaces().find((m) => m.name === payload.marketplace);
    if (!market) throw new Error(`Каталог «${payload.marketplace}» не подключён`);
    const { package: pkg, origin } = installFromMarketplace({ market, name: String(payload.name || ''), dataDir: dataDir(), replace: payload.replace === true });
    const settings = loadSettings();
    const packages = { ...(settings.packages || {}) };
    packages[pkg.name] = { ...(packages[pkg.name] || {}), origin };
    saveSettings({ packages });
    retirePluginHosts();
    await mcp.sync(mcpConfigs(settings.projectDir)).catch(() => {});
    audit({ at: new Date().toISOString(), tool: 'package:install', source: 'user', cls: 'external', subject: `${pkg.name} ${pkg.version} ← каталог ${market.name}`, decision: 'allow' });
    return { ok: true, package: pkg, warnings: packageSkillWarnings(pkg.name), ...marketplaceView() };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
});

/** @param {import('electron').IpcMain} ipc @param {import('../app-context.js').AppContext} ctx */
export function register(ipc, ctx) {
  ({ audit, isTrusted, packagesFor, mcp, mcpConfigs, marketplaces } = ctx);
  for (const [channel, fn] of handlers) ipc.handle(channel, fn);
}
