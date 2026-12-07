// hooks/starter-guard.mjs
//
// A starting point for a project hook of your own. It is a template: nothing wires it. It imports nothing, so it
// works wherever it is copied.
//
// How to adapt it:
//   1. Copy this file into the project, for example to .claude/hooks/my-guard.mjs, and edit RULES below.
//   2. Wire the copy in .claude/settings.json under hooks.PreToolUse, as the command node with the argument
//      ${CLAUDE_PROJECT_DIR}/.claude/hooks/my-guard.mjs. Use the matcher "Bash|PowerShell" when every rule reads
//      commands, and "Bash|PowerShell|Write|Edit" when a rule reads file content (on: 'content').
//   3. Fire it once with a sample event and read the answer before you rely on it:
//        echo '{"tool_name":"Bash","tool_input":{"command":"git push --force"}}' | node .claude/hooks/my-guard.mjs
//
// It reads one hook event as JSON on stdin and tests it against RULES, top to bottom. A rule reads one of two texts:
//   the command text of a Bash or PowerShell call (the default, or on: 'command'), or
//   the new text a file edit writes (on: 'content'): the content of a Write call, the new_string of an Edit call.
// The first rule that matches answers, so list the blocks first. A rule answers in one of three ways, each in the
// form Claude Code reads from a PreToolUse hook:
//   block: the reason on stderr and exit code 2. The call does not run, and Claude reads the reason.
//   ask:   JSON on stdout with permissionDecision "ask". The person is asked to confirm the call.
//   warn:  JSON on stdout with the note twice: systemMessage, which only the person sees, and additionalContext
//          under hookSpecificOutput, which Claude reads. The call runs.
// Malformed input, another tool or no matching rule exits 0 with nothing written, so the call proceeds.
// shortcut: lexical match on the command text and the new file text only, so no-force-push misses a git alias, a variable, a quoted git or push word, a script file, a line break that hides the push or the flag, and inside quotes a push that does not open its command (bash -c "if git push -f; then :; fi"); it blocks text outside quotes that spells a forced push (echo git push -f, a # comment, a heredoc line), a quoted text that holds one as a command of its own (echo "git push -f", git commit -m "x; git push --force"), and a PowerShell -f format operator on a push line; upgrade path is a permission rule or a hookify rule (references/hook-generation.md)

// Each rule has a name (it leads the message), a test of the text (a RegExp in pattern, leaving off the g flag, or a
// function in test that returns true on a match), an action ('block', 'ask' or 'warn'), a message that says what to do
// instead or what is being confirmed, and optionally on: 'content'.
const RULES = [
  {name: 'no-force-push', test: forcePush, action: 'block',
    message: 'A forced push overwrites history other people may hold. Use --force-with-lease, or ask whoever owns the branch.'},
  {name: 'confirm-publish', pattern: /\bnpm\s+publish\b/i, action: 'ask',
    message: 'This publishes the package to the registry. Confirm the version and the tag first.'},
  {name: 'note-stage-everything', pattern: /\bgit\s+add\s+(?:-A|--all|\.)(?:\s|$)/i, action: 'warn',
    message: 'This stages every changed file. Check git status for files you did not mean to commit.'},
  {name: 'note-debugger', on: 'content', pattern: /\bdebugger\s*;?/, action: 'warn',
    message: 'This adds a debugger statement. Take it out before the commit.'},
];

// no-force-push. The command is cut into simple commands at ; & | and line ends; a redirection such as 2>&1 or &> does
// not end one. A simple command forces a push when it holds git (at its start, or after a space, a bracket, a brace or
// !, so env, nohup, sudo -u, if, (...), $(...) and PowerShell blocks do not hide it), then push (git's own options,
// such as -C . or -c key=value, may sit between), then --force, --mirror, a short flag cluster with f in it (-f, -fu,
// -uf), or a refspec that starts with + (+main). --force-with-lease and --force-if-includes alone are not a force.
// Each quoted string is read as a placeholder word, so a ; or a word inside quotes neither cuts a command nor counts,
// except a quoted flag or + refspec, which is kept as it is. The text inside each quoted string is then read as a
// command of its own, but only where git opens it (bash -c "git push -f"), not a message that mentions a push.
const GIT_PUSH = /(?:^|[\s(){}!])(?:[^\s(){}!]*[\\/])?git(?:\.exe)?(?:\s+(?:-C|-c|--git-dir|--work-tree|--namespace|--exec-path)(?:=|\s+)\S+|\s+--?(?!(?:C|c|git-dir|work-tree|namespace|exec-path)(?![\w-]))[A-Za-z][\w-]*)*\s+push(?![\w.-])(.*)$/i;
function forcePush(text, depth = 0) {
  const bodies = [];
  const plain = text.replace(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g, (quoted, double, single) => {
    const body = double ?? single;
    bodies.push(body);
    return /^[-+][^\s;&|]*$/.test(body) ? body : body.startsWith('+') ? '+q' : 'q';
  });
  const forced = plain.replace(/&>|>&/g, '>').split(/[;&|\n]+/).some(command => {
    const m = GIT_PUSH.exec(command), args = m?.[1];
    if (args === undefined || (depth > 0 && command.slice(0, m.index).trim() !== '')) return false;
    return /(?:^|\s)--(?:force|mirror)(?![\w-])/.test(args) || /(?:^|\s)-[A-Za-eg-z0-9]*f[A-Za-z0-9]*(?![\w-])/.test(args) || /(?:^|\s)\+\S/.test(args);
  });
  return forced || (depth < 2 && bodies.some(body => forcePush(body, depth + 1)));
}

// The text an event offers, and which kind of rule reads it.
function textOf(event) {
  const tool = event?.tool_name, input = event?.tool_input;
  if (!input || typeof input !== 'object') return null;
  if (tool === 'Bash' || tool === 'PowerShell') return {on: 'command', text: input.command};
  if (tool === 'Write') return {on: 'content', text: input.content};
  if (tool === 'Edit') return {on: 'content', text: input.new_string};
  if (tool === 'MultiEdit' && Array.isArray(input.edits)) return {on: 'content', text: input.edits.map(e => (e && e.new_string) || '').join('\n')};
  return null;
}

let raw = '';
process.stdin.on('data', chunk => { raw += chunk; });
process.stdin.on('end', () => {
  let event;
  try { event = JSON.parse(raw.charCodeAt(0) === 0xFEFF ? raw.slice(1) : raw); } catch { return; }
  const seen = textOf(event);
  if (!seen || typeof seen.text !== 'string') return;
  const rule = RULES.find(r => (r.on || 'command') === seen.on && (r.test ? r.test(seen.text) : r.pattern.test(seen.text)));
  if (!rule) return;
  const reason = rule.name + ': ' + rule.message;
  if (rule.action === 'ask') process.stdout.write(JSON.stringify({hookSpecificOutput: {hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: reason}}));
  else if (rule.action === 'warn') process.stdout.write(JSON.stringify({systemMessage: reason, hookSpecificOutput: {hookEventName: 'PreToolUse', additionalContext: reason}}));
  // 'block', and any action this file does not know: a typo in a rule must not turn a block into silence.
  else { process.stderr.write(reason + '\n'); process.exitCode = 2; }
});
