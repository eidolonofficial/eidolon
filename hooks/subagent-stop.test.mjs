// SubagentStop sends a worker back at most once and decides that from its own log, not from the host flag alone
// (docs/fixes/FIX-2026-12-01-subagent-stop-loop.md). Every case drives the entry point the way the host does: hook JSON
// on stdin, a throwaway project root. Empty stdout is the point: on the observed host any stdout continued the worker.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, rmSync, realpathSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {logPath, readLog} from './dispatch-evaluators.mjs';

const HOOK = join(dirname(fileURLToPath(import.meta.url)), 'subagent-stop.mjs');
// The send-back asks for the whole report again: only the last message of a worker reaches the controller, so an answer
// that carried the evidence alone would replace the report it belongs to.
const REASON = 'Before you finish: name the command or file that proves your done-check, the paths you changed, and what you did not do. Then give your full report again with that evidence added: only your last message reaches the controller, so a short follow-up would replace the report.';

function project(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'eidolon-stop-')));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  return root;
}
// A key left out of `extra` is absent from the event, as on a host that does not send it.
const stop = (root, message, extra = {}) => spawnSync(process.execPath, [HOOK, '--project', root], {
  cwd: root, encoding: 'utf8', timeout: 15000,
  input: JSON.stringify({cwd: root, session_id: 's1', hook_event_name: 'SubagentStop', agent_type: 'builder', last_assistant_message: message, ...extra}),
});
const sentBack = (r, what) => {
  assert.equal(r.status, 0, `${what}: ${r.stderr}`);
  assert.deepEqual(JSON.parse(r.stdout || 'null'), {decision: 'block', reason: REASON}, what);
};
const silent = (r, what) => assert.ok(r.status === 0 && r.stdout === '', `${what}: expected exit 0 and empty stdout, got exit ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
const outcomes = root => readLog(root).filter(l => l.kind === 'outcome');

test('S1 a worker with no evidence is sent back once; five more firings write nothing, whatever stop_hook_active says', t => {
  const root = project(t);
  sentBack(stop(root, 'All finished.', {agent_id: 'w1', stop_hook_active: false}), 'the first firing');
  const repeats = [{stop_hook_active: true}, {stop_hook_active: false}, {}, {stop_hook_active: false}, {stop_hook_active: true}];
  for (const extra of repeats) silent(stop(root, 'Done.', {agent_id: 'w1', ...extra}), 'a repeat with stop_hook_active ' + ('stop_hook_active' in extra ? extra.stop_hook_active : 'absent'));
  const rows = outcomes(root);
  assert.equal(rows.length, 6, 'one outcome row per firing');
  assert.deepEqual(rows.map(l => l.sent_back), [true, false, false, false, false, false], 'the log records the one send-back');
  assert.ok(rows.every(l => l.agent_id === 'w1' && l.agent_type === 'builder' && l.evidence === false));
});

test('S2 a first report with evidence gets nothing on stdout, and no note for the controller', t => {
  const root = project(t);
  for (const message of ['Ran `node --test`.', 'Evidence: the suite exits 0.']) silent(stop(root, message, {agent_id: 'w1', stop_hook_active: false}), message);
  assert.deepEqual(outcomes(root).map(l => [l.evidence, l.sent_back]), [[true, false], [true, false]]);
});

test('S3 a second worker is judged on its own record', t => {
  const root = project(t);
  sentBack(stop(root, 'All finished.', {agent_id: 'w1'}), 'w1 first');
  sentBack(stop(root, 'All finished.', {agent_id: 'w2'}), 'w2 first');
  silent(stop(root, 'All finished.', {agent_id: 'w1'}), 'w1 again');
  silent(stop(root, 'All finished.', {agent_id: 'w2'}), 'w2 again');
  assert.deepEqual(outcomes(root).map(l => [l.agent_id, l.sent_back]), [['w1', true], ['w2', true], ['w1', false], ['w2', false]]);
});

test('S4 an event with no agent_id is never sent back, and its outcome is still logged', t => {
  const root = project(t);
  for (const extra of [{}, {agent_id: null}, {agent_id: ''}]) silent(stop(root, 'All finished.', {stop_hook_active: false, ...extra}), 'agent_id ' + JSON.stringify(extra.agent_id));
  assert.deepEqual(outcomes(root).map(l => [l.evidence, l.sent_back]), [[false, false], [false, false], [false, false]]);
});

test('S5 the host flag still holds a send-back off, and does not use up the one the worker has', t => {
  const root = project(t);
  silent(stop(root, 'All finished.', {agent_id: 'w1', stop_hook_active: true}), 'the host says a stop hook already continued this worker');
  sentBack(stop(root, 'All finished.', {agent_id: 'w1', stop_hook_active: false}), 'a later firing without the flag');
  silent(stop(root, 'All finished.', {agent_id: 'w1', stop_hook_active: false}), 'and never again');
  assert.deepEqual(outcomes(root).map(l => l.sent_back), [false, true, false]);
});

test('S6 a log that cannot be written or read back means no send-back: without its record the hook stays silent', t => {
  const root = project(t);
  mkdirSync(logPath(root), {recursive: true}); // the log path is a directory, so nothing can be appended or read
  for (let i = 0; i < 3; i++) silent(stop(root, 'All finished.', {agent_id: 'w1', stop_hook_active: false}), 'firing ' + (i + 1));
});

test('S7 malformed input fails open with empty stdout', t => {
  const root = project(t);
  for (const input of ['{', 'not json', '[]']) {
    const r = spawnSync(process.execPath, [HOOK, '--project', root], {cwd: root, input, encoding: 'utf8', timeout: 15000});
    silent(r, 'input ' + input);
  }
});

test('S8 a log line that is valid JSON but not an object is skipped, so the hook still logs and still sends back once', t => {
  const root = project(t);
  mkdirSync(dirname(logPath(root)), {recursive: true});
  writeFileSync(logPath(root), ['null', '3', '"text"', '[1,2]', JSON.stringify({kind: 'dispatch', agent_type: 'builder'}), ''].join('\n'));
  assert.deepEqual(readLog(root).map(l => l.kind), ['dispatch'], 'only the object row is read');
  sentBack(stop(root, 'All finished.', {agent_id: 'w9'}), 'the first firing after the odd lines');
  silent(stop(root, 'Done.', {agent_id: 'w9'}), 'the second firing');
  assert.deepEqual(outcomes(root).map(l => l.sent_back), [true, false]);
});
