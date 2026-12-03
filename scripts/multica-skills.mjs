#!/usr/bin/env node
/**
 * Навыки каталога → Multica MAI (E1.8, ADR 0113) без окна приложения.
 *
 *   npm.cmd run multica:skills -- --dry-run
 *   npm.cmd run multica:skills -- grilling tdd
 *   npm.cmd run multica:skills -- --role developer
 *   npm.cmd run multica:skills -- --workspace <id> --prune
 *
 * Каталог — корень этого репозитория (`mai-marketplace.json`) или `--root <папка>`.
 * Workspace — `--workspace`, иначе `MULTICA_WORKSPACE_ID`, иначе по умолчанию профиля CLI.
 * CLI — `MULTICA_COMMAND` (по умолчанию multica).
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pushSkills } from '../electron/lib/multica-skills.js';
import { args, takeFlag as flag, takeOption as option } from './lib/args.mjs';
import { runChecked } from './lib/run.mjs';

const dryRun = flag('--dry-run');
const prune = flag('--prune');
const role = option('--role');
const workspaceId = option('--workspace') || process.env.MULTICA_WORKSPACE_ID || '';
const root = path.resolve(option('--root') || path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
const names = args.filter((a) => !a.startsWith('-'));
const command = process.env.MULTICA_COMMAND || 'multica';

const run = (cliArgs, { cwd } = {}) => runChecked(command, cliArgs, { cwd, timeout: 60_000, env: { NO_COLOR: '1' } });

try {
  const report = pushSkills({ root, run, target: { workspaceId }, names, role, prune, dryRun });
  console.log(report.message);
  for (const a of report.actions) if (a.action !== 'unchanged') console.log(`  ${a.action.padEnd(9)} ${a.name}${a.reason ? ` — ${a.reason}` : ''}`);
} catch (err) {
  console.error(`multica:skills: ${err.message}`);
  console.error('Проверьте: multica auth status');
  process.exit(1);
}
