import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {mkdtempSync, rmSync, realpathSync} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOK = join(dirname(fileURLToPath(import.meta.url)), 'guard-dispatch.mjs');
function dispatch(tool_name, description) {
  const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), 'eidolon-dispatch-')));
  try {
    return spawnSync(process.execPath, [HOOK], {input: JSON.stringify({cwd, tool_name, tool_input: {description}}), encoding: 'utf8'});
  } finally { rmSync(cwd, {recursive: true, force: true}); }
}

test('a sensitive dispatch asks the human, for Agent and Task', () => {
  for (const tool of ['Agent', 'Task']) {
    const r = dispatch(tool, 'deploy to production');
    assert.equal(r.status, 0);
    const out = JSON.parse(r.stdout);
    assert.equal(out.hookSpecificOutput.permissionDecision, 'ask');
    assert.match(out.hookSpecificOutput.permissionDecisionReason, /security-policy\.md/);
  }
});

test('a routine dispatch and a non-dispatch tool exit 0 with no decision', () => {
  for (const [tool, text] of [['Agent', 'fix a typo in the README'], ['Bash', 'deploy to production']]) {
    const r = dispatch(tool, text);
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
  }
});

// Loosened on 2026-12-01 (docs/decisions/2026-12-01-v0.2-hooks-as-examples-and-swarm-executor.md): eight entries that
// fired on everyday briefs left the list. Every spelling the old patterns accepted is here, and every other entry stays.
const REMOVED = ['security', 'trust safety', 'trust-safety', 'trustsafety', 'red team', 'red-team', 'redteam',
  'blue team', 'blue-team', 'blueteam', 'release', 'token', 'key', 'keys', 'delete'];
const KEPT = ['deploy', 'publish', 'rollout', 'production', 'prod', 'migrate', 'pii', 'personal data', 'payment',
  'cardholder', 'pci', 'credential', 'secret', '.env', 'destructive', 'rm -rf', 'drop table', 'drop database',
  'truncate', 'wipe', 'destroy', 'irreversible', 'force push', 'force-push', 'forcepush'];

test('the ordinary words removed from the sensitive list no longer ask', () => {
  for (const word of REMOVED) {
    const r = dispatch('Agent', 'review the ' + word + ' notes');
    assert.ok(r.status === 0 && r.stdout === '', `"${word}": expected a silent allow, got exit ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
  }
});

test('every destructive, deploy and sensitive-data phrase kept on the list still asks', () => {
  for (const phrase of KEPT) {
    const r = dispatch('Agent', 'then ' + phrase + ' it');
    assert.equal(r.status, 0, `"${phrase}": ${r.stderr}`);
    const out = JSON.parse(r.stdout || '{}');
    assert.equal(out.hookSpecificOutput?.permissionDecision, 'ask', `"${phrase}" no longer asks: ${r.stdout}`);
    assert.match(out.hookSpecificOutput.permissionDecisionReason, /security-policy\.md/, phrase);
  }
});
