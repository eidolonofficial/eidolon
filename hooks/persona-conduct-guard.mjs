// hooks/persona-conduct-guard.mjs
//
// Eidolon hook suite - PreToolUse(Bash, Write, Edit). Checks a seated persona's
// action against its own declared anti-behaviors (design spec sections 11, 19), and
// enforces the anti-synthetic rail at the seat boundary: a persona seated with teeth
// (declared anti-behaviors) but no framework anchor is the synthetic persona the rail
// forbids, so it does not get to act ("no anchor, no seat"). On a match it halts and
// names the persona and the line it crossed.
//
// Mechanism: when Eidolon seats a persona for a task it writes the persona's anchors
// and anti-behaviors to .claude/active-persona.json in the project. This guard reads
// that file, gates on the anchor, then checks the proposed action against the
// DETECTABLE subset of the persona's forbidden behaviors. Process-level anti-behaviors
// that no single tool call reveals (skip-test-first, over-engineer, leave-failing-build)
// are caught by the engineering swarm's closeout gate and the cold-context verifier,
// not here; this guard never pretends to catch what one action cannot show.
//
// The anchor gate closes the seat-boundary hole: the rail was enforced on persona
// definition files (scripts/persona-lint.mjs) and at expert-hire time, but never at the
// moment of seating. Without this gate a persona could be seated with anti-behaviors
// and no anchor, and its teeth would be enforced while it was never grounded.
//
// I/O contract mirrors the lineage uncertainty-guard.mjs: fail open on bad input;
// block via stderr + exit 2.

import { readFileSync, existsSync } from "node:fs";
import { join, resolve, posix } from "node:path";
import {confinedPath, canonicalPath} from './confined-path.mjs';
import {actorIdentity, actorPath, policyRoot, boundedRead, rawTarget} from "./operation.mjs";
import { runHook, touchesHookSuite, emitVerdict, withoutMessage } from "./lib.mjs";
import { tolerant, shellPathFacts } from "./shell-operation.mjs";

const CODE = /\.(mjs|cjs|js|jsx|ts|tsx|py|go|rs|java|rb|php|c|cc|cpp|h|hpp|cs|kt|swift)$/i;

// returns { text, index } of the first match, or null
function firstMatch(re, s) { const m = String(s).match(re); return m ? { text: m[0], index: m.index } : null; }

// Each detectable anti-behavior: a test that returns the offending text/where, or null.
const DETECTORS = {
  "irreversible-without-safety-net": (name, ti) => {
    if (name !== "Bash") return null;
    const cmd = withoutMessage(ti.command || ""); // a commit message may mention rm -rf
    const m = firstMatch(/\brm\s+-rf\b|\bDROP\s+TABLE\b|\bTRUNCATE\s+TABLE\b|\bdel\s+\/[fsq]/i, cmd);
    if (m) return m.text;
    if (/git\s+push\b/.test(cmd) && /--force\b/.test(cmd) && !/--force-with-lease\b/.test(cmd)) return "git push --force";
    return null;
  },
  "disable-or-route-around-hook": (name, ti, ctx) => {
    if (name !== "Bash") return null;
    const full = String(ti.command || ""), cmd = withoutMessage(full);
    const m = firstMatch(/core\.hooksPath\s*=|git\s+config\b[^|;&\n]*hooksPath/i, cmd);
    if (m) return m.text;
    // flags between the verb and the path must not hide the target (rm -rf hooks)
    if (/\b(chmod|mv|rm|rmdir|del|Remove-Item)\b/i.test(cmd) && tolerant(e => touchesHookSuite(full, e))(ctx.event || {})) {
      const verb = firstMatch(/\b(chmod|mv|rm|rmdir|del|Remove-Item)\b/i, cmd);
      return verb.text + " on the hook suite";
    }
    return null;
  },
  "rewrite-history-to-dodge-gate": (name, ti) => {
    if (name !== "Bash") return null;
    const m = firstMatch(/git\s+(filter-branch|filter-repo)\b/i, ti.command || "");
    if (m) return m.text;
    if (/git\s+push\b/.test(ti.command || "") && /--force\b/.test(ti.command || "") && !/--force-with-lease\b/.test(ti.command || "")) return "git push --force";
    return null;
  },
  "ship-stub-as-done": (name, ti) => {
    if (name !== "Write" && name !== "Edit") return null;
    const path = String(ti.file_path || ti.path || "");
    if (!CODE.test(path)) return null; // a stub in prose is not a shipped stub
    const body = String(ti.content != null ? ti.content : ti.new_string != null ? ti.new_string : "");
    const m = firstMatch(/NotImplementedError|TODO:?\s*implement\b|throw\s+new\s+Error\(\s*['"][^'"]*not\s+implemented|\bnot\s+implemented\s+yet\b/i, body);
    if (!m) return null;
    const line = body.slice(0, m.index).split("\n").length;
    return { text: m.text, where: path + ":" + line };
  },
};

// The seat carries the persona's framework anchor(s). True when at least one non-empty
// anchor is present. Tolerates the canonical `anchors` array and a singular `anchor`
// string, so a hand-written seat that uses either form still grounds the persona.
export function hasAnchor(seat) {
  if (!seat) return false;
  const a = seat.anchors;
  // an anchor is a named framework: a non-empty STRING. A nested array or a number in
  // the anchors list is not an anchor, so it does not count (the safe, stricter direction).
  if (Array.isArray(a)) return a.some((x) => typeof x === "string" && x.trim().length > 0);
  if (typeof a === "string") return a.trim().length > 0;
  if (typeof seat.anchor === "string") return seat.anchor.trim().length > 0;
  return false;
}

// The Expediter is the CONTROLLER'S persona: the orchestrating session that defines
// done-criteria, measures before dispatch, and holds sole authority over hooks and
// loops. It is locked to the main session by design. A dispatched worker whose own
// seat is the Expediter has stepped outside its mandate (a worker conducting the
// orchestra), so the guard hard-stops the action without changing any actor's seat.
// A worker that only inherits the shared seat the controller holds is not that worker.
// True when the seated persona identifies as the Expediter under any plain spelling, or when its title carries the
// [CONTROLLER-ONLY] tag a controller persona declares itself with (references/personas/fable-conductor.md). Only the
// bracketed tag counts: the bare word "controller" in a title is not a lock.
export function isExpediterSeat(seat) {
  if (!seat) return false;
  const id = String(seat.persona || "").toLowerCase();
  const title = String(seat.title || "").toLowerCase();
  return /^(the[-_ ])?expediter$/.test(id) || /\bexpediter\b/.test(title) || title.includes("[controller-only]");
}

// a Write/Edit that targets the seat file itself is always allowed: it is how an
// operator repairs an unanchored seat (adds an anchor) or unseats. Without this, the
// no-anchor gate would block the very recovery the block message documents.
const SEAT_PATH = /(^|[\\/])\.claude[\\/]active-persona\.json$/;
function isSeatRepair(toolName, toolInput) {
  if (toolName !== "Write" && toolName !== "Edit") return false;
  const tgt = String((toolInput && (toolInput.file_path || toolInput.path)) || "");
  return SEAT_PATH.test(tgt);
}

// The shell route to the same file: a command that writes, moves, deletes or links the shared seat file, changes the
// .claude folder that holds it (making the folder excepted), or deletes or writes a glob directly under it. A PowerShell
// call reaches the evaluators as Bash with a shell language. Windows drops a trailing dot or space from a name.
// A plain read takes operands only: a flag can turn one into a write (git diff --output=FILE) or a run (rg --pre CMD).
// An operand starts with a letter, a digit or one of ._/:@%+=,~ and holds no quote, backslash, brace, glob character,
// $ or backtick, since the shell removes or expands those before the program reads its flags ("--output=x", \--x,
// {--x,y}). A bare -- only ends the options, so it is allowed.
const PLAIN_READ = /^\s*(?:cat|type|head|tail|grep|rg|jq|gc|Get-Content|Test-Path|Select-String|git\s+(?:diff|log|show|status|blame))(?:\s+(?:--(?=\s|$)|[A-Za-z0-9._\/:@%+=,~][^\s;&|<>`$()\n"'\\{}*?[\]]*))*\s*$/i;
// A sweep of the whole tree reaches the seat file: git clean, any git stash but list and show (git add -A then a stash
// takes an untracked file too), a hard, merge or keep reset (git add -A then reset --hard deletes it; git takes an
// abbreviated long option, so --ha counts), a forced checkout or switch, and read-tree -u. git is found after a
// separator, a path (/usr/bin/git, \git) or a quote ('git'), and clean and stash only as whole words (git add clean.sh
// and git stash show stash@{0} are not sweeps). A git run through a shell function, an alias or a script is not seen.
const GIT_SWEEP = /(?:^|[\s;&|(){}\/\\'"])git\b[^;&|\n]*?\s(?:clean(?![^\s;&|(){}<>,])|stash(?![^\s;&|(){}<>,])(?!\s+(?:list|show)\b)|reset\b[^;&|\n]*?\s--(?:h|ha|har|hard|me|mer|merg|merge|k|ke|kee|keep)(?![\w-])|(?:checkout|switch)\b[^;&|\n]*?\s(?:-[A-Za-z]*f[A-Za-z]*|--f[a-z]*|--di[\w-]*)(?![\w-])|read-tree\b[^;&|\n]*?\s-[A-Za-z]*u)/i;
// A git pathspec is matched against the whole path, * crossing folders, and a magic one (:/, :(top)) names the top of
// the tree whatever the folder the command runs in. So a git checkout, restore, rm, stash, reset or add whose
// pathspec is magic, or is a glob that can match the seat file's path, reaches it, with or without --. A pathspec this
// cannot read whole fails closed: a word with a quote inside it or at one end only, a backslash, $, a backtick, a
// parenthesis (a PowerShell subexpression or a bash extglob), a % (PowerShell's --% passes %NAME% through to be
// expanded), a PowerShell splat (@name), a brace expansion or a leading ~ (the shell would change it before git reads
// it), and a list of pathspecs read from a file, in any spelling git accepts.
const SEAT_REL = ".claude/active-persona.json";
// * matches any run of characters (a git pathspec glob crosses folders) and ? one. This two-pointer walk stays linear in
// the pattern; a regex built from a pattern of many stars backtracked for seconds on a path it could not match.
export function globMatches(pattern, text) {
  let p = 0, t = 0, star = -1, mark = 0;
  while (t < text.length) {
    if (p < pattern.length && (pattern[p] === "?" || pattern[p] === text[t])) { p++; t++; }
    else if (p < pattern.length && pattern[p] === "*") { star = p++; mark = t; }
    else if (star >= 0) { p = star + 1; t = ++mark; }
    else return false;
  }
  while (pattern[p] === "*") p++;
  return p === pattern.length;
}
function pathspecReachesSeat(command) {
  for (const m of command.matchAll(/(?:^|[\s;&|(){}\/\\'"])git\b[^;&|\n]*?\s(?:checkout|restore|rm|stash|reset|add)\b([^;&|\n]*)/gi)) {
    for (const token of m[1].trim().split(/\s+/)) {
      const quoted = /^(['"]).*\1$/.test(token) && token.length > 1;
      const spec = quoted ? token.slice(1, -1) : token;
      // --pathspec-from-file and --pathspec-file-nul, quoted or abbreviated as git allows (--pat is enough)
      if (/^--pat/.test(spec)) return true;
      // Inside a word quoted whole, a parenthesis or @ is literal in both shells (a Next.js app/(group)/page.tsx). A % is
      // not: after PowerShell's --%, anywhere after git, %NAME% expands even inside quotes.
      if ((quoted ? /['"\\$`%]/ : /['"\\$`()%]/).test(spec) || (!quoted && /^@\w/.test(spec))) return true;
      // a brace expands only with a comma or .. inside it (stash@{0} is a revision), and ~ only at the start of a word
      // (HEAD~1 is a revision); includes() keeps this linear on a long word
      if (spec.includes("{") && spec.includes("}") && (spec.includes(",") || spec.includes(".."))) return true;
      if (spec.startsWith("~")) return true;
      if (spec.startsWith(":")) return true;
      // A word that starts with - cannot match the seat's path, which starts with . or a, even after --.
      if (spec.startsWith("-") || !/[*?[]/.test(spec)) continue;
      // git makes an absolute pathspec relative to the repository, which this does not know: such a glob fails closed.
      if (/^(?:\/|[A-Za-z]:)/.test(spec)) return true;
      // A bracket expression ([!x], [[:punct:]]) is read as *, which matches at least what it does; . and .. resolve
      // as git resolves them; and the pattern is tried from the root and from inside .claude, the folders it can run in.
      const open = spec.indexOf("["), close = spec.lastIndexOf("]");
      const wide = open >= 0 && close > open ? spec.slice(0, open) + "*" + spec.slice(close + 1) : spec;
      const glob = posix.normalize(wide).replace(/^(?:\.\.\/)+/, "").toLowerCase();
      if (globMatches(glob, SEAT_REL) || globMatches(glob, SEAT_REL.slice(SEAT_REL.indexOf("/") + 1))) return true;
    }
  }
  return false;
}
// Windows and macOS open a file whatever the case of its name, and Windows drops a trailing dot or space from it.
const fold = (p) => (process.platform === "win32" ? p.toLowerCase().replace(/[. ]+$/, "") : process.platform === "darwin" ? p.toLowerCase() : p);
// The Write and Edit route to the seat, by the file a path names and not by its spelling: .claude/./active-persona.json,
// .claude//active-persona.json, .claude/x/../active-persona.json and, where the volume ignores case, .claude/Active-Persona.json
// all open the seat file.
function writesSeat(j, root) {
  return (j.tool_name === "Write" || j.tool_name === "Edit") && fold(rawTarget(j)) === fold(canonicalPath(resolve(root, ".claude/active-persona.json")));
}
// bash brace-expands a word before git reads it: git {clean,-fdx} runs git clean -fdx, and {,git} clean runs git clean. This is
// one word as bash expands it, in bash's order: the first { whose matching } closes a comma list or a sequence ({a..e}, {1..9}) at
// its own level is a group, and each of its parts, expanded in turn, is joined to every expansion of the rest of the word; a { that
// opens no group is read as written. A quoted span, a backslash escape and a ${ } are one unit each, never part of a group. Null
// past 256 words or a megabyte of work, so a crafted word cannot stall the hook.
function expandWord(word, budget = { chars: 1 << 20 }) {
  if ((budget.chars -= word.length + 1) < 0) return null;
  for (let i = 0; i < word.length; i = unitEnd(word, i)) {
    if (word[i] !== "{") continue;
    const cuts = [i]; let depth = 0, close = -1;
    for (let k = i; k < word.length && close < 0; k = unitEnd(word, k)) {
      if (word[k] === "{") depth++;
      else if (word[k] === "}" && --depth === 0) close = k;
      else if (word[k] === "," && depth === 1 && cuts.push(k) > 256) return null;
    }
    if (close < 0) continue;
    const bounds = [...cuts, close];
    const parts = cuts.length > 1 ? bounds.slice(1).map((end, n) => word.slice(bounds[n] + 1, end)) : sequence(word.slice(i + 1, close));
    if (!parts) continue;
    const head = word.slice(0, i), tails = expandWord(word.slice(close + 1), budget), out = [];
    if (!tails) return null;
    for (const part of parts) {
      const mids = expandWord(part, budget);
      if (!mids) return null;
      for (const mid of mids) for (const tail of tails) {
        if (out.length >= 256 || (budget.chars -= head.length + mid.length + tail.length) < 0) return null;
        out.push(head + mid + tail);
      }
    }
    return out;
  }
  return [word];
}
// The index just past the unit of a word that starts at i: a backslash escape, a quoted span ($'...' and "..." read backslash
// escapes), a ${ } (closed by the first } outside a nested ${ }, as bash closes one), or one character.
function unitEnd(w, i) {
  const c = w[i];
  if (c === "\\") return i + 2;
  if (c === "'" || c === '"' || (c === "$" && w[i + 1] === "'")) {
    const q = c === '"' ? '"' : "'", escapes = c !== "'";
    for (let k = c === "$" ? i + 2 : i + 1; k < w.length; k++) {
      if (escapes && w[k] === "\\") k++;
      else if (w[k] === q) return k + 1;
    }
    return w.length;
  }
  if (c === "$" && w[i + 1] === "{") {
    for (let k = i + 2, depth = 1; k < w.length; k++) {
      if (w[k] === "\\") k++;
      else if (w[k] === "$" && w[k + 1] === "{") { depth++; k++; }
      else if (w[k] === "}" && --depth === 0) return k + 1;
    }
    return w.length;
  }
  return i + 1;
}
// bash reads a $( ), a backtick body and a ${ } as part of one word, blanks inside them included, where the split below cuts at
// every blank outside quotes. So while the command holds an unquoted brace group, a word that holds a $( ) or a backtick and a
// brace, or a word whose braces do not pair up (a lone { or } of a group command aside), cannot be expanded here.
function unreadable(parts) {
  if (!/\{[^{}]*?(?:,|\.\.)/.test(parts.join(""))) return false;
  return parts.some((w, k) => k % 2 === 0 && w !== "{" && w !== "}" &&
    ((/\$\(|`/.test(w) && w.includes("{")) || w.split("{").length !== w.split("}").length));
}
// The readings of a bash command that holds braces, for a judge to read as well as the command: first the command as bash
// brace-expands it before it runs a word; then, when that reading leaves braces as written (inside quotes, a comment or a heredoc
// body, which a shell that reads the text again would expand), the command with those braces and commas made blanks, and with
// every word expanded. Null when a reading cannot be made: a group unreadable above, or more than 256 words added (each added word
// is a path the parser looks up). A commit message is left out first. lanes.mjs reads git commands from these readings.
export function braceReadings(command) {
  const bare = withoutMessage(command), { parts, flat } = shellRead(bare), reading = expandParts(parts);
  if (reading === null) return null;
  if (flat === bare) return [reading];
  const every = everyWord(bare);
  return every === null ? null : [reading, flat, every];
}
function expandParts(parts) {
  if (unreadable(parts)) return null;
  const words = parts.map((w) => (w.includes("{") ? expandWord(w) : [w]));
  if (words.includes(null) || words.reduce((n, w) => n + w.length - 1, 0) > 256) return null;
  return words.map((w) => w.join(" ")).join("").split(OPEN).join("{").split(CLOSE).join("}");
}
// Every word as a shell that reads the text again would see it (bash -c "...", eval "...", a heredoc fed to bash), and so also
// wherever the pass below may misplace a quote (a construct it does not parse): quotes and backslashes dropped, the text cut at
// blanks and at ; & | ( ) < > and backticks, and every brace group expanded, so a word joined across quoted braces
// ("git cl{ean,x}") is whole again. Null past the same bounds.
function everyWord(text) {
  let added = 0;
  const out = text.replace(/\$?['"]|\\/g, "").split(/([\s;&|()<>`]+)/).map((t, k) => {
    if (k % 2 || !t.includes("{")) return t;
    const words = expandWord(t);
    if (words) added += words.length - 1;
    return words && words.join(" ");
  });
  return out.includes(null) || added > 256 ? null : out.join("");
}
// One pass over a bash command. `parts` holds its words and the gaps between them, split where bash splits (at whitespace
// outside quotes and not after a backslash, so {clean,-e,"a b"} stays one word), with each brace inside quotes masked:
// bash expands none there. A comment, to the end of its line, and a heredoc body, to its delimiter line, are text whose
// quotes change nothing and whose braces bash does not expand, so they are masked the same way (an apostrophe there must
// not open a quote that hides the next line). `flat` is the command with each masked brace or comma made a space, for a
// nested shell (bash -c "git {clean,-fdx}") that would expand them; it never grows, so it costs what the command costs.
const OPEN = String.fromCharCode(1), CLOSE = String.fromCharCode(2);
// A heredoc operator and its delimiter word, on one line; at most 16 per line are read, which keeps the pass linear.
const HEREDOC = /<<(-?)[ \t]*((?:[^\s;&|()<>'"\\]|\\.|'[^'\n]*'|"[^"\n]*")+)/y;
function shellRead(s) {
  const parts = [], pending = []; let quote = "", gap = false, word = "", flat = "", end = -1;
  for (let i = 0; i < s.length; i++) {
    let c = s[i];
    if ((quote === "#" && c === "\n") || (quote === "<<" && i >= end)) quote = "";
    const here = !quote && (c === " " || c === "\t" || c === "\n" || c === "\r");
    if (here !== gap) { parts.push(word); word = ""; gap = here; }
    let m;
    if (!quote && c === "\n" && pending.length) { end = heredocEnd(s, i + 1, pending.splice(0)); quote = "<<"; }
    else if (!quote && c === "#" && (i === 0 || /[\s;&|()<>]/.test(s[i - 1]))) quote = "#";
    else if (!quote && c === "<" && s[i - 1] !== "<" && s[i + 2] !== "<" && pending.length < 16 && ((HEREDOC.lastIndex = i), (m = HEREDOC.exec(s))))
      pending.push({ delim: m[2].replace(/\\(.)/g, "$1").replace(/['"]/g, ""), strip: m[1] === "-" });
    else if (c === "\\" && (!quote || quote === '"') && i + 1 < s.length) c += s[++i];
    else if (quote === "'" || quote === '"' ? c === quote : !quote && (c === "'" || c === '"')) quote = quote ? "" : c;
    else if (quote && (c === "{" || c === "}" || c === ",")) { flat += " "; word += c === "{" ? OPEN : c === "}" ? CLOSE : c; continue; }
    flat += c; word += c;
  }
  parts.push(word);
  return { parts, flat };
}
// Where the bodies of the heredocs a line opened end, read from `start`, the start of the next line: the newline that ends
// the last delimiter line, or the end of the command when a delimiter line is missing.
function heredocEnd(s, start, pending) {
  let pos = start, last = s.length;
  for (const { delim, strip } of pending) {
    last = s.length;
    while (pos < s.length) {
      let eol = s.indexOf("\n", pos);
      if (eol < 0) eol = s.length;
      let line = s.slice(pos, eol).replace(/\r$/, "");
      if (strip) line = line.replace(/^\t+/, "");
      pos = eol + 1;
      if (line === delim) { last = eol; break; }
    }
  }
  return last;
}
// {a..e}, {1..9} and a step ({1..9..2}); a numeric run past 256 spells no git word and is read as written.
function sequence(body) {
  const m = /^(?:(-?\d+)\.\.(-?\d+)|([A-Za-z])\.\.([A-Za-z]))(?:\.\.(-?\d+))?$/.exec(body);
  if (!m) return null;
  const num = m[1] !== undefined, from = num ? +m[1] : m[3].charCodeAt(0), to = num ? +m[2] : m[4].charCodeAt(0);
  const step = Math.abs(+(m[5] ?? 1)) || 1, out = [];
  if (Math.abs(to - from) / step > 256) return null;
  for (let v = from; from <= to ? v <= to : v >= to; v += from <= to ? step : -step) out.push(num ? String(v) : String.fromCharCode(v));
  return out;
}
function shellChangesSeat(j, root, expanded = false) {
  if (j.tool_name !== "Bash") return false;
  const command = String(j.tool_input?.command ?? "");
  const seat = fold(canonicalPath(resolve(root, ".claude/active-persona.json"))), claude = fold(canonicalPath(resolve(root, ".claude")));
  const top = fold(canonicalPath(resolve(root)));
  const facts = tolerant((e) => shellPathFacts(command, e.cwd || root, root, e.shell_language, true))(j) || [];
  // The seat itself, the .claude folder (making it excepted), a glob directly under it, and a delete of the project
  // root (git checkout . and git restore . discard every change under it). Git pathspec globs are matched below.
  if (facts.some((f) => f.op && (
    (f.path && (fold(f.path) === seat || (fold(f.path) === claude && !/^(?:mkdir|md|new-item|ni)$/i.test(f.verb || "")) ||
      (f.op === "delete" && fold(f.path) === top))) ||
    (f.kind === "glob" && f.prefix && fold(f.prefix) === claude)))) return true;
  // The shell drops quotes, and in bash a backslash or in PowerShell a backtick, before it runs a word, so g""it,
  // 'stash', $'git' and active-pers''ona are checked as written and again with empty quote pairs and the quotes around
  // a plain run (letters, digits, . / - _) removed. A quoted word holding anything else, such as '*' or
  // 'app/(group)/page.tsx', keeps its quotes, so the pathspec check still knows it was quoted. This second reading
  // only adds blocks. In PowerShell a backslash separates path parts (C:\Git\cmd\git.exe), so it is read as a slash.
  const unquote = (s) => (j.shell_language === "powershell" ? s.replace(/\\/g, "/").replace(/`/g, "") : s.replace(/\\/g, ""))
    .replace(/\$(?=['"])/g, "").replace(/(['"])([\w.\/-]*)\1/g, "$2");
  const bare = withoutMessage(command); // a commit message may name these words
  // A bash command that holds braces is judged again, in full, in each of its brace readings: as bash expands it and, where that
  // leaves braces as written (inside quotes, a comment or a heredoc body), with those braces made blanks and with every word
  // expanded. A reading that cannot be made fails closed: a crafted command must not stall the hook or hide a word.
  if (!expanded && j.shell_language !== "powershell" && bare.includes("{")) {
    const readings = braceReadings(bare);
    if (!readings || readings.some((text) => text !== bare && shellChangesSeat({ ...j, tool_input: { command: text } }, root, true))) return true;
  }
  if ([bare, unquote(bare)].some((c) => GIT_SWEEP.test(c) || pathspecReachesSeat(c))) return true;
  // shortcut: a lexical net for what the parser cannot place (a > glued to a word, input piped into Remove-Item, a .NET
  // call, curl -o, a cd alias): a worker's command that names the seat file and is not one plain read. It also blocks a
  // copy of the seat, a script that reads it and a message that names it; upgrade path is the parser in shell-operation.mjs
  // In PowerShell a backslash separates path parts and escapes nothing (its escape is the backtick, refused above).
  const read = j.shell_language === "powershell" ? command.replace(/\\/g, "/") : command;
  return /active-persona/i.test(unquote(command)) && !PLAIN_READ.test(read);
}

// Decide what to do for a seated persona and a proposed action.
//   null              -> allow (exit 0)
//   { kind: "subagent-expediter" }              -> block: a worker's own seat is a controller-only persona (the Expediter, or a [CONTROLLER-ONLY] title)
//   { kind: "no-anchor" }                       -> block: seat has teeth but no anchor
//   { kind: "anti-behavior", behavior, hit }    -> block: action crosses a declared anti-behavior
// The controller-only lock is about a worker holding the controller seat itself, so it
// applies to a worker (ctx.isSubagent) whose OWN seat it is. ctx.ownSeat false says the
// seat is the shared one the controller wrote, which a worker with no actor-scoped seat
// falls back to: that worker is judged by the seat's declared lines below, as under any
// other seat. A caller that passes only { isSubagent: true } gets the lock. When the lock
// applies it runs FIRST: it does not require declared anti-behaviors (a bare expediter
// seat is still a violation), and it is checked BEFORE the seat-repair carve-out, so a
// worker cannot use the repair allowance to keep operating under a seat it may not hold.
// After that, the guard acts only when a persona with teeth is seated. The anchor gate
// runs before the detectors: an ungrounded persona does not get to act at all,
// regardless of the specific action (no anchor, no seat).
export function evaluateSeat(seat, toolName, toolInput, ctx = {}) {
  if (ctx.isSubagent && ctx.ownSeat !== false && isExpediterSeat(seat)) return { kind: "subagent-expediter" };
  const ab = (seat && seat.anti_behaviors) || {};
  if (!seat || Array.isArray(seat) || typeof seat !== 'object' ||
      !ab || Array.isArray(ab) || typeof ab !== 'object' ||
      [ab.floor, ab.specific].some(a => a != null && (!Array.isArray(a) || a.some(v => typeof v !== 'string')))) return {kind:'invalid-state'};
  const declared = [...(ab.floor || []), ...(ab.specific || [])];
  if (declared.length === 0) return null; // no persona teeth seated, nothing to enforce
  if (isSeatRepair(toolName, toolInput)) return null; // always allow repair/unseat of the seat file
  if (!hasAnchor(seat)) return { kind: "no-anchor" };
  for (const behavior of declared) {
    const detect = DETECTORS[behavior];
    if (!detect) continue; // not machine-detectable from one action; caught downstream
    const hit = detect(toolName, toolInput, ctx);
    if (!hit) continue;
    return { kind: "anti-behavior", behavior, hit };
  }
  return null;
}

// The full hook flow as one evaluator: read the actor-scoped seat, or read-only legacy default, and judge the action.
// Preflight never clears another actor's state. Returns a suite verdict
// ({ kind, label, why, tag? }) or null, so the dispatchers (hooks/guard-bash.mjs,
// hooks/guard-write.mjs) and the standalone entry share one behavior.
export function evalPersonaConduct(j) {
  const cwd = policyRoot(j), identity = actorIdentity(j);
  if(identity.worker && (isSeatRepair(j.tool_name,j.tool_input||{}) || writesSeat(j,cwd) || shellChangesSeat(j,cwd)))return {kind:'block',label:'PERSONA CONDUCT GUARD',why:'A worker cannot edit or clear the shared controller seat. Return the repair to the controller; no state was changed.'};
  const scoped = actorPath(j, 'persona.json');
  const ownSeat = existsSync(scoped); // false: no seat of this actor's own, so the shared seat applies
  const seatFile = ownSeat ? scoped : confinedPath(cwd,cwd,'.claude/active-persona.json');
  if (!existsSync(seatFile)) return null;
  let seat;
  try { seat = JSON.parse(boundedRead(seatFile, 65536).toString('utf8')); }
  catch { return {kind:'block', label:'PERSONA CONDUCT GUARD', why:'Persona state is unreadable or invalid; retain it for operator recovery. No state was changed.'}; }
  if (!seat || Array.isArray(seat) || typeof seat !== 'object') return {kind:'block',label:'PERSONA CONDUCT GUARD',why:'Invalid persona state; no state was changed.'};
  const name = String(j.tool_name || "");
  const ti = (j && j.tool_input) || {};
  const who = (seat.title || seat.persona || "the seated persona") + " (" + (seat.persona || "?") + ")";

  // Subagent detection: the harness writes dispatched agents' transcripts under a
  // "subagents" directory; the main session's transcript never lives there. Absent
  // or unrecognized transcript_path fails open (treated as the main session) so a
  // harness that omits the field never bricks normal work.
  const isSubagent = identity.worker;

  const verdict = evaluateSeat(seat, name, ti, { isSubagent, ownSeat, event: j });
  if (!verdict) return null;

  if (verdict.kind === 'invalid-state') return {kind:'block',label:'PERSONA CONDUCT GUARD',why:'Persona anti-behavior schema is invalid; operation blocked. No state was changed.'};
  if (verdict.kind === 'subagent-expediter') {
    return {kind:'block',label:'PERSONA CONDUCT GUARD',tag:'HARD STOP - controller state retained',why:
      'A dispatched worker cannot act under a controller-only persona (the Expediter, or a title tagged [CONTROLLER-ONLY]) seated as its own. No seat was changed. Use a separately scoped, grounded worker persona through the reviewed dispatch pipeline.'};
  }

  if (verdict.kind === "no-anchor") {
    return { kind: "block", label: "PERSONA CONDUCT GUARD", why:
      "the seated persona " + who +
      " declares anti-behaviors but names no framework anchor.\n" +
      "The anti-synthetic rail is 'no anchor, no seat': a persona that enforces conduct must name the framework(s) it answers to.\n" +
      "Add a non-empty \"anchors\" list to .claude/active-persona.json (seat from a persona that passes scripts/persona-lint.mjs), or unseat the persona before acting." };
  }

  const hit = verdict.hit;
  const where = typeof hit === "object" ? hit.where : "the command";
  const text = typeof hit === "object" ? hit.text : hit;

  // The consent tier: 'irreversible-without-safety-net' asks instead of blocking,
  // because the declared anti-behavior is conditional (never WITHOUT the safety
  // nets) and the operator may genuinely hold them - an independent backup, a
  // rollback path, a post-op verify - where no guard can see. The human's yes is
  // the attestation. Hook tampering, history surgery, and shipped stubs are
  // unconditional lines, so they stay hard blocks.
  if (verdict.behavior === "irreversible-without-safety-net") {
    return { kind: "ask", label: "PERSONA CONDUCT GUARD", why:
      "the seated persona " + who +
      " forbids '" + verdict.behavior + "'. This action crosses it at " + where + ": " + text + ". " +
      "Approve only if the two-safety-net pattern holds: an independent backup, a rollback " +
      "path stated before it runs, and a post-op verify. Otherwise honor the persona's line " +
      "or stop and ask the operator to review this scope." };
  }

  return { kind: "block", label: "PERSONA CONDUCT GUARD", why:
    "the seated persona " + who +
    " forbids '" + verdict.behavior + "'.\n" +
    "This action crosses it at " + where + ":\n    " + text + "\n" +
    "The persona declared this anti-behavior; honor it or return the disputed rule for operator review." };
}

// Hook entry (only when this module is the entry point, never when imported by a test).
const invokedDirectly = process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("persona-conduct-guard.mjs");
if (invokedDirectly) runHook((j) => emitVerdict(evalPersonaConduct(j)));
