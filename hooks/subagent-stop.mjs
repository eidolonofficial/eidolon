// SubagentStop: log the outcome, and send a worker that reports no evidence back at most once.
// Advisory; stop_hook_active true, a missing agent_id or any failure lets the worker stop.
// On this event whatever a hook writes to stdout keeps the worker running and goes to the worker, never to the
// controller: a {decision: "block"} and an additionalContext note alike (observed on 2026-12-01 and stated in the host
// documentation; docs/fixes/FIX-2026-12-01-subagent-stop-loop.md). So the one send-back is the only stdout, and this
// hook's own log decides whether it was already used, not the host flag alone.
import {existsSync} from 'node:fs';
import {isAbsolute, relative, resolve} from 'node:path';
import {runHook} from './lib.mjs';
import {policyRoot} from './operation.mjs';
import {appendLog, readLog} from './dispatch-evaluators.mjs';

// Evidence is a backtick-quoted command, an "Evidence:" line with text (markdown emphasis and list markers around the
// label are ignored, so "**Evidence:** x" and "- Evidence: x" count), a path that exists under the project root, or a
// JSON object report with text in its evidence field.
// ponytail: it proves the report names something real, not that the done-check passed; upgrade path is re-running the named command.
const NAMED = /`[^`\n]+`|^[ \t]*(?:[-*>][ \t]+)?evidence[ \t]*:[ \t]*\S/im;
const PATH = /[\w.-]+(?:[\/\\][\w.-]+)+/g;
// A structured report (the executor's build report is one) is a final message that is a JSON object: its evidence field
// counts when it is a non-empty string or an array holding one, since command output names no file and no backtick span.
const text = v => typeof v === 'string' && v.trim() !== '';
const jsonEvidence = message => {
  try {
    const report = JSON.parse(message.trim().replace(/^```[\w-]*[ \t]*\r?\n([^]*?)\r?\n?```$/, '$1')); // a report in one code fence counts too
    const evidence = report !== null && typeof report === 'object' && !Array.isArray(report) ? report.evidence : undefined;
    return text(evidence) || (Array.isArray(evidence) && evidence.some(text));
  } catch { return false; }
};
const hasEvidence = (message, root) => jsonEvidence(message) || NAMED.test(message.replace(/[*_]+/g, '')) || (message.match(PATH) ?? []).some(p => {
  const file = resolve(root, p.replace(/[.-]+$/, '').replace(/\\/g, '/')), rel = relative(root, file);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) && existsSync(file);
});

// The send-back asks for the whole report again: only the last message of a worker reaches the controller, so a short
// follow-up that carried the evidence alone would replace the report it belongs to.
const SEND_BACK = 'Before you finish: name the command or file that proves your done-check, the paths you changed, and what you did not do. Then give your full report again with that evidence added: only your last message reaches the controller, so a short follow-up would replace the report.';

runHook(j => {
  const message = typeof j.last_assistant_message === 'string' ? j.last_assistant_message : '';
  const root = policyRoot(j), evidence = hasEvidence(message, root);
  const id = typeof j.agent_id === 'string' && j.agent_id ? j.agent_id : null;
  // ponytail: a bare report reads the whole dispatch log, twice when it sends back; upgrade path is one small state file per worker.
  const sentBack = () => readLog(root).filter(l => l.kind === 'outcome' && l.agent_id === id && l.sent_back === true).length;
  const sendBack = !evidence && id !== null && j.stop_hook_active !== true && sentBack() === 0;
  appendLog(root, {kind: 'outcome', ts: new Date().toISOString(), agent_id: j.agent_id ?? null, agent_type: j.agent_type ?? null, evidence, sent_back: sendBack});
  // Read the row back before speaking: a log that cannot be written or read shows none, and without its record the hook stays silent.
  if (sendBack && sentBack() === 1) process.stdout.write(JSON.stringify({decision: 'block', reason: SEND_BACK}));
}, {enforcement: false});
