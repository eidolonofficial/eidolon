// Bounded shell inspection for governance checks. It never executes the command.
import {existsSync, statSync, readFileSync, openSync, readSync, closeSync, accessSync, constants} from 'node:fs';
import {homedir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {resolve, relative, dirname, basename, join, parse, posix, sep, isAbsolute} from 'node:path';
import {canonicalPath} from './confined-path.mjs';
import {spawnTrusted} from './trusted-exe.mjs';
export class ShellParseError extends Error {}
// Wrap an evaluator so a command the tokenizer cannot parse yields no verdict from it.
// runtime-integrity-guard owns the single "could not parse" ask for the whole suite.
export const tolerant = evaluate => j => {
  try { return evaluate(j); } catch (e) { if (e instanceof ShellParseError) return null; throw e; }
};
// Skip the bodies of the heredocs opened on the line that just ended; return the index of the
// last character of the final terminator line (or of the source when a terminator is missing).
function skipHeredocs(source, at, pending) {
  let pos = at + 1;
  for (const entry of pending) {
    const {delim, strip} = entry, start = pos; let bodyEnd = -1;
    while (pos < source.length) {
      let eol = source.indexOf('\n', pos); if (eol < 0) eol = source.length;
      let line = source.slice(pos, eol).replace(/\r$/, ''); if (strip) line = line.replace(/^\t+/, '');
      const lineStart = pos;
      pos = eol + 1;
      if (line === delim) {bodyEnd = lineStart; break;}
    }
    entry.body = source.slice(start, pos);
    entry.text = source.slice(start, bodyEnd < 0 ? source.length : bodyEnd);
  }
  return pos - 1;
}
const ANSI_ESCAPES = {n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?'};
// Decode a $'...' word the way bash does; `at` is the opening quote. Returns [text, index of the closing quote].
// A u escape takes one to four hex digits and a U escape one to eight, as in bash: a hex letter after four digits stays a letter.
function ansiC(source, at) {
  let out = '';
  for (let i = at + 1; i < source.length; i++) {
    const c = source[i];
    if (c === "'") return [out.split('\0')[0], i];
    if (c !== '\\') {out += c; continue;}
    const n = source[++i]; if (n === undefined) break;
    let m;
    if (Object.hasOwn(ANSI_ESCAPES, n)) out += ANSI_ESCAPES[n];
    else if (n === 'x' && (m = /^[0-9a-fA-F]{1,2}/.exec(source.slice(i + 1)))) {out += String.fromCharCode(parseInt(m[0], 16)); i += m[0].length;}
    else if ((n === 'u' || n === 'U') && (m = (n === 'u' ? /^[0-9a-fA-F]{1,4}/ : /^[0-9a-fA-F]{1,8}/).exec(source.slice(i + 1)))) {out += String.fromCodePoint(Math.min(parseInt(m[0], 16), 0x10ffff)); i += m[0].length;}
    else if (/[0-7]/.test(n) && (m = /^[0-7]{1,3}/.exec(source.slice(i)))) {out += String.fromCharCode(parseInt(m[0], 8) & 255); i += m[0].length - 1;}
    else out += '\\' + n;
  }
  throw new ShellParseError('Unterminated ANSI-C quote');
}
// PowerShell reads the typographic quotes as quotes (U+2018 to U+201B single, U+201C to U+201E double), and the typographic
// dashes U+2013 to U+2015 at the start of a word as the dash of a parameter.
const psQuote = c => {const n = c === undefined ? 0 : c.charCodeAt(0); return c === "'" || (n >= 0x2018 && n <= 0x201b) ? "'" : c === '"' || (n >= 0x201c && n <= 0x201e) ? '"' : '';};
const psDash = c => {const n = c.charCodeAt(0); return n >= 0x2013 && n <= 0x2015;};
// A PowerShell backtick escape (`at` is the backtick): `0 `a `b `f `n `r `t `v and `u{hex} decode as PowerShell 7 decodes them;
// `e stays the letter e, as Windows PowerShell 5.1 reads it, since the letter is the reading that can spell a protected name; any
// other character is itself. Returns [text, index of the last character read].
const PS_ESCAPES = {'0': '\0', a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v'};
function psEscape(source, at) {
  const n = source[at + 1], m = n === 'u' ? /^u\{([0-9a-fA-F]{1,6})\}/.exec(source.slice(at + 1, at + 10)) : null;
  if (m && parseInt(m[1], 16) <= 0x10ffff) return [String.fromCodePoint(parseInt(m[1], 16)), at + m[0].length];
  return [Object.hasOwn(PS_ESCAPES, n) ? PS_ESCAPES[n] : n, at + 1];
}
// The delimiter of a heredoc as bash reads it: the whole word after << or <<-, quotes and backslashes removed, so <<'EOF'x waits
// for EOFx. A delimiter holding $ or a backtick is refused rather than guessed. `at` is the index just after <<.
function heredocWord(source, at) {
  const lead = /^-?[ \t]*/.exec(source.slice(at, at + 4096))[0];
  let i = at + lead.length, delim = '';
  for (; i < source.length && !/[\s;&|<>()]/.test(source[i]); i++) {
    const c = source[i];
    if (c === '$' || c === '`') throw new ShellParseError('A heredoc delimiter the parser cannot read');
    if (c === '\\') {if (source[i + 1] !== '\n') delim += source[i + 1] ?? ''; i++; continue;}
    if (c !== "'" && c !== '"') {delim += c; continue;}
    let j = i + 1;
    for (; j < source.length && source[j] !== c; j++) {
      if (c === '"' && /[$`]/.test(source[j])) throw new ShellParseError('A heredoc delimiter the parser cannot read');
      if (c === '"' && source[j] === '\\' && source[j + 1] === '\n') {j++; continue;}
      if (c === '"' && source[j] === '\\' && /["\\]/.test(source[j + 1] ?? '')) j++;
      delim += source[j];
    }
    if (j >= source.length) throw new ShellParseError('Unterminated heredoc delimiter');
    i = j;
  }
  if (i === at + lead.length) throw new ShellParseError('A heredoc operator without a delimiter');
  return {delim, strip: lead.startsWith('-'), end: i};
}
// The body of a bash backtick substitution with the backslashes bash removes before it reads the body (before $, ` and \, and
// before " inside double quotes), and the index of the closing backtick.
function backtickBody(source, at, quoted) {
  let body = '';
  for (let i = at + 1; i < source.length; i++) {
    const c = source[i];
    if (c === '`') return [body, i];
    if (c === '\\' && i + 1 < source.length) {const n = source[++i]; body += /[$`\\]/.test(n) || (quoted && n === '"') ? n : c + n; continue;}
    body += c;
  }
  throw new ShellParseError('Unterminated backtick substitution');
}
// A redirection operator with no target glued to it: its target is the next word.
const BARE_REDIRECT = /^(?:\d*|&|\{\w+\}|\*)(?:<>|>>|>\||>&|<&|<<<|>|<)$/;
// Where bash reads name[ ] as an array subscript: where an assignment may stand. `lead` is what the words read so far allow: 'start' where
// a command may begin (a reserved word or an assignment may come next), 'time' right after time (whose -p and -- may come next), 'timeopt'
// after time -p (whose -- may come next), 'coproc' after coproc (the word after it, a name, leaves a command able to begin), 'assign' after
// an assignment (only assignments may come next), and '' after any other word. A reserved word counts only unquoted and only before any
// assignment; an assignment only when its name and = are unquoted (its value may be quoted). `quotedAt` is the index of the word's first
// quoted or escaped character, or -1.
function nextLead(lead, w, quotedAt) {
  const plain = quotedAt < 0, m = lead ? /^[A-Za-z_]\w*(?:\[.*\])?\+?=/s.exec(w) : null;
  if (m && (plain || m[0].length <= quotedAt)) return 'assign';
  if (lead === 'coproc') return 'start';
  if (!plain || !lead || lead === 'assign') return '';
  if (w === 'time' || w === 'coproc') return w;
  if (lead === 'time' && w === '-p') return 'timeopt';
  return (KEYWORD.test(w) && w !== 'time') || (/^time(?:opt)?$/.test(lead) && w === '--') ? 'start' : '';
}
// Each command is {words, opaque, piped}. Subshell parentheses end the surrounding command and start a new one. A $( ), a
// backtick, a <( ) or >( ), an extglob @( ) and a PowerShell ( ) expression stay in the word they appear in: their bodies are
// read as commands of their own, placed before the command that holds the word (before its whole pipeline, as the shell expands
// them first), and the word keeps their text with a $ in it, so the judges treat it as a variable they cannot place (a <( ) or
// >( ) becomes the /dev/fd path bash passes). Subshells and substitutions leave a {words: [], marker: 'open' | 'close'} pair
// around the commands inside them, so a caller can scope a `cd` to the subshell it ran in. In PowerShell a command that follows
// the call operator & carries call: true. Redirections move to the end of their command's words, so neither an operator nor
// its target is read as the verb or as an operand. A command joined to the one before it by && carries and: true, and a command
// ended by a separator carries it as `term` (';', '&', '&&', '|', '||' or a newline), so a caller can tell whether a cd before
// it took effect. `nested` marks a backtick body, which is read on its own.
export function shellCommands(source, language = 'bash', nested = false) {
  if (typeof source !== 'string' || source.length > 1048576) throw new ShellParseError('Invalid shell command');
  const ps = language === 'powershell';
  const commands = [], heredocs = [], frames = [];
  // `kept` is each word with the backslashes bash drops put back (`drops` marks where in `token`); `redirs` holds [word, kept] pairs.
  let words = [], kept = [], redirs = [], token = '', drops = [], active = false, quote = '', opaque = false, pipeIn = false, callOp = false, andIf = false;
  // redir: the word began with a redirection operator; operator: the last character read was an unquoted < or >; target: the next
  // word is a redirection's target; literal: the word holds a quoted or escaped character; paren: the index of the last ( that
  // opened something, to tell (( and $(( from a subshell; pipeStart: where in `commands` the current pipeline began.
  let redir = false, operator = false, target = false, literal = false, paren = -1, pipeStart = 0;
  // quotedAt: where in `token` its first quoted or escaped character stands outside a ${ } or a subscript (-1 for none); lead: see nextLead.
  let quotedAt = -1, lead = 'start';
  const top = () => frames[frames.length - 1];
  const arith = () => !!top()?.arith;
  const append = (text, quoted = false) => {
    if (quoted && quotedAt < 0 && top()?.kind !== '}' && top()?.kind !== ']') quotedAt = token.length;
    token += text; active = true; operator = false; if (quoted) literal = true;
  };
  // Whether a command read now runs inside a ( ) subshell that a pipe feeds: it reads that pipe though no | stands before it.
  // shortcut: a $( ) body is not followed, though it reads its command's input too; upgrade when a guard must judge one a pipe feeds.
  const fedNow = () => {for (let k = frames.length - 1; k >= 0; k--) if (frames[k].kind === 'paren' || frames[k].kind === 'sub') return !!frames[k].fed; return false;};
  const word = () => {
    if (active) {
      const k = drops.reduceRight((s, p) => s.slice(0, p) + '\\' + s.slice(p), token);
      if (redir || target) {redirs.push([token, k]); target = redir && BARE_REDIRECT.test(token);}
      else {
        // ponytail: a case statement inside a substitution or a subshell is refused, not followed: its pattern) would have to be
        // told from the ) that closes them. Upgrade path: a case state machine.
        if (!ps && !literal && token === 'case' && (nested || frames.length)) throw new ShellParseError('A case statement inside a substitution or a subshell');
        words.push(token); kept.push(k); lead = nextLead(lead, token, quotedAt);
      }
    }
    token = ''; drops = []; active = false; redir = false; operator = false; literal = false; quotedAt = -1;
  };
  // Move commands[from..] to `to`, the start of the pipeline the current command belongs to, so a producer stays next to the
  // command it feeds. A pending heredoc keeps the command it belongs to.
  const hoist = (from, to) => {
    if (to >= from) return;
    const block = commands.splice(from);
    commands.splice(to, 0, ...block);
    for (const h of heredocs) if (h.owner >= from) h.owner -= from - to; else if (h.owner >= to) h.owner += block.length;
  };
  const end = () => {
    word();
    const all = [...words, ...redirs.map(r => r[0])];
    if (all.length) {
      if (!pipeIn) pipeStart = commands.length;
      // A command inside a subshell that a pipe feeds reads that pipe (piped), though it runs in the subshell's shell, not in a pipeline
      // process of its own (fed), so a cd there still moves the subshell.
      const fed = !pipeIn && fedNow(), pipe = {piped: pipeIn || fed, ...fed && {fed: true}};
      const keptAll = [...kept, ...redirs.map(r => r[1])];
      // bash drops these backslashes, but a cmd /c path was always judged with them kept: that reading is judged too, in its own scope
      if (keptAll.some((x, n) => x !== all[n]) && words.some((x, n) => exeName(x) === 'cmd' && executable(words.slice(0, n)) === n)) {
        const from = commands.length;
        commands.push({words: [], marker: 'open'}, {words: keptAll, opaque, ...pipe}, {words: [], marker: 'close'});
        if (pipeIn) hoist(from, pipeStart);
      }
      for (const h of heredocs) if (h.owner === -1) h.owner = commands.length;
      commands.push({words: all, opaque, ...pipe, ...callOp && {call: true}, ...andIf && {and: true}}); pipeIn = false; callOp = false; andIf = false;
    }
    words = []; kept = []; redirs = []; target = false; opaque = false; lead = 'start';
  };
  const mark = marker => {end(); commands.push({words: [], marker});};
  // A substitution's body: the word and the command around it are set aside, with the heredocs they opened, until `close`, which
  // puts `text` in the word (or the substitution's own text after `prefix`).
  const open = (at, prefix, text) => {
    const owned = heredocs.filter(h => h.owner === -1);
    owned.forEach(h => {h.owner = -2;});
    frames.push({kind: 'sub', at, prefix, text, owned, start: commands.length, words, kept, redirs, token, drops, active, quote, opaque, pipeIn, callOp, andIf, redir, target, literal, pipeStart, quotedAt, lead});
    commands.push({words: [], marker: 'open'});
    words = []; kept = []; redirs = []; token = ''; drops = []; active = false; quote = ''; opaque = false; pipeIn = false; callOp = false; andIf = false;
    redir = false; operator = false; target = false; literal = false; pipeStart = commands.length; quotedAt = -1; lead = 'start';
  };
  const close = at => {
    end();
    const f = frames.pop();
    commands.push({words: [], marker: 'close'});
    f.owned.forEach(h => {h.owner = -1;});
    ({words, kept, redirs, token, drops, active, quote, opaque, pipeIn, callOp, andIf, redir, target, literal, pipeStart, quotedAt, lead} = f);
    if (pipeIn) hoist(f.start, pipeStart);
    append(f.text ?? f.prefix + source.slice(f.at, at + 1), !!quote); opaque = true;
  };
  // A backtick body is read whole (bash finds its end first) and parsed on its own.
  const tick = at => {
    const [body, last] = backtickBody(source, at, quote === '"'), from = commands.length;
    commands.push({words: [], marker: 'open'}, ...shellCommands(body, 'bash', true), {words: [], marker: 'close'});
    if (pipeIn) hoist(from, pipeStart);
    append('$' + source.slice(at, last + 1), !!quote); opaque = true;
    return last;
  };
  for (let i = 0; i < source.length; i++) {
    const c = source[i], next = source[i + 1];
    if (quote) {
      if (ps) {
        // PowerShell: a doubled quote is one quote character, and a backtick escapes only inside double quotes.
        if (psQuote(c) === quote) {if (psQuote(next) === quote) append(source[++i], true); else quote = '';}
        else if (quote === '"' && c === '`' && next !== undefined) {const [text, last] = psEscape(source, i); append(text, true); i = last;}
        else if (quote === '"' && c === '$' && next === '(') {open(i, ''); i++;}
        else {append(c, true); if (quote === '"' && c === '$') opaque = true;}
        continue;
      }
      if (c === quote) quote = '';
      else if (quote === '"' && c === '\\' && next === '\n') i++;
      else if (quote === '"' && c === '\\' && next === '\r' && source[i + 2] === '\n') i += 2;
      else if (quote === '"' && c === '\\' && /["\\$`]/.test(next || '')) append(source[++i], true);
      else if (quote === '"' && c === '$' && next === '(') {open(i, ''); paren = i + 1; i++;}
      else if (quote === '"' && c === '`') i = tick(i);
      else {append(c, true); if (quote === '"' && c === '$') opaque = true;}
      continue;
    }
    if (ps && c === '@' && psQuote(next) && /^[ \t]*\r?\n/.test(source.slice(i + 2, i + 40))) {
      let close = source.indexOf('\n', i + 2);
      while (close >= 0 && !(psQuote(source[close + 1]) === psQuote(next) && source[close + 2] === '@')) close = source.indexOf('\n', close + 1);
      if (close < 0) throw new ShellParseError('Unterminated shell here-string');
      append('', true); opaque = true; i = close + 2; continue;
    }
    if (ps ? psQuote(c) : c === '"' || c === "'") {quote = ps ? psQuote(c) : c; append('', true); continue;}
    if (!ps && c === '<' && next === '<' && source[i + 2] !== '<' && source[i - 1] !== '<' && !arith()) {
      const h = heredocWord(source, i + 2);
      word(); heredocs.push({delim: h.delim, strip: h.strip, owner: -1}); opaque = true; i = h.end - 1; continue;
    }
    if (!ps && c === '\\') {
      // bash removes a backslash-newline and drops an unquoted backslash before any other character (g\it is git, do\cs is docs).
      if (next === '\n') {i++; continue;}
      if (next === '\r' && source[i + 2] === '\n') {i += 2; continue;}
      if (next === undefined) {append(c); continue;}
      // The reading that kept this backslash (every word but the command word, as the parser read it before) is still judged for cmd /c.
      if (!/[\s'"\\;&|()]/.test(next) && !(/\w/.test(next) && !token.includes(':') && executable(words) === words.length)) drops.push(token.length);
      append(source[++i], true); continue;
    }
    if (ps && c === '`') {
      // Between words a backtick before a blank or a line end is a blank (a line continuation); in a word it escapes the next character.
      if (!active && (next === undefined || /\s/.test(next))) {if (next === '\r' && source[i + 2] === '\n') i++; i++; continue;}
      if (next === undefined) {append(c, true); continue;}
      const [text, last] = psEscape(source, i); append(text, true); i = last; continue;
    }
    if (!ps && c === '$' && next === "'") {const [text, close] = ansiC(source, i + 1); append(text, true); i = close; continue;}
    if (c === '$' && next === '(') {
      // A PowerShell call operator whose target is a $( ) subexpression runs whatever the subexpression returns.
      if (ps && callOp && !words.length && !active) commands.push({words: [], marker: 'call'});
      open(i, ''); paren = i + 1; i++; continue;
    }
    if (!ps && c === '`') {i = tick(i); continue;}
    // ${ }, $[ ] and the name[ ] subscript of an assignment are read the way bash reads them: as one word, with arithmetic
    // and patterns inside, so a << there is a shift, a # no comment, and a blank, ;, & or parenthesis a character. ${ ends at
    // the first }, while [ ] nest. Only quotes, escapes and nested expansions keep their meaning; bash refuses an unclosed one.
    if (!ps && c === '$' && (next === '{' || next === '[')) {append(c + next); frames.push({kind: next === '{' ? '}' : ']', arith: true, depth: 1}); i++; continue;}
    if (!ps && c === '[' && !literal && /^[A-Za-z_]\w*$/.test(token) && lead) {
      append(c); frames.push({kind: ']', arith: true, depth: 1}); continue;
    }
    const f = top();
    if (f?.kind === '}' || f?.kind === ']') {
      if (f.kind === ']' && c === '[') f.depth++;
      else if (c === f.kind && --f.depth === 0) frames.pop();
      append(c); opaque = true; continue;
    }
    // The & of 2>&1, >&2 and <&3 and the | of >| belong to their operator, and &> and &>> start one.
    if (c === '&' && operator) {append(c); continue;}
    if (c === '|' && !ps && operator && token.endsWith('>')) {append(c); continue;}
    if (c === '&' && !ps && next === '>') {word(); append(c); continue;}
    if (!ps && c === '(') {
      // <( ), >( ) and an extglob @( ) are words: the command around them goes on, as for $( ). A process substitution is the
      // pipe bash names /dev/fd/N; an extglob keeps only the literal prefix before its @, so the judges cannot place it.
      if (active && !literal && /^(?:[<>]|.*[?*+@!])$/.test(token)) {
        const pipe = /^[<>]$/.test(token);
        token = token.slice(0, -1); active = token !== ''; redir = false; open(i, '$', pipe ? '/dev/fd/63' : undefined); continue;
      }
      // (( and $(( are arithmetic, and so is a ( inside them.
      const math = paren === i - 1 || arith();
      // A subshell is one command of the pipeline it stands in: its commands start pipelines of their own inside it, and each reads the
      // pipe that feeds it (`fed`). When it closes, the pipeline it stands in is the current one again, so a substitution in a command it
      // feeds moves before the subshell, not into it: to the start of that pipeline, or to the subshell's own open marker.
      mark('open'); frames.push({kind: 'paren', arith: math, fed: pipeIn || fedNow(), pipeStart: pipeIn ? pipeStart : commands.length - 1});
      pipeIn = false; pipeStart = commands.length; paren = i; continue;
    }
    if (!ps && c === ')') {
      if (f?.kind === 'paren') {mark('close'); frames.pop(); pipeStart = f.pipeStart; pipeIn = false; continue;}
      if (f?.kind === 'sub') {close(i); continue;}
      mark('close'); continue;
    }
    if (ps && c === '(') {
      // Only the parenthesis of a method call joins its word: the one right after a member name ($x.Trim(), [IO.File]::Delete(),
      // $(...).Foo()). Any other ( ) or @( ) is an expression argument of its own, which PowerShell evaluates and the parser reads as
      // commands: a cast's ([void](...)), an index's ($a[(...)]), and one among a method's arguments ($x.Foo((...)), $x.Foo(1,(...))).
      // A method call is a value PowerShell computes, so its command is opaque, as one holding $( ) is.
      if (active && /^[$\[]/.test(token) && /(?:\.|::)[A-Za-z_]\w*$/.test(token)) {append(c); frames.push({kind: 'method'}); opaque = true; continue;}
      if (token === '@' && !literal) {token = ''; active = false;} // @( ) is an expression like ( ), not a literal @
      if (active) word();
      if (callOp && !words.length && !active) commands.push({words: [], marker: 'call'});
      open(i, '$'); continue;
    }
    if (ps && c === ')' && f?.kind === 'method') {frames.pop(); append(c); opaque = true; continue;}
    if (ps && c === ')' && f?.kind === 'sub') {close(i); continue;}
    if (/[;|&\n]/.test(c)) {
      const before = commands.length, doubled = (c === '&' || c === '|') && (next === c || source[i - 1] === c);
      end();
      if (commands.length > before) commands[commands.length - 1].term = doubled ? c + c : c;
      andIf = c === '&' && doubled;
      if (c === '|' && next !== '|' && source[i - 1] !== '|') pipeIn = true;
      if (ps && c === '&' && next !== '&' && source[i - 1] !== '&') callOp = true;
      if (c === '\n' && heredocs.length) {
        if (heredocs.some(h => h.owner === -2)) throw new ShellParseError('A heredoc opened before a substitution that spans lines');
        const batch = heredocs.splice(0);
        i = skipHeredocs(source, i, batch);
        for (const h of batch) if (commands[h.owner]) {
          commands[h.owner].heredoc = (commands[h.owner].heredoc ?? '') + h.body;
          commands[h.owner].heredocText = (commands[h.owner].heredocText ?? '') + h.text;
        }
      }
      continue;
    }
    if (/\s/.test(c)) {word(); continue;}
    // A comment runs to the end of its line; the newline is read next, so the heredocs opened on that line start after it.
    if (c === '#' && !active && !arith()) {while (i + 1 < source.length && source[i + 1] !== '\n') i++; end(); continue;}
    if (c === '<' || c === '>') {
      // An unquoted < or > ends the word before it, as in bash and PowerShell (printf x>file writes file): only a descriptor
      // number, & or {fd} right before it belongs to the operator. A <( ) or >( ) glued to a word stays in it, as before, and so
      // does a < or > inside (( )) or $(( )), where it compares or shifts (bash reads an unclosed (( as subshells, so the
      // operator itself is still read there as before).
      const descriptor = ps ? /^(?:\d*|\*)$/ : /^(?:\d*|&|\{\w+\})$/;
      if (!operator && !arith() && (literal || !descriptor.test(token)) && !(!ps && next === '(')) word();
      if (!operator && !literal && descriptor.test(token)) redir = true;
      append(c); operator = true; opaque = true; continue;
    }
    if (ps && !active && psDash(c)) {append('-'); continue;}
    if (/[(){}$`]/.test(c)) opaque = true;
    append(c);
  }
  if (quote) throw new ShellParseError('Unterminated shell quote');
  if (frames.some(f => f.kind === 'sub')) throw new ShellParseError('Unterminated command substitution');
  // bash refuses an unclosed ${ or subscript; reading the rest of the line as one word would hide the commands in it.
  if (frames.some(f => f.kind === '}' || f.kind === ']')) throw new ShellParseError('An unclosed ${ or array subscript');
  end(); return commands;
}
// The bodies of $( ) and backtick substitutions. They are executed text the tokenizer cannot attribute,
// even inside double quotes, so a caller asks when one names git or a protected path.
export function substitutionBodies(source) {
  const out = []; let single = false, double = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === '"' && !single) {double = !double; continue;}
    if (c === "'" && !double) {single = !single; continue;}
    if (single) continue;
    if (c === '$' && source[i + 1] === '(') {
      let depth = 0, j = i + 1;
      for (; j < source.length; j++) {if (source[j] === '(') depth++; else if (source[j] === ')' && --depth === 0) break;}
      out.push(source.slice(i + 2, j)); i = j;
    } else if (c === '`') {
      const j = source.indexOf('`', i + 1);
      out.push(source.slice(i + 1, j < 0 ? source.length : j)); i = j < 0 ? source.length : j;
    }
  }
  return out;
}
// An interpreter's inline body (node -e, python -c, pwsh -Command, bash -c, cmd /c "...") is text no path fact sees.
const INTERPRETER = /^(?:node|nodejs|bun|deno|python[\d.]*|py|perl|ruby|pwsh|powershell|bash|sh|zsh|dash|ksh|cmd)$/;
const INLINE_FLAG = /^(?:-[a-zA-Z]*[ecp]|--eval|--print|-command|\/\/?[ck])(?:=|$)/i;
// cmd's /c and /k, and the //c and //k that Git Bash needs to keep MSYS from rewriting the switch into a path.
const CMD_RUN = /^\/\/?[ck]$/i;
// eval, iex and Invoke-Expression run their operands as code, and so does trap when the signal comes (on EXIT, at the end).
const EVALS = /^(?:eval|iex|invoke-expression|trap)$/;
// The command line a package runner hands to a shell, as {text, unplaced}, or null: bun exec SCRIPT (Bun Shell) and yarn exec COMMAND
// (the words after exec), the value of npx -c or --call and of npm exec (or x) -c or --call, and the words after pnpm exec or dlx -c or
// --shell-mode. `unplaced`: an option of the runner (--cwd, --prefix, --dir, -C) moves where it may run, so the line cannot be placed.
function runnerBody(w) {
  const name = exeName(w[0] ?? ''), a = w.slice(1); let unplaced = false;
  // Past the runner's option at a[k] and its value; an option that moves where the runner runs is noted.
  const option = (k, valued) => {const moves = /^(?:--cwd|--prefix|--dir|-C)(?:=|$)/.test(a[k]); unplaced ||= moves; return valued.test(a[k]) || (moves && !a[k].includes('=')) ? k + 1 : k;};
  // The index after the runner's subcommand, past its own options, or -1 when the subcommand is not one of `subs`.
  const after = (subs, valued) => {let k = 0; for (; k < a.length && /^-./.test(a[k]); k++) k = option(k, valued); return subs.test(a[k] ?? '') ? k + 1 : -1;};
  const body = text => text ? {text, unplaced} : null;
  if (name === 'bun' || name === 'yarn') {const k = after(/^exec$/, name === 'bun' ? BUN_VALUE : PM_VALUE); return k > 0 ? body(a.slice(k).join(' ')) : null;}
  const k = name === 'npx' ? 0 : name === 'npm' ? after(/^(?:exec|x)$/, PM_VALUE) : name === 'pnpm' ? after(/^(?:exec|dlx)$/, PM_VALUE) : -1;
  if (k < 0) return null;
  const call = name === 'pnpm' ? /^(?:-c|--shell-mode)$/ : /^(?:-c|--call)(?:=([^]*))?$/;
  for (let j = k; j < a.length && /^-./.test(a[j]) && a[j] !== '--'; j++) {
    const m = call.exec(a[j]);
    if (m) return body(name === 'pnpm' ? a.slice(j + 1).join(' ') : m[1] ?? a[j + 1]);
    j = /^(?:-p|--package)$/.test(a[j]) ? j + 1 : option(j, NEVER);
  }
  return null;
}
export function inlineBodies(source, language) {
  return shellCommands(source, language).flatMap(({words, heredoc}) => {
    const w = words.slice(executable(words)), name = exeName(w[0] || ''), runner = runnerBody(w);
    if (EVALS.test(name)) return [w.slice(1).join(' ')];
    if (runner) return [runner.text];
    if (!INTERPRETER.test(name)) return [];
    return [...w.some(x => INLINE_FLAG.test(x)) || (name === 'deno' && w[1] === 'eval') ? [w.slice(1).join(' ')] : [], ...heredoc ? [heredoc] : []];
  });
}
// The path-like words after an interpreter's inline body (node -e BODY a b): its argv, which the body may open or write.
export function inlineOperands(source, language) {
  return shellCommands(source, language).flatMap(({words}) => {
    const w = words.slice(executable(words));
    if (!INTERPRETER.test(exeName(w[0] || ''))) return [];
    let at = -1;
    for (let k = 1; k < w.length && /^[-\/]/.test(w[k]); k++) if (INLINE_FLAG.test(w[k])) {at = k; break;}
    if (at < 0) return [];
    return w.slice(at + (w[at].includes('=') ? 1 : 2)).filter(x => !x.startsWith('-') && (/[\/\\]/.test(x) || /\.\w+$/.test(x)));
  });
}
// Text that names a protected location, for the nets that judge a body or a verb the parser does not model.
export const NAMES_PROTECTED = /docs[\/\\]+(?:fixes|insights|decisions)\b|(?:^|[^\w.-])DECISIONS?\.md\b|(?:^|[^\w.-])hooks[\/\\]|\.claude[\/\\]+settings|\.eidolon\b|\.git(?:[\/\\]|$|\s|['"])|policy-manifest/i;
// Text that makes an inline body consent tier: it names a policy authority, hooks, .claude, or git beyond a read-only subcommand.
export const AUTHORITY_TEXT = /\.claude[\/\\]+settings(?:\.local)?\.json|\.eidolon[\/\\]+policy-manifest\.json|(?:^|[^\w.-])hooks[\/\\]|['"]hooks['"]|\bhooks\b|(?<!\w)\.claude\b/i;
export const GIT_WORD = /\bgit\b(?!\s+(?:status|log|diff|show|rev-parse|rev-list|describe|ls-files|ls-tree|cat-file|blame|shortlog|merge-base)\b)/i;
// The body as the shell it is handed to reads it: a backslash before an ordinary character is dropped (g\it is git).
export const unescaped = body => body.replace(/\\(?=\w)/g, '');

const ASSIGNMENT = /^[A-Za-z_]\w*=/;
const exeName = w => basename(String(w).replace(/\\/g, '/')).toLowerCase().replace(/\.exe$/, '');
const KEYWORD = /^(?:then|do|else|elif|if|while|until|!|\{|time)$/;
const ENV_VALUE = /^(?:-u|-C|-S|--unset|--chdir|--split-string)$/;
const TIMEOUT_VALUE = /^(?:-s|-k|--signal|--kill-after)$/;
const STDBUF_VALUE = /^(?:-i|-o|-e|--input|--output|--error)$/;
const FLOCK_VALUE = /^(?:-w|-E|--timeout|--wait|--conflict-exit-code)$/;
const IONICE_VALUE = /^(?:-c|-n|-p|-P|-u|--class|--classdata|--pid)$/;
const SUDO_VALUE = /^(?:-u|-g|-h|-p|-C|-D|-r|-t|-T|-U|--user|--group|--host|--prompt|--close-from|--chdir|--role|--type|--other-user)$/;
const XARGS_VALUE = /^(?:-I|-n|-P|-d|-E|-L|-s|-a|-l|--max-args|--max-procs|--delimiter|--eof|--arg-file|--max-lines|--max-chars|--replace)$/;
// Index of the command word: past assignments, shell keywords, and the wrappers that run what follows
// (env with its flags, sudo, time, nice, xargs, timeout, stdbuf, winpty, flock, ionice, unbuffer, chronic, command, exec, cmd /c,
// setsid, doas, coproc and busybox). The options of command, exec and time (command -p, exec -a NAME, time -p, GNU time -f FORMAT)
// come before the command they run.
export function executable(words) {
  let at = 0;
  for (;;) {
    const w = words[at]; if (w === undefined) return at;
    const name = exeName(w);
    if (ASSIGNMENT.test(w) || (KEYWORD.test(w) && w !== 'time') || /^(?:nohup|builtin)$/.test(name)) at++;
    // A cmd body with a caret escape or a %VAR% or !VAR! expansion stays whole: cmd rewrites it, so bodySteps asks about it.
    else if (name === 'cmd' && CMD_RUN.test(words[at + 1] ?? '') && !words.slice(at + 2).some(x => /[\^%!]/.test(x)) && (words.length > at + 3 || !/\s/.test(words[at + 2] ?? ''))) at += 2;
    else if (/^(?:env|sudo|nice|xargs|timeout|stdbuf|winpty|flock|ionice|unbuffer|chronic|command|exec|time|setsid|doas|coproc|busybox)$/.test(name)) {
      const valued = {env: ENV_VALUE, sudo: SUDO_VALUE, xargs: XARGS_VALUE, timeout: TIMEOUT_VALUE, stdbuf: STDBUF_VALUE, flock: FLOCK_VALUE, ionice: IONICE_VALUE, nice: /^-n$/,
        exec: /^-a$/, time: /^(?:-f|-o|--format|--output)$/, doas: /^(?:-u|-C)$/}[name] ?? /(?!)/;
      at++;
      while (words[at] !== undefined && words[at].startsWith('-') && words[at] !== '--') at += valued.test(words[at]) ? 2 : 1;
      if (words[at] === '--') at++;
      // timeout takes a duration and flock a lock file before the command
      if (/^(?:timeout|flock)$/.test(name) && words[at] !== undefined) at++;
      // coproc NAME { ...; } names the coprocess before the group it runs
      if (name === 'coproc' && words[at + 1] === '{') at++;
    } else return at;
  }
}
// `env -S "cmd args"` and `flock FILE -c "cmd args"` run the command their string spells; put those words where the string was.
function expandWrapperStrings(words) {
  for (let i = 0; i < words.length; i++) {
    if (exeName(words[i]) === 'flock' && executable(words.slice(0, i)) === i) {
      // flock FILE -c 'cmd args' runs the command string
      const c = words.findIndex((x, j) => j > i && /^(?:-c|--command)$/.test(x));
      if (c > 0 && words[c + 1] !== undefined) return expandWrapperStrings([...words.slice(0, i), ...shellCommands(words[c + 1], 'bash').flatMap(x => x.words), ...words.slice(c + 2)]);
    }
    if (exeName(words[i]) !== 'env' || executable(words.slice(0, i)) !== i) continue;
    for (let j = i + 1; words[j] !== undefined && words[j].startsWith('-') && words[j] !== '--'; j += ENV_VALUE.test(words[j]) ? 2 : 1) {
      const spaced = /^(?:-S|--split-string)$/.test(words[j]), glued = /^(?:-S|--split-string=)(.+)$/s.exec(words[j]);
      if (!spaced && !glued) continue;
      return expandWrapperStrings([...words.slice(0, j), ...shellCommands(spaced ? words[j + 1] ?? '' : glued[1], 'bash').flatMap(c => c.words), ...words.slice(j + (spaced ? 2 : 1))]);
    }
  }
  return words;
}
// The cd family: cd, pushd and popd in bash (case matters there: CD is not a builtin); Set-Location, Push-Location and
// Pop-Location with their aliases in PowerShell.
const BASH_CD = /^(?:cd|pushd|popd)$/;
const PS_CD = /^(?:cd|chdir|sl|set-location|pushd|push-location|popd|pop-location)$/i;
const META = /[*?\[{$]/;
// A scratch directory named by a variable is not a protected place: $TMPDIR, $TEMP and $TMP in bash; $env:TEMP, $env:TMP and
// $env:TMPDIR in PowerShell, where $TEMP is an ordinary variable with no value. Not when the command may rebind it (rebound).
const TEMP_VARIABLE = {bash: /^\$(?:\{(TMPDIR|TEMP|TMP)\}|(TMPDIR|TEMP|TMP))(?=[\/\\]|$)/, powershell: /^\$(?:\{env:(TEMP|TMP|TMPDIR)\}|env:(TEMP|TMP|TMPDIR))(?=[\/\\]|$)/i};
const NULL_DEVICE = /^(?:\$null|nul|\/dev\/(?:null|stdout|stderr|tty|zero|full))$/i;
// Track the working directory across `cd`. A glob or variable target cannot be resolved, so its unresolved tail is kept in
// `pending` and prefixed to every later relative operand. The tail keeps its .. segments, so a later operand can tell when one
// climbs out of the glob (where the glob matched cannot be known, and it may be a link).
function changeDirectory(current, pending, target, language) {
  const t = (cleanOperand(target, language) ?? target).replace(/\\/g, '/');
  const i = t.search(META);
  if (i < 0) return pending && !isAbsolute(t) ? {current, pending: pending + '/' + t} : {current: resolve(current, t), pending: ''};
  const cut = t.lastIndexOf('/', i), base = t.slice(0, cut + 1), rest = t.slice(cut + 1);
  if (isAbsolute(t)) return {current: resolve(current, base || '/'), pending: rest};
  if (pending) return {current, pending: pending + '/' + t};
  return {current: base ? resolve(current, base) : current, pending: rest};
}
// A place the parser cannot follow the shell to: the root of the project's drive with a variable tail, so a later relative
// operand that mutates asks, and an absolute one is still judged where it points.
const unknownPlace = root => ({current: parse(resolve(root)).root, pending: '$PWD', oldpwd: null, dirs: null});
const placeKey = p => [p.current, p.pending, p.oldpwd ? p.oldpwd.current + '\0' + p.oldpwd.pending : '?', p.dirs ? p.dirs.map(d => d.current + '\0' + d.pending).join('\x01') : '?'].join('\x02');
// ponytail: at most eight places are followed; past that the unknown place stands in for the rest. Upgrade path: none needed until
// a real command chains more than three uncertain cds.
function mergePlaces(list, root) {
  const seen = new Map(); for (const p of list) if (!seen.has(placeKey(p))) seen.set(placeKey(p), p);
  const all = [...seen.values()];
  return all.length > 8 ? [...all.slice(0, 8), unknownPlace(root)] : all;
}
const enterable = p => {try {return statSync(p).isDirectory() && (accessSync(p, constants.X_OK), true);} catch {return false;}};
// The operands of a cd-family command, past its redirections and options, or {unknown: true} for a form the parser does not follow
// (an option it does not know, a PowerShell parameter other than the path, a stack rotation).
function cdOperands(w, ps) {
  const plain = [], ops = []; let options = true;
  for (let k = 1; k < w.length; k++) {const m = REDIRECT.exec(w[k]); if (m) {if (!m[2]) k++; continue;} plain.push(w[k]);}
  for (let k = 0; k < plain.length; k++) {
    const x = plain[k], p = ps && /^-(\w+)(?::(.*))?$/s.exec(x);
    if (p) {
      if (/^(?:path|literalpath|lp|pspath)$/i.test(p[1])) {ops.push(p[2] ?? plain[++k]); continue;}
      if (/^passthru$/i.test(p[1])) continue;
      return {unknown: true};
    }
    if (!ps && options && x === '--') {options = false; continue;}
    if (!ps && options && /^-./.test(x)) {if (w[0] === 'cd' && /^-[LPe@]+$/.test(x)) continue; return {unknown: true};}
    ops.push(x);
  }
  return ops.some(x => x === undefined) ? {unknown: true} : {ops};
}
// Where a cd-family command leaves the shell when it runs from `place`: {places, sure}. `sure` means it changes to one directory
// that exists and can be entered now, so it cannot fail unless an earlier command changes the file system. A form the parser does
// not follow, or a variable it depends on that the command may rebind (HOME, OLDPWD, CDPATH, DIRSTACK), adds the unknown place and
// keeps the place it started from, since the command may fail and leave the shell there.
function moveDirectory(place, w, ps, language, root, bound) {
  const name = w[0].toLowerCase(), parsed = cdOperands(w, ps), unknown = unknownPlace(root), doubt = {places: [unknown, place], sure: false};
  const rebinds = x => bound.has(x) || bound.has('*'), arrive = (p, dirs = place.dirs) => ({...p, oldpwd: place, dirs});
  if (parsed.unknown) return doubt;
  const ops = parsed.ops, popping = /^(?:popd|pop-location)$/.test(name), pushing = /^(?:pushd|push-location)$/.test(name);
  const pushed = place.dirs && [...place.dirs, {current: place.current, pending: place.pending}];
  if (popping) {
    if (ops.length || !place.dirs?.length || rebinds('DIRSTACK')) return doubt;
    const top = place.dirs.at(-1);
    return {places: [arrive(top, place.dirs.slice(0, -1))], sure: !top.pending && enterable(top.current)};
  }
  if (ops.length > 1 || (pushing && /^[+-]\d*$/.test(ops[0] ?? ''))) return doubt;
  if (pushing && !ops.length) return ps ? {places: [{...place, dirs: pushed}], sure: true} : doubt;
  let target = ops[0];
  if (ps && target === '+') return doubt; // forward through PowerShell 7's location history
  if (target === '-') {
    // PowerShell 5.1 has no location history (cd - fails there), and a rebound OLDPWD may name any directory.
    if (ps || !place.oldpwd || rebinds('OLDPWD')) return {places: [...!ps || !place.oldpwd ? [unknown] : [], ...place.oldpwd ? [arrive(place.oldpwd)] : [], place], sure: false};
    return {places: [arrive(place.oldpwd)], sure: !place.oldpwd.pending && enterable(place.oldpwd.current)};
  }
  // A bare cd is cd ~ in bash; PowerShell 7 goes home and Windows PowerShell stays, so both are kept.
  const homeOnly = target === undefined;
  if (homeOnly) target = '~';
  const v = (cleanOperand(target, language) ?? target).replace(/\\/g, '/'), tilde = tildeOf(v, place.current, language, rebinds('HOME') ? null : homedir());
  const readings = tilde ? (homeOnly ? [tilde] : [tilde, v]) : [v], out = [];
  for (const t of readings) {const moved = changeDirectory(place.current, place.pending, t, language); out.push(arrive(moved, pushing ? pushed : place.dirs));}
  // CDPATH sends a relative cd that does not start with . or .. to a directory it lists, and a variable or substitution in the
  // target ($OLDPWD, $HOME, $(...)) may hold an absolute path or a .. of its own.
  const cdpath = !ps && (rebinds('CDPATH') || !!process.env.CDPATH) && !isAbsolute(v) && !/^\.\.?(?:\/|$)/.test(v) && !tilde;
  if (tilde === undefined || unplaceable(target, language) || cdpath || v.includes('$')) out.unshift(unknown);
  if (homeOnly && ps) out.push(place);
  const sure = out.length === 1 && !out[0].pending && enterable(out[0].current);
  return {places: out, sure};
}
// Variables that decide where a path points: HOME (~ and a bare cd), OLDPWD (cd -), CDPATH (a relative cd), DIRSTACK (popd), and
// TMPDIR, TEMP and TMP (scratch). The ones a command may rebind, so the parser stops trusting them: a name written anywhere but
// where it is read, or '*' when the command sources a file or binds a name it builds at run time, which may rebind any of them.
const STEERING = ['HOME', 'OLDPWD', 'CDPATH', 'DIRSTACK', 'TMPDIR', 'TEMP', 'TMP'];
// The variables that name the user's home directory come from the environment, so assigning one changes it for the programs that follow,
// as export does: git reads its global config from there (git for Windows falls back to USERPROFILE, HOMEDRIVE and HOMEPATH). Any case
// counts, since Windows reads environment names without it.
const INHERITED = /^(?:HOME|XDG_CONFIG_HOME|USERPROFILE|HOMEDRIVE|HOMEPATH)=/i;
const BINDERS = /^(?:declare|typeset|export|readonly|local|read|mapfile|readarray|printf|getopts|let|unset)$/;
// PowerShell cmdlets that act on a provider path, env: included, and the forms that run PowerShell code in this process (a script,
// a module, a call, dot-sourcing), which can set $env: variables for the commands after them.
const PS_ITEM = /^(?:set-item|si|new-item|ni|clear-item|cli|remove-item|ri|rm|del|erase|rd|rmdir|copy-item|cpi|cp|copy|move-item|mi|mv|move|rename-item|rni|ren|set-itemproperty|sp|new-itemproperty|set-location|sl|cd|chdir|push-location|pushd)$/i;
const PS_RUNS = /^(?:\.|&|import-module|ipmo|invoke-expression|iex|invoke-command|icm)$|\.ps1$/i;
function rebound(source, language, commands) {
  const out = new Set(), verbs = commands.filter(c => c.words.length).map(c => c.words.slice(executable(c.words)));
  if (language === 'powershell') {
    // Any env: path that is not a $env: read (Set-Item env:X), the .NET Environment type, a provider's Home, a call or script, and an
    // item cmdlet whose path is built at run time ('en'+'v:X', $p) may set any variable; $env:X = ... and a name written outside a
    // $env: read may set that one.
    const computed = x => /[(+`]/.test(x) || /\$(?!\{?env:\w+\}?(?:[\/\\]|$))/i.test(x);
    if (/(?<![$\w{])env:|environment|\.home\b/i.test(source) || commands.some(c => c.call && c.words.length)
      || verbs.some(w => PS_RUNS.test(w[0] ?? '') || (PS_ITEM.test(w[0] ?? '') && w.slice(1).some(x => !x.startsWith('-') && computed(x))))) out.add('*');
    for (const m of source.matchAll(/(?<!\w)(TEMP|TMP|TMPDIR)(?!\w)/gi)) {
      const read = /\$\{?env:$/i.test(source.slice(Math.max(0, m.index - 6), m.index)), assigned = /^\}?\s*(?:[-+*\/%]|\?\?)?=(?!=)/.test(source.slice(m.index + m[0].length));
      if (!read || assigned) out.add(m[1].toUpperCase());
    }
    return out;
  }
  for (const name of STEERING) for (const m of source.matchAll(new RegExp(`(?<!\\w)${name}(?!\\w)`, 'g'))) {
    const before = source.slice(Math.max(0, m.index - 3), m.index), after = source.slice(m.index + name.length, m.index + name.length + 2);
    if (!(/\$$/.test(before) && after[0] !== '=' || /\$\{[#!]?$/.test(before) && /^(?:\}|:?[-?+]|\[)/.test(after))) out.add(name);
  }
  for (const w of verbs) {
    if (w[0] === 'source' || w[0] === '.') {out.add('*'); continue;}
    if (!BINDERS.test(w[0] ?? '')) continue;
    const at = w.indexOf('-v'), names = w[0] === 'printf' ? (at > 0 ? [w[at + 1] ?? ''] : []) : w.slice(1).filter(x => !x.startsWith('-')).map(x => x.split('=')[0]);
    const nameref = w.slice(1).some(x => /^-[a-zA-Z]*n/.test(x)) && /^(?:declare|typeset|local)$/.test(w[0]);
    if (names.some(x => /[$`]/.test(x)) || (nameref && w.slice(1).some(x => /[$`]/.test(x)))) out.add('*');
  }
  return out;
}
// A shell -c body, an eval body and an iex body are code the shell runs next. One that names nothing protected, holds no variable
// or substitution and nests no other body is parsed one level and its commands are judged like top-level ones (a protected parent
// is then caught though no protected path is named). One that names something protected keeps the consent-tier ask in
// runtime-integrity-guard. One holding a variable or a substitution (or, for cmd, a caret escape or a %VAR% or !VAR! expansion),
// a nested body and one that cannot be parsed become an unparsed step, which is an opaque fact: their text is settled only when
// they run.
function bodyOf(w) {
  const name = exeName(w[0] ?? ''), runner = runnerBody(w);
  if (name === 'eval') return {text: w.slice(1).join(' '), language: 'bash'};
  if (runner) return {text: runner.text, language: 'bash', unplaced: runner.unplaced};
  // trap BODY SIGNAL...: with one operand it only resets that signal.
  if (name === 'trap') {const ops = w.slice(1).filter(x => x !== '--' && !/^-[lp]+$/.test(x)); return ops.length > 1 ? {text: ops[0], language: 'bash'} : null;}
  if (/^(?:iex|invoke-expression)$/.test(name)) return {text: w.slice(1).join(' '), language: 'powershell'};
  if (name === 'cmd') {
    const k = w.findIndex((x, i) => i > 0 && CMD_RUN.test(x));
    return k > 0 && w[k + 1] !== undefined ? {text: w.slice(k + 1).join(' '), language: 'powershell', cmd: true} : null; // cmd paths keep their backslashes
  }
  const sh = /^(?:bash|sh|zsh|dash|ksh)$/.test(name);
  if (!sh && !/^(?:pwsh|powershell)$/.test(name)) return null;
  const at = w.findIndex((x, k) => k > 0 && (sh ? /^-[a-zA-Z]*c[a-zA-Z]*$/ : /^-(?:c|com\w*)$/i).test(x));
  if (at < 0) return null;
  // PowerShell joins every argument after -Command into the command it runs.
  if (!sh) return w[at + 1] !== undefined ? {text: w.slice(at + 1).join(' '), language: 'powershell'} : null;
  // A shell reads more options after -c (-x, +e, -o errexit, -- or -): the command string is the first word that is not one.
  let k = at + 1 + (/[oO]$/.test(w[at]) ? 1 : 0);
  for (; w[k] !== undefined && /^[-+]/.test(w[k]); k++) {
    if (w[k] === '--' || w[k] === '-') {k++; break;}
    if (/^[-+][a-zA-Z]*[oO]$/.test(w[k])) k++;
  }
  return w[k] !== undefined ? {text: w[k], language: 'bash'} : null;
}
const unparsedStep = (current, pending) => ({w: [], prefix: [], current, pending, exported: [], unparsed: true});
// A step that carries facts of its own instead of a command: a script scan, an opaque reason, a script outside the root.
const factStep = (current, facts) => ({w: [], prefix: [], current, pending: '', exported: [], facts});
const opaqueStep = (current, reason) => factStep(current, [{kind: 'opaque', op: null, verb: '', mutation: true, value: '', opaque: false, reason}]);
function bodySteps(body, current, pending, ctx = {}) {
  const {text, language} = body;
  if (!text || [text, unescaped(text)].some(b => NAMES_PROTECTED.test(b) || AUTHORITY_TEXT.test(b) || GIT_WORD.test(b))) return [];
  // A runner's line whose place an option moves (`unplaced`) is unparsed too: where its paths point is not known.
  if (/[$`]/.test(text) || (body.cmd && /[\^%!]/.test(text)) || body.unplaced) return [unparsedStep(current, pending)];
  try {
    if ((ctx.depth ?? 0) > 2 || inlineBodies(text, language).length) throw new ShellParseError('A shell body nests another body');
    return steps(text, current, language, ctx).map(s => ({...s, pending: s.pending || pending, inner: true}));
  } catch (e) {
    if (e instanceof ShellParseError) return [unparsedStep(current, pending)];
    throw e;
  }
}

// ---- Lexical scan of code the parser does not model: a script file, an interpreter's inline body, a decoded command.
// It reads string literals and call names only and never runs anything. Lexing and matching are heuristics: a mutation call's
// literal targets are judged where they point, and a protected name it cannot tie to one asks only when some target is not a literal.
const SCRIPT_LIMIT = 512 * 1024;
// Split code into its string literals and the code between them; `code` keeps a \x01N\x02 marker where literal N stood.
// A template-literal ${...} becomes \x03 inside the literal, so a caller knows part of the text is a variable.
function lex(text, kind) {
  const literals = []; let code = '';
  const lines = kind === 'js' ? ['//'] : kind === 'other' ? ['#', '//'] : ['#'];
  const blocks = kind === 'js' || kind === 'other' ? [['/*', '*/']] : kind === 'ps' ? [['<#', '#>']] : [];
  for (let i = 0; i < text.length;) {
    const c = text[i], block = blocks.find(([open]) => text.startsWith(open, i));
    if (block) {const close = text.indexOf(block[1], i + block[0].length); i = close < 0 ? text.length : close + block[1].length; code += ' '; continue;}
    if (lines.some(l => text.startsWith(l, i)) && (!lines.includes('#') || !text.startsWith('#', i) || !/[\w$]/.test(text[i - 1] ?? ' '))) {
      while (i < text.length && text[i] !== '\n') i++;
      continue;
    }
    if (c === '"' || c === "'" || (c === '`' && kind === 'js')) {
      const triple = kind === 'py' && text.startsWith(c.repeat(3), i), q = triple ? c.repeat(3) : c, multi = triple || c === '`';
      let j = i + q.length, value = '';
      for (; j < text.length; j++) {
        if (text.startsWith(q, j)) {
          if (kind === 'ps' && !triple && text[j + 1] === c) {value += c; j++; continue;}
          break;
        }
        const d = text[j];
        if (!multi && d === '\n') {j--; break;}
        if (d === '\\' && kind !== 'ps' && j + 1 < text.length && /["'`\\]/.test(text[j + 1])) {value += text[++j]; continue;}
        if (kind === 'ps' && d === '`' && j + 1 < text.length) {value += text[++j]; continue;}
        if (kind === 'js' && c === '`' && d === '$' && text[j + 1] === '{') {
          let depth = 0, k = j + 1;
          for (; k < text.length; k++) {if (text[k] === '{') depth++; else if (text[k] === '}' && --depth === 0) break;}
          value += '\x03'; j = k; continue;
        }
        value += d;
      }
      literals.push(value); code += '\x01' + (literals.length - 1) + '\x02'; i = j + q.length; continue;
    }
    code += c; i++;
  }
  return {code, literals};
}
// The calls, by language. `exec` calls run a command line (judged by parsing it); the others change files themselves.
const FS_JS = String.raw`\b(?:rmSync|rmdirSync|unlinkSync|writeFileSync|appendFileSync|renameSync|truncateSync|ftruncateSync|copyFileSync|linkSync|symlinkSync|cpSync|rimrafSync|removeSync|moveSync|outputFileSync|emptyDirSync|writeJsonSync|outputJsonSync|rimraf)\s*\(`;
const FSQ_JS = String.raw`\b(?:fs|fsp|promises|fsPromises|fse|fsExtra)\.(?:promises\.)?(?:rm|rmdir|unlink|writeFile|appendFile|rename|truncate|copyFile|link|symlink|cp|remove|move|outputFile|writeJson|emptyDir|outputJson)\s*\(`;
const FSBARE_JS = String.raw`(?<![.\w$])(?:rm|rmdir|unlink|writeFile|appendFile|rename|truncate|copyFile|link|symlink|cp)\s*\(`;
const DENO_JS = String.raw`\b(?:Deno\.(?:remove|writeTextFile|writeFile|rename|copyFile|truncate|symlink|link)(?:Sync)?|Bun\.write)\s*\(`;
const EXEC_JS = String.raw`\b(?:execSync|execFileSync|spawnSync|execaSync|execa|execaCommand|(?:child_process|cp|childProcess)\.(?:exec|execFile|spawn|fork)|Deno\.(?:run|Command)|Bun\.(?:spawn|spawnSync))\s*\(|(?<![.\w$])(?:exec|execFile|spawn|fork)\s*\(`;
const FS_PY = String.raw`\bos\.(?:remove|unlink|rename|renames|replace|rmdir|removedirs|truncate|link|symlink|chmod|chown)\s*\(|\bshutil\.(?:rmtree|move|copy|copy2|copyfile|copytree|chown)\s*\(`;
const PATHM_PY = String.raw`\.(?:unlink|write_text|write_bytes|rename|rmdir|touch|symlink_to|hardlink_to|chmod)\s*\(`;
const EXEC_PY = String.raw`\bos\.(?:system|popen|exec\w*|spawn\w*|startfile)\s*\(|\bsubprocess\.\w+\s*\(|(?<![.\w])(?:Popen|check_call|check_output|exec)\s*\(`;
const CMDLET_PS = String.raw`(?<![\w-])(?:Remove-Item|Set-Content|Out-File|Move-Item|New-Item|Add-Content|Clear-Content|Rename-Item|Copy-Item|Set-ItemProperty|Remove-ItemProperty|Set-Acl|Clear-Item)(?![\w-])`;
const NET_PS = String.raw`\[\s*(?:System\.)?IO\.(?:File|Directory)\s*\]\s*::\s*(?:Write\w*|Append\w*|Delete|Move|Copy|Create\w*|Replace|Open\w*|Set\w+)`;
const ALIAS_PS = String.raw`(?:^|[;|{(\n]|&&)[ \t]*(?:rm|ri|del|erase|rd|rmdir|mv|move|mi|ren|rni|cp|copy|cpi|ni|sc|ac|clc|tee|sp)[ \t]+(?=[^=\s])`;
const REDIRECT_PS = String.raw`(?<![>\-<\d])>{1,2}(?![>=&])[ \t]*(?=[\x01\w.$\\/])`;
const EXEC_PS = String.raw`(?<![\w-])(?:Start-Process|Invoke-Expression|iex|Invoke-Command|icm)(?![\w-])`;
const FS_OTHER = String.raw`\b(?:File\.(?:delete|unlink|write|rename|open|chmod|symlink|link|truncate)|FileUtils\.\w+|IO\.write|Dir\.(?:rmdir|delete|mkdir|unlink)|unlink|rename|rmdir|mkdir|file_put_contents|fopen|link|symlink|truncate|chmod|rm_rf|rm_r|remove_entry\w*)\b`;
const EXEC_OTHER = String.raw`\b(?:system|exec|spawn|popen|popen3|shell_exec|passthru|proc_open|qx)\b`;
const WRITE_MODE = /^[rwxabtU]*[wax+][rwxabtU+]*$/;
// The text of an argument list: balanced parentheses when the call has them, else the rest of the statement.
function argsFrom(code, at, paren, stop = /[\n;]/) {
  if (!paren) {let e = at; while (e < code.length && !stop.test(code[e]) && e - at < 400) e++; return code.slice(at, e);}
  let depth = 0, e = at;
  for (; e < code.length && e - at < 800; e++) {if (code[e] === '(') depth++; else if (code[e] === ')' && --depth === 0) break;}
  return code.slice(at + 1, e);
}
const markersOf = (args, literals) => [...args.matchAll(/\x01(\d+)\x02/g)].map(m => literals[m[1]]);
function topLevelArgs(args) {
  const out = []; let depth = 0, last = 0;
  for (let i = 0; i < args.length; i++) {
    if ('([{'.includes(args[i])) depth++; else if (')]}'.includes(args[i])) depth--;
    else if (args[i] === ',' && depth === 0) {out.push(args.slice(last, i)); last = i + 1;}
  }
  out.push(args.slice(last)); return out;
}
// A path expression made only of literals (join('docs', 'x'), 'a' + 'b', Path('a') / 'b'); null when a variable is part of it.
function literalPath(arg, literals) {
  const rest = arg.replace(/\b(?:path\.|os\.path\.|posixpath\.|ntpath\.|pathlib\.)?(?:join|resolve|normalize|Path|PurePath|PosixPath|WindowsPath)\b/g, '').replace(/[\s,()+\/]/g, '');
  if (!/^(?:\x01\d+\x02)+$/.test(rest)) return null;
  const parts = markersOf(arg, literals);
  if (parts.some(p => p.includes('\x03'))) return null;
  return parts.join(arg.includes('+') ? '' : '/');
}
const NOT_A_PATH = /^(?:utf-?8|ascii|binary|latin1|base64|hex|ucs2|utf16le|[rwxab][+bt]?|-.*)$|\s/i;
const looksLikePath = p => !!p && !NOT_A_PATH.test(p);
// The tokens of a command-line text, for the protected-name test (a literal "rm -rf docs" holds the token docs).
const tokensOf = s => s.split(/[\s'"=,;()<>|&]+/).filter(Boolean);
const SCRATCH = /(?:^|\/)\.eidolon\/scratch(?:\/|$)/;
// The protected kinds a name or parent literal belongs to.
function protectedKindsOf(token) {
  const t = token.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/+$/, '');
  const kinds = new Set();
  if (/(?:^|\/)\.git(?:\/|$)/i.test(t) || /(?:^|\/)\.eidolon(?:\/|$)/i.test(t) && !SCRATCH.test(t) || /policy-manifest\.json$/i.test(t)
    || /(?:^|\/)\.claude(?:\/(?:settings(?:\.local)?\.json|eidolon-manifest\.yaml|skills\/eidolon(?:\/|$)))?$/i.test(t)) kinds.add('authority');
  if (/^hooks(?:\/|$)/i.test(t) || /^references\/(?:persona-template|security-policy)\.md$/i.test(t) || (isAbsolute(t) && /\/hooks\/[^/]*\.(?:mjs|cjs|ps1|sh|py)$/i.test(t))) kinds.add('hooks');
  if (/^docs(?:\/(?:fixes|insights|decisions)(?:\/|$))?$/i.test(t) || /(?:^|\/)DECISIONS?\.md$/i.test(t) || /(?:^|\/)docs\/(?:fixes|insights|decisions)(?:\/|$)/i.test(t)) kinds.add('record');
  return kinds;
}
const markerIds = s => [...s.matchAll(/\x01(\d+)\x02/g)].map(m => Number(m[1]));
// Statement text after a PowerShell cmdlet name, as words; markers become their literal text and each word keeps the ids of its literals.
function psWords(args, literals) {
  return args.split(/[\s,()]+/).filter(Boolean).map(x => ({value: x.replace(/\x01(\d+)\x02/g, (m, n) => literals[n]), ids: markerIds(x)}));
}
// Several guards in one hook process read the same script, so a scan is kept for the life of the process.
const scans = new Map();
function scanCode(text, kind) {
  const key = kind + '\x00' + text;
  if (!scans.has(key)) {if (scans.size > 32) scans.clear(); scans.set(key, scanOnce(text, kind));}
  return scans.get(key);
}
function scanOnce(text, kind) {
  const {code, literals} = lex(text, kind), calls = [];
  const stop = kind === 'ps' ? /[\n;|]/ : /[\n;]/;
  const add = (source, exec, paren = true) => {
    for (const m of code.matchAll(new RegExp(source, kind === 'ps' ? 'gi' : 'g'))) {
      const hasParen = paren && m[0].endsWith('(');
      calls.push({name: m[0].trim(), exec, at: m.index, args: argsFrom(code, m.index + m[0].length - (hasParen ? 1 : 0), hasParen, stop)});
    }
  };
  if (kind === 'js') {
    add(FS_JS, false); add(FSQ_JS, false); add(DENO_JS, false); add(EXEC_JS, true);
    if (literals.some(l => /^(?:node:)?fs(?:\/promises)?$/.test(l))) add(FSBARE_JS, false);
  } else if (kind === 'py') {
    add(FS_PY, false); add(EXEC_PY, true);
    for (const m of code.matchAll(new RegExp(PATHM_PY, 'g'))) {
      let s = m.index; while (s > 0 && !/[\n;]/.test(code[s - 1])) s--;
      calls.push({name: m[0].trim(), exec: false, at: m.index, receiver: code.slice(s, m.index), args: argsFrom(code, m.index + m[0].length - 1, true), method: true});
    }
    for (const m of code.matchAll(/(?<![.\w])(?:io\.|codecs\.)?open\s*\(/g)) {
      const args = argsFrom(code, m.index + m[0].length - 1, true), modes = markersOf(args, literals).slice(1);
      if (modes.some(x => WRITE_MODE.test(x))) calls.push({name: 'open', exec: false, at: m.index, args});
    }
    for (const m of code.matchAll(/\bos\.open\s*\(/g)) {
      const args = argsFrom(code, m.index + m[0].length - 1, true);
      if (/\bO_(?:WRONLY|RDWR|CREAT|TRUNC|APPEND)\b/.test(args)) calls.push({name: 'os.open', exec: false, at: m.index, args});
    }
  } else if (kind === 'ps') {
    add(CMDLET_PS, false, false); add(NET_PS, false, false); add(ALIAS_PS, false, false); add(REDIRECT_PS, false, false); add(EXEC_PS, true, false);
  } else {
    add(FS_OTHER, false, false); add(EXEC_OTHER, true, false);
    for (const m of code.matchAll(/\bopen\s*\(?[^;\n]*/g)) if (markersOf(m[0], literals).some(x => /^\s*(?:\+?<|>>?|\+>)/.test(x))) calls.push({name: 'open', exec: false, at: m.index, args: m[0]});
  }
  return {code, literals, calls};
}
// How a file-changing call treats its path operands, read from its name: delete, move (the first operand goes, the second is
// written), copy (the first is only read) or write.
function callOp(name) {
  const base = (/[\w-]+(?=\s*\(?\s*$)/.exec(name)?.[0] ?? '').toLowerCase().replace(/sync$/, '');
  if (/^(?:rm|rmdir|unlink|remove|rimraf|emptydir|rmtree|removedirs|delete|remove-item|ri|del|erase|rd|rm_rf|rm_r|remove_entry\w*)$/.test(base)) return 'delete';
  if (/^(?:rename|renames|replace|move|move-item|rename-item|mv|mi|ren|rni)$/.test(base)) return 'move';
  if (/^(?:copy\w*|cp|cpi|copy-item)$/.test(base)) return 'copy';
  return 'write';
}
const PS_VALUE_FLAG = /^-(?:value|encoding|filter|include|exclude|itemtype|type|stream|attributes|width|inputobject)$/i;
const OPEN_MODE = /^\s*(?:\+?<|>>?|\+>)\s*/;
// The path operands of a file-changing call: {targets: [{value, ids, op}], loose}. A target is a literal path (ids are the literals it
// is made of; op is null for a copy source, which is only read); `loose` is true when an operand the call changes is not a literal.
function callTargets(call, literals, kind) {
  const op = callOp(call.name), targets = []; let loose = false;
  const role = k => op === 'move' ? (k ? 'write' : 'delete') : op === 'copy' ? (k ? 'write' : null) : op;
  const take = (k, value, ids, counts = true) => {
    if (value === null || (kind === 'other' && /\$|#\{/.test(value))) {if (counts && role(k)) loose = true;}
    else if (looksLikePath(value)) targets.push({value, ids, op: role(k)});
  };
  if (kind === 'ps') {
    const words = psWords(call.args, literals).filter((x, k, all) => !x.value.startsWith('-') && !PS_VALUE_FLAG.test(all[k - 1]?.value ?? '') && x.value !== '|');
    if (!words.length) loose = true;
    words.forEach((x, k) => take(k, x.value.includes('$') ? null : x.value, x.ids));
  } else if (call.method) {
    const receiver = call.receiver.replace(/^[\w.\s,]*=(?!=)/, '').replace(/^\s*(?:await|return)\s+/, '');
    take(0, literalPath(receiver, literals), markerIds(receiver));
    if (/rename|symlink_to|hardlink_to/.test(call.name)) {const a = topLevelArgs(call.args)[0] ?? ''; take(1, literalPath(a, literals), markerIds(a));}
  } else if (kind === 'other' && call.name === 'open') {
    // open(FH, '>', 'file') or open(FH, '>file'): the path is the mode literal's tail or the literal after it.
    const ids = markerIds(call.args), at = ids.findIndex(n => OPEN_MODE.test(literals[n])), tail = at < 0 ? '' : literals[ids[at]].replace(OPEN_MODE, '');
    if (tail) take(0, tail, [ids[at]]); else if (at >= 0 && ids[at + 1] !== undefined) take(0, literals[ids[at + 1]], [ids[at + 1]]); else loose = true;
  } else {
    const parts = topLevelArgs(call.args), many = /rename|copy|cp\b|link|move|replace|copytree/i.test(call.name), first = many ? 2 : 1;
    // ruby, perl and php take a list of operands (unlink 'a', 'b'); only the first one or two decide whether the call is loose.
    (kind === 'other' ? parts : parts.slice(0, first)).forEach((a, k) => take(k, literalPath(a, literals), markerIds(a), k < first));
  }
  return {targets, loose};
}
// Steps for code: the command lines its exec calls spell (judged as shell commands) and the facts of the scan itself.
// `inline` marks an interpreter's inline body, where a mutation with no literal target for a worker means "use the Write tool".
// `netOnly` keeps only the [IO.File]:: and [IO.Directory]:: calls and their protected facts: the pass over a PowerShell command line,
// whose cmdlets, redirections and git the shell parse already judges.
function scanSteps(text, kind, current, ctx, inline, netOnly = false) {
  let scan; try {scan = scanCode(text, kind);} catch (e) {return [];}
  const {code, literals} = scan, calls = netOnly ? scan.calls.filter(c => c.name.includes('::')) : scan.calls, out = [], language = kind === 'ps' ? 'powershell' : 'bash', root = ctx.root ?? current;
  const fileCalls = calls.filter(c => !c.exec), execCalls = calls.filter(c => c.exec);
  // PowerShell runs git as a bare statement; the same parse as a shell line covers it.
  const commands = execCalls.map(c => markersOf(c.args, literals).map(l => l.replace(/\x03/g, '$__v')).join(' '));
  if (kind === 'ps' && !netOnly) for (const m of text.matchAll(/(?:^|[\s;&|(])(git(?:\.exe)?[ \t]+[^\n;|]*)/gi)) commands.push(m[1]);
  if (!fileCalls.length && !commands.length) return [];
  for (const command of commands) {
    if (!command.trim()) continue;
    try {out.push(...steps(command, current, language, ctx).map(s => ({...s, inner: true, fragment: true})));} catch (e) {if (!(e instanceof ShellParseError)) throw e;}
  }
  // Each literal target is judged where it points, as the shell path judges an operand: a delete reaches the protected paths under
  // its target, a write only the target itself.
  const facts = [], used = new Set(), named = new Set(); let loose = false, looseDelete = false, bare = false;
  for (const call of fileCalls) {
    const {targets, loose: unplaced} = callTargets(call, literals, kind);
    if (unplaced) {loose = bare = true; if (callOp(call.name) !== 'write') looseDelete = true;}
    for (const {value, ids, op} of targets) {
      ids.forEach(n => used.add(n)); named.add(value);
      if (!op) continue;
      const path = resolve(current, value.replace(/\\/g, '/')), kindOf = protectedKind(value, current, root, op);
      if (kindOf) facts.push({kind: kindOf, op, verb: 'script', mutation: true, value, opaque: false, path});
      facts.push({kind: 'path', op, verb: 'script', mutation: true, value, opaque: false, path, allOnly: true});
    }
  }
  // An exec call spelled only in literals was judged as the command line it spells; one with a variable in it by its own literals.
  const execKinds = new Map();
  for (const c of execCalls) {
    markerIds(c.args).forEach(n => used.add(n));
    if (c.args.replace(/\x01\d+\x02|[\s,\[\]()+]/g, '')) for (const l of markersOf(c.args, literals)) for (const t of tokensOf(l)) for (const k of protectedKindsOf(t)) if (!execKinds.has(k)) execKinds.set(k, t);
  }
  for (const [k, value] of execKinds) facts.push({kind: k, op: 'write', verb: 'script', mutation: true, value, opaque: false, path: resolve(current, value.replace(/\\/g, '/'))});
  // ponytail: when a file call's target is not a literal, a protected name the scan did not tie to a literal target asks; a parent (docs,
  // .claude, .eidolon) counts only when that call deletes or moves. A variable-held path is asked about, not blocked. Upgrade path: a sandbox.
  if (loose) {
    const left = new Set(), parentOnly = t => /^(?:docs|\.claude|\.eidolon)$/i.test(t.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/+$/, ''));
    literals.forEach((l, n) => {if (!used.has(n)) tokensOf(l).forEach(x => left.add(x));});
    if (kind === 'ps') code.replace(/\x01\d+\x02/g, ' ').split(/[\s,;|(){}\[\]=]+/).filter(x => x && !named.has(x)).forEach(x => left.add(x));
    const token = [...left].find(x => protectedKindsOf(x).size && (looseDelete || !parentOnly(x)));
    if (token !== undefined) facts.push({kind: 'opaque', op: null, verb: 'script', mutation: true, value: token, opaque: false, reason: `a script names ${token} in a way the parser cannot resolve`});
  }
  if (inline && bare) facts.push({kind: 'bare', op: 'write', verb: 'script', mutation: true, value: '', opaque: false, allOnly: true, reason: 'an inline body changes a file whose path is not a literal in the command'});
  // shortcut: the command-line pass gives the lane check nothing (a content argument such as 'x' would read as a path); upgrade with argument roles per .NET method.
  const kept = netOnly ? facts.filter(f => !f.allOnly) : facts;
  if (kept.length) out.push(factStep(current, kept));
  return out;
}

// ---- Script files and inline interpreter bodies.
const SHELL_NAME = /^(?:bash|sh|zsh|dash|ksh)$/;
const NODE_NAME = /^(?:node|nodejs|bun|tsx|ts-node)$/;
const PY_NAME = /^(?:python[\d.]*|py|pypy[\d.]*)$/;
const PS_NAME = /^(?:pwsh|powershell)$/;
const OTHER_NAME = /^(?:ruby|perl|php)$/;
const SCRIPT_EXT = {sh: /\.(?:sh|bash|zsh|ksh)$/i, js: /\.(?:js|mjs|cjs|ts|mts|cts|jsx|tsx)$/i, py: /\.pyw?$/i, ps: /\.ps1$/i, other: /\.(?:rb|pl|php)$/i};
const interpKind = name => NODE_NAME.test(name) || name === 'deno' ? 'js' : PY_NAME.test(name) ? 'py' : OTHER_NAME.test(name) ? 'other' : PS_NAME.test(name) ? 'ps' : SHELL_NAME.test(name) ? 'sh' : null;
// The first operand that is not a flag, past flags that take a value; undefined when a stop flag (inline body, module, stdin) comes first.
function operandOf(a, valued, stop) {
  for (let k = 0; k < a.length; k++) {
    const x = a[k];
    if (x === '--') return a[k + 1];
    if (x.startsWith('-') && x.length > 1) {
      if (stop.test(x)) return undefined;
      if (valued.test(x) && !x.includes('=')) k++;
      continue;
    }
    return x;
  }
  return undefined;
}
const NEVER = /(?!)/;
// The body an interpreter is handed on its command line: node -e/--eval/-p, deno eval, python -c, ruby/perl -e, php -r, pwsh -Command.
function interpreterBody(w) {
  const name = exeName(w[0] ?? ''), a = w.slice(1), kind = interpKind(name);
  if (!kind || kind === 'sh') return null;
  if (name === 'deno') {const body = a[0] === 'eval' ? a.slice(1).find(x => !x.startsWith('-')) : undefined; return body ? {text: body, kind} : null;}
  if (kind === 'ps') {const b = bodyOf(w); return b ? {text: b.text, kind} : null;}
  const bodies = []; let m;
  for (let k = 0; k < a.length; k++) {
    const x = a[k];
    if (kind === 'js') {
      if (/^(?:-e|-p|-pe|-ep|--eval|--print)$/.test(x) && a[k + 1] !== undefined) bodies.push(a[++k]);
      else if ((m = /^(?:-e|-p|--eval|--print)=(.*)$/s.exec(x))) bodies.push(m[1]);
      else if (/^(?:-r|--require|--import|--loader|--experimental-loader)$/.test(x)) k++;
      else if (!x.startsWith('-')) break;
    } else if (kind === 'py') {
      if (/^-[a-zA-Z]*c$/.test(x) && a[k + 1] !== undefined) {bodies.push(a[++k]); break;}
      else if (/^-[WXQ]$/.test(x)) k++;
      else if (!x.startsWith('-')) break;
    } else if (/^-[a-zA-Z]*[eEr]$/.test(x) && a[k + 1] !== undefined) bodies.push(a[++k]);
  }
  return bodies.length ? {text: bodies.join('\n'), kind} : null;
}
// A PowerShell -EncodedCommand value (the -e, -ec, -en... spellings), or undefined when the command has none.
function encodedValue(args) {
  for (let k = 0; k < args.length; k++) {
    const m = /^-e(?:c|n[a-z]*)?(?:[:=](.+))?$/i.exec(args[k]);
    if (m) return m[1] ?? args[k + 1];
  }
  return undefined;
}
// Base64 of UTF-16LE text, or null when the value is not that.
function decodeEncoded(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+\/]+={0,2}$/.test(value) || value.length % 4 === 1) return null;
  const bytes = Buffer.from(value, 'base64');
  if (!bytes.length || bytes.length % 2) return null;
  const text = bytes.toString('utf16le');
  return /[\x00-\x08\x0e-\x1f\uFFFD]/.test(text) ? null : text;
}
const within = (path, root) => {const r = relative(canonicalPath(resolve(root)), path); return r === '' || (r !== '..' && !r.startsWith('..' + sep) && !isAbsolute(r));};
// What npm, pnpm or yarn runs from a package.json: {npm: script, dirs, ask}. A directory option (npm --prefix or -C, pnpm --dir or -C,
// yarn --cwd, pnpm -w for the workspace root) or an npm workspace given as a directory says where the script is read. Every workspace,
// a pnpm filter or recursive run, a workspace named by its package name and yarn workspaces ask: the parser does not resolve them.
const PM_VALUE = /^(?:--prefix|--cwd|--dir|-C|--workspace|-w|--filter|-F|--loglevel|--registry|--userconfig|--cache)$/;
function packageRun(name, a, current, root) {
  const end = a.includes('--') ? a.indexOf('--') : a.length, words = [], dirs = []; let ask = null;
  const workspace = value => {if (existsSync(join(resolve(current, value), 'package.json'))) dirs.push(value); else ask = `the ${name} workspace ${value} is not a directory with a package.json, so the parser cannot read its script`;};
  for (let k = 0; k < end; k++) {
    const m = /^(--?[A-Za-z][\w-]*)(?:=(.*))?$/s.exec(a[k]);
    if (!m) {words.push(a[k]); continue;}
    const value = m[2] ?? (PM_VALUE.test(m[1]) && !(m[1] === '-w' && name !== 'npm') ? a[++k] : undefined);
    if (value !== undefined && /[$`]/.test(value) && /^(?:--prefix|--cwd|--dir|-C)$/.test(m[1])) ask = `${name} runs the script of a directory held in a variable, which the parser cannot read`;
    else if (value !== undefined && /^(?:--prefix|--cwd|--dir|-C)$/.test(m[1])) dirs.push(value);
    else if (value !== undefined && name === 'npm' && /^(?:--workspace|-w)$/.test(m[1])) workspace(value);
    else if (name === 'pnpm' && /^(?:-w|--workspace-root)$/.test(m[1])) dirs.push(root);
    else if (/^(?:--workspaces|-ws)$/.test(m[1]) || (name === 'pnpm' && /^(?:--filter|-F|--recursive|-r)$/.test(m[1]))) ask = `${name} runs the script in several packages, which the parser does not resolve`;
  }
  let [sub, ...rest] = words;
  if (name === 'yarn' && sub === 'workspaces') ask = 'yarn runs the script in every workspace, which the parser does not resolve';
  if (name === 'yarn' && sub === 'workspace' && rest[0] !== undefined) {workspace(rest[0]); [sub, ...rest] = rest.slice(1);}
  let script;
  if (/^(?:run|run-script|rum|urn)$/.test(sub ?? '')) script = rest[0];
  else if (/^(?:test|t|tst)$/.test(sub ?? '')) script = 'test';
  else if (/^(?:start|stop|restart)$/.test(sub ?? '')) script = sub;
  else if (name !== 'npm' && sub) script = sub;
  return script ? {npm: script, dirs, ask} : ask ? {opaque: ask} : null;
}
// What bun runs: bun run NAME and a bare bun NAME run the package.json script NAME before a file of that name, and bun run falls back
// to any program on the PATH (bun run rm -rf x), so a name that is neither asks; bun install and its kin run the install lifecycle
// scripts. {operand} is a file to read as a script; null when bun runs nothing from the project (bun test, bun build, bun x).
const BUN_VALUE = /^(?:--cwd|--env-file|--config|-c|--filter|-F|--preload|-r|--require|--import|--define|-d|--loader|-l|--tsconfig-override|--conditions)$/;
const BUN_BUILTIN = /^(?:test|x|repl|link|unlink|pm|outdated|publish|patch|patch-commit|audit|info|why|build|init|create|c|upgrade|feedback|completions|discord|help)$/;
function bunRun(a, current, root) {
  const dirs = []; let k = 0, ask = null;
  const options = () => {
    for (; k < a.length && /^-./.test(a[k]); k++) {
      const m = /^(--?[A-Za-z][\w-]*)(?:=(.*))?$/s.exec(a[k]); if (!m) continue;
      if (/^(?:-e|--eval|-p|--print)$/.test(m[1])) return false; // an inline body, which interpreterBody reads
      const value = m[2] ?? (BUN_VALUE.test(m[1]) ? a[++k] : undefined);
      if (m[1] === '--cwd' && value !== undefined) dirs.push(value);
      if (/^(?:--filter|-F|--workspaces)$/.test(m[1])) ask = 'bun runs the script in the workspaces a filter names, which the parser does not resolve';
    }
    return true;
  };
  if (!options()) return null;
  let sub = a[k++]; const run = sub === 'run';
  if (run) {if (!options()) return null; sub = a[k++];}
  if (sub === undefined) return null;
  if (!run && /^(?:install|i|add|a|remove|rm|update)$/.test(sub)) return {npm: ['install', 'prepare'], dirs, ask};
  if (!run && sub === 'exec') return null; // bun exec runs its script in Bun Shell: bodyOf reads it as a shell command line
  if (!run && BUN_BUILTIN.test(sub)) return null;
  const base = dirs.length ? resolve(current, dirs.at(-1)) : current, found = packageScripts(base, root, sub);
  if (found && (found.has || found.unreadable)) return {npm: sub, dirs, ask};
  if (existsSync(resolve(base, sub))) return {operand: resolve(base, sub)};
  return {opaque: `bun runs ${sub}, which is neither a package.json script nor a file in the project, so it may be any program`};
}
// python -m NAME (also -mNAME, or a flag cluster ending in m): the module name, or undefined when the command runs no module.
function pythonModule(a) {
  for (let k = 0; k < a.length; k++) {
    const x = a[k];
    if (!x.startsWith('-') || x === '-' || x === '--') return undefined;
    if (x.startsWith('--')) {if (x === '--check-hash-based-pycs') k++; continue;}
    for (let j = 1; j < x.length; j++) {
      if (x[j] === 'm') return x.slice(j + 1) || a[k + 1];
      if (x[j] === 'c') return undefined; // an inline body
      if (/[WXQ]/.test(x[j])) {if (j + 1 === x.length) k++; break;}
    }
  }
  return undefined;
}
// The files python -m NAME runs from the working directory, which python puts first on sys.path: each parent imported on the way (its
// __init__.py, or a module of that name, which runs before the import of what follows fails), then NAME.py, or NAME/__init__.py and
// NAME/__main__.py. None there: an installed module, which is not read.
function moduleFiles(mod, current, root) {
  if (!/^\w+(?:\.\w+)*$/.test(mod)) return null;
  const parts = mod.split('.'), leaf = join(current, ...parts), files = [];
  for (let i = 1; i < parts.length; i++) {const p = join(current, ...parts.slice(0, i)); files.push(join(p, '__init__.py'), p + '.py');}
  files.push(leaf + '.py', join(leaf, '__init__.py'), join(leaf, '__main__.py'));
  const list = files.filter(f => {try {return statSync(f).isFile();} catch {return false;}}).map(f => canonicalPath(f)).map(f => within(f, root) ? {file: f, hint: 'py'} : {outside: f});
  return list.length ? {list} : null;
}
// A script file the command runs: {file, hint} for one under the project root, {outside} for one elsewhere, {npm: name} for an npm script,
// {list} for several, {opaque: reason} for a run the parser cannot place, else null.
function scriptTarget(w, language, current, root) {
  const name = exeName(w[0] ?? ''), a = w.slice(1);
  if (/^(?:npm|pnpm|yarn)$/.test(name)) return packageRun(name, a, current, root);
  let operand, hint = null;
  const kind = interpKind(name);
  if (name === 'bun') {const t = bunRun(a, current, root); if (!t?.operand) return t; operand = t.operand; hint = 'js';}
  else if (kind === 'sh') {hint = 'sh'; operand = operandOf(a, /^(?:-o|-O|--rcfile|--init-file)$/, /^-(?:[a-zA-Z]*c[a-zA-Z]*|s)$/);}
  else if (name === 'source' || (w[0] === '.' && w.length > 1)) {hint = language === 'powershell' ? 'ps' : 'sh'; operand = a[0];}
  else if (name === 'deno') {if (a[0] !== 'run') return null; hint = 'js'; operand = operandOf(a.slice(1), /^(?:--import-map|--config|-c|--cert|--lock)$/, /^--(?:eval|help|version)$/);}
  else if (kind === 'js') {
    hint = 'js';
    operand = operandOf(a, /^(?:-r|--require|--import|--loader|--experimental-loader|--env-file|--conditions|-C|--input-type|--title|--stack-size)$/, /^(?:-e|-p|-pe|-ep|--eval|--print|--test|--check|-c|-i|--interactive|-v|--version|-h|--help)(?:=.*)?$/);
  }
  else if (kind === 'py') {
    hint = 'py'; const mod = pythonModule(a);
    if (mod !== undefined) return moduleFiles(mod, current, root);
    operand = operandOf(a, /^-[WXQ]$/, /^-(?:[a-zA-Z]*[cm]|V|-version|-help)$/);
  }
  else if (kind === 'ps') {
    hint = 'ps';
    const f = a.findIndex(x => /^-f(?:ile)?$/i.test(x));
    if (f >= 0) operand = a[f + 1];
    else {operand = operandOf(a, /^-(?:ep|executionpolicy|windowstyle|workingdirectory|wd|configurationname|custompipename|inputformat|outputformat|settingsfile|version)$/i, /^-(?:c|com\w*|e|ec|en\w*|encodedcommand|command)$/i); if (operand && !/\.ps1$/i.test(operand)) operand = undefined;}
  }
  else if (kind === 'other') {hint = 'other'; operand = operandOf(a, /^-[IrMm]$/, /^-[a-zA-Z]*[eEr]$/);}
  else if (/[\/\\]/.test(w[0] ?? '') && !/^-/.test(w[0])) {operand = w[0]; hint = 'direct';}
  else return null;
  if (!operand || operand === '-' || META.test(operand) || /[\x00-\x1f]/.test(operand)) return null;
  const abs = canonicalPath(resolve(current, operand.replace(/\\/g, '/')));
  let stat; try {stat = statSync(abs);} catch {return null;}
  if (!stat.isFile()) return null;
  const inside = within(abs, root);
  if (hint === 'direct') {
    // A program under the root counts as a script only when its name or first bytes say so; any other binary is not read.
    const says = Object.values(SCRIPT_EXT).some(re => re.test(abs)) || shebangOf(abs) !== null;
    if (!says) return null;
    hint = null;
  }
  return inside ? {file: abs, hint} : {outside: abs};
}
function shebangOf(file) {
  let fd; try {
    fd = openSync(file, 'r'); const buf = Buffer.alloc(256), n = readSync(fd, buf, 0, 256, 0);
    const m = /^#!\s*(\S+)(?:[ \t]+(\S+))?/.exec(buf.toString('utf8', 0, n));
    return m ? (exeName(m[1]) === 'env' ? exeName(m[2] ?? '') : exeName(m[1])) : null;
  } catch {return null;} finally {if (fd !== undefined) try {closeSync(fd);} catch {/* ignore */}}
}
function readScript(file) {
  const stat = statSync(file);
  if (stat.size > SCRIPT_LIMIT) throw Error('script too large');
  const bytes = readFileSync(file);
  if (bytes.subarray(0, 8192).includes(0)) throw Error('not text');
  return bytes.toString('utf8').replace(/^\uFEFF/, '');
}
function scriptKind(file, text) {
  const prog = shebangOf(file);
  if (prog) return interpKind(prog) ?? 'sh';
  for (const [kind, re] of Object.entries(SCRIPT_EXT)) if (re.test(file)) return kind;
  return 'sh';
}
function packageScripts(current, root, name) {
  for (let d = current; ; d = dirname(d)) {
    const file = join(d, 'package.json');
    if (existsSync(file)) {
      try {
        const scripts = JSON.parse(readScript(file)).scripts;
        if (scripts && typeof scripts === 'object') return {dir: d, has: typeof scripts[name] === 'string', list: ['pre' + name, name, 'post' + name].map(n => scripts[n]).filter(s => typeof s === 'string')};
      } catch {return {dir: d, list: [], unreadable: true};}
      return {dir: d, list: []};
    }
    if (dirname(d) === d || !within(dirname(d), root)) return null;
  }
}
function scriptSteps(target, current, pending, ctx) {
  if (target.list) return target.list.flatMap(t => scriptSteps(t, current, pending, ctx));
  if (target.opaque) return [opaqueStep(current, target.opaque)];
  if (target.outside) return [factStep(current, [{kind: 'outside-script', op: null, verb: '', mutation: false, value: target.outside, opaque: false, path: target.outside}])];
  if (target.npm) {
    const out = target.ask ? [opaqueStep(current, target.ask)] : [];
    // shortcut: the working directory's package.json is read too when an option names another one, whichever the manager reads; upgrade
    // with each manager's own option order if that ever asks or blocks wrongly.
    for (const dir of new Set([current, ...(target.dirs ?? []).map(d => resolve(current, d))])) for (const name of [].concat(target.npm)) {
      const found = packageScripts(dir, ctx.root, name);
      if (!found) continue;
      if (found.unreadable) {out.push(opaqueStep(current, 'package.json cannot be read, so the npm script it names cannot be judged')); continue;}
      // pre and post scripts run one after another, so only the first starts before anything has run.
      for (const body of found.list) {
        const first = !out.length && ctx.quiet;
        try {out.push(...steps(body, found.dir, 'bash', {...ctx, quiet: first}).map(s => ({...s, pending: s.pending || pending, inner: true})));}
        catch (e) {if (e instanceof ShellParseError) out.push(opaqueStep(current, 'an npm script the parser cannot read')); else throw e;}
      }
    }
    return out;
  }
  let text;
  try {text = readScript(target.file);} catch {return [opaqueStep(current, `the script ${basename(target.file)} cannot be read as text or is larger than 512 KB, so no guard can inspect it`)];}
  const kind = target.hint ?? scriptKind(target.file, text);
  if (kind === 'sh') {
    try {return steps(text, current, 'bash', ctx).map(s => ({...s, pending: s.pending || pending, inner: true}));}
    catch (e) {if (e instanceof ShellParseError) return [opaqueStep(current, `the shell script ${basename(target.file)} cannot be parsed`)]; throw e;}
  }
  return scanSteps(text, kind, current, ctx, false);
}
// A heredoc fed to a shell or an interpreter is its program.
function heredocSteps(w, text, current, pending, ctx) {
  const name = exeName(w[0] ?? ''), kind = interpKind(name);
  if (!kind) return [];
  if (kind === 'sh') {
    if (w.slice(1).some(x => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(x)) || operandOf(w.slice(1), /^(?:-o|-O|--rcfile|--init-file)$/, /^-(?:[a-zA-Z]*c[a-zA-Z]*|s)$/)) return [];
    return bodySteps({text, language: 'bash'}, current, pending, ctx);
  }
  if (kind === 'ps' || w.slice(1).some(x => /^-[a-zA-Z]*[ecp]$|^--(?:eval|print)/.test(x))) return [];
  return scanSteps(text, kind, current, ctx, true);
}

// Walk the commands in order, following `cd`, `export` and simple `name=value` assignments, so every
// later word is judged where it really points. Each step is one command to judge. A subshell, a $( ) or a backtick body
// gives its `cd` and variables back when it closes. `ctx.depth` bounds how many bodies and scripts are followed.
// The shell may be in more than one place: a cd can fail (a missing or unreadable target, a target an earlier command removed), and
// bash then runs the next command after ; || or a newline where it was. So a cd keeps the places it left as a fallback, which joins
// the places again at the first command not joined to the cd by &&; each command is judged in every place. A cd is taken as sure
// only when it is the first thing the line does (`quiet`: nothing before it changed the file system) and its target exists and can
// be entered. A cd that runs in a subshell of its own (piped, sent to the background, or run through env, sudo or another wrapper)
// does not move the shell.
function steps(source, cwd, language, ctx = {}) {
  const depth = ctx.depth ?? 0, root = ctx.root ?? resolve(cwd), ps = language === 'powershell', commands = shellCommands(source, language);
  const bound = new Set([...(ctx.bound ?? []), ...rebound(source, language, commands)]), sub = {root, depth: depth + 1, bound};
  const out = [], vars = {}, exported = [], stack = [];
  let places = [{current: resolve(cwd), pending: '', oldpwd: null, dirs: []}], fallback = [], quiet = ctx.quiet ?? true;
  const key = x => ps ? x.toLowerCase() : x;
  const remember = x => {vars[x.slice(0, x.indexOf('='))] = x.slice(x.indexOf('=') + 1);};
  let before = null;
  for (const segment of commands) {
    // The command a pipe feeds this one from (`feed` on its steps): the command right before it, when a | joins them. After a subshell's
    // close, or for a command inside a subshell, there is none: what reaches the pipe is more than one command's output.
    const feeder = segment.piped && before && !before.marker && before.term === '|' ? before : null; before = segment;
    if (segment.marker === 'call') {out.push(opaqueStep(places[0].current, 'a call-operator target the parser cannot resolve')); continue;}
    if (segment.marker === 'open') {stack.push({places, fallback, vars: {...vars}, exported: [...exported]}); continue;}
    if (segment.marker === 'close') {
      const saved = stack.pop();
      if (saved) {({places, fallback} = saved); for (const k of Object.keys(vars)) delete vars[k]; Object.assign(vars, saved.vars); exported.length = 0; exported.push(...saved.exported);}
      continue;
    }
    if (!segment.and) {places = mergePlaces([...places, ...fallback], root); fallback = [];}
    const subst = x => x.replace(/\$(?:\{(\w+)\}|(\w+))/g, (m, a, b) => vars[key(a ?? b)] ?? m);
    const words = expandWrapperStrings(segment.words).map(subst);
    if (ps) {
      // $env:NAME = value sets an environment variable for the programs that follow, as export does in bash.
      const env = /^\$(?:\{env:(\w+)\}|env:(\w+))(?:=([^]*))?$/i.exec(segment.words[0] ?? ''), set = env && (env[3] !== undefined ? [subst(env[3]), ...words.slice(1)] : segment.words[1] === '=' ? words.slice(2) : null);
      if (set) exported.push((env[1] ?? env[2]).toUpperCase() + '=' + set.join(' '));
      // $name = value (spaced or glued): one literal value is remembered; any other value is forgotten, and the words after the = are
      // code PowerShell runs ($null = [IO.File]::Delete(...), $x = Remove-Item docs), judged next as a command of their own. A statement
      // longer than one value word is still judged whole too, as before, so a protected name in it reaches the net ($f = Get-Item x).
      const spaced = /^\$(\w+)$/.exec(segment.words[0] ?? ''), glued = /^\$(\w+)=(.*)$/s.exec(segment.words[0] ?? '');
      const assign = spaced && segment.words[1] === '=' ? [spaced[1], words.slice(2)] : glued ? [glued[1], [subst(glued[2]), ...words.slice(1)].filter(x => x !== '')] : null;
      if (assign) {
        const [name, value] = assign;
        if (value.length === 1 && !/[$`(]/.test(value[0])) {vars[key(name)] = value[0]; continue;}
        delete vars[key(name)];
        if (value.length) commands.splice(commands.indexOf(segment) + 1, 0, {...segment, words: value, and: true});
        if (value.length < 2) continue;
      }
    }
    const at = executable(words), prefix = words.slice(0, at); let w = words.slice(at);
    if (!w.length) {prefix.filter(x => ASSIGNMENT.test(x)).forEach(remember); exported.push(...prefix.filter(x => INHERITED.test(x))); continue;}
    // A command the walk consumes (a declaration, an export, a cd) still opens its redirections, where the shell is before it runs:
    // they are judged as a step of their own.
    const redirections = () => {
      // A bare >& takes the next word too: a file it writes, or the descriptor it copies.
      const r = []; for (let k = 1; k < w.length; k++) {const m = REDIRECT.exec(w[k]); if (m) {r.push(w[k]); if ((!m[2] || (m[1] === '>' && m[2] === '&')) && w[k + 1] !== undefined) r.push(w[++k]);}}
      if (r.length) for (const {current, pending} of new Map(places.map(p => [p.current + '\0' + p.pending, p])).values())
        out.push({w: [w[0], ...r], prefix, current, pending, depth, language, bound, exported: [...exported], piped: segment.piped, opaque: segment.opaque});
    };
    // readonly and local assign as declare does (a name that steers a path, TMPDIR among them, is then read from its value).
    const declare = /^(?:declare|typeset|readonly|local)$/.test(w[0]);
    if (/^export$/i.test(w[0]) || declare) {
      redirections();
      const exporting = !declare || w.slice(1).some(f => /^-[a-zA-Z]*x/.test(f));
      for (const x of w.slice(1).filter(x => ASSIGNMENT.test(x))) {if (exporting || INHERITED.test(x)) exported.push(x); remember(x);}
      continue;
    }
    if (ps ? PS_CD.test(w[0]) : BASH_CD.test(w[0])) {
      redirections();
      // An option of command or time (command -p cd x) runs cd in this shell too.
      const wrapped = prefix.some(x => !ASSIGNMENT.test(x) && !KEYWORD.test(x) && !/^(?:command|builtin)$/.test(x) && !x.startsWith('-'));
      // A cd inside a subshell that a pipe feeds (`fed`) moves that subshell, which the open and close markers scope.
      if (wrapped || segment.term === '&' || (!ps && ((segment.piped && !segment.fed) || segment.term === '|'))) continue;
      const moves = places.map(p => moveDirectory(p, w, ps, language, root, bound));
      if (!(quiet && moves.every(m => m.sure))) fallback = mergePlaces([...fallback, ...places], root);
      places = mergePlaces(moves.flatMap(m => m.places), root);
      continue;
    }
    // Bodies and scripts this command runs see whether anything ran before it.
    const inner = {...sub, quiet}; quiet = false;
    if (ps) {
      // The call operator and dot-sourcing run the command a variable names: a literal one is substituted above, the rest asks.
      const raw = segment.words.slice(executable(segment.words)), dotted = raw[0] === '.' && /^\$/.test(raw[1] ?? ''), here = places[0].current;
      if (segment.call || dotted) {
        const target = dotted ? w[1] : w[0];
        if (/^\$/.test(raw[dotted ? 1 : 0] ?? '') && /^\$/.test(target ?? '')) out.push(opaqueStep(here, 'a call-operator target held in a variable the parser cannot resolve'));
        else if (segment.call && /^[(@]/.test(raw[0] ?? '')) out.push(opaqueStep(here, 'a call-operator target the parser cannot resolve'));
        else if (dotted && target !== undefined) w = w.slice(1);
        if (/^\$/.test(raw[dotted ? 1 : 0] ?? '') && /\s/.test(w[0] ?? '')) {try {w = [...shellCommands(w[0], 'powershell').flatMap(c => c.words), ...w.slice(1)];} catch {/* keep the word */}}
      }
      if (/^(?:start-process|start|saps)$/i.test(w[0] ?? '')) {
        const program = w.slice(1).find((x, k, all) => !x.startsWith('-') && !/^-(?:argumentlist|workingdirectory|verb|windowstyle)$/i.test(all[k - 1] ?? ''));
        if (program !== undefined && /^\$/.test(program)) out.push(opaqueStep(here, 'a Start-Process target held in a variable the parser cannot resolve'));
      }
    }
    for (const {current, pending} of new Map(places.map(p => [p.current + '\0' + p.pending, p])).values()) {
      out.push({w, prefix, current, pending, depth, language, bound, exported: [...exported], piped: segment.piped, opaque: segment.opaque, xargs: prefix.some(x => exeName(x) === 'xargs'), xargsFile: prefix.some(x => /^(?:-a.*|--arg-file(?:=.*)?)$/.test(x)), heredoc: segment.heredocText !== undefined, seg: segment, feed: feeder});
      const body = bodyOf(w); if (body) out.push(...bodySteps(body, current, pending, inner));
      const name = exeName(w[0] ?? '');
      if (name === 'git') out.push(...gitStringSteps(w, [...exported, ...prefix.filter(x => ASSIGNMENT.test(x))], current, inner));
      if (PS_NAME.test(name)) {
        const value = encodedValue(w.slice(1)), text = value === undefined ? null : decodeEncoded(value);
        if (text !== null && depth < 3) {
          try {out.push(...steps(text, current, 'powershell', inner).map(s => ({...s, pending: s.pending || pending, inner: true})), ...scanSteps(text, 'ps', current, inner, false));}
          catch (e) {if (e instanceof ShellParseError) out.push(opaqueStep(current, 'a decoded PowerShell command the parser cannot read')); else throw e;}
        }
      }
      const inline = interpreterBody(w); if (inline) out.push(...scanSteps(inline.text, inline.kind, current, inner, true));
      if (segment.heredocText !== undefined) out.push(...heredocSteps(w, segment.heredocText, current, pending, inner));
      if (depth < 2) {const script = scriptTarget(w, language, current, root); if (script) out.push(...scriptSteps(script, current, pending, inner));}
    }
  }
  // A [IO.File]:: or [IO.Directory]:: call anywhere in a PowerShell line (after =, in a pipeline, in a script block) is judged by its
  // literal targets, as in a .ps1 file; its first word gives no verb the walk above can model.
  if (ps) out.push(...scanSteps(source, 'ps', resolve(cwd), {root}, false, true));
  return out;
}
// A parsed git option or environment variable that points core.hooksPath somewhere else, or swaps the global or system config file
// that could set it: GIT_CONFIG_GLOBAL, GIT_CONFIG_SYSTEM and GIT_CONFIG_NOSYSTEM, and the home variables (INHERITED) that choose
// ~/.gitconfig and $XDG_CONFIG_HOME/git/config.
export const overridesHooksPath = op =>
  op.config.some(c => /^core\.hookspath\b/i.test(c)) ||
  op.env.some(e => /^GIT_CONFIG_KEY_\d+=core\.hookspath$/i.test(e) || /^GIT_CONFIG_VALUE_\d+=[^]*hookspath/i.test(e) || /^GIT_CONFIG_PARAMETERS=[^]*core\.hookspath/i.test(e)
    || /^GIT_CONFIG_(?:GLOBAL|SYSTEM|NOSYSTEM)=/i.test(e) || INHERITED.test(e));
// GIT_DIR or --git-dir pointed anywhere but the project's own .git, or GIT_COMMON_DIR pointed anywhere but it, makes git read another
// repository's config, aliases and hooks.
export const overridesGitDir = (op, root) => [...op.env.filter(e => /^GIT_(?:DIR|COMMON_DIR)=/.test(e)).map(e => e.slice(e.indexOf('=') + 1)), ...op.gitDir === undefined ? [] : [op.gitDir]].some(value => {
  if (!value || /[$`]/.test(value)) return true;
  return lc(canonicalPath(resolve(op.cwd, value.replace(/\\/g, '/')))) !== lc(canonicalPath(join(resolve(root), '.git')));
});
// Git aliases come from the repository's config and the user's config files (read directly, never through git). Git ignores an alias
// that names one of its commands (matched by exact case, as git matches them), so a config-file alias of that name is skipped. The list
// is what git 2.56 prints for git --list-cmds=builtins,main, every key of GIT_RUNS_OPTION among them, less the commands only some installs
// have (git-gui's, contrib's subtree, send-email, and Git for Windows' credential-wincred and update): where one is missing, git runs an
// alias of its name, so that alias is followed.
// shortcut: an older git that lacks a newer command here (repo, history, last-modified) runs an alias of that name, which is not followed;
// upgrade path is to read the list from the git that runs.
const GIT_BUILTIN = new Set(['add', 'am', 'annotate', 'apply', 'archive', 'backfill', 'bisect', 'blame', 'branch', 'bugreport', 'bundle', 'cat-file', 'check-attr', 'check-ignore',
  'check-mailmap', 'check-ref-format', 'checkout', 'checkout--worker', 'checkout-index', 'cherry', 'cherry-pick', 'clean', 'clone', 'column', 'commit', 'commit-graph', 'commit-tree',
  'config', 'count-objects', 'credential', 'credential-cache', 'credential-cache--daemon', 'credential-store', 'daemon', 'describe', 'diagnose', 'diff', 'diff-files', 'diff-index',
  'diff-pairs', 'diff-tree', 'difftool', 'difftool--helper', 'fast-export', 'fast-import', 'fetch', 'fetch-pack', 'filter-branch', 'fmt-merge-msg', 'for-each-ref', 'for-each-repo',
  'format-patch', 'format-rev', 'fsck', 'fsck-objects', 'fsmonitor--daemon', 'gc', 'get-tar-commit-id', 'grep', 'hash-object', 'help', 'history', 'hook', 'http-backend', 'http-fetch',
  'http-push', 'imap-send', 'index-pack', 'init', 'init-db', 'interpret-trailers', 'last-modified', 'log', 'ls-files', 'ls-remote', 'ls-tree', 'mailinfo', 'mailsplit', 'maintenance',
  'merge', 'merge-base', 'merge-file', 'merge-index', 'merge-octopus', 'merge-one-file', 'merge-ours', 'merge-recursive', 'merge-recursive-ours', 'merge-recursive-theirs',
  'merge-resolve', 'merge-subtree', 'merge-tree', 'mergetool', 'mktag', 'mktree', 'multi-pack-index', 'mv', 'name-rev', 'notes', 'pack-objects', 'pack-redundant', 'pack-refs',
  'patch-id', 'pickaxe', 'prune', 'prune-packed', 'pull', 'push', 'quiltimport', 'range-diff', 'read-tree', 'rebase', 'receive-pack', 'reflog', 'refs', 'remote', 'remote-ext',
  'remote-fd', 'remote-ftp', 'remote-ftps', 'remote-http', 'remote-https', 'repack', 'replace', 'replay', 'repo', 'request-pull', 'rerere', 'reset', 'restore', 'rev-list', 'rev-parse',
  'revert', 'rm', 'send-pack', 'sh-i18n--envsubst', 'shortlog', 'show', 'show-branch', 'show-index', 'show-ref', 'sparse-checkout', 'stage', 'stash', 'status', 'stripspace',
  'submodule', 'submodule--helper', 'survey', 'switch', 'symbolic-ref', 'tag', 'unpack-file', 'unpack-objects', 'update-index', 'update-ref', 'update-server-info', 'upload-archive',
  'upload-archive--writer', 'upload-pack', 'url-parse', 'var', 'verify-commit', 'verify-pack', 'verify-tag', 'version', 'web--browse', 'whatchanged', 'worktree', 'write-tree']);
function unquoteGit(raw) {
  let out = '', quoted = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === '\\' && i + 1 < raw.length) {const n = raw[++i]; out += n === 'n' ? '\n' : n === 't' ? '\t' : n === 'b' ? '\b' : n; continue;}
    if (c === '"') {quoted = !quoted; continue;}
    if (!quoted && (c === '#' || c === ';')) break;
    out += c;
  }
  return out.trim();
}
// `include` reads the aliases of a file an [include] or [includeIf] path names; they take effect where the include stands, as in git.
export function parseGitAliases(text, include = null) {
  const out = {}; let section = ''; const lines = text.replace(/\r/g, '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].trim();
    if (!line || line[0] === '#' || line[0] === ';') continue;
    const header = /^\[\s*([^\s\]"]+)(?:\s+"(?:[^"\\]|\\.)*")?\s*\](.*)$/.exec(line);
    if (header) {section = header[1].toLowerCase(); line = header[2].trim(); if (!line) continue;}
    if (section !== 'alias' && !(include && /^include(?:if)?$/.test(section))) continue;
    while (line.endsWith('\\') && i + 1 < lines.length) line = line.slice(0, -1) + lines[++i].trim();
    const kv = /^([A-Za-z][\w-]*)\s*=\s*(.*)$/.exec(line);
    if (!kv) continue;
    // ponytail: an includeIf is followed whatever its condition, so an alias it holds is judged even where git would not apply it.
    if (section === 'alias') out[kv[1].toLowerCase()] = unquoteGit(kv[2]);
    else if (kv[1].toLowerCase() === 'path') Object.assign(out, include(unquoteGit(kv[2])));
  }
  return out;
}
const gitHome = () => process.env.HOME || process.env.USERPROFILE || homedir();
// ponytail: one include level, as the alias expansion is one level. A relative path is read from the including file's directory, ~/ from home.
function readAliases(file, nested = false) {
  try {
    if (statSync(file).size > 1048576) return {};
    const included = path => readAliases(/^~[\/\\]/.test(path) ? join(gitHome(), path.slice(2)) : resolve(dirname(file), path), true);
    return parseGitAliases(readFileSync(file, 'utf8'), nested ? null : included);
  } catch {return {};}
}
// The repository config that applies to `directory`: the nearest .git directory (or the gitdir a .git file names, with its common dir).
function repoConfig(directory) {
  for (let d = directory; ; d = dirname(d)) {
    try {
      const dot = join(d, '.git'), stat = statSync(dot);
      let gitdir = stat.isDirectory() ? dot : /^gitdir:\s*(.+)$/m.exec(readFileSync(dot, 'utf8'))?.[1].trim();
      if (!gitdir) return null;
      gitdir = resolve(d, gitdir);
      try {gitdir = resolve(gitdir, readFileSync(join(gitdir, 'commondir'), 'utf8').trim());} catch {/* not a linked worktree */}
      return join(gitdir, 'config');
    } catch {/* keep climbing */}
    if (dirname(d) === d) return null;
  }
}
// The remote and merge keys of [branch "name"] in the repository config, or null.
export function branchTracking(directory, branch) {
  const file = repoConfig(directory); if (!file) return null;
  let text; try {text = readFileSync(file, 'utf8');} catch {return null;}
  let inBranch = false; const out = {};
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    const line = raw.trim(), header = /^\[\s*([^\s\]"]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\]/.exec(line);
    if (header) {inBranch = header[1].toLowerCase() === 'branch' && header[2] === branch; continue;}
    const kv = inBranch && /^(remote|merge)\s*=\s*(.*)$/i.exec(line);
    if (kv) out[kv[1].toLowerCase()] = unquoteGit(kv[2]);
  }
  return out.remote && out.merge ? out : null;
}
// The definitions of alias.<name> in the config files git reads, in its order (the XDG file, ~/.gitconfig, then the repository's); each
// file gives its last one.
function configAliases(directory, name) {
  const home = gitHome(), xdg = process.env.XDG_CONFIG_HOME || join(home, '.config'), out = [];
  for (const file of [join(xdg, 'git', 'config'), join(home, '.gitconfig'), repoConfig(directory)]) {
    if (!file) continue;
    const aliases = readAliases(file); if (Object.hasOwn(aliases, name)) out.push(aliases[name]);
  }
  return out;
}
const GIT_FLAG = /^(?:-p|-P|--paginate|--no-pager|--exec-path(?:=.*)?|--html-path|--man-path|--info-path|--bare|--no-replace-objects|--literal-pathspecs|--glob-pathspecs|--noglob-pathspecs|--icase-pathspecs|--no-optional-locks|--no-lazy-fetch|--namespace=.*|--super-prefix=.*)$/;
const GIT_VALUE = /^(?:--namespace|--super-prefix)$/;
const envValue = (env, name) => env.findLast(e => e.startsWith(name + '='))?.slice(name.length + 1);
const gitEnv = step => [...step.exported, ...step.prefix.filter(x => ASSIGNMENT.test(x))];
// Skip git's global options. `i` is the index of the subcommand, which still starts with `-` when the option is one this list does not
// know. The last --git-dir and --work-tree are kept, as git keeps them. --config-env=<key>=<variable> gives <key> the value of that
// environment variable (git splits at the last =); one the command does not set comes from an environment the parser cannot see, so
// the value is spelled $<variable> and `opaque` says why the command asks.
function gitInvocation(w, directory, env = []) {
  const config = [], opaque = []; let i = 1, gitDir, workTree, m;
  for (; i < w.length; i++) {
    const v = w[i];
    if (v === '-C') {if (!w[i + 1]) throw new ShellParseError('Missing Git directory'); directory = resolve(directory, w[++i]);}
    else if (v === '-c') {if (!w[++i]) throw new ShellParseError('Missing Git option'); config.push(w[i]);}
    else if (v === '--config-env' || v.startsWith('--config-env=')) {
      const spec = v === '--config-env' ? w[++i] : v.slice(13), at = spec ? spec.lastIndexOf('=') : -1;
      if (!spec) throw new ShellParseError('Missing Git option');
      const key = spec.slice(0, at), value = at > 0 ? envValue(env, spec.slice(at + 1)) : undefined;
      if (at > 0 && value === undefined) opaque.push('git --config-env sets ' + key + ' from an environment variable the command does not set, so its value cannot be read');
      config.push(at > 0 ? key + '=' + (value ?? '$' + spec.slice(at + 1)) : spec);
    }
    else if ((m = /^--(git-dir|work-tree)(?:=([^]*))?$/.exec(v))) {
      const value = m[2] ?? w[++i]; if (value === undefined) throw new ShellParseError('Missing Git option');
      if (m[1] === 'git-dir') gitDir = value; else workTree = value;
    }
    else if (GIT_VALUE.test(v)) {if (!w[++i]) throw new ShellParseError('Missing Git option');}
    else if (/^-C.+/.test(v)) directory = resolve(directory, v.slice(2));
    else if (/^-c.+/.test(v)) config.push(v.slice(2));
    else if (GIT_FLAG.test(v)) continue;
    else break;
  }
  return {i, directory, config, opaque, gitDir, workTree};
}
// The config the environment gives git, as -c does: each GIT_CONFIG_KEY_<n> with its GIT_CONFIG_VALUE_<n> (whatever GIT_CONFIG_COUNT
// says, so none is missed), then GIT_CONFIG_PARAMETERS read as git reads it. A GIT_CONFIG_PARAMETERS git would reject asks.
function envConfig(env, opaque) {
  const out = [];
  for (const e of env) {
    const m = /^GIT_CONFIG_KEY_(\d+)=(.*)$/s.exec(e), v = m && envValue(env, 'GIT_CONFIG_VALUE_' + m[1]);
    if (m && v !== undefined) out.push(m[2] + '=' + v);
  }
  const parameters = envValue(env, 'GIT_CONFIG_PARAMETERS');
  if (parameters !== undefined) {
    const entries = configParameters(parameters);
    if (entries) out.push(...entries); else opaque.push('GIT_CONFIG_PARAMETERS is in a form git rejects or the parser cannot read');
  }
  return out;
}
// GIT_CONFIG_PARAMETERS as git reads it (parse_config_env_list in config.c, sq_dequote_step in quote.c): entries separated by blanks,
// each 'key=value', 'key'='value' or 'key'= (an implicit true), where every part is a run of single-quoted text that '\'' and '\!' join
// with a quote or a !. Returns the entries as key=value, or null where git stops with "bogus format".
function configParameters(text) {
  const out = [], blank = c => /^[ \t\n\v\f\r]$/.test(c ?? ''); let i = 0;
  const quoted = () => {
    if (text[i] !== "'") return null;
    let s = '';
    for (i++; i < text.length;) {
      const c = text[i++];
      if (c !== "'") {s += c; continue;}
      if (text[i] === '\\' && (text[i + 1] === "'" || text[i + 1] === '!') && text[i + 2] === "'") {s += text[i + 1]; i += 3; continue;}
      return s;
    }
    return null;
  };
  while (i < text.length) {
    const key = quoted(); if (key === null) return null;
    if (i >= text.length || blank(text[i])) out.push(key);
    else if (text[i] !== '=') return null;
    else if (text[++i] === "'") {const value = quoted(); if (value === null || (i < text.length && !blank(text[i]))) return null; out.push(key + '=' + value);}
    else if (i >= text.length || blank(text[i])) out.push(key);
    else return null;
    while (blank(text[i])) i++;
  }
  return out;
}
// The git command a command line reaches: its invocation, where it reads pathspecs (gitPlaces), and every subcommand it may run once its
// aliases are expanded (expandAlias).
function resolveGit(w, directory, env = []) {
  const inv = gitInvocation(w, directory, env);
  inv.config.unshift(...envConfig(env, inv.opaque)); // git applies the environment's config before -c and --config-env
  Object.assign(inv, gitPlaces(inv, env));
  return {inv, resolutions: inv.i < w.length ? expandAlias(w[inv.i], w.slice(inv.i + 1), inv) : []};
}
// What git runs for a subcommand, as {sub, rest}, {shell} for a shell alias (!...) or {unknown: why}. Every name is judged as typed:
// git runs a command of that name before it looks at aliases, a builtin or a git-NAME program on the PATH that no list here can hold. A
// builtin's config-file alias, which git ignores, is skipped; one given on the command line is judged as well. Any other name is looked up
// as an alias, by any case, and the expansion is looked up again until it reaches a command, since git follows chained aliases and stops
// with an error at a loop.
// Git uses the last definition of an alias; here every definition, from the config files and from the command line, is followed, so
// neither the order of those scopes nor GIT_CONFIG_COUNT can hide the one that runs. A command-line value holding $ or a backtick is
// expanded by the shell before git reads it, so what git runs is unknown.
// ponytail: past 16 levels or 32 expansions the rest is unknown and asks; no real set of aliases comes near either.
function expandAlias(sub, rest, inv) {
  const out = [];
  const walk = (name, args, seen) => {
    const key = name.toLowerCase(), builtin = GIT_BUILTIN.has(name), skip = name.startsWith('-') || seen.includes(key);
    const defs = skip ? [] : [
      ...inv.config.flatMap(c => {const m = /^alias\.([^=]+)=([^]*)$/i.exec(c); return m && m[1].toLowerCase() === key ? [{value: m[2], line: true}] : [];}),
      ...builtin ? [] : configAliases(inv.directory, key).map(value => ({value, line: false}))];
    out.push({sub: name, rest: args});
    for (const {value, line} of defs) {
      if (out.length >= 32 || seen.length >= 16) {out.push({sub: name, rest: args, unknown: 'a chain of git aliases longer than the parser follows'}); return;}
      if (value.startsWith('!')) out.push({sub: name, rest: args, shell: {name, body: value.slice(1), fromConfig: !line}});
      else if (line && /[$`]/.test(value)) out.push({sub: name, rest: args, unknown: 'the git alias "' + name + '" is given a value the shell expands first, so what git runs cannot be read'});
      else {
        const words = shellCommands(value, 'bash').find(c => c.words.length)?.words ?? [];
        if (words.length) walk(words[0], [...words.slice(1), ...args], [...seen, key]); else out.push({sub: name, rest: args});
      }
    }
  };
  walk(sub, rest, []);
  return out;
}
// Where git reads pathspecs, writes the files its options name and runs command strings. --work-tree or GIT_WORK_TREE names the work
// tree, and --git-dir or GIT_DIR with neither makes the directory git runs in the top of one. A pathspec is read from the directory git
// runs in when that is inside the work tree, and from the top of the work tree otherwise. `shifted` marks a work tree other than the
// repository's own, where every tracked path lands somewhere else and the files there look untracked; `unplaced` one the parser cannot read.
function gitPlaces(inv, env) {
  const own = gitTop(inv.directory) ?? inv.directory;
  let named = inv.workTree ?? envValue(env, 'GIT_WORK_TREE');
  if (named === undefined && (inv.gitDir ?? envValue(env, 'GIT_DIR')) !== undefined) named = '.';
  if (named === undefined) return {base: inv.directory, top: own, shifted: false};
  if (!named || /[$`]/.test(named)) return {base: inv.directory, top: own, shifted: true, unplaced: true};
  const top = resolve(inv.directory, named.replace(/\\/g, '/')), rel = relative(top, inv.directory);
  const inside = rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel));
  return {base: inside ? inv.directory : top, top, shifted: lc(canonicalPath(top)) !== lc(canonicalPath(own))};
}
// The top of the repository a directory is in: the nearest directory, from it upward, that holds a .git.
function gitTop(directory) {
  for (let d = resolve(directory); ; d = dirname(d)) {
    if (existsSync(join(d, '.git'))) return d;
    if (dirname(d) === d) return null;
  }
}
// Command strings git hands to the shell: an editor, a pager, an ssh, proxy or askpass program, an external diff, a filter, textconv or
// merge driver, an fsmonitor hook, a credential helper, a hook or trailer command, an upload or receive pack, rebase --exec, bisect run,
// and the value git config stores under one of those keys for a later git command to run. Each is judged as a command line run from the
// top of the work tree. A stored one runs later, from a git command that shows none of it, so storing one asks as well (git config, and
// clone -c or --config, which write the new repository's config); so does hook.NAME.event, which hands a stored hook an event to run on,
// and a key the parser cannot read. submodule foreach runs its command in every submodule, places the parser does not follow, so it asks.
const GIT_RUNS_ENV = /^(?:GIT_EDITOR|GIT_SEQUENCE_EDITOR|VISUAL|EDITOR|GIT_PAGER|PAGER|GIT_SSH_COMMAND|GIT_SSH|GIT_EXTERNAL_DIFF|GIT_PROXY_COMMAND|GIT_ASKPASS|SSH_ASKPASS)=/i;
const GIT_RUNS_KEY = /^(?:core\.(?:editor|pager|fsmonitor|sshcommand|askpass|gitproxy|alternaterefscommand)|sequence\.editor|pager\.[^=]+|interactive\.difffilter|diff\.external|diff\.[^=]+\.(?:command|textconv)|filter\.[^=]+\.(?:clean|smudge|process)|merge\.[^=]+\.driver|(?:diff|merge)tool\.[^=]+\.cmd|credential(?:\.[^=]+)?\.helper|gpg(?:\.[^=]+)?\.program|gpg\.ssh\.defaultkeycommand|sendemail\.(?:sendmailcmd|tocmd|cccmd|smtpserver)|hook\.[^=]+\.command|trailer\.[^=]+\.(?:cmd|command)|remote\.[^=]+\.(?:uploadpack|receivepack)|submodule\.[^=]+\.update)$/i;
const storesRun = key => GIT_RUNS_KEY.test(key) || /^hook\.[^=]+\.event$/i.test(key) || /[$`]/.test(key);
// ls-remote also takes a hidden --exec, and fetch-pack and send-pack their own --upload-pack, --receive-pack and --exec (git 2.56 runs each).
const GIT_RUNS_OPTION = {rebase: ['x', 'exec'], difftool: ['x', 'extcmd'], fetch: ['upload-pack'], pull: ['upload-pack'], 'ls-remote': ['upload-pack', 'exec'], clone: ['u', 'upload-pack'],
  push: ['receive-pack', 'exec'], archive: ['exec'], 'fetch-pack': ['upload-pack', 'exec'], 'send-pack': ['receive-pack', 'exec']};
function gitStringSteps(w, env, current, ctx) {
  // The git command's own step reports what cannot be parsed.
  let git; try {git = resolveGit(w, current, env);} catch (e) {if (e instanceof ShellParseError) return []; throw e;}
  const out = [], strings = env.filter(e => GIT_RUNS_ENV.test(e)).map(e => e.slice(e.indexOf('=') + 1));
  const stored = (key, value) => {if (GIT_RUNS_KEY.test(key)) strings.push(/\.helper$/i.test(key) ? value.replace(/^!/, '') : value);};
  const store = (key, value) => {stored(key, value); if (storesRun(key)) out.push(opaqueStep(current, 'git config stores a command that a later git command runs, where no guard sees it'));};
  for (const c of git.inv.config) {const at = c.indexOf('='); if (at > 0) stored(c.slice(0, at), c.slice(at + 1));}
  for (const {sub, rest} of git.resolutions) {
    if (GIT_RUNS_OPTION[sub]) strings.push(...gitOptionValues(rest, GIT_RUNS_OPTION[sub]));
    if (sub === 'bisect' && rest[0] === 'run') strings.push(rest.slice(1).map(x => "'" + x.replace(/'/g, "'\\''") + "'").join(' '));
    if (sub === 'submodule' && rest.includes('foreach')) out.push(unparsedStep(current, ''));
    if (sub === 'config') for (const [key, value] of configSets(rest)) store(key, value);
    if (sub === 'clone') for (const c of gitOptionValues(rest, ['c', 'config'])) {const at = c.indexOf('='); if (at > 0) store(c.slice(0, at), c.slice(at + 1));}
  }
  for (const text of strings) if (text.trim()) out.push(...shellStringSteps(text, git.inv.top, ctx));
  return out;
}
// A command string run through the shell, judged like a command line run from `current`. One holding a variable or a substitution, one
// nested too deep and one that cannot be parsed are an unparsed step, which asks.
function shellStringSteps(text, current, ctx) {
  if (/[$`]/.test(text) || (ctx.depth ?? 0) > 2) return [unparsedStep(current, '')];
  try {return steps(text, current, 'bash', ctx).map(s => ({...s, inner: true}));}
  catch (e) {if (e instanceof ShellParseError) return [unparsedStep(current, '')]; throw e;}
}
// The values a git command's options give, for the option names in `names` (a one-letter name is a short option): --name=VALUE,
// --name VALUE and any prefix of the name, one letter included (--e=CMD), since parse-options takes a unique prefix and which prefix is
// unique differs between subcommands and git versions; -xVALUE and -x VALUE, also at the end of a cluster of short options (rebase -ix CMD).
function gitOptionValues(args, names) {
  const out = [];
  for (let k = 0; k < args.length && args[k] !== '--'; k++) {
    const a = args[k], long = /^--([^=]+)(?:=([^]*))?$/.exec(a);
    if (long) {if (names.some(n => n.length > 1 && abbreviates(long[1], n, 1))) {const v = long[2] ?? args[++k]; if (v !== undefined) out.push(v);} continue;}
    const at = /^-[^-]/.test(a) ? [...a.slice(1)].findIndex(c => names.includes(c)) : -1;
    if (at >= 0) {const v = a.slice(at + 2) || args[++k]; if (v !== undefined) out.push(v);}
  }
  return out;
}
// What git config [set] [options] NAME VALUE may store, as [NAME, VALUE] pairs: every word that is no option, with the word after it, so
// no option, however git abbreviates it (--fil FILE), can shift which word is the value. None for the get, list, unset, rename-section,
// remove-section and edit subcommands. A read flag (--get, -l, --unset) settles nothing: it may be the value of an option that takes one
// (--comment --get, -f -l), or stand after the first other word, where git config has stopped reading options (NAME VALUE --get).
function configSets(rest) {
  if (/^(?:get|list|unset|rename-section|remove-section|edit)$/.test(rest[0] ?? '')) return [];
  return rest.flatMap((a, j) => !a.startsWith('-') && rest[j + 1] !== undefined ? [[a, rest[j + 1]]] : []);
}
export function gitOperations(source, cwd = process.cwd(), language = 'bash', root = undefined) {
  const result = [];
  for (const step of steps(source, cwd, language, root ? {root: resolve(root)} : {})) {
    const w = step.w;
    if (!/^(?:git|git\.exe)$/i.test(basename(w[0] || '').replace(/\\/g, '/'))) continue;
    const env = gitEnv(step);
    // A command line a scan assembled from literals is a fragment: one git cannot parse is skipped, not an error.
    let resolved; try {resolved = resolveGit(w, step.current, env);} catch (e) {if (step.fragment && e instanceof ShellParseError) continue; throw e;}
    const {inv: {directory, config, gitDir}, resolutions} = resolved;
    // Every subcommand the aliases may reach is an operation of its own.
    for (const {sub, rest, shell} of resolutions) {
      // A shell alias given with -c is parsed here; one from a config file is an opaque fact in shellPathFacts.
      if (shell) {if (!shell.fromConfig) result.push(...gitOperations(shell.body, directory, 'bash', root)); continue;}
      const subcommand = sub;
      // git clean's options are spelled one per word, as git reads them, so the checks that read flags see what git does.
      const args = subcommand === 'clean' ? cleanArgs(rest).words : rest, flags = [], messages = []; let messageFile, m;
      for (let k = 0; k < args.length; k++) {
        const a = args[k];
        if (subcommand === 'commit' && a === '--message') {if (args[k + 1] !== undefined) messages.push(args[++k]);}
        else if (subcommand === 'commit' && (m = /^-([a-zA-Z]*?)m(.*)$/.exec(a))) {
          if (m[1]) flags.push('-' + m[1]);
          if (m[2]) messages.push(m[2]); else if (args[k + 1] !== undefined) messages.push(args[++k]);
        }
        else if (subcommand === 'commit' && a.startsWith('--message=')) messages.push(a.slice(10));
        else if (subcommand === 'commit' && (a === '-F' || a === '--file')) messageFile = args[++k];
        else if (subcommand === 'commit' && a.startsWith('--file=')) messageFile = a.slice(7);
        else flags.push(a);
      }
      result.push({subcommand, args, flags, messages, messageFile, env, config, gitDir, cwd: directory, opaque: step.opaque});
    }
  }
  return result;
}
// An operand as Windows reads it: a \\?\ or \\.\ prefix before a drive dropped; an MSYS /c/ drive spelled as C:/ in bash only (in
// PowerShell a leading / is the root of the current drive); an NTFS alternate data stream (name:stream) cut from the last segment
// only; and the trailing dots and spaces Windows drops from each segment removed (DECISIONS.md. is DECISIONS.md). `unplaced` is
// true for a spelling that names no place the parser can judge: a colon in an earlier segment (zz:/.., a PowerShell drive or
// provider path), a name ending in a colon (zz:), or a device path with no drive.
function windowsSpelling(value, language) {
  let v = value.replace(/^[\/\\]{2}[?.][\/\\](?=[a-zA-Z]:(?:[\/\\]|$))/, '');
  if (language !== 'powershell') v = v.replace(/^\/([a-zA-Z])(?=\/|$)/, '$1:');
  const drive = /^[a-zA-Z]:/.exec(v)?.[0] ?? '', parts = v.slice(drive.length).split(/([\/\\]+)/);
  let last = parts.length - 1; if (parts[last] === '' && last >= 2) last -= 2;
  const unplaced = /^[\/\\]{2}[?.](?:[\/\\]|$)/.test(v) || parts.some((p, n) => n !== last && p.includes(':')) || /:$/.test(parts[last]);
  parts[last] = parts[last].replace(/:.*$/s, '');
  return {v: drive + parts.map(p => /^[\/\\]/.test(p) || /^[. ]*$/.test(p) ? p : p.replace(/[. ]+$/, '')).join(''), unplaced};
}
// An operand as the file system sees it: PowerShell parameter prefixes removed and, on Windows, the spelling above.
export function cleanOperand(value, language = 'bash') {
  if (typeof value !== 'string') return null;
  let v = value.replace(/^--?(?:path|literalpath|filepath|file|source|destination|target|target-directory)[:=]/i, '');
  if (!v || v.includes('\0') || v.startsWith('-')) return null;
  if (process.platform === 'win32') v = windowsSpelling(v, language).v;
  return v || null;
}
const unplaceable = (value, language) => {
  const v = String(value).replace(/^--?(?:path|literalpath|filepath|file|source|destination|target|target-directory)[:=]/i, '');
  return process.platform === 'win32' && !!v && windowsSpelling(v, language).unplaced;
};
// A leading ~ as the shell expands it (bash: ~ and ~/ are the home directory and ~+ the working directory; PowerShell: ~ is the
// home directory, and ~name a plain name): the operand with it replaced, null when it starts with no such ~, or undefined when it
// names a directory the parser cannot know (~user or ~- in bash, or a home the command rebinds, passed as home = null).
function tildeOf(v, cwd, language, home) {
  const m = /^~([^\/\\]*)(?=[\/\\]|$)/.exec(v); if (!m) return null;
  if (language === 'powershell' && m[1]) return null;
  if (m[1] === '+') return resolve(cwd) + v.slice(2);
  return m[1] || home === null ? undefined : home + v.slice(1);
}
// The path the kernel opens: every existing link is followed before the .. after it, where path.resolve (and Windows) folds the
// .. first. `blind` is true when a .. climbs out of a name that is not on disk now (a glob, a variable, or a name the command may
// create first, as a link to anywhere).
function physicalPath(cwd, p) {
  const top = isAbsolute(p) ? parse(p).root : '';
  let cur = resolve(cwd, top || '.'), blind = false;
  for (const seg of p.slice(top.length).split(/[\/\\]+/)) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {if (!existsSync(cur)) blind = true; cur = dirname(canonicalPath(cur)); continue;}
    cur = join(cur, seg);
  }
  return {path: canonicalPath(cur), blind};
}
const climbs = p => /(?:^|[\/\\])\.\.(?:[\/\\]|$)/.test(p);
// Every place a cleaned operand may name, in its real spelling: the shell's reading first (a leading ~ from the home directory), the
// literal one (a quoted ~ is a plain name), and for an operand with a .. the kernel's reading (physicalPath).
function readingsOf(v, cwd, language, home) {
  const slashed = v.replace(/\\/g, '/'), tilde = tildeOf(slashed, cwd, language, home), out = [];
  for (const p of tilde ? [tilde, slashed] : [slashed]) {
    out.push(canonicalPath(resolve(cwd, p)));
    if (climbs(p)) out.push(physicalPath(cwd, p).path);
  }
  return out;
}
export function resolvedOperand(value, cwd, language = 'bash', home = homedir()) {
  const v = cleanOperand(value, language); if (!v) return null;
  return readingsOf(v, cwd, language, home)[0];
}
// Protected locations relative to the project root, by kind. An ancestor of one of these is protected
// for a delete or move: removing `docs` removes the records under it.
const LOCATIONS = [
  ['.git', 'authority'], ['.claude/settings.json', 'authority'], ['.claude/settings.local.json', 'authority'], ['.claude/eidolon-manifest.yaml', 'authority'],
  ['.eidolon/policy-manifest.json', 'authority'], ['.eidolon/sessions', 'authority'], ['.claude/skills/eidolon', 'authority'],
  ['hooks', 'hooks'], ['references/persona-template.md', 'hooks'], ['references/security-policy.md', 'hooks'],
  ['docs/fixes', 'record'], ['docs/insights', 'record'], ['docs/decisions', 'record'], ['DECISIONS.md', 'record'], ['DECISION.md', 'record'],
];
const isDir = p => { try { return statSync(p).isDirectory(); } catch { return false; } };
const lc = p => process.platform === 'win32' ? p.toLowerCase() : p;
const withSep = p => p.endsWith(sep) ? p : p + sep;
const containsProtected = (dir, root) => LOCATIONS.find(([loc]) => lc(resolve(root, loc)).startsWith(lc(withSep(resolve(dir)))))?.[1] ?? null;
// Could text that starts with `lit` and then varies reach a protected location? A literal ending in a
// separator (or nothing) is a whole directory prefix; otherwise its last segment is partial. An operand (`value`) that starts with a
// variable or a substitution may expand to any path, wherever the shell is.
const couldReach = (lit, dir, root, value = lit) => {
  if (value.startsWith('$')) return true;
  const abs = resolve(dir, lit);
  return LOCATIONS.some(([loc]) => lc(resolve(root, loc)).startsWith(lc(lit === '' || /\/$/.test(lit) ? withSep(abs) : abs)));
};
// `parents` asks for the containment test on a write too (the roots of a find -exec that writes). `how` gives the shell language
// the operand is spelled in and the home directory a leading ~ names (null when the command rebinds it). Every reading of the
// operand (readingsOf) is judged; the first protected one decides.
export function protectedKind(value, cwd = process.cwd(), root = cwd, op = null, parents = false, {language = 'bash', home = homedir()} = {}) {
  const v = cleanOperand(value, language); if (!v) return null;
  const rootAbs = canonicalPath(resolve(root)), lexical = posix.normalize(v.replace(/\\/g, '/'));
  for (const absolute of readingsOf(v, cwd, language, home)) {
    const kind = kindAt(absolute, rootAbs, lexical, op, parents);
    if (kind) return kind;
  }
  return null;
}
function kindAt(absolute, rootAbs, lexical, op, parents) {
  const rel = relative(rootAbs, absolute).replace(/\\/g, '/'), slashed = absolute.replace(/\\/g, '/');
  const local = rel.startsWith('../') ? lexical : rel;
  // The installed runtime is authority before it is a hook file: a shell write to .claude/skills/eidolon/hooks/*.mjs blocks, as a Write does.
  if (/^(?:\.git(?:\/|$)|\.claude\/(?:settings(?:\.local)?\.json|eidolon-manifest\.yaml)|\.eidolon\/(?:policy-manifest\.json|sessions(?:\/|$))|\.claude\/skills\/eidolon(?:\/|$))/i.test(local)) return 'authority';
  if (/(?:^|\/)hooks\/[^\s]*\.(?:mjs|cjs|ps1|sh|py)$/i.test(slashed)) return 'hooks';
  // A Claude Code settings file is a policy authority wherever it lives, in this project or in a home directory.
  if (/(?:^|\/)\.claude\/settings(?:\.local)?\.json$/i.test(slashed)) return 'authority';
  if (/^(?:hooks(?:\/|$)|references\/(?:persona-template\.md|security-policy\.md))/i.test(local)) return 'hooks';
  if (/^(?:docs\/(?:fixes|insights|decisions)(?:\/|$)|DECISIONS?\.md$)/i.test(local)) return 'record';
  return op === 'delete' || parents ? containsProtected(absolute, rootAbs) : null;
}
const MUTATING = /^(?:rm|mv|cp|chmod|rmdir|del|erase|truncate|shred|unlink|tee|sed|perl|remove-item|move-item|copy-item|set-content|add-content|out-file|clear-content|rename-item|ri|mi|sc|ac)$/;
const DELETING = /^(?:rm|rmdir|rd|del|erase|unlink|shred|truncate|remove-item|ri|rimraf)$/;
const MOVING = /^(?:mv|move|move-item|mi|rename-item|rni|ren|rename)$/;
const COPYING = /^(?:cp|copy|copy-item|cpi|install|rsync|xcopy|robocopy)$/;
const LINKING = /^(?:ln|link)$/;
const CREATING = /^(?:touch|mkdir|md|new-item|ni|mktemp|mkfifo)$/;
const SETTING = /^(?:set-content|sc|clear-content|clc|out-file)$/;
const APPENDING = /^(?:add-content|ac)$/;
const ATTRIBUTE = /^(?:chmod|chown|chgrp|icacls|attrib|takeown|setfacl|chattr|set-itemproperty|sp|set-acl)$/;
const CMD_FAMILY = /^(?:copy|xcopy|robocopy|icacls|attrib|takeown|move|ren|rename|del|erase|rd|mklink)$/;
// The verbs whose -t names the target directory (rsync's -t is --times).
const TARGET_DIR = /^(?:cp|mv|ln|install|copy-item|move-item)$/;
// Verbs whose operands are read, run or printed; naming a protected path to them is not a mutation. Build and test runners (go build -o,
// pytest --junitxml) and package runners (npx, npm exec, yarn, bun) are not on it: they write files or hand operands to programs that do.
const INERT = /^(?:cat|ls|dir|grep|egrep|fgrep|rg|head|tail|less|more|wc|diff|cmp|stat|file|echo|printf|test|\[|\[\[|type|which|where|cd|pushd|popd|pwd|node|nodejs|python[\d.]*|py|bash|sh|zsh|pwsh|powershell|get-content|gc|get-childitem|gci|select-string|sls|get-item|gi|test-path|resolve-path|get-filehash|sha256sum|md5sum|shasum|cut|tr|jq|du|basename|dirname|realpath|readlink|date|sleep|true|false|source|\.|write-host|write-output|shellcheck|git)$/;
const REDIRECT = /^(?:\d*|&)(<>|>>|>\||>|<<<|<<|<)(.*)$/;
// A PowerShell parameter, possibly abbreviated (-Dest, -LiteralP), as the kind of path it carries.
const PS_PARAM = {path: 'path', literalpath: 'path', filepath: 'path', pspath: 'path', destination: 'destination', destinationpath: 'destination', target: 'target'};
function psParam(name) {
  const n = name.toLowerCase();
  if (n === 'lp') return 'path';
  for (const [full, kind] of Object.entries(PS_PARAM)) if (n.length >= (full === 'path' ? 2 : 3) && full.startsWith(n)) return kind;
  return null;
}
const PS_VALUE = /^-(?:value|name|newname|encoding|filter|include|exclude|itemtype|stream|attributes|type|width|depth|inputobject)$/i;
// The PowerShell cmdlets and the aliases and functions for them among the modeled verbs: PowerShell binds their parameters by name
// and abbreviation. A native program (rsync, ln, chmod, robocopy) reads its own flags, so -pa there is a flag cluster, not -Path.
const PS_CMDLET = /-|^(?:rm|rmdir|rd|del|erase|ri|mv|move|mi|ren|rni|cp|copy|cpi|mkdir|md|ni|sc|clc|ac|sp|tee)$/;
// Split a verb's arguments into positional operands, named path parameters, and the operands after `--`. `ps` reads PowerShell parameters.
function parseArgs(verb, args, ps = false) {
  const pos = [], named = [], after = []; let dd = false, scripted = false, m;
  for (let k = 0; k < args.length; k++) {
    const a = args[k], p = ps && /^-([A-Za-z]+)(?:[:=](.+))?$/.exec(a), kind = p && psParam(p[1]);
    if (dd) after.push(a);
    else if (a === '--') dd = true;
    else if (kind) {if (p[2] !== undefined) named.push({param: kind, value: p[2]}); else if (args[k + 1] !== undefined) named.push({param: kind, value: args[++k]});}
    else if (TARGET_DIR.test(verb) && (a === '-t' || a === '--target-directory') && args[k + 1] !== undefined) named.push({param: 'dir', value: args[++k]});
    // A short-flag cluster whose first letter that takes a value is t (cp -pt DIR, cp -tDIR) names the target directory too; in cp -St
    // or install -oroot the t belongs to the value of -S SUFFIX, or of install's -m, -o or -g.
    else if (!ps && /^(?:cp|mv|ln|install)$/.test(verb) && (m = (verb === 'install' ? /^-[a-zA-Z]*?([tSmog])(.*)$/ : /^-[a-zA-Z]*?([tS])(.*)$/).exec(a)) && m[1] === 't'
      && (m[2] || args[k + 1] !== undefined)) named.push({param: 'dir', value: m[2] || args[++k]});
    else if ((m = /^--target-directory=(.+)$/.exec(a))) named.push({param: 'dir', value: m[1]});
    else if (/^(?:sed|perl)$/.test(verb) && /^(?:-e|-f|--expression|--file)$/.test(a)) {k++; scripted = true;}
    else if (ps && PS_VALUE.test(a)) k++;
    else if (a.startsWith('-') && a.length > 1) continue;
    else if (CMD_FAMILY.test(verb) && /^\/[A-Za-z?][\w:]*$/.test(a)) continue;
    else pos.push(a);
  }
  return {pos: /^(?:sed|perl)$/.test(verb) && !scripted ? pos.slice(1) : pos, named, after};
}
// How a verb touches each operand: delete, write (replace content or move), append, attr, link (the operand
// is what a link points at), or an `opaque` entry for a mutation whose targets are not on the command line.
// Returns null for a verb this table does not model.
// The value of an option given as `-o X`, `-oX`, `--output X` or `--output=X`.
function optionValue(args, shorts, longs) {
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (shorts.includes(a) || longs.includes(a)) return args[k + 1];
    const long = longs.find(l => a.startsWith(l + '=')); if (long) return a.slice(long.length + 1);
    const short = shorts.find(x => a.startsWith(x) && a.length > x.length && !a.startsWith('--')); if (short) return a.slice(short.length);
  }
  return undefined;
}
// A short-flag cluster (-xzf, or the dashless first word of tar) that holds `letter`.
const cluster = (args, letter) => args.some((a, k) => (/^-[A-Za-z]+$/.test(a) || (k === 0 && /^[A-Za-z]+$/.test(a))) && a.replace(/^-/, '').includes(letter));
// sed's arguments as GNU getopt reads them, anywhere before --: -e SCRIPT and --expression, -f FILE and --file, -l N take a value (glued
// or the next word; a long option may be cut short, --expr=), -i takes an optional glued suffix (BSD's -i '' is read as that suffix), and
// with no -e or -f the first operand is the script.
function sedArgs(args) {
  const scripts = [], files = [], operands = []; let inPlace = false, dd = false;
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (dd || a === '-' || !a.startsWith('-')) {operands.push(a); continue;}
    if (a === '--') {dd = true; continue;}
    const m = /^--([\w-]+)(?:=(.*))?$/s.exec(a), is = (full, min) => !!m && m[1].length >= min && full.startsWith(m[1]);
    if (is('expression', 1) || is('file', 2) || is('line-length', 1)) {const v = m[2] ?? args[++k]; if (v !== undefined && !is('line-length', 1)) (is('file', 2) ? files : scripts).push(v); continue;}
    if (is('in-place', 1)) {inPlace = true; continue;}
    if (m) continue;
    if (a === '-i' && args[k + 1] === '') {inPlace = true; k++; continue;}
    for (let j = 1; j < a.length; j++) {
      if (a[j] === 'i') {inPlace = true; break;}
      if (/[efl]/.test(a[j])) {const v = j + 1 < a.length ? a.slice(j + 1) : args[++k]; if (v !== undefined && a[j] !== 'l') (a[j] === 'f' ? files : scripts).push(v); break;}
    }
  }
  if (!scripts.length && !files.length && operands.length) scripts.push(operands.shift());
  return {scripts, files, operands, inPlace};
}
// What a sed script does beyond printing, as GNU sed reads it: the files its w and W commands and the w flag of s write, whether its e
// command or the e flag of s runs a shell command, and `unknown` when some part is not a form this reader knows. With `expanded` (the
// command may expand variables), a $ other than a $ address also counts as unknown: $x, ${x}, $(...) or a backtick there could spell
// a w or an e command.
function sedScript(text, expanded = true) {
  const writes = [], dollars = new Set(), n = text.length; let i = 0, runs = false, unknown = false;
  const blanks = () => {while (i < n && /[ \t]/.test(text[i])) i++;};
  const line = () => {const e = text.indexOf('\n', i), s = text.slice(i, e < 0 ? n : e); i = e < 0 ? n : e; return s;};
  // A regex or replacement ends at the next unescaped delimiter; a newline first leaves it unclosed.
  const part = d => {for (; i < n && text[i] !== '\n'; i++) {if (text[i] === '\\') i++; else if (text[i] === d) {i++; return true;}} return false;};
  const address = () => {
    if (/\d/.test(text[i] ?? '')) {while (i < n && /[\d~]/.test(text[i])) i++; return true;}
    if (text[i] === '$') {dollars.add(i++); return true;}
    if (text[i] !== '/' && text[i] !== '\\') return false;
    const d = text[i] === '/' ? '/' : text[i + 1]; i += text[i] === '/' ? 1 : 2;
    if (!d || d === '\n' || !part(d)) unknown = true;
    while (i < n && /[IM]/.test(text[i])) i++;
    return true;
  };
  while (i < n && !unknown) {
    while (i < n && /[\s;]/.test(text[i])) i++;
    if (i >= n) break;
    if (address()) {blanks(); if (text[i] === ',') {i++; blanks(); if (/[+~]/.test(text[i] ?? '')) {i++; while (i < n && /\d/.test(text[i])) i++;} else if (!address()) unknown = true;}}
    blanks(); while (text[i] === '!') {i++; blanks();}
    const c = text[i++] ?? '';
    if (c === '{' || c === '}') continue;
    if (c === '#') {line(); continue;}
    if (/[aic]/.test(c)) {while (line().endsWith('\\') && i < n) i++; continue;} // its text runs to the end of the line, on past a trailing backslash
    if (c === 'r' || c === 'R') {line(); continue;}
    if (c === 'w' || c === 'W') {blanks(); const f = line(); if (f) writes.push(f); continue;}
    if (c === 'e') {runs = true; line(); continue;}
    if (c === 's' || c === 'y') {
      const d = text[i++];
      if (!d || /[\n\\]/.test(d) || !part(d) || !part(d)) {unknown = true; break;}
      while (c === 's' && i < n && /[gpiImMe\d]/.test(text[i])) if (text[i++] === 'e') runs = true;
      if (c === 's' && text[i] === 'w') {i++; blanks(); const f = line(); if (f) writes.push(f); continue;}
    }
    else if (/[:btT]/.test(c)) {blanks(); while (i < n && !/[\s;}]/.test(text[i])) i++;} // a label
    else if (/[lLqQ]/.test(c)) {blanks(); while (i < n && /\d/.test(text[i])) i++;}
    else if (c === 'v') {while (i < n && !/[\s;}]/.test(text[i])) i++;}
    else if (!/[=dDgGhHnNpPxzF]/.test(c)) {unknown = true; break;}
    blanks();
    if (i < n && !/[;\n}#]/.test(text[i])) unknown = true;
  }
  if (expanded) for (let j = text.indexOf('$'); j >= 0; j = text.indexOf('$', j + 1)) if (!dollars.has(j) && /[\w{(`@*#?!$-]/.test(text[j + 1] ?? '')) unknown = true;
  return {writes: writes.filter(f => !NULL_DEVICE.test(f)), runs, unknown};
}
// What a find -exec command does to the files it is handed: delete, attr, write, null for a read, 'opaque' for a verb nobody modeled.
const IN_PLACE = /^(?:-[a-zA-Z]*i[a-zA-Z.]*|--in-place(?:=.*)?)$/;
function execOp(run) {
  const name = exeName(run[0] ?? '');
  if (DELETING.test(name) || MOVING.test(name)) return 'delete';
  if (ATTRIBUTE.test(name)) return 'attr';
  if (name === 'sed') {const s = sedArgs(run.slice(1)), r = sedScript(s.scripts.join('\n')); return r.writes.length || r.runs || r.unknown || s.files.length ? 'opaque' : s.inPlace ? 'write' : null;}
  if (name === 'perl') return run.some(a => IN_PLACE.test(a)) ? 'write' : null;
  if (COPYING.test(name) || LINKING.test(name) || CREATING.test(name) || SETTING.test(name) || APPENDING.test(name) || /^(?:tee|dd|sh|bash|zsh|dash|ksh|pwsh|powershell|cmd)$/.test(name)) return 'write';
  return INERT.test(name) || /^(?:awk|gawk)$/.test(name) ? null : 'opaque';
}
// The archive a tar command reads: -f FILE, --file FILE or the f of a flag cluster (tar -xzf FILE, tar xzf FILE).
function tarArchive(args) {
  const file = optionValue(args, ['-f'], ['--file']); if (file !== undefined) return file;
  for (let k = 0; k < args.length; k++) if ((/^-[A-Za-z]+$/.test(args[k]) || (k === 0 && /^[A-Za-z]+$/.test(args[k]))) && args[k].replace(/^-/, '').includes('f')) return args[k + 1];
  return undefined;
}
// unzip [options] FILE [list] [-x list] [-d dir]: the first operand that is not an option or the value of -d or -x.
function unzipArchive(args) {
  for (let k = 0; k < args.length; k++) {if (/^-[dx]$/.test(args[k])) {k++; continue;} if (!args[k].startsWith('-')) return args[k];}
  return undefined;
}
// `ps`: the verb is a PowerShell cmdlet, so its parameters are PowerShell's; `expanded`: the command may expand variables (step.opaque).
function pathEntries(verb, args, {ps = false, expanded = true} = {}) {
  const {pos, named, after} = parseArgs(verb, args, ps), out = [];
  const pick = kind => named.filter(n => n.param === kind).map(n => n.value);
  const paths = [...pos, ...after, ...pick('path')], dest = pick('destination'), dir = pick('dir'), target = pick('target');
  const add = (list, op, extra) => list.forEach(value => out.push({value, op, ...extra}));
  // Extraction can overwrite any path under its destination, which is the working directory when none is given.
  const extraction = (destination, archive) => out.push({value: destination || '.', op: 'extract', nodest: !destination, archive});
  // A copy or move into a directory writes <dir>/<name> for each source, with the whole tree under it when the source is a
  // directory. A source spelled as its contents (rsync src/, src/. and every robocopy and xcopy source) writes names under the
  // directory itself that the command line does not show, and so does a glob, judged as <dir>/<glob>. `op` is delete for the
  // syncs that remove what the source lacks.
  const into = (sources, targets, contents, op = 'write') => {
    for (const d of targets) for (const s of sources) {
      const name = s.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop();
      if (contents(s) || name === '.' || name === '..') add([d], op, {parents: true});
      else add([d.replace(/[\/\\]+$/, '') + '/' + name], op, META.test(name) ? {} : {parents: true});
    }
  };
  // -T (--no-target-directory) makes cp, mv and install copy a directory onto the destination itself, merging its contents.
  const contentsOf = verb === 'robocopy' || verb === 'xcopy' || args.some(a => a === '--no-target-directory' || /^-[a-zA-Z]*T[a-zA-Z]*$/.test(a) && /^(?:cp|mv|install)$/.test(verb))
    ? () => true : verb === 'rsync' ? s => /[\/\\]$/.test(s) : () => false;
  if (DELETING.test(verb)) add(paths, 'delete');
  else if (MOVING.test(verb)) {
    const to = [...dir, ...dest];
    if (to.length) {add(paths, 'delete'); add(to, 'write');}
    else {add(paths.slice(0, -1), 'delete'); add(paths.slice(-1), paths.length > 1 ? 'write' : 'delete');}
    into(to.length ? paths : paths.slice(0, -1), to.length ? to : paths.slice(-1), contentsOf);
  }
  else if (COPYING.test(verb)) {
    // robocopy SOURCE DEST [files...]: the destination is the second operand, and the rest are file names under the source.
    const robo = verb === 'robocopy', to = robo ? paths.slice(1, 2) : [...dir, ...dest], from = robo ? paths.slice(0, 1) : to.length ? paths : paths.slice(0, -1);
    add(robo || to.length ? to : paths.slice(-1), 'write');
    into(from, robo || to.length ? to : paths.slice(-1), contentsOf);
    // rsync --delete and its kin, and robocopy /MIR and /PURGE, remove what the destination holds and the source lacks;
    // rsync --remove-source-files and robocopy /MOV and /MOVE remove the sources.
    if (args.some(a => (verb === 'rsync' && /^--del(?:ete(?:-[\w-]+)?)?$/.test(a)) || (robo && /^\/(?:mir|purge)$/i.test(a)))) into(from, robo || to.length ? to : paths.slice(-1), contentsOf, 'delete');
    if (args.some(a => (verb === 'rsync' && a === '--remove-source-files') || (robo && /^\/mov(?:e)?$/i.test(a)))) add(from, 'delete');
    // cp -l and cp --link make hard links to their sources, rsync --link-dest to the files of that directory: judged like ln.
    const linkDest = verb === 'rsync' ? optionValue(args, [], ['--link-dest']) : undefined;
    if (verb === 'cp' && args.some(a => a === '--link' || /^-[a-zA-Z]*l[a-zA-Z]*$/.test(a))) add(to.length ? paths : paths.slice(0, -1), 'link', {hard: true});
    // cp -s and --symbolic-link make symbolic links to their sources, judged like ln -s.
    if (verb === 'cp' && args.some(a => a === '--symbolic-link' || /^-[a-zA-Z]*s[a-zA-Z]*$/.test(a))) add(from, 'link', {link: (to.length ? to : paths.slice(-1))[0] ?? './'});
    // rsync reads a relative --link-dest from the destination directory; judge both readings.
    if (linkDest !== undefined) {
      add([linkDest], 'link', {hard: true});
      const destination = (to.length ? to : paths.slice(-1))[0];
      if (destination !== undefined && !/^(?:[\/\\]|[a-zA-Z]:)/.test(linkDest)) add([posix.join(destination.replace(/\\/g, '/'), linkDest.replace(/\\/g, '/'))], 'link', {hard: true});
    }
  }
  else if (verb === 'mklink') {
    // mklink [/D | /H | /J] LINK TARGET: the link comes first. A junction's target is read from the working directory, a symbolic
    // link's from the link's own directory.
    const ops = args.filter(a => !/^\/\/?[a-z]$/i.test(a)), junction = args.some(a => /^\/\/?j$/i.test(a)), hard = args.some(a => /^\/\/?h$/i.test(a));
    add(ops.slice(0, 1), 'write'); add(ops.slice(1, 2), 'link', hard ? {hard: true} : junction ? {} : {link: ops[0] ?? './'});
  }
  else if (LINKING.test(verb)) {
    const to = dir.length ? dir : paths.slice(-1), from = dir.length ? paths : paths.slice(0, -1);
    // A symlink target is read relative to the link's directory; a hard link source is an ordinary path.
    const symbolic = args.some(a => /^-[a-zA-Z]*s[a-zA-Z]*$/.test(a) || a === '--symbolic'), via = symbolic ? {link: to[0] ?? './'} : {};
    // A hard link is a second name for the same bytes, so writing through it writes the source.
    const hard = symbolic ? {} : {hard: true};
    if (paths.length > 1 || dir.length) {add(to, 'write'); add(from, 'link', {...via, ...hard});}
    else add(paths, 'link', symbolic ? {link: './'} : hard);
  }
  else if (CREATING.test(verb)) {
    const itemType = kind => args.some((a, k) => new RegExp(`^-(?:itemtype|type)[:=]?(?:${kind})$`, 'i').test(a) || (/^-(?:itemtype|type)$/i.test(a) && new RegExp(`^(?:${kind})$`, 'i').test(args[k + 1] ?? '')));
    const hardLink = itemType('hardlink');
    // New-Item takes a link's target as -Target or as -Value (its -Va, -Val and -Valu abbreviations included).
    const value = itemType('symboliclink|junction|hardlink') ? args.flatMap((a, k) => {const m = /^-va(?:l(?:ue?)?)?(?::(.+))?$/is.exec(a); return m ? [m[1] ?? args[k + 1]] : [];}).filter(x => x !== undefined) : [];
    add(paths, 'write'); add([...target, ...value], 'link', {link: paths[0] ?? './', ...hardLink && {hard: true}});
  }
  else if (ATTRIBUTE.test(verb)) add(paths, 'attr');
  else if (verb === 'tee') add(paths, args.some(x => /^(?:-[a-z]*a[a-z]*|--append)$/.test(x)) ? 'append' : 'write');
  else if (verb === 'sed') {
    // sed writes its operands with -i, and the files its script names with w, W and s///w; e and s///e run a shell command.
    const s = sedArgs(args), r = sedScript(s.scripts.join('\n'), expanded);
    if (s.inPlace) add(s.operands, 'write');
    add(r.writes, 'write');
    if (r.runs) out.push({opaque: 'a sed script runs a shell command (its e command or the e flag of s)'});
    else if (s.files.length || r.unknown) out.push({opaque: s.files.length ? 'sed reads its script from a file the parser does not read' : 'a sed script the parser cannot read, or one that holds a variable'});
  }
  else if (verb === 'perl') {if (args.some(x => IN_PLACE.test(x))) add(paths, 'write');}
  else if (SETTING.test(verb)) add(paths, args.some(x => /^-append$/i.test(x)) ? 'append' : 'write');
  else if (APPENDING.test(verb)) add(paths, 'append');
  else if (verb === 'dd') add(args.filter(x => x.startsWith('of=')), 'write');
  else if (/^(?:sort|shuf|tree)$/.test(verb)) {
    // The output file is an option value, so it is read from the arguments, not from the positional operands.
    const o = optionValue(args, ['-o'], verb === 'tree' ? [] : ['--output']);
    if (o !== undefined) add([o], 'write');
  }
  else if (verb === 'uniq') add(pos.slice(1, 2), 'write');
  else if (verb === 'find') {
    const roots = []; for (const a of args) {if (a.startsWith('-') || a === '(' || a === '!') break; roots.push(a);}
    if (args.includes('-delete')) add(roots, 'delete');
    for (let k = 0; k < args.length; k++) {
      if (!/^-(?:exec|execdir|ok|okdir)$/.test(args[k])) continue;
      const run = []; for (k++; k < args.length && args[k] !== ';' && args[k] !== '+'; k++) run.push(args[k]);
      const op = execOp(run);
      if (op === 'opaque') out.push({opaque: 'find -exec runs a verb the parser does not model'});
      else if (op) {
        // A root that holds a protected path is written through when the command is handed the found file ({}) as its target.
        const name = exeName(run[0] ?? ''), reaches = COPYING.test(name) || LINKING.test(name) ? (run.at(-1) ?? '').includes('{}') : run.some(a => a.includes('{}'));
        add(roots, op, op === 'write' && reaches ? {parents: true} : {});
        if (op === 'attr') add(roots, 'write', reaches ? {parents: true} : {}); // a permission change on a record is a change to it too
      }
    }
  }
  else if (/^(?:tar|gtar|bsdtar)$/.test(verb)) {
    if (cluster(args, 'x') || args.some(a => /^--(?:extract|get)$/.test(a))) extraction(optionValue(args, ['-C'], ['--directory']), tarArchive(args));
  }
  else if (verb === 'unzip') {if (!args.some(a => /^-[a-zA-Z]*[ltpzv][a-zA-Z]*$/.test(a))) extraction(optionValue(args, ['-d'], []), unzipArchive(args));}
  else if (/^7z[ar]?$/.test(verb)) {if (/^[xe]$/.test(pos[0] ?? '')) extraction(args.find(a => a.length > 2 && a.startsWith('-o'))?.slice(2), pos[1]);}
  else if (verb === 'cpio') {if (cluster(args, 'i') && !cluster(args, 't')) extraction(optionValue(args, ['-D'], ['--directory']), optionValue(args, ['-F'], ['--file']));}
  else if (verb === 'expand-archive') extraction(dest[0] ?? pos[1], pick('path')[0] ?? pos[0]);
  else if (verb === 'patch') {
    if (!pos.length || args.some(a => /^(?:-i|--input(?:=.*)?)$/.test(a))) out.push({opaque: 'a patch names its own targets'});
    else add(pos.slice(0, 1), 'write');
  }
  else return null;
  return out;
}
// A long option git reads as `full`: the name or a prefix of it down to `least` characters, since parse-options takes a unique prefix.
const abbreviates = (a, full, least) => a.length >= least && full.startsWith(a);
// git's operands as parse-options reads them: an option may stand anywhere, the first letter of a short cluster that takes a value (one in
// `valued`) takes the rest of the word or the next word, a long option in `valued` (or a prefix of one) takes the next word when no = gives
// its value, and every word after -- or --end-of-options is an operand.
function gitOperands(args, valued) {
  const out = [];
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (a === '--' || a === '--end-of-options') {out.push(...args.slice(k + 1)); break;}
    if (a.startsWith('--')) {if (!a.includes('=') && [...valued].some(n => n.length > 1 && abbreviates(a, '--' + n, 3))) k++; continue;}
    if (/^-./.test(a)) {for (let j = 1; j < a.length; j++) if (valued.has(a[j])) {if (j === a.length - 1) k++; break;} continue;}
    out.push(a);
  }
  return out;
}
// git clean's arguments: -e and --exclude (or any prefix of it: --e, --exc) take a value (the rest of a short cluster, or the next word
// whatever it starts with), and the last of -n, --dry-run and --no-dry-run (or any prefix of either: --d, --n) decides whether it only
// lists. `words` spells the options one per word, each value glued to its option (--exclude=-n, so no check reads a value as a dry run),
// a dry run as one -n and the pathspecs after --, for the checks that read a git command's flags.
function cleanArgs(rest) {
  let dryRun = false; const pathspec = [], words = [], exclude = v => words.push(...v === undefined ? [] : ['--exclude=' + v]);
  for (let k = 0; k < rest.length; k++) {
    const a = rest[k];
    if (a === '--' || a === '--end-of-options') {pathspec.push(...rest.slice(k + 1)); break;}
    if (abbreviates(a, '--no-dry-run', 3)) dryRun = false;
    else if (abbreviates(a, '--dry-run', 3)) dryRun = true;
    else if (abbreviates(a, '--exclude', 3)) exclude(rest[++k]);
    else if (a.startsWith('--')) words.push(a);
    else if (/^-./.test(a)) {
      for (let j = 1; j < a.length; j++) {
        if (a[j] === 'e') {exclude(j + 1 < a.length ? a.slice(j + 1) : rest[++k]); break;}
        if (a[j] === 'n') dryRun = true; else words.push('-' + a[j]);
      }
    }
    else pathspec.push(a);
  }
  return {dryRun, pathspec, words: [...words, ...dryRun ? ['-n'] : [], ...pathspec.length ? ['--', ...pathspec] : []]};
}
// The files git options write: the diff option --output (diff, log, show and every command that takes diff options), the -o and
// --output-directory of format-patch (a directory it fills with patches), the -o of archive, bundle create FILE, and checkout-index
// --prefix, which writes each file it checks out at the prefix followed by its path (any file under the prefix's directory with -a or
// --stdin, since the index can hold any path). git takes any prefix of --prefix (--p=); git 2.56 refuses a prefix of --output and
// --output-directory, but one (--o, --out, --output-d) is read as the option all the same, as a git that took it would read it.
function gitWrites(sub, rest) {
  const out = [], write = (value, extra = {}) => {if (value) out.push({value, op: 'write', ...extra});}, short = /^(?:format-patch|archive)$/.test(sub);
  for (let k = 0; k < rest.length && rest[k] !== '--'; k++) {
    const a = rest[k], m = /^--([^=]+)(?:=([^]*))?$/.exec(a);
    if (m && (abbreviates(m[1], 'output', 1) || (sub === 'format-patch' && abbreviates(m[1], 'output-directory', 1)))) write(m[2] ?? rest[++k]);
    // -o, also at the end of a short cluster (archive -9o FILE): the rest of the word, or the next word.
    else if (short && /^-[a-zA-Z0-9]*o/.test(a)) write(a.slice(a.indexOf('o') + 1) || rest[++k]);
  }
  if (sub === 'bundle' && rest[0] === 'create') write(gitOperands(rest.slice(1), new Set(['version']))[0]);
  if (sub === 'checkout-index') {
    let prefix; const files = [];
    for (let k = 0; k < rest.length; k++) {
      const a = rest[k], m = /^(--[^=]*)(?:=([^]*))?$/.exec(a);
      if (m && abbreviates(m[1], '--prefix', 3)) prefix = m[2] ?? rest[++k];
      else if (a === '--') {files.push(...rest.slice(k + 1)); break;}
      else if (a === '--stage') k++;
      else if (!a.startsWith('-')) files.push(a);
    }
    if (prefix !== undefined && (!files.length || rest.some(a => /^(?:-[a-zA-Z]*a[a-zA-Z]*|--all|--stdin)$/.test(a)))) write(prefix.slice(0, prefix.lastIndexOf('/') + 1) || '.', {parents: true});
    if (prefix !== undefined) files.forEach(f => write(prefix + f));
  }
  return out;
}
const GIT_GLOB = /[*?[]/;
const CHECKOUT_VALUED = new Set(['b', 'B', 'orphan', 'conflict', 'pathspec-from-file']);
const STASH_VALUED = new Set(['m', 'message', 'pathspec-from-file']);
// Git pathspec operands, read from `dir`, and the files git options write. Restoring, stashing, cleaning or removing a path discards what
// the worktree holds. `top` is the top of the work tree.
function gitEntries(sub, rest, dir, top = dir) {
  const dd = rest.indexOf('--'), before = dd < 0 ? rest : rest.slice(0, dd), after = dd < 0 ? [] : rest.slice(dd + 1);
  // A magic pathspec (:/, :(top), :!x) names the whole tree or all but part of it, so it is judged as the whole tree from its top.
  const plain = list => list.filter(x => !x.startsWith('-')), del = list => list.map(value => ({value: value.startsWith(':') ? top : value, op: 'delete', dir}));
  const out = gitWrites(sub, rest);
  // --pathspec-from-file (or an abbreviation of it) reads the pathspecs from a file or from standard input, which no argument shows.
  if (/^(?:checkout|restore|stash|reset|rm)$/.test(sub) && rest.some(x => /^--pathspec-fr/.test(x))) out.push({opaque: 'git reads the pathspecs of a command that discards work from a file or from standard input (--pathspec-from-file)'});
  if (sub === 'checkout') {
    // Before --, only the first operand can name a commit: git reads it as one when it is one, and every operand after it as a pathspec.
    // The first is a pathspec too when it is on disk, or a glob or a magic pathspec, which no commit name is.
    const [first, ...others] = gitOperands(before, CHECKOUT_VALUED);
    const path = first !== undefined && (first.startsWith(':') || GIT_GLOB.test(first) || existsSync(resolve(dir, first)));
    return [...out, ...del([...after, ...others, ...path ? [first] : []])];
  }
  if (sub === 'restore') return [...out, ...del([...after, ...plain(before.filter((x, i) => !/^(?:-s|--source)$/.test(before[i - 1] ?? '')))])];
  // git stash push reads every operand as a pathspec, after -- or not, and so does a stash whose first word is -p (git assumes push
  // there); any other stash takes pathspecs only after --.
  if (sub === 'stash') {const push = rest[0] === 'push' ? rest.slice(1) : rest[0] === '-p' ? rest : null; return [...out, ...del(push ? gitOperands(push, STASH_VALUED) : after)];}
  if (sub === 'reset') return [...out, ...del(after)];
  if (sub === 'clean') {const c = cleanArgs(rest); return [...out, ...c.dryRun ? [] : del(c.pathspec)];}
  if (sub === 'rm') return [...out, ...del([...plain(before), ...after])];
  if (sub === 'mv') {const p = [...plain(before), ...after]; return [...out, ...del(p.slice(0, -1)), ...p.slice(-1).map(value => ({value, op: 'write', dir}))];}
  // --check, --stat, --numstat and --summary only read the patch, unless --apply (or its abbreviation, down to --ap) turns applying back on.
  if (sub === 'apply') return rest.some(x => /^--(?:check|stat|numstat|summary)$/.test(x)) && !rest.some(x => /^--ap(?:p(?:ly?)?)?$/.test(x)) ? out : [...out, {opaque: 'a patch names its own targets'}];
  return out;
}
// Git commands that write the work tree.
const WORKTREE_WRITER = /^(?:checkout|restore|reset|clean|stash|rm|mv|apply|am|checkout-index|read-tree|switch|merge|pull|rebase|cherry-pick|revert|sparse-checkout)$/;
// The possible values glued to a flag: after `=` or `:`, and for a single-dash flag everything after its first letter.
function flagValues(flag) {
  const eq = flag.search(/[=:]/), out = eq > 0 ? [flag.slice(eq + 1)] : [];
  if (!flag.startsWith('--')) for (let i = 2; i < flag.length; i++) out.push(flag.slice(i));
  return out.filter(v => v && cleanOperand(v));
}
const STDIN_RUNNER = /^(?:bash|sh|zsh|dash|ksh|pwsh|powershell|node|nodejs|python[\d.]*|py|perl|ruby)$/;
const FILE_MUTATORS = [MUTATING, DELETING, MOVING, COPYING, LINKING, CREATING, SETTING, APPENDING, ATTRIBUTE];
// PowerShell cmdlets whose output is paths: what they name (Get-ChildItem docs) is what a cmdlet piped after them is handed.
const PS_LISTER = /^(?:get-childitem|gci|ls|dir|get-item|gi|resolve-path|rvpa|get-location|gl|pwd)$/;
// A cmdlet with no positional operand and no -Path or -LiteralPath takes its path from the pipeline.
const noPathOperand = (verb, args) => {const {pos, named, after} = parseArgs(verb, args, true); return !pos.length && !after.length && !named.some(n => n.param === 'path');};
// The paths a listing cmdlet names, read with PowerShell's parameter rules (the value of -Filter or -Include is no path).
const listedPaths = (verb, args) => {const {pos, named, after} = parseArgs(verb, args, true); return [...pos, ...after, ...named.filter(n => n.param === 'path').map(n => n.value)];};
// Executions whose code or targets no argument shows: a string run as code, an awk system() call, an encoded
// PowerShell command, an interpreter fed by a pipe, and xargs reading its operands from a file, from standard input (`stdin`: a
// heredoc, a here-string or a < redirect) or from a pipe that is not a `literal` echo of its arguments.
function executionReason(verb, args, step, hereString, stdin, literal) {
  if (/^(?:iex|invoke-expression)$/.test(verb)) return 'a string is executed as code';
  if (/^(?:awk|gawk|mawk|nawk)$/.test(verb) && args.some(a => /\bsystem\s*\(/.test(a))) return 'an awk program runs shell commands';
  if (/^(?:pwsh|powershell)$/.test(verb) && args.some(a => /^-e(?:c|n[a-z]*)?(?:[:=].*)?$/i.test(a)) && (decodeEncoded(encodedValue(args)) === null || (step.depth ?? 0) >= 3)) return 'an encoded PowerShell command cannot be read';
  // Start-Process hands its -ArgumentList to the program it starts; a shell started that way runs a command line nobody parsed.
  if (/^(?:start-process|start|saps)$/.test(verb)) {
    const at = args.findIndex(a => /^-filepath$/i.test(a)), program = at >= 0 ? args[at + 1] : args.find(a => !a.startsWith('-'));
    if (/^(?:cmd|pwsh|powershell|bash|sh)$/.test(exeName(program ?? ''))) return 'Start-Process runs a shell with an argument list';
  }
  // A pipe or a here-string (<<<) feeds the program to a shell or interpreter that has no script operand.
  const operands = args.filter(a => !REDIRECT.test(a));
  if ((step.piped || hereString) && STDIN_RUNNER.test(verb)
    && (operands.includes('-') || !operands.some(a => !a.startsWith('-')) || (/^(?:bash|sh|zsh|dash|ksh)$/.test(verb) && operands.some(a => /^-[a-zA-Z]*s[a-zA-Z]*$/.test(a)))))
    return 'a pipe or here-string feeds a shell or interpreter that reads its program from standard input';
  if (step.xargs && FILE_MUTATORS.some(re => re.test(verb))) {
    if (step.xargsFile) return 'xargs reads the operands of a mutating verb from a file';
    if (step.heredoc || stdin) return 'xargs reads the operands of a mutating verb from a heredoc, a here-string or a redirected file';
    // A literal echo prints its operands, which are handed on in shellPathFacts; any other producer prints what no argument shows.
    if (step.piped && !literal) return 'xargs reads the operands of a mutating verb from the output of a command, which the parser cannot see';
  }
  return null;
}
// ---- Archive contents. An extraction can write every path its entries name, so a local archive is listed first.
const listings = new Map();
function zipEntries(file) {
  const fd = openSync(file, 'r');
  try {
    const size = statSync(file).size, tail = Buffer.alloc(Math.min(size, 65557));
    readSync(fd, tail, 0, tail.length, size - tail.length);
    const e = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (e < 0) throw Error('no end of central directory');
    const total = tail.readUInt16LE(e + 10), length = tail.readUInt32LE(e + 12), offset = tail.readUInt32LE(e + 16);
    if (total === 0xffff || length === 0xffffffff || offset === 0xffffffff || length > 64 * 1024 * 1024) throw Error('zip64 or oversized directory');
    const dir = Buffer.alloc(length); readSync(fd, dir, 0, length, offset);
    const names = []; let p = 0;
    for (let k = 0; k < total; k++) {
      if (p + 46 > dir.length || dir.readUInt32LE(p) !== 0x02014b50) throw Error('bad central directory entry');
      const n = dir.readUInt16LE(p + 28), x = dir.readUInt16LE(p + 30), c = dir.readUInt16LE(p + 32);
      names.push(dir.toString('utf8', p + 46, p + 46 + n)); p += 46 + n + x + c;
    }
    return names;
  } finally {closeSync(fd);}
}
function tarEntries(file) {
  // tar reads a name with a colon as a host, so it runs in the archive's directory with a bare file name.
  const r = spawnTrusted('tar', ['-tf', basename(file)], {cwd: dirname(file), encoding: 'utf8', timeout: 10000, maxBuffer: 32 * 1024 * 1024, windowsHide: true});
  if (r.error || r.status !== 0) throw Error('tar could not list the archive');
  return r.stdout.split('\n').map(x => x.replace(/\r$/, '')).filter(Boolean);
}
// {entries} or {ask: why}, memoized on the file's size and modification time.
function listArchive(file, verb) {
  let stat; try {stat = statSync(file);} catch {return null;}
  if (!stat.isFile()) return null;
  const key = [file, stat.size, stat.mtimeMs, verb].join('|');
  if (!listings.has(key)) {
    let value;
    try {
      if (verb === 'unzip' || verb === 'expand-archive') value = {entries: zipEntries(file)};
      else if (/^(?:tar|gtar|bsdtar)$/.test(verb)) value = {entries: tarEntries(file)};
      else value = {ask: 'the archive ' + basename(file) + ' is a format the hook cannot list'};
    } catch {value = {ask: 'the archive ' + basename(file) + ' could not be listed, so no guard knows what it would write'};}
    listings.set(key, value);
  }
  return listings.get(key);
}
// A fact for an extraction whose archive exists: an entry that is absolute, climbs out with .., or lands on a protected path is unsafe.
function archiveVerdict(file, verb, destination, rootAbs, dir) {
  const listing = listArchive(file, verb); if (!listing) return null;
  if (listing.ask) return {kind: 'opaque', op: null, mutation: true, reason: listing.ask};
  for (const raw of listing.entries) {
    const name = raw.replace(/\\/g, '/');
    if (/^(?:\/|[a-zA-Z]:)/.test(name)) return {kind: 'unsafe', op: 'write', mutation: true, reason: 'the archive entry ' + raw + ' is an absolute path'};
    if (name.split('/').includes('..')) return {kind: 'unsafe', op: 'write', mutation: true, reason: 'the archive entry ' + raw + ' climbs out of its destination with ..'};
    if (protectedKind(resolve(destination, name), dir, rootAbs)) return {kind: 'unsafe', op: 'write', mutation: true, reason: 'the archive entry ' + raw + ' lands on a protected path'};
  }
  return null;
}

// Path facts for one command line: {kind, op, verb, mutation, value, cwd, opaque}. cd segments
// are followed, so an operand is classified by where it really points. With `all`, an operand that is
// not a protected kind still yields a fact (kind 'path') carrying its resolved absolute `path`.
// A fact of kind 'opaque' (with a `reason`) marks a mutation the parser cannot place: a glob, brace or
// variable operand that could reach a protected path, a patch, or an unmodeled verb naming one.
export function shellPathFacts(source, cwd = process.cwd(), root = cwd, language = 'bash', all = false) {
  // previous, producer, producerArgs, producerWords: the operands, the verb, the arguments and the words of the command before this one,
  // which a pipe may feed it. seen: the verb and arguments of each command, for the command its pipe feeds (a step's `feed`).
  const facts = [], rootAbs = canonicalPath(resolve(root)), seen = new Map(); let previous = [], producer = '', producerArgs = [], producerWords = [];
  for (const step of steps(source, cwd, language, {root: rootAbs})) {
    const {w, current, pending} = step;
    if (step.facts) {for (const f of step.facts) if (all || !f.allOnly) facts.push({...f, cwd: current}); continue;}
    if (step.unparsed) {facts.push({kind: 'opaque', op: null, verb: '', mutation: true, value: '', cwd: current, opaque: true, reason: 'an inline shell body the parser cannot read or that nests another body'}); continue;}
    // The step's own language decides how an operand is spelled (a decoded PowerShell body inside a bash command is PowerShell), and a
    // home the command may rebind makes a leading ~ unknown.
    const lang = step.language ?? language, home = step.bound?.has('HOME') || step.bound?.has('*') ? null : homedir(), how = {language: lang, home};
    let verb = '', args = [], entries, hereString = false, pipeline = null, command = ''; const targets = [];
    for (let k = 0; k < w.length; k++) {
      const m = REDIRECT.exec(w[k]); if (m && m[1] === '<<<') hereString = true;
      if (m) {
        let target = m[2] || w[++k];
        // >&WORD and >& WORD copy a descriptor only when WORD is a number or -; any other WORD is a file they write, as &> does.
        if (m[1] === '>' && target?.[0] === '&') {const file = target.slice(1) || w[++k]; target = file === undefined || /^(?:\d+|-)$/.test(file) ? undefined : file;}
        if (target !== undefined && target[0] !== '&') targets.push({value: target, redirect: m[1], op: m[1] === '<>' ? 'write' : m[1][0] !== '>' ? null : m[1] === '>>' ? 'append' : 'write'});
      }
      // A PowerShell expression ([IO.File]::WriteAllText(...), $x.Delete(), $(...)) is no program: its last path segment is no verb.
      else if (!verb) {command = w[k]; verb = lang === 'powershell' && /^[\[(@$]|::/.test(w[k]) ? w[k] : exeName(w[k]);}
      else args.push(w[k]);
    }
    // Only echo prints its own arguments, and only with no escape for it to read (no -e, no backslash): printf rewrites them. And only when
    // that echo is the whole left side of the pipe (`feed`): a group, a subshell, an eval, a shell body or a script whose last command is an
    // echo prints more than that echo's words.
    const feeding = step.feed ? seen.get(step.feed) : undefined;
    const stdin = targets.some(t => /^(?:<|<>|<<<)$/.test(t.redirect)), literal = feeding?.verb === 'echo' && !feeding.args.some(a => /^-[a-zA-Z]*e|\\/.test(a));
    let dir = current;
    const options = {ps: lang === 'powershell' && PS_CMDLET.test(verb), expanded: !!step.opaque};
    if (verb === 'git') {
      let git; try {git = resolveGit(w, current, gitEnv(step));} catch (e) {if (step.fragment && e instanceof ShellParseError) continue; throw e;}
      const {inv} = git; dir = inv.directory; args = [...new Set(git.resolutions.flatMap(r => r.rest))];
      // Pathspecs are judged where git reads them (inv.base) and, when that differs, where the command runs, as before. A shell alias runs
      // a command line nobody parsed, a value the parser cannot read asks, and so does a command that writes a work tree other than the
      // repository's own, where the paths are not the ones the project tracks.
      const at = (r, base) => gitEntries(r.sub, r.rest, base, inv.top).map(e => e.value === undefined || base === dir ? e : {...e, value: resolve(base, e.value)});
      entries = [...inv.opaque.map(opaque => ({opaque})), ...inv.unplaced ? [{opaque: 'git runs on a work tree the parser cannot place'}] : [],
        ...git.resolutions.flatMap(r => r.unknown ? [{opaque: r.unknown}] : r.shell ? [{opaque: 'the git alias "' + r.shell.name + '" is a shell alias, so what it runs cannot be judged'}]
          : [...at(r, dir), ...inv.base === dir ? [] : at(r, inv.base),
            ...inv.shifted && WORKTREE_WRITER.test(r.sub) ? [{opaque: 'git ' + r.sub + ' writes a work tree other than the repository\'s own, where every tracked path lands somewhere else and the files there look untracked'}] : []])];
    } else {
      entries = pathEntries(verb, args, options);
      // ponytail: xargs-fed operands are unknown, so a piped xargs verb inherits its producer's operands, split at blanks as xargs splits
      // them; upgrade path is a sandbox. The command its pipe feeds it from (`feed`) gives them in every place the shell may be in; the
      // step before it is the fallback. A literal echo's words are what xargs appends, so they are judged after the verb's own operands too.
      const handed = feeding?.args.filter(a => !a.startsWith('-'));
      if (step.xargs && step.piped && entries && (!entries.length || literal)) entries = pathEntries(verb, [...args, ...(handed ?? previous).flatMap(x => x.split(/\s+/)).filter(Boolean)], options);
      // PowerShell binds piped input to a cmdlet's -Path, so a mutating cmdlet with no path operand changes what its producer names: the
      // paths a listing cmdlet names (the working directory when it names none) or a lone word ('docs', 'a','b'). Any other producer asks.
      // Only a cmdlet binds piped input to -Path; a native program (sed, perl) reads it as text.
      if (options.ps && step.piped && entries && FILE_MUTATORS.some(re => re.test(verb)) && noPathOperand(verb, args)) {
        const lister = PS_LISTER.test(producer), listed = lister && listedPaths(producer, producerArgs), fed = lister ? (listed.length ? listed : ['.']) : producerWords;
        entries = pathEntries(verb, [...args, ...fed.flatMap(x => [x, ...x.includes(',') ? x.split(',') : []]).filter(x => x && !x.startsWith('-'))], options);
        if (!lister && producerWords.length !== 1) pipeline = 'a pipeline hands a mutating cmdlet paths the parser cannot see';
      }
    }
    if (step.seg && !seen.has(step.seg)) seen.set(step.seg, {verb, args});
    previous = args.filter(a => !a.startsWith('-')); producer = verb; producerArgs = args; producerWords = w;
    const mutation = MUTATING.test(verb) || targets.some(t => t.op);
    const nowhere = parse(rootAbs).root; // the lane prefix of an operand that may land anywhere
    const push = (value, op, {link, opaque, hard, nodest, parents, archive} = {}) => {
      if (opaque) {facts.push({kind: 'opaque', op: null, verb, mutation: true, value: '', cwd: dir, opaque: step.opaque, reason: opaque}); return;}
      const raw = verb === 'dd' ? value.replace(/^(?:of|if)=/, '') : value, v = cleanOperand(raw, lang);
      if (!v || NULL_DEVICE.test(v)) return;
      // With `all`, the lane check still sees a write to a temp variable: whether it is scratch depends on where the project sits.
      // A temp variable the command may rebind is no scratch place: it is judged as any other variable, and a mutation through it asks.
      const temp = TEMP_VARIABLE[lang === 'powershell' ? 'powershell' : 'bash'].exec(String(value));
      const rebinds = !!temp && (step.bound?.has('*') || step.bound?.has((temp[1] ?? temp[2]).toUpperCase()));
      if (temp && !rebinds) {if (all && op) facts.push({kind: 'path', op, verb, mutation: true, value, cwd: dir, opaque: step.opaque, tempVariable: true}); return;}
      if (op === 'extract') {
        // A destination that is the root or holds a protected location is asked about; so is an extraction with no destination.
        if (nodest || (protectedKind(v, dir, rootAbs, 'delete', false, how) && !protectedKind(v, dir, rootAbs, null, false, how))) facts.push({kind: 'opaque', op: null, verb, mutation: true, value, cwd: dir, opaque: step.opaque, reason: 'extraction can overwrite any path under its destination'});
        if (archive !== undefined) {
          const verdict = archiveVerdict(resolve(dir, cleanOperand(archive, lang) ?? archive), verb, resolve(dir, v.replace(/\\/g, '/')), rootAbs, dir);
          if (verdict) facts.push({...verdict, verb, value: archive, cwd: dir, opaque: step.opaque});
        }
        op = 'write';
      }
      // After a cd into a glob the operand is read from there (`pending`), unless it is absolute or starts with ~. `walk` keeps the
      // .. segments the shell walks; a .. after a glob or variable climbs out of what its prefix names, so `eff` is judged folded.
      const slashed = v.replace(/\\/g, '/'), tilde = tildeOf(slashed, dir, lang, home), anchored = isAbsolute(slashed) || tilde !== null;
      const walk = typeof tilde === 'string' ? tilde : pending && !anchored ? pending + '/' + slashed : slashed;
      let eff = pending && !anchored ? posix.join(pending, slashed) : slashed;
      if (META.test(eff) && climbs(eff.slice(eff.search(META)))) eff = posix.normalize(eff);
      // An operand no reading can place: a .. out of a name not on disk (a glob, a variable, or one the command may first create as
      // a link), a Windows colon or device spelling, or a ~ the parser cannot expand. A mutation through one asks, and a worker's blocks.
      const why = climbs(walk) && physicalPath(dir, walk).blind ? 'a .. that climbs out of a glob, a variable or a name that is not on disk yet, so the parser cannot tell where it lands'
        : unplaceable(raw, lang) ? 'a Windows spelling the parser cannot place (a colon past the drive letter, a drive name or a device path)'
        : tilde === undefined ? 'a ~ the parser cannot expand (another user\'s home, or a home the command rebinds)' : null;
      const linkDir = link === undefined ? dir : /[\/\\]$/.test(link) || isDir(resolve(dir, link)) ? resolve(dir, link) : dirname(resolve(dir, link));
      const via = link === undefined ? undefined : resolve(linkDir, slashed);
      let kind = null, opaqueKind = false;
      if (META.test(eff)) {
        const cut = eff.search(META), lit = eff.slice(0, cut), slash = eff.lastIndexOf('/', cut);
        // A hard link made from a glob is a link to every file it matches: judged by the directory the glob lists.
        if (op === 'link' && hard) {
          const listed = eff.slice(0, slash + 1) || '.', linked = protectedKind(listed, dir, rootAbs, null, true, how);
          if (linked) facts.push({kind: linked, op, verb, mutation: true, value, cwd: dir, opaque: step.opaque, hard: true, ...(all && {path: resolve(dir, listed)})});
          return;
        }
        // A symbolic link or junction to a place a glob or variable names: the lane check judges the directory it points into, which
        // is anywhere for a target that starts with a variable ($PWD).
        if (op === 'link') {
          const at = slashed.search(META), into = at < 0 ? '.' : slashed.slice(0, slashed.lastIndexOf('/', at) + 1) || '.';
          if (all) facts.push({kind: 'glob', op, verb, value, cwd: dir, opaque: step.opaque, prefix: /^\$/.test(slashed) || why ? nowhere : resolve(linkDir, into)});
          return;
        }
        if (!['write', 'append', 'delete', 'attr'].includes(op)) return;
        // The lane check needs the literal prefix: the directory the operand names before its first glob character or variable. An operand
        // that starts with a variable or a substitution has none: it may name any path, wherever the shell is.
        const loose = eff.startsWith('$');
        if (all) facts.push({kind: 'glob', op, verb, value, cwd: dir, opaque: step.opaque, prefix: why || rebinds || loose ? nowhere : resolve(dir, eff.slice(0, slash + 1) || '.')});
        // A delete whose whole tail is one variable, one substitution or stars, which may expand to nothing, deletes what the literal
        // prefix alone names (rm -rf docs$X, docs$(...), docs*); a tail with literal text in it (./*.log, docs$X.bak) cannot.
        const bare = /^(?:\*+|\$[A-Za-z_]\w*|\$\{[^}]*\}|\$\([^()]*\)|\$`[^`]*`)$/.test(eff.slice(cut));
        kind = lit ? protectedKind(lit, dir, rootAbs, op === 'delete' && bare ? 'delete' : null, false, how) : null;
        if (!kind && op === 'delete' && /^\*+$/.test(eff.slice(slash + 1))) kind = protectedKind(eff.slice(0, slash + 1) || '.', dir, rootAbs, 'delete', false, how);
        opaqueKind = !kind && (couldReach(lit, dir, rootAbs, eff) || rebinds || !!why);
        if (!kind && !opaqueKind) return;
        if (opaqueKind) {facts.push({kind: 'opaque', op: null, verb, mutation: true, value, cwd: dir, opaque: step.opaque, reason: why ?? (rebinds ? 'a temp-directory variable the command rebinds, so it may name any path' : 'a glob, brace or variable operand that could reach a protected path')}); return;}
      } else {
        kind = protectedKind(eff, dir, rootAbs, op, parents || (op === 'link' && hard), how);
        if (!kind && op && why) {
          if (all) facts.push({kind: 'glob', op, verb, value, cwd: dir, opaque: step.opaque, prefix: nowhere});
          facts.push({kind: 'opaque', op: null, verb, mutation: true, value, cwd: dir, opaque: step.opaque, reason: why}); return;
        }
        kind ??= all ? 'path' : null;
      }
      if (kind) facts.push({kind, op, verb, mutation: mutation || op !== null, value, cwd: dir, opaque: step.opaque, ...(all && {path: resolvedOperand(eff, dir, lang, home)}), ...(via && {via}), ...(hard && {hard})});
    };
    const handled = new Set();
    if (verb === 'cpio') for (const e of entries ?? []) if (e.op === 'extract') e.archive ??= targets.find(t => t.redirect === '<')?.value;
    for (const e of entries ?? []) {push(e.value, e.op, e); handled.add(e.value);}
    for (const t of targets) push(t.value, t.op);
    for (const a of args) if (!handled.has(a) && !a.startsWith('-')) push(a, null);
    const executes = executionReason(verb, args, step, hereString, stdin, literal) ?? pipeline;
    if (executes) push('', null, {opaque: executes});
    // A command word the shell expands ($X, $(...), a backtick) runs a program the parser cannot name, so with operands it may change them.
    if (lang !== 'powershell' && /[$`]/.test(command) && args.length) push('', null, {opaque: 'the command word is a variable or a substitution the parser cannot resolve, and it is given operands'});
    // The net. A command word that is a path, or an unmodeled verb, naming a protected location itself: what a split the parser got wrong
    // leaves behind (F1), and a hook, a record or an authority file run as a program is no everyday command. And an unmodeled verb whose
    // arguments name git or a protected path. An argument that names a delete or move verb (an unknown prefix such as strace rm -r docs, or
    // a runner such as npx rimraf@5 docs), or pytest's --basetemp, which empties its directory, makes a parent of a protected location count too.
    const unmodeled = entries === null && !INERT.test(verb);
    if ((unmodeled || /[\/\\]/.test(command)) && cleanOperand(command, lang) && protectedKind(command, dir, rootAbs, null, false, how))
      push('', null, {opaque: 'the command word names a protected location: a hook, a record or an authority file run as a program, or a command the parser split wrongly'});
    else if (unmodeled) {
      const deletes = args.some(a => /^--basetemp(?:=|$)/.test(a) || [DELETING, MOVING].some(re => re.test(exeName(a).replace(/(?!^)@[^@]*$/, ''))));
      const op = deletes ? 'delete' : null;
      // A PowerShell [Type]::Method(...) or method call: each argument is judged where this step runs (a Delete or Move also at a parent).
      const callOp = /::\s*(?:Delete|Move|Replace)\b|\.(?:Delete|MoveTo)\s*\(/i.test(w[0]) ? 'delete' : op;
      const call = /\(|::/.test(w[0]) && (NAMES_PROTECTED.test(w[0]) || [w[0], ...args].join(' ').split(/[\s(),]+/).slice(1).some(p => cleanOperand(p, lang) && protectedKind(p, dir, rootAbs, callOp, false, how)));
      const named = args.some(a => !a.startsWith('-') && !handled.has(a) && cleanOperand(a, lang) && protectedKind(a, dir, rootAbs, op, false, how));
      const script = args.some(a => /\s/.test(a) && NAMES_PROTECTED.test(a));
      // A flag's value: `--output=hooks/x`, `--out:x` or a glued short flag such as `-sohooks/x`.
      const flagged = args.some(a => a.startsWith('-') && flagValues(a).some(v => protectedKind(v, dir, rootAbs, op, false, how)));
      // git as a word of its own, or at the start of a command string (su -c "git commit"); prose that mentions git does not count.
      const wraps = args.some(a => /^(?:.*[\/\\])?git(?:\.exe)?$/i.test(a) || /(?:^|[;&|])\s*git(?:\.exe)?\s/i.test(a));
      if (call || named || script || flagged || wraps) push('', null, {opaque: 'a verb the parser does not model names git or a protected path'});
    }
  }
  return facts;
}
