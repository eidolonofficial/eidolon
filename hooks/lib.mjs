// hooks/lib.mjs
//
// Eidolon hook suite - shared plumbing. Every guard reads the same Claude Code
// hook JSON from stdin, rejects invalid enforcement input, blocks via stderr + exit 2,
// asks via the documented permissionDecision JSON (the consent tier), and
// advises via stdout JSON. Before this module each guard carried its own
// copy of that contract, and three of them had drifted into three different
// git-commit detectors; the weaker two missed `git -C <path> commit`. One
// implementation, one behavior.
//
// Not wired in settings.json; imported by the guards next to it. The
// hook-integrity and protected-paths guards cover this file like any other
// hook: removing the plumbing disables the suite.

import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {normalizeEvent, policyRoot} from "./operation.mjs";
import {gitOperations, shellPathFacts} from "./shell-operation.mjs";

// A real git-commit invocation: start of input or after a separator, optional
// leading VAR=value assignments, optional -C/-c/--git-dir/--work-tree options,
// then the commit subcommand. A mere "git commit" substring (an echo, a script
// body) does not trip it.
export const GIT_COMMIT =
  /(?:^|[\n;&|]\s*)(?:[A-Za-z_]\w*=\S*\s+)*git(?:\s+-C\s+\S+|\s+-c\s+\S+|\s+--git-dir=\S+|\s+--work-tree=\S+)*\s+commit\b/;

export function isGitCommit(cmd) {
  return gitOperations(String(cmd)).some(op => op.subcommand === 'commit');
}

// The full commit message of a commit command: every -m/--message part (git
// joins them as paragraphs), or the -F/--file body, or the whole command when
// the message arrives some other way (heredoc, editor). Scanning the whole
// command on fallback errs toward catching a claim, never toward missing one.
export function commitMessageOf(cmd, cwd) {
  const messages = [];
  for (const op of gitOperations(String(cmd), cwd)) {
    if (op.subcommand !== 'commit') continue;
    if (op.messages.length) messages.push(...op.messages);
    else if (op.messageFile && op.messageFile !== '-') {
      try { messages.push(readFileSync(resolve(op.cwd, op.messageFile), 'utf8')); }
      catch { messages.push(String(cmd)); }
    } else messages.push(String(cmd));
  }
  return messages.join('\n\n');
}

// The command with the message text of its git commits removed, so a net never mistakes a message for a flag, a file
// operand or a verb: the quoted argument of -m or --message (-am 'x', --message="x") in a git commit, tag, merge, notes
// or stash command, the usual -m "$(cat <<'EOF' ... EOF)" form, and the body of a heredoc with a quoted delimiter fed
// to git commit (git commit -F - <<'EOF' ... EOF; its opening line stays).
// A span goes only when the shell reads it as one literal argument, so the scan below walks the command once and reads
// quotes as bash and PowerShell both read them. It drops a single-quoted message, a double-quoted one with no $,
// backslash or backtick, and the two heredoc forms, whose body ends at the first line that is exactly the delimiter,
// as in the shell. At the first construct the two shells could read differently, or that can run a command (a
// backslash, a backtick, $( ${ $' $", a comment, %, a here-string, any other heredoc, or a quote left open), it stops
// and keeps the rest as written: a -m inside another string, or after a comment, is never read as a message.
// The text is inert only when the real git gets it and does not run it. So git counts only as the first word of a
// simple command, spelled git or git.exe with no path, and the scan also stops at the first word of a simple command
// that is neither git nor cd (cd x && git commit is the usual form, and cd runs nothing), at a ( { or } inside a
// command, at a lone carriage return, at git config and at a git option it cannot read. Before any of those, a
// function, an alias, eval, a trap, a PATH change or a config hook can make git run the message, or hand it to a shell
// (sh -c 'eval "$3"' git commit -m '...'); a command after the commit cannot change the git that already ran, so a
// message before it still goes. Within one git command an edit, reedit or trailer flag (-e, -em, --ed, notes -c,
// --trailer, quoted or not), a word with a $, a glob character, a comma or a leading @, a quoted word with text after
// its closing quote (PowerShell splits the last two, so each of these can become a flag), or a hook.* or trailer.*
// config option makes git run the message: no message of that command goes, and if one already went, the whole command
// is kept, as it is when the scan stops later in that command. A span also stays when text follows its closing quote.
// The flags are the spellings known here, not a proof that git has no other way to run the message.
// shortcut: a git defined or configured before this command line (a shell profile, a sourced file, a git config run by
// an earlier tool call) is not seen here; the commit-quality guard owns persistent git config.
const MESSAGE_OPEN = /(?:--message=?|-[a-zA-Z]*m)[ \t]*(['"])/y;
// once quotes are removed, git's --edit (-e, a short cluster with e before any m such as -ae or -em, --e abbreviated),
// the --reedit-message of git notes (-c, --ree abbreviated), which opens the editor on the -m text too, or --trailer
// (--tr abbreviated), whose configured command runs while COMMIT_EDITMSG holds the message. --r and --re count too: git
// 2.56 refuses them as ambiguous (--reedit-message or --reuse-message), and the scan cannot know how another git reads
// them. Such a word ends at its end, at = or at the < or > of a redirection.
const EDIT_FLAG = /^-(?:-e|-tr|-ree|-re?(?:[=<>]|$)|[a-ln-zA-Z]*[ce])/;
// git's subcommand is the first word after git that is not a global option or an option's value (git -C commit
// checkout is a checkout in a folder named commit)
const GIT_OPTION_WITH_VALUE = /(?:-C|-c|--git-dir|--work-tree|--namespace|--super-prefix|--config-env|--attr-source)(?=[\s;&|(){}]|$)/y;
// git's global options that take no separate value; any other option word (an unknown one, or one spelled with quotes
// such as -'C', which the shell reads as -C) leaves the subcommand unknown, and no message is dropped
const GIT_FLAG = /(?:-[pPvh]|--(?:version|help|paginate|no-pager|no-replace-objects|no-lazy-fetch|no-optional-locks|no-advice|bare|literal-pathspecs|glob-pathspecs|noglob-pathspecs|icase-pathspecs|html-path|man-path|info-path|exec-path)|--(?:git-dir|work-tree|namespace|super-prefix|config-env|attr-source|exec-path|list-cmds)=[\w./:=+,-]*)(?=[\s;&|(){}]|$)/y;
// Every word up to the subcommand is read only when it is plain: a > or < inside it is a redirection to the shell
// (--git-dir=x> commit checkout runs checkout), and a quote, $, % or # changes it, so such a word ends the search.
const WORD = /[^\s;&|(){}]*/y;
const PLAIN_WORD = /^[\w./:=+,-]+$/;
const WORD_SUB = /(?:commit|tag|merge|notes|stash)(?=[\s;&|(){}]|$)/y;
// the delimiter word must end at its closing quote: <<'EOF'x has the delimiter EOFx
const QUOTED_HEREDOC = /<<(-?)[ \t]*(['"])(\w+)\2(?=[\s;&|()<>]|$)/y;
// only a space, a tab or a newline before cat is a blank to bash; any other character makes the program another name,
// and this opener is dropped with the body, so the check in withoutMessage never sees it
const WRAPPER = /"\$\([ \t\n]*cat[ \t]*<<(-?)[ \t]*(['"])(\w+)\2[ \t]*\n/y;
// The index of the end of the first line at or after `from` that is exactly the delimiter (tabs dropped first for
// <<-), as the shell ends a heredoc body; -1 when no line ends it.
function heredocEnd(s, from, tag, dash) {
  for (let at = from; at <= s.length; ) {
    let eol = s.indexOf("\n", at);
    if (eol < 0) eol = s.length;
    const line = s.slice(at, eol);
    if ((dash ? line.replace(/^\t+/, "") : line) === tag) return eol;
    at = eol + 1;
  }
  return -1;
}
// "$(cat <<'EOF' with nothing after the delimiter on its line, the body, the first delimiter line, then )": the index
// past the closing quote, or -1.
function wrapperEnd(s, open) {
  WRAPPER.lastIndex = open;
  const m = WRAPPER.exec(s);
  if (!m) return -1;
  const end = heredocEnd(s, WRAPPER.lastIndex, m[3], m[1] === "-");
  if (end < 0) return -1;
  const close = /[ \t\n]*\)"/y;
  close.lastIndex = end;
  return close.test(s) ? close.lastIndex : -1;
}
// Bash splits words only at a space, a tab or a line end. PowerShell 5.1 also splits at a vertical tab, a form feed,
// NUL, U+0085 and the Unicode spaces. The JavaScript whitespace class the scan reads words with misses NUL and U+0085,
// and takes U+FEFF, which neither shell splits at. So when the text the scan keeps (all of it but the dropped messages)
// holds any character other than a tab, a line end or printable ASCII, no message goes.
export function withoutMessage(cmd) {
  const s = String(cmd), kept = messageScan(s);
  return /[^\t\n\r -~]/.test(kept) ? s : kept;
}
function messageScan(s) {
  // PowerShell reads the typographic quotes U+2018 to U+201E as quotes, and U+2013 to U+2015 as the dash of a
  // parameter (an en dash and e is -e to it), and bash reads neither, so a command holding one keeps its messages.
  if (/[\u2013-\u2015\u2018-\u201E]/.test(s)) return s;
  // head: the next word is the first of a simple command; runs: this git command may run its message; dropped: a span
  // of this git command already went
  let out = "", i = 0, head = true, expectSub = false, skipValue = false, gitMessage = false, gitCommit = false, pending = null;
  let runs = false, dropped = false;
  const keepRest = () => dropped ? s : out + s.slice(i);
  // a span goes only when its word ends at the closing quote: PowerShell reads 'x'-e as two words and 'x',-e as an array
  const wordEnds = (j) => j >= s.length || /[\s;&|(){}]/.test(s[j]);
  while (i < s.length) {
    const c = s[i], next = s[i + 1] ?? "";
    if (c === "\n" && pending) {
      const end = heredocEnd(s, i + 1, pending.tag, pending.dash);
      if (end < 0) return keepRest();
      out += "\n"; i = end; pending = null; continue;
    }
    // a lone carriage return ends a statement in PowerShell and is part of a word to bash
    if (c === "\r" && next !== "\n") return keepRest();
    // the & of 2>&1, <&3 or &>file is part of a redirection to bash and separates nothing (PowerShell reads 2>&1 the
    // same way and cannot parse the other two)
    if (/[;&|\n(){}]/.test(c) && !(c === "&" && (/[<>]/.test(s[i - 1] ?? "") || next === ">"))) {
      // inside a command, ( { or } is a process substitution, a subexpression, a script block, a literal brace or the ()
      // of a function definition, and the command can go on after it (git commit -m '...' {} -e)
      if (!head && /[({}]/.test(c)) return keepRest();
      out += c; i++; head = true; expectSub = skipValue = gitMessage = gitCommit = runs = dropped = false; continue;
    }
    if ((i === 0 || /[\s;&|(){}]/.test(s[i - 1])) && !/\s/.test(c)) {
      WORD.lastIndex = i;
      const word = WORD.exec(s)[0];
      if (head) {
        head = false;
        if (/^git(?:\.exe)?$/.test(word)) expectSub = true;
        else if (word !== "cd") return keepRest();
      }
      else if (expectSub) {
        if (/^(?:--config-env=)?(?:hook|trailer)\./i.test(word)) runs = true;
        if (!PLAIN_WORD.test(word)) return keepRest();
        else if (skipValue) skipValue = false;
        else if (c === "-") {
          GIT_OPTION_WITH_VALUE.lastIndex = GIT_FLAG.lastIndex = i;
          skipValue = GIT_OPTION_WITH_VALUE.test(s);
          if (!skipValue && !GIT_FLAG.test(s)) return keepRest();
        }
        else {
          expectSub = false;
          WORD_SUB.lastIndex = i;
          const w = WORD_SUB.exec(s);
          if (w) { gitMessage = true; gitCommit = w[0] === "commit"; }
          else if (word === "config") return keepRest();
        }
      }
      MESSAGE_OPEN.lastIndex = i;
      const m = c === "-" && gitMessage && MESSAGE_OPEN.exec(s);
      if (m) {
        if (runs || EDIT_FLAG.test(m[0])) return keepRest();
        const open = MESSAGE_OPEN.lastIndex - 1, quote = m[1];
        const wrapped = quote === '"' ? wrapperEnd(s, open) : -1;
        if (wrapped > 0) {
          if (!wordEnds(wrapped)) return keepRest();
          out += " "; i = wrapped; dropped = true; continue;
        }
        const close = s.indexOf(quote, open + 1);
        if (close < 0 || (quote === '"' && /[\\$`]/.test(s.slice(open + 1, close))) || !wordEnds(close + 1)) return keepRest();
        out += " "; i = close + 1; dropped = true; continue;
      }
      if (gitMessage && (EDIT_FLAG.test(word.replace(/['"]/g, "")) || /[$*?[,]|^@/.test(word))) {
        if (dropped) return s;
        runs = true;
      }
    }
    if (c === "'" || c === '"') {
      const close = s.indexOf(c, i + 1);
      if (close < 0 || (c === '"' && /[\\`]|\$[({'"]/.test(s.slice(i + 1, close)))) return keepRest();
      // PowerShell makes the text after a closing quote a word of its own: 'README.md'-e hands git -e
      if (gitMessage && !wordEnds(close + 1)) {
        if (dropped) return s;
        runs = true;
      }
      out += s.slice(i, close + 1); i = close + 1; continue;
    }
    if (c === "<" && next === "<") {
      if (s[i + 2] === "<") { out += "<<<"; i += 3; continue; }
      QUOTED_HEREDOC.lastIndex = i;
      const h = QUOTED_HEREDOC.exec(s);
      // only one heredoc on the line, quoted, fed to git commit: the shell reads every body in turn
      if (!h || pending || !gitCommit || runs) return keepRest();
      pending = { tag: h[3], dash: h[1] === "-" }; dropped = true;
      out += h[0]; i = QUOTED_HEREDOC.lastIndex; continue;
    }
    if (c === "\\" || c === "`" || c === "#" || c === "%" || (c === "$" && /[({'"]/.test(next)) || (c === "@" && /['"]/.test(next))) return keepRest();
    out += c; i++;
  }
  return out;
}

// True when the command references the governance hook suite: the hooks dir as
// a path segment ("hooks", "./hooks/x.mjs", ".git/hooks/pre-push") or a hook
// file by its extension anywhere ("/abs/path/hooks/guard.mjs"). A hooks
// directory nested in the source tree ("src/hooks/useAuth.ts") is application
// code, not the suite, and does not match.
const HOOKS_SEGMENT = /(?:^|[\s'"=:;&|])(?:\.[\/\\])?(?:\.git[\/\\])?hooks(?:[\/\\]|(?=['"\s;&|)]|$))/i;
const HOOKS_GOV_FILE = /hooks[\/\\]\S*\.(?:mjs|cjs|ps1|sh|py)\b/i;
export function touchesHookSuite(cmd, j) {
  return shellPathFacts(String(cmd), j.cwd || policyRoot(j), policyRoot(j), j.shell_language).some(f => f.kind === 'hooks' || f.kind === 'authority');
}

// Run a hook body against the parsed stdin JSON. A parse failure exits 0: a
// malformed payload must never brick the workflow (fail open). The body may
// exit itself (block/advise do); otherwise the hook allows.
export function runHook(fn, {enforcement = true} = {}) {
  let raw = '', oversized = false;
  process.stdin.on('data', c => {
    if (Buffer.byteLength(raw) + c.length > 5 * 1024 * 1024) oversized = true;
    else raw += c;
  });
  process.stdin.on('end', () => {
    try {
      if (oversized) throw Error('Input limit');
      const at = process.argv.indexOf('--project');
      const j = normalizeEvent(JSON.parse(raw.replace(/^\uFEFF/, '').trim()), at < 0 ? undefined : process.argv[at + 1]);
      fn(j); process.exitCode = 0;
    } catch {
      process.stderr.write(enforcement ? 'EIDOLON POLICY: invalid event or enforcement state; operation blocked. No payload was logged.\n' : 'EIDOLON ADVISORY: unavailable; no enforcement claim.\n');
      process.exitCode = enforcement ? 2 : 0;
    }
  });
}

// Hard block: the reason goes to stderr, exit 2. Claude sees it and retries.
// The tag is the bracketed disposition; persona-conduct's controller-only lock uses
// "HARD STOP - controller state retained", everything else the default.
export function block(label, why, tag = "BLOCKED - fix and retry") {
  process.stderr.write(label + " [" + tag + "]: " + why + "\n");
  process.exit(2);
}

// Escalate to the human: the call neither proceeds nor dies; Claude Code shows
// the reason and waits for an explicit yes. The consent tier between advise and
// block, for an action the operator may legitimately have a safety net for (a
// rollback path the guard cannot see). Documented PreToolUse output:
// hookSpecificOutput.permissionDecision "ask".
export function ask(label, why) {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "ask",
      permissionDecisionReason: label + ": " + why,
    },
  }));
  process.exit(0);
}

// Advisory: the tool call proceeds; the note rides along as context.
export function advise(label, why) {
  const msg = label + ": " + why;
  process.stdout.write(JSON.stringify({
    systemMessage: msg,
    hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: msg },
  }));
  process.exit(0);
}

// One verdict ({ kind: "block"|"ask"|"advise", label, why, tag? }), emitted the
// way the suite speaks. The standalone guard entry points and the dispatchers
// both speak through this, so a verdict renders identically whether the guard
// ran alone or in the consolidated suite.
export function emitVerdict(v) {
  if (!v) return;
  if (v.kind === "block") block(v.label, v.why, v.tag);
  if (v.kind === "ask") ask(v.label, v.why);
  if (v.kind === "advise") advise(v.label, v.why);
}

// EIDOLON_HOOK_DEBUG=1 appends the key names of each hook input (never the values), so a live run can show
// whether a field such as agent_type reaches a worker's PreToolUse.
function recordKeys(j) {
  if (process.env.EIDOLON_HOOK_DEBUG !== "1") return;
  try {
    const dir = join(policyRoot(j), ".claude");
    mkdirSync(dir, { recursive: true });
    const keys = Object.keys(j).filter((k) => !/^eidolon_|^original_tool_name$|^shell_language$/.test(k));
    appendFileSync(join(dir, ".hook-debug.jsonl"), JSON.stringify({ ts: new Date().toISOString(), keys }) + "\n");
  } catch { /* a debug seam never fails a hook */ }
}

// Run an ordered suite of pure evaluators against one stdin payload: the
// dispatcher shape, one spawn for a whole matcher instead of one per guard.
// Precedence: the first block halts the call immediately (wiring order is
// preserved, so consolidation never changes which guard speaks first); next an
// ask escalates to the human, its reason carrying every ask that fired; only
// when nothing blocks or asks do the advisories ride along together.
export function runSuite(evaluators) {
  runHook((j) => {
    recordKeys(j);
    const asks = [];
    const advisories = [];
    for (const evaluate of evaluators) {
      const v = evaluate(j);
      if (!v) continue;
      if (v.kind === "block") block(v.label, v.why, v.tag);
      else if (v.kind === "ask") asks.push(v);
      else advisories.push(v);
    }
    if (asks.length) ask(asks[0].label, asks.map((a) => a.why).join(" "));
    else if (advisories.length) advise(advisories[0].label, advisories.map((a) => a.why).join(" "));
  });
}
