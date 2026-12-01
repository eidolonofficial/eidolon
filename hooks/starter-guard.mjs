// hooks/starter-guard.mjs
//
// A starting point for a project hook of your own. It is a template: nothing wires it, and it is not part of the
// managed Eidolon guard pack. It imports nothing, so it works wherever it is copied.
//
// How to adapt it:
//   1. Copy this file into the project, for example to .claude/hooks/my-guard.mjs, and edit RULES below.
//   2. Wire the copy in .claude/settings.json under hooks.PreToolUse with the matcher "Bash|PowerShell", as the
//      command node with the argument ${CLAUDE_PROJECT_DIR}/.claude/hooks/my-guard.mjs.
//   3. Fire it once with a sample event and read the answer before you rely on it:
//        echo '{"tool_name":"Bash","tool_input":{"command":"git push --force"}}' | node .claude/hooks/my-guard.mjs
//
// It reads one hook event as JSON on stdin and tests the command text of a Bash or PowerShell call against RULES, top
// to bottom. The first rule that matches answers, so list the blocks first. The answers follow the verdict contract
// in hooks/lib.mjs:
//   block: the reason on stderr and exit code 2. The call does not run, and Claude reads the reason.
//   ask:   JSON on stdout with permissionDecision "ask". The person is asked to confirm the call.
//   warn:  JSON on stdout with the note twice: systemMessage, which only the person sees, and additionalContext
//          under hookSpecificOutput, which Claude reads. The call runs.
// Malformed input, another tool or no matching rule exits 0 with nothing written, so the call proceeds.
// shortcut: lexical match on the command text only; upgrade path is the shell parser in hooks/shell-operation.mjs

// Each rule has a name (it leads the message), a pattern (a RegExp tested on the command text; leave off the g
// flag), an action ('block', 'ask' or 'warn') and a message that says what to do instead or what is being confirmed.
const RULES = [
  {name: 'no-force-push', pattern: /\bgit\s+push\b.*\s(?:--force|-f)(?:\s|$)/i, action: 'block',
    message: 'A forced push overwrites history other people may hold. Use --force-with-lease, or ask whoever owns the branch.'},
  {name: 'confirm-publish', pattern: /\bnpm\s+publish\b/i, action: 'ask',
    message: 'This publishes the package to the registry. Confirm the version and the tag first.'},
  {name: 'note-stage-everything', pattern: /\bgit\s+add\s+(?:-A|--all|\.)(?:\s|$)/i, action: 'warn',
    message: 'This stages every changed file. Check git status for files you did not mean to commit.'},
];

let raw = '';
process.stdin.on('data', chunk => { raw += chunk; });
process.stdin.on('end', () => {
  let event;
  try { event = JSON.parse(raw.charCodeAt(0) === 0xFEFF ? raw.slice(1) : raw); } catch { return; }
  const command = event?.tool_input?.command;
  if (!['Bash', 'PowerShell'].includes(event?.tool_name) || typeof command !== 'string') return;
  const rule = RULES.find(r => r.pattern.test(command));
  if (!rule) return;
  const reason = rule.name + ': ' + rule.message;
  if (rule.action === 'ask') process.stdout.write(JSON.stringify({hookSpecificOutput: {hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: reason}}));
  else if (rule.action === 'warn') process.stdout.write(JSON.stringify({systemMessage: reason, hookSpecificOutput: {hookEventName: 'PreToolUse', additionalContext: reason}}));
  // 'block', and any action this file does not know: a typo in a rule must not turn a block into silence.
  else { process.stderr.write(reason + '\n'); process.exitCode = 2; }
});
