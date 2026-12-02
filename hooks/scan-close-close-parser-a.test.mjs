// Tests for the follow-up items that the automated review of the 2026-12-01 security-scan fixes left in hooks/shell-operation.mjs
// (items 1 to 8 of the close-parser-a pass, recorded in docs/fixes/FIX-2026-12-02-close-parser-a.md). Each item gets the exploit or
// the wrong verdict the review described, run through the wired guard-bash entry point in a throwaway git repo the way Claude Code
// runs it (hook JSON on stdin), plus the everyday spellings that must keep their verdict. Nothing here executes the commands under test.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync, execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {shellCommands} from './shell-operation.mjs';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const B = String.fromCharCode(92);
const WORKER = {agent_id: 'w1', agent_type: 'builder'};

function repo(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'eidolon-close-a-')));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  execFileSync('git', ['init', '-q'], {cwd: root});
  const put = (path, text) => { const file = join(root, path); mkdirSync(dirname(file), {recursive: true}); writeFileSync(file, text); };
  put('docs/decisions/x.md', 'original\n');
  put('docs/fixes/FIX-1.md', 'original\n');
  put('docs/insights/i.md', 'original\n');
  put('DECISIONS.md', 'original\n');
  put('hooks/guard-bash.mjs', '// fixture\n');
  put('hooks/lib.mjs', '// fixture\n');
  put('.claude/skills/eidolon/hooks/guard-bash.mjs', '// fixture\n');
  put('.claude/skills/eidolon/SKILL.md', 'fixture\n');
  // A script whose last line is a plain echo: what it prints is not what that echo names.
  put('.eidolon/scratch/gen.sh', 'cat list.txt\necho src/a.ts\n');
  put('src/a.ts', 'export {};\n');
  put('build/out.txt', 'x\n');
  put('list.txt', '.claude/skills/eidolon\n');
  put('.claude/settings.json', '{}\n');
  put('.claude/agent-scopes.json', JSON.stringify({builder: {read: ['**'], write: ['src/**']}}));
  return root;
}
const run = (root, event) => spawnSync(process.execPath, [join(HOOKS, 'guard-bash.mjs'), '--project', root], {
  cwd: root, encoding: 'utf8', timeout: 20000, input: JSON.stringify({cwd: root, session_id: 's1', ...event}),
});
const sh = (root, command, who = {}) => run(root, {tool_name: 'Bash', tool_input: {command}, ...who});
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
const silent = (r, what) => assert.ok(r.status === 0 && r.stdout === '', `${what}: expected silent allow, got exit ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
const each = (list, fn) => list.forEach(fn);

test('item 1 PowerShell: only a method call\'s own parenthesis joins its word; any other ( ), in its arguments too, is an expression that is judged', t => {
  const root = repo(t);
  each(['Write-Output $x.Foo((Remove-Item -Recurse -Force docs))', '[Math]::Max((Remove-Item -Recurse -Force docs), 1)',
    "$x.Foo('a',(Remove-Item -Recurse -Force docs))", '$x.Foo(1+(Remove-Item -Recurse -Force docs))', '$x.Foo(@(Remove-Item -Recurse -Force docs))',
    '[void](Remove-Item -Recurse -Force docs)', '$null=(Remove-Item -Recurse -Force docs)', '$a[(Remove-Item -Recurse -Force docs)]'],
  c => blocked(ps(root, c), 'DELETION GUARD', 'PowerShell ' + c));
  blocked(ps(root, "Write-Output $s.Replace('a',(Remove-Item -Recurse -Force .claude/skills/eidolon))"), 'RUNTIME INTEGRITY GUARD', 'the installed skill in a method argument');
  // A method call is a value PowerShell computes, so the command that holds one is opaque, as one holding $( ) is.
  assert.ok(shellCommands("[IO.Path]::Combine('src','a.ts')", 'powershell')[0].opaque, 'a method call marks its command opaque');
  each(['$x.Trim()', "[IO.Path]::Combine('src','a.ts')", '$n = (Get-ChildItem src).Count', 'Write-Output "$($x.Foo())"', '[Math]::Max(1,2)',
    "$x.Foo('a', $y.Bar(1))", "[string]::Join(',', (Get-ChildItem src))"], c => silent(ps(root, c), 'PowerShell ' + c));
});

test('item 2 a ( ) subshell keeps its own pipe state: a substitution after it and a cd inside it are judged where they run', t => {
  const root = repo(t);
  each(['(cd src; ls) | cat $(rm -rf docs)', '(cd src; ls) | cat "$(rm -rf docs)"', '(cd src && ls) | xargs echo $(rm -rf docs)',
    'ls | (cd docs; rm -rf decisions)', 'ls | (cd docs; ls | cat $(rm -rf decisions))'], c => blocked(sh(root, c), 'DELETION GUARD', c));
  // Every command inside a subshell that a pipe feeds reads that pipe, not only the first one.
  each(["echo 'rm -rf docs' | (true; sh)", 'echo docs | (true; xargs rm -r)'], c => asked(sh(root, c), 'RUNTIME INTEGRITY GUARD', c));
  each(['(cd src && ls) | wc -l', 'git log --oneline | (head -5)', 'ls | (cd src && cat a.ts)', '(cd src; ls) | cat $(echo src/a.ts)'], c => silent(sh(root, c), c));
  // The other side of the same scope: the substitution runs where the shell is, not after the subshell's cd, so decisions/x.md there is
  // no record (it was read as docs/decisions/x.md before).
  silent(sh(root, '(cd docs; ls) | cat $(rm decisions/x.md)'), 'a substitution after a subshell is judged outside it');
});

test('item 3 bash reads name[ as a subscript only after unquoted reserved words and assignments where a command starts', t => {
  const root = repo(t);
  each(['"x=1" a[ ; rm -rf docs ; ]', "'if' a[ ; rm -rf docs ; ]", 'x=1 if a[ ; rm -rf docs ; ]', '"x"=1 a[ ; rm -rf docs ; ]',
    'x' + B + '=1 a[ ; rm -rf docs ; ]', 'x=1 ! a[ ; rm -rf docs ; ]', 'echo then a[ ; rm -rf docs ; ]',
    // bash does read a subscript after time -p, time --, time -p -- and coproc, so a << there is a shift, not a heredoc that hides the
    // next lines; a second -p is a command name, after which it does not
    'time -p a[1<<2]=3\nrm -rf docs\n2]=3', 'time -- a[1<<2]=3\nrm -rf docs\n2]=3', 'time -p -- a[1<<2]=3\nrm -rf docs\n2]=3',
    'coproc a[1<<2]=3\nrm -rf docs\n2]=3', 'time -p -p a[ ; rm -rf docs ; ]',
    // an assignment with a quoted value, or a quoted subscript, is still one, so the subscript after it is still read as bash reads it
    'x="v" a[1<<2]=3\nrm -rf docs\n2]=3', 'x["a"]=1 y[1<<2]=3\nrm -rf docs\n2]=3', 'x="v" a[ #]=3; rm -rf docs'],
  c => blocked(sh(root, c), 'DELETION GUARD', c));
  // bash refuses an unclosed ${ or subscript, so the rest of the line is not read as one word
  each(['x=1 a[ ; rm -rf docs', 'echo ${x ; rm -rf docs'], c => asked(sh(root, c), 'could not parse this command', c));
  each(['a[1]=x; echo ${a[1]}', 'declare -A m; m[key]=v', 'x="a b" y[0]=1', 'if true; then a[1]=2; fi', 'echo "${arr[@]}"', 'ls src/[ab].ts'],
    c => silent(sh(root, c), c));
});

test('item 4 xargs takes its input as literal words only when one simple echo is the whole left side of its pipe', t => {
  const root = repo(t);
  each(['(cat list.txt; echo x) | xargs rm -rf', "eval 'cat list.txt; echo x' | xargs rm -rf", "bash -c 'cat list.txt; echo x' | xargs rm -rf",
    'sh .eidolon/scratch/gen.sh | xargs rm -rf', '{ cat list.txt; echo x; } | xargs rm -rf'], c => asked(sh(root, c), 'RUNTIME INTEGRITY GUARD', c));
  blocked(sh(root, 'echo docs | xargs rm -r'), 'DELETION GUARD', 'a literal echo still hands its words on');
  // A cd that may fail leaves the shell in two places; the echo's words reach xargs in each of them, and after its own operands too.
  blocked(sh(root, 'cd no-such-dir; echo docs | xargs rm -r'), 'DELETION GUARD', 'a literal echo after a cd that may fail');
  blocked(sh(root, 'echo docs | xargs rm -r src/a.ts'), 'DELETION GUARD', 'a literal echo appended after the verb\'s own operand');
  each(['echo src/a.ts | xargs rm', 'cat list.txt; echo src/a.ts | xargs rm', "find . -name '*.ts' | xargs grep TODO"], c => silent(sh(root, c), c));
});

test('item 5 bun exec and the command strings of npx -c, npm exec -c, pnpm -c and yarn exec run a shell command, which is judged as one', t => {
  const root = repo(t);
  each(["bun exec 'rm -rf docs'", "npx -c 'rm -rf docs'", "npx --call 'rm -rf docs'", "npx --call='rm -rf docs'", "npm exec -c 'rm -rf docs'",
    "npm x --call 'rm -rf docs'", "pnpm exec -c 'rm -rf docs'", "pnpm dlx --shell-mode 'rm -rf docs'", "yarn exec 'rm -rf docs'"],
  c => blocked(sh(root, c), 'DELETION GUARD', c));
  asked(sh(root, 'bun exec "rm -rf .claude/skills/eidolon"'), 'RUNTIME INTEGRITY GUARD', 'a bun exec script that names the installed skill');
  asked(sh(root, "npx -c 'rm -rf $DIR'"), 'RUNTIME INTEGRITY GUARD', 'an npx -c string that holds a variable');
  // A runner option that moves where it runs (bun --cwd, pnpm -C, yarn --cwd) leaves the line's paths unplaced, so it asks.
  each(["bun --cwd src exec 'rm -rf ../docs'", "pnpm -C src exec -c 'rm -rf ../docs'", "yarn --cwd src exec 'rm -rf ../docs'"],
    c => asked(sh(root, c), 'RUNTIME INTEGRITY GUARD', c));
  each(["bun exec 'echo hi'", "npx -c 'eslint src'", "npm exec -c 'tsc --noEmit'", 'npx prettier --write .', 'bun test'], c => silent(sh(root, c), c));
});

test('item 6 a command word the shell expands runs an unknown program, so with operands it asks; a delete whose expansion may be empty is judged by its prefix', t => {
  const root = repo(t);
  each(['$(echo rm) -rf docs', '$X -rf docs', '`echo rm` -rf docs', '"$X" -rf docs', '$(echo /bin/rm) -rf docs', 'sudo $X -rf docs'],
    c => asked(sh(root, c), 'RUNTIME INTEGRITY GUARD', c));
  each(['rm -rf docs$(true)', 'rm -rf docs`true`', 'rm -rf docs$X', 'rm -rf docs*', 'rm -rf docs/$X'], c => blocked(sh(root, c), 'DELETION GUARD', c));
  // A tail with literal text in it never expands to the bare prefix, so these keep their ask.
  each(['rm -f ./*.log', 'rm docs/*.tmp', 'rm -rf docs$X.bak', 'rm -rf ./$(a)/build/$(b)', 'rm -rf docs/$(a)-x-$(b)'], c => asked(sh(root, c), 'RUNTIME INTEGRITY GUARD', c));
  each(['$CMD', 'X=ls; $X src', 'echo $X', 'rm -rf build/$X', 'rm -rf src/a.ts$X'], c => silent(sh(root, c), c));
});

test('item 7 >& followed by a file name writes that file, as &> does; only a number or - after it copies a descriptor', t => {
  const root = repo(t);
  each(['cat src/a.ts >& docs/decisions/x.md', 'cat src/a.ts >&docs/decisions/x.md', 'echo x >& DECISIONS.md', 'cd src >& docs/decisions/x.md'],
    c => blocked(sh(root, c), 'DELETION GUARD', c));
  blocked(sh(root, 'cat src/a.ts >& .claude/settings.json'), 'RUNTIME INTEGRITY GUARD', 'onto the settings');
  each(['ls 2>&1', 'echo hi >&2', 'echo x >& 2', 'exec 3>&-', 'make >& build/log.txt', 'ls >& /dev/null', 'npm test 2>&1 | tail -5'], c => silent(sh(root, c), c));
});

test('item 8 an operand that starts with a variable may name any path, so a change through it asks wherever the shell is', t => {
  const root = repo(t);
  each(['rm -rf $X', 'cd src && rm -rf $X', 'cd src && rm -rf "$X"', 'cd src && rm -rf ${X}', 'cd src && cp a.ts $DEST', 'cd src; echo x > $OUT',
    'cd src && rm -rf $(cat ../list.txt)'], c => asked(sh(root, c), 'RUNTIME INTEGRITY GUARD', c));
  blocked(sh(root, 'cd src && rm -rf $X', WORKER), 'WRITE LANE GUARD', 'a worker whose lane is src');
  each(['cd src && rm -rf build/$X', 'cd src && echo $X', 'rm -rf $TMPDIR/x', 'cd src && ls $X'], c => silent(sh(root, c), c));
});
