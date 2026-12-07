// Round 5: a default install wires no hook entry, and its .gitignore block names the worker scratch directory.
// Until 0.2 this file also held the --guards wiring (onFailure block, timeout 20); that left with the guard pack in 0.3.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { install as installOnce, planInstall } from './install.mjs';

const install = o => installOnce(o?.dryRun === false && !o.expectedPlan ? { ...o, expectedPlan: planInstall(o).digest } : o);
function tmp(t) { const p = realpathSync.native(mkdtempSync(join(tmpdir(), 'eidolon-install-r5-'))); t.after(() => rmSync(p, { recursive: true, force: true })); return p; }

test('R5-16 a default install wires no hook entry: it writes no settings file and no policy manifest', t => {
  const root = tmp(t);
  install({ project: root, dryRun: false });
  assert.ok(!existsSync(join(root, '.claude/settings.json')), 'no settings file, so no hook entry and no onFailure');
  assert.ok(!existsSync(join(root, '.eidolon/policy-manifest.json')), 'no policy manifest');
});

test('R5-12 the .gitignore block lists the worker scratch directory', t => {
  const root = tmp(t);
  install({ project: root, dryRun: false });
  const lines = readFileSync(join(root, '.gitignore'), 'utf8').split(/\r?\n/);
  assert.ok(lines.includes('.eidolon/scratch/'), 'the block ignores .eidolon/scratch/');
});
