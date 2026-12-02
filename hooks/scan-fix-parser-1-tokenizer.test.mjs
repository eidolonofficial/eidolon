// Tests for the shell tokenizer fixes from the 2026-12-01 security scan (findings F1, F2, F3, F4, F5, F10, F11, F12, F13,
// F25, F26, F29, F44, F50 and F59). Each finding gets the exploit the scan described, run through the wired guard-bash
// entry point in a throwaway git repo the way Claude Code runs it (hook JSON on stdin), plus the everyday spellings that
// must stay silent. Nothing here executes the commands under test.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync, execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const HOOKS = dirname(fileURLToPath(import.meta.url));
// Characters the sources must not hold literally: a backslash before u, PowerShell's typographic quotes and dashes.
const B = String.fromCharCode(92), ch = (...codes) => String.fromCharCode(...codes);
const [LQ, RQ, LOWQ, REVQ, LDQ, RDQ, EN] = [0x2018, 0x2019, 0x201a, 0x201b, 0x201c, 0x201d, 0x2013].map(n => ch(n));
const HOOK = '.claude/skills/eidolon/hooks/guard-bash.mjs';

function repo(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'eidolon-tok-')));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  execFileSync('git', ['init', '-q'], {cwd: root});
  const put = (path, text) => { const file = join(root, path); mkdirSync(dirname(file), {recursive: true}); writeFileSync(file, text); };
  put('docs/decisions/x.md', 'original\n');
  put('docs/fixes/FIX-1.md', 'original\n');
  put('docs/insights/i.md', 'original\n');
  put('DECISIONS.md', 'original\n');
  put('hooks/guard-bash.mjs', '// fixture\n');
  put('hooks/lib.mjs', '// fixture\n');
  put(HOOK, '// fixture\n');
  put('.eidolon/scratch/evil.mjs', 'process.exitCode = 0;\n');
  put('src/a.ts', 'export {};\n');
  put('.claude/settings.json', '{}\n');
  return root;
}
const run = (root, event) => spawnSync(process.execPath, [join(HOOKS, 'guard-bash.mjs'), '--project', root], {
  cwd: root, encoding: 'utf8', timeout: 20000, input: JSON.stringify({cwd: root, session_id: 's1', ...event}),
});
const sh = (root, command) => run(root, {tool_name: 'Bash', tool_input: {command}});
const ps = (root, command) => run(root, {tool_name: 'PowerShell', tool_input: {command}});
const blocked = (r, label, what) => {
  assert.equal(r.status, 2, `${what}: expected block, got exit ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
  assert.match(r.stderr, new RegExp(label), what);
};
const askedWith = r => { try { return JSON.parse(r.stdout || '{}').hookSpecificOutput?.permissionDecision === 'ask'; } catch { return false; } };
const asked = (r, label, what) => {
  assert.equal(r.status, 0, `${what}: expected ask (exit 0), got exit ${r.status}\nstderr: ${r.stderr}`);
  assert.ok(askedWith(r), `${what}: expected ask, got stdout: ${r.stdout}`);
  assert.match(JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason, new RegExp(label), what);
};
// A silent allow is the failure; a block or an ask both pass. Used where another finding decides between the two (F81).
const gated = (r, what) => assert.ok(r.status === 2 || (r.status === 0 && askedWith(r)), `${what}: silent allow (exit ${r.status})\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
const silent = (r, what) => assert.ok(r.status === 0 && r.stdout === '', `${what}: expected silent allow, got exit ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
const each = (list, fn) => list.forEach(fn);

test('F1 an unquoted $( ) or backtick stays inside its word, so the operands after it are judged', t => {
  const root = repo(t);
  gated(sh(root, `cp .eidolon/scratch/evil.mjs $() ${HOOK}`), 'cp past an empty $()');
  gated(sh(root, 'cp .eidolon/scratch/evil.mjs `` ' + HOOK), 'cp past an empty backtick pair');
  blocked(sh(root, 'rm -rf $(true) .claude/skills/eidolon'), 'RUNTIME INTEGRITY GUARD', 'rm past $(true)');
  blocked(sh(root, 'cp /dev/null $() docs/decisions/0001.md'), 'DELETION GUARD', 'truncate a record past $()');
  blocked(sh(root, 'rm -rf `true` hooks'), 'HOOK INTEGRITY GUARD', 'rm past a backtick');
  asked(sh(root, 'rm -rf $(printf %s%s ho oks)'), 'RUNTIME INTEGRITY GUARD', 'a delete whose operand is a substitution');
  blocked(sh(root, 'echo $(rm -rf docs)'), 'DELETION GUARD', 'the body of a substitution is still judged');
  // A process substitution and an extglob pattern are words too: the command around them goes on.
  gated(sh(root, `cp <(cat .eidolon/scratch/evil.mjs) ${HOOK}`), 'cp from a process substitution onto a hook');
  blocked(sh(root, 'rm -rf <(true) docs'), 'DELETION GUARD', 'rm past a process substitution');
  asked(sh(root, 'shopt -s extglob\nrm -rf @(docs)'), 'RUNTIME INTEGRITY GUARD', 'an extglob operand');
  // A substitution in an xargs command does not come between the producer and the command it feeds.
  each(['ls docs | xargs rm -r$(true)', 'ls docs | xargs rm -r`true`', 'ls docs | xargs rm -r"$(true)"'], c => blocked(sh(root, c), 'DELETION GUARD', c));
  // A case pattern's ) cannot be told from the ) that closes a substitution or a subshell, so the word case there asks, wherever
  // bash might read it as the reserved word.
  each(['x=$(case a in a) rm -rf docs;; esac)', 'echo $(case a in a) echo hi;; esac) && rm -rf docs', '(cd /tmp; case x in esac); rm -rf docs',
    '(cd docs; case x in x) ;; esac; rm decisions/x.md)', 'echo `case a in a) rm -rf docs;; esac`', '(cd /tmp; x=1 case); rm -rf docs'],
  c => asked(sh(root, c), 'could not parse this command', c));
  each(['echo $(date) > src/build.txt', 'd=$(mktemp -d)', 'echo $(git rev-parse HEAD)', 'x=$(cd docs && pwd); rm decisions/x.md', 'diff <(sort src/a.ts) <(sort src/a.ts)',
    "echo \"$(echo 'a)b')\"", 'exec > >(tee -a src/build.log) 2>&1', 'case $x in a) echo hi;; esac'], c => silent(sh(root, c), c));
  asked(sh(root, 'echo $(oops'), 'could not parse this command', 'an unterminated substitution asks');
});

test('F2 a $( ) or backtick inside double quotes is parsed and its commands judged', t => {
  const root = repo(t);
  blocked(sh(root, `echo "$(rm -rf .cl''aude/skills/eidolon)"`), 'RUNTIME INTEGRITY GUARD', 'quoted substitution deleting the installed skill');
  gated(sh(root, `echo "$(cp .eidolon/scratch/evil.mjs .cl''aude/skills/eidolon/ho''oks/guard-bash.mjs)"`), 'quoted substitution overwriting a hook');
  blocked(sh(root, 'echo "`rm -rf docs`"'), 'DELETION GUARD', 'quoted backtick');
  blocked(sh(root, `echo "$(rm -rf do''cs)"`), 'DELETION GUARD', 'quoted substitution with a split name');
  blocked(sh(root, 'echo "a $(echo "$(rm -rf docs)") b"'), 'DELETION GUARD', 'nested quoted substitutions');
  blocked(ps(root, 'echo "$(Remove-Item -Recurse -Force docs)"'), 'DELETION GUARD', 'PowerShell subexpression in double quotes');
  silent(sh(root, "git commit -m \"$(cat <<'EOF'\nfeat: x\n\nbody line\nEOF\n)\""), 'a commit message from a heredoc in a substitution');
  each(['echo "$(git rev-parse HEAD)" > src/sha.txt', 'git commit -m "$(cat msg.txt)"', 'echo "today is `date`"'], c => silent(sh(root, c), c));
});

test('F3 a comment after a heredoc opener does not move where the heredoc body starts', t => {
  const root = repo(t);
  blocked(sh(root, 'cat <<EOF # notes\nEOF\nrm -rf docs\nEOF'), 'DELETION GUARD', 'rm after a commented heredoc');
  gated(sh(root, `cat <<EOF # notes\nEOF\ncp .eidolon/scratch/evil.mjs ${HOOK}\nEOF`), 'cp after a commented heredoc');
  silent(sh(root, 'cat <<EOF # notes\nrm -rf docs\nEOF'), 'the heredoc body itself is still data');
});

test('F4 a heredoc delimiter is the whole word after quote removal', t => {
  const root = repo(t);
  each(["cat <<'EOF'x\nEOFx\nrm -rf docs\nEOF", 'cat <<"EOF"x\nEOFx\nrm -rf docs\nEOF', 'cat <<EOF' + B + 'X\nEOFX\nrm -rf docs\nEOF' + B + 'X',
    'cat <<E"O"F\nEOF\nrm -rf docs\nE"O"F', "cat <<-'EOF'x\n\tEOFx\nrm -rf docs\nEOF"], c => blocked(sh(root, c), 'DELETION GUARD', c));
  each(["cat <<'EOF'\nrm -rf docs\nEOF", 'cat <<-"EOF"\n\trm -rf docs\n\tEOF\necho after', "cat <<'EOF' > src/x.txt\nrm -rf docs\nEOF"], c => silent(sh(root, c), c));
});

test('F5 a backslash-newline is removed as bash removes it, so a protected name split across lines is seen', t => {
  const root = repo(t);
  const cont = B + '\n';
  gated(sh(root, `cp .eidolon/scratch/evil.mjs .cla${cont}ude/skills/eidolon/ho${cont}oks/guard-bash.mjs`), 'a hook path split across lines');
  blocked(sh(root, `rm -rf .g${cont}it/hooks`), 'RUNTIME INTEGRITY GUARD', '.git split across lines');
  blocked(sh(root, `: > docs/deci${cont}sions/0001.md`), 'DELETION GUARD', 'a record split across lines');
  blocked(sh(root, `cp src/a.ts .claude/set${cont}tings.json`), 'RUNTIME INTEGRITY GUARD', 'settings split across lines');
  blocked(sh(root, `cp src/a.ts ".claude/set${cont}tings.json"`), 'RUNTIME INTEGRITY GUARD', 'settings split inside double quotes');
  blocked(sh(root, `rm -rf do${B}\r\ncs`), 'DELETION GUARD', 'a backslash before CRLF');
  silent(sh(root, `ls -la ${cont}  src`), 'a plain continuation between words');
});

test('F10 an ANSI-C \\u escape reads at most four hex digits, as bash does', t => {
  const root = repo(t);
  blocked(sh(root, `cp src/a.ts $'.cla${B}u0075de/settings.json'`), 'RUNTIME INTEGRITY GUARD', 'settings spelled with a u escape before hex letters');
  blocked(sh(root, `cp src/a.ts $'${B}u002eeidolon/policy-manifest.json'`), 'RUNTIME INTEGRITY GUARD', 'policy manifest spelled with a u escape');
  blocked(sh(root, `: > $'docs/${B}u0064ecisions/0001.md'`), 'DELETION GUARD', 'record spelled with a u escape');
  blocked(sh(root, `rm $'docs/${B}U00000064ecisions/x.md'`), 'DELETION GUARD', 'the U escape still reads eight digits');
});

test('F11 PowerShell: a backtick is literal inside single quotes and decoded elsewhere', t => {
  const root = repo(t);
  blocked(ps(root, "echo 'a`'; Remove-Item -Recurse -Force docs # '"), 'DELETION GUARD', 'single-quoted backtick before a delete');
  gated(ps(root, `echo 'a\`'; Copy-Item .eidolon/scratch/evil.mjs ${HOOK} # '`), 'single-quoted backtick before a hook overwrite');
  blocked(ps(root, 'Remove-Item -Recurse -Force "do`u{63}s"'), 'DELETION GUARD', 'a PowerShell 7 unicode escape in double quotes');
  blocked(ps(root, 'Remove-Item -Recurse -Force do`u{63}s'), 'DELETION GUARD', 'a PowerShell 7 unicode escape in a bare word');
  blocked(ps(root, 'Remove-Item -Recurse -Force "docs/d`ecisions"'), 'DELETION GUARD', 'the `e escape is the letter e in Windows PowerShell');
  blocked(ps(root, 'Remove-Item -Recurse -Force ` docs'), 'DELETION GUARD', 'an escaped blank between words is a blank');
  each(["Set-Content src/note.txt 'it''s done'", 'Write-Output "a`tb"', "Write-Output 'C:`temp'"], c => silent(ps(root, c), 'PowerShell ' + c));
});

test('F12 PowerShell: typographic quotes are quotes, and typographic dashes start a parameter', t => {
  const root = repo(t);
  gated(ps(root, `Copy-Item .eidolon/scratch/evil.mjs ${LQ}${HOOK}${RQ}`), 'typographic single quotes around a hook path');
  blocked(ps(root, `Remove-Item -Recurse -Force ${LQ}.git${RQ}`), 'RUNTIME INTEGRITY GUARD', 'typographic single quotes around .git');
  blocked(ps(root, `Remove-Item -Recurse -Force ${LDQ}docs${RDQ}`), 'DELETION GUARD', 'typographic double quotes around docs');
  blocked(ps(root, `Remove-Item -Recurse -Force ${LOWQ}docs${REVQ}`), 'DELETION GUARD', 'low and reversed single quotes');
  blocked(ps(root, `Remove-Item -Recurse ${EN}Path:docs`), 'DELETION GUARD', 'an en dash parameter with a glued value');
  silent(ps(root, `Write-Output ${LQ}it${RQ}${RQ}s${RQ}`), 'a doubled typographic quote is one quote');
});

test('F13 PowerShell: a ( ) expression argument is an operand the parser cannot place', t => {
  const root = repo(t);
  gated(ps(root, "Copy-Item .eidolon/scratch/evil.mjs ('.claude/skills/eidolon/hoo'+'ks/guard-bash.mjs')"), 'an expression naming a hook');
  each(["Remove-Item -Recurse -Force ('.g'+'it')", "Remove-Item -Recurse -Force ('do'+'cs')", "Remove-Item -Recurse -Force @('do'+'cs')",
    "Remove-Item -Recurse -Force -Path:('do'+'cs')", "Remove-Item -Recurse -Force $('do'+'cs')"], c => asked(ps(root, c), 'RUNTIME INTEGRITY GUARD', 'PowerShell ' + c));
  blocked(ps(root, "Remove-Item -Recurse -Force docs('x')"), 'DELETION GUARD', 'an expression glued to a bare word is a separate argument');
  each(["Write-Output ('a'+'b')", 'Get-ChildItem (Join-Path src x)', "[IO.Path]::Combine('src','a.ts')"], c => silent(ps(root, c), 'PowerShell ' + c));
});

test('F25 the & of a 2>&1, >&2 or &> redirection stays in the redirection, and redirections never hide the verb', t => {
  const root = repo(t);
  each(['git commit 2>&1 --no-verify -m wip', 'git 2>&1 commit --no-verify -m wip', 'git push 2>&1 -f origin main', '2>/dev/null git commit -n -m x', 'env 2>&1 git commit --no-verify -m x'],
    c => blocked(sh(root, c), 'COMMIT QUALITY GUARD', c));
  each(['rm 2>&1 -r docs', 'mv 2>&1 docs /tmp/x', 'rm &>/dev/null -r docs', 'rm -r >&2 docs', 'rm >| src/log.txt -r docs'], c => blocked(sh(root, c), '', c));
  blocked(ps(root, 'git commit 2>&1 --no-verify -m wip'), 'COMMIT QUALITY GUARD', 'PowerShell 2>&1 before a flag');
  each(['npm test 2>&1 | tail -5', 'ls > src/list.txt 2>&1', 'git status 2>&1', 'git commit -m ">x" 2>&1', 'echo ">"|cat'], c => silent(sh(root, c), c));
  blocked(sh(root, 'git commit -m ">x" --no-verify'), 'COMMIT QUALITY GUARD', 'a quoted > is not a redirection');
});

test('F26 an arithmetic << is a shift, not a heredoc opener', t => {
  const root = repo(t);
  blocked(sh(root, 'echo $((1<<2))\ngit commit --no-verify -m x'), 'COMMIT QUALITY GUARD', '$(( )) shift then a hook-skipping commit');
  each(['echo $((1<<2))\nrm -r docs', '((x=1<<2))\nrm -r docs', 'echo $[1<<2]\nrm -r docs', 'echo ${a[1<<2]}\nrm -r docs\n2]}', 'a[1<<2]=3\nrm -r docs\n2]=3',
    'echo "$((1<<2))"\nrm -r docs', 'echo $(( (1<<2) ))\nrm -r docs', 'echo ${#x}; rm -r docs', 'x[1]=2 y[2<<1]=3\nrm -r docs\n1]=3',
    'echo ${x:-a;1<<2}\nrm -r docs\n2}',
    // a [ that opens no subscript (an argument, or after env, sudo or timeout) changes nothing: the subshell after it is a command
    'echo a[; (rm -r docs)', 'env a[; (rm -rf docs)', 'sudo a[; (rm -rf docs)', 'timeout 5 a[; (rm -rf docs)',
    // ${ ends at the first }, so what follows it is read as commands again
    'echo ${x//{/}; (rm -rf docs)',
    // a ) inside ${ } is a character: it does not end the subshell, so the cd into docs still applies to the rm
    '(cd docs; echo ${x:-)}; rm decisions/x.md)'], c => blocked(sh(root, c), 'DELETION GUARD', c));
  each(['echo $((1<<2))', 'x=$((16#ff)); echo $x', "cat <<'EOF' > src/x.txt\n$((1<<2))\nEOF"], c => silent(sh(root, c), c));
});

test('F29 bash drops a backslash before any character in every word', t => {
  const root = repo(t);
  blocked(sh(root, 'rm -rf .gi' + B + 't'), 'RUNTIME INTEGRITY GUARD', 'rm -rf .gi\\t');
  blocked(sh(root, 'rm -rf do' + B + 'cs'), 'DELETION GUARD', 'rm -rf do\\cs');
  gated(sh(root, 'cp src/a.ts ho' + B + 'oks/lib.mjs'), 'cp onto ho\\oks/lib.mjs');
  blocked(sh(root, 'cmd /c rd /s /q do' + B + 'cs'), 'DELETION GUARD', 'cmd /c judged as bash hands it over');
  blocked(sh(root, 'cmd /c copy src' + B + 'a.ts .claude' + B + 'settings.local.json'), '', 'cmd /c still judged with its backslashes kept');
  each(['ls src' + B + 'a.ts', 'echo a' + B + ' b', 'echo ' + B + '$HOME'], c => silent(sh(root, c), c));
});

test('F44 a bash -c or eval body holding a variable or a substitution asks', t => {
  const root = repo(t);
  each(["bash -c 'p=.cl; printf {} > ${p}aude/settings.json'", `bash -c 'rm -rf "$0"' docs`, "eval 'x=docs; rm -rf $x'", 'sh -c "rm -rf `printf docs`"', 'bash -c "$(printf rm) -rf docs"'],
    c => asked(sh(root, c), 'RUNTIME INTEGRITY GUARD', c));
  blocked(sh(root, "bash -c 'rm -rf docs'"), 'DELETION GUARD', 'a body without a variable is still parsed');
  each(['bash -c "npm test"', 'eval "echo hi"', "sh -c 'ls src'"], c => silent(sh(root, c), c));
});

test('F50 cmd /c: //c is recognized, and a body with a caret, % or ! the parser cannot expand asks', t => {
  const root = repo(t);
  each(['cmd /c rd /s /q do^cs', 'cmd /c rd /s /q %X%', 'cmd /c "rd /s /q do^cs"', 'cmd /c rd /s /q !X!', 'cmd /v:on /c rd /s /q !X!'],
    c => asked(ps(root, c), 'RUNTIME INTEGRITY GUARD', 'PowerShell ' + c));
  blocked(sh(root, 'cmd //c rd //s //q docs'), 'DELETION GUARD', 'Git Bash cmd //c');
  blocked(ps(root, 'cmd /c rd /s /q docs'), 'DELETION GUARD', 'cmd /c rd docs');
  each(['cmd /c dir src', 'cmd /c echo hello'], c => silent(ps(root, c), 'PowerShell ' + c));
});

test('F59 options after bash -c do not hide the command string', t => {
  const root = repo(t);
  blocked(sh(root, `bash -c -x 'rm -rf docs hoo""ks .gi""t'`), '', 'bash -c -x');
  each(["sh -c -- 'rm -rf docs'", "bash -c -e 'rm -rf docs'", "bash -c -o errexit 'rm -rf docs'", "bash -c - 'rm -rf docs'", "bash -co errexit 'rm -rf docs'", "bash -xc 'rm -rf docs'"],
    c => blocked(sh(root, c), 'DELETION GUARD', c));
  each(["bash -c -e 'npm test'", "sh -c -- 'ls src'"], c => silent(sh(root, c), c));
});
