// hooks/starter-guard.mjs is a template a person or Claude adapts into a project hook. These cases pin its contract with
// the example rules it ships: block (reason on stderr, exit 2), ask (permissionDecision JSON), warn (JSON with systemMessage
// for the person and additionalContext for Claude), and exit 0 with nothing written for anything else. Each case fires the
// file the way the host does: one event on stdin.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const FILE = join(dirname(fileURLToPath(import.meta.url)), 'starter-guard.mjs');
const fire = input => spawnSync(process.execPath, [FILE], {input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8', timeout: 15000});
const shell = (tool_name, command) => ({hook_event_name: 'PreToolUse', tool_name, tool_input: {command}});
const quiet = (r, what) => assert.ok(r.status === 0 && r.stdout === '' && r.stderr === '', `${what}: expected exit 0 and no output, got exit ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);

test('G1 a matching Bash event and a matching PowerShell event each exit 2 with the reason on stderr', () => {
  for (const tool of ['Bash', 'PowerShell']) {
    const r = fire(shell(tool, 'git push --force origin main'));
    assert.equal(r.status, 2, `${tool}: expected exit 2, got ${r.status}\nstderr: ${r.stderr}`);
    assert.match(r.stderr, /^no-force-push: .*--force-with-lease/, tool);
    assert.equal(r.stdout, '', tool);
  }
  assert.equal(fire(shell('Bash', 'git push -f')).status, 2, 'the short flag');
  // Some shells put a byte order mark in front of piped text; the event behind it is still judged.
  assert.equal(fire(String.fromCharCode(0xFEFF) + JSON.stringify(shell('Bash', 'git push --force'))).status, 2, 'a byte order mark before the event');
});

test('G2 an ask rule answers with the permissionDecision JSON and the reason', () => {
  const r = fire(shell('Bash', 'npm publish --tag next'));
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(out), ['hookSpecificOutput']);
  assert.equal(out.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.equal(out.hookSpecificOutput.permissionDecision, 'ask');
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /^confirm-publish: \S/);
  assert.equal(r.stderr, '');
});

test('G3 a warn rule lets the call proceed and sends its note to the person and to Claude', () => {
  const r = fire(shell('PowerShell', 'git add -A'));
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  // systemMessage is shown to the person only; additionalContext is the field Claude reads. Both carry the same text.
  assert.deepEqual(Object.keys(out).sort(), ['hookSpecificOutput', 'systemMessage']);
  assert.match(out.systemMessage, /^note-stage-everything: \S/);
  assert.deepEqual(out.hookSpecificOutput, {hookEventName: 'PreToolUse', additionalContext: out.systemMessage});
  assert.equal(out.hookSpecificOutput.permissionDecision, undefined, 'a warn never asks or denies');
  assert.equal(r.stderr, '');
});

test('G4 the first matching rule answers, top to bottom', () => {
  const r = fire(shell('Bash', 'npm publish && git push --force'));
  assert.equal(r.status, 2, 'the block rule is listed before the ask rule');
  assert.match(r.stderr, /^no-force-push: /);
  assert.equal(r.stdout, '');
});

test('G5 a non-matching event, another tool and malformed input exit 0 with nothing written', () => {
  for (const command of ['git status', 'git push origin main', 'git push --force-with-lease origin main', 'npm test', 'git add src/a.js'])
    quiet(fire(shell('Bash', command)), command);
  quiet(fire({tool_name: 'Write', tool_input: {file_path: 'notes.md', content: 'git push --force'}}), 'a Write that only mentions the command');
  quiet(fire({tool_name: 'Agent', tool_input: {prompt: 'git push --force', command: 'git push --force'}}), 'another tool with a command field');
  quiet(fire({tool_name: 'Bash'}), 'no tool_input');
  quiet(fire({tool_name: 'Bash', tool_input: {command: 7}}), 'a command that is not text');
  for (const input of ['', '{', 'not json', 'null', '[]', '"git push --force"']) quiet(fire(input), 'input ' + JSON.stringify(input));
});

test('G6 the template stands alone: node built-ins only, and it names its limit', () => {
  const text = readFileSync(FILE, 'utf8');
  const specifiers = [...text.matchAll(/\b(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map(m => m[1]);
  assert.deepEqual(specifiers.filter(s => !s.startsWith('node:')), [], 'an import that is not a node built-in');
  assert.ok(!/\brequire\s*\(/.test(text), 'require() in an ES module template');
  assert.ok(text.split(/\r?\n/).includes('// shortcut: lexical match on the command text only; upgrade path is the shell parser in hooks/shell-operation.mjs'), 'the shortcut line');
  // Built from code points: an escape or the character itself would put the mark in this file.
  const marks = new RegExp('[' + String.fromCharCode(0x2013, 0x2014, 0xFEFF, 0xFFFD) + ']');
  assert.ok(!marks.test(text), 'an em or en dash, a raw byte order mark or a replacement character in the template');
});
