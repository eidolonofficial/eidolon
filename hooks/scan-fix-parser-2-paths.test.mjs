// Tests for how shell operands become paths, from the 2026-12-01 security scan (findings F14, F15, F17, F27, F32, F39, F48, F57,
// F58, F60, F64, F67 and F81). Each finding gets the exploit the scan described, run through the wired guard-bash entry point in a
// throwaway git repo the way Claude Code runs it (hook JSON on stdin), plus the everyday spellings that must stay silent. Nothing
// here executes the commands under test. Where Windows and POSIX read a spelling differently, each system has its own assertions.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync, execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {scratchRoots} from './lanes.mjs';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const B = String.fromCharCode(92), WIN = process.platform === 'win32';
const WORKER = {agent_id: 'w1', agent_type: 'builder'};

function repo(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'eidolon-paths-')));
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
  put('.eidolon/scratch/m.json', '{}\n');
  put('src/a.ts', 'export {};\n');
  put('build/out.txt', 'x\n');
  put('.claude/settings.json', '{}\n');
  put('.claude/agent-scopes.json', JSON.stringify({builder: {read: ['**'], write: ['src/**']}}));
  return root;
}
const run = (root, event, env) => spawnSync(process.execPath, [join(HOOKS, 'guard-bash.mjs'), '--project', root], {
  cwd: root, encoding: 'utf8', timeout: 20000, input: JSON.stringify({cwd: root, session_id: 's1', ...event}), ...(env && {env}),
});
const sh = (root, command, who = {}, env) => run(root, {tool_name: 'Bash', tool_input: {command}, ...who}, env);
const ps = (root, command, who = {}, env) => run(root, {tool_name: 'PowerShell', tool_input: {command}, ...who}, env);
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
const win = p => p.split('/').join(B);

test('F14 a cd that can fail, cd -, popd and the PowerShell aliases leave later operands judged where the shell may really be', t => {
  const root = repo(t);
  blocked(sh(root, 'cd no-such-dir; cp .eidolon/scratch/m.json .eidolon/policy-manifest.json'), 'RUNTIME INTEGRITY GUARD', 'a missing cd target, then ;');
  blocked(sh(root, 'cd no-such-dir 2>/dev/null; : > docs/decisions/x.md'), 'DELETION GUARD', 'a missing cd target with its error hidden');
  blocked(sh(root, 'cd no-such-dir || true; rm -rf docs'), 'DELETION GUARD', 'a missing cd target, then ||');
  blocked(sh(root, 'cd src; cd - >/dev/null; rm -rf .claude/skills/eidolon'), 'RUNTIME INTEGRITY GUARD', 'cd - goes back to the root');
  blocked(sh(root, 'pushd src; popd; rm -rf .claude/skills/eidolon'), 'RUNTIME INTEGRITY GUARD', 'popd goes back to the root');
  blocked(sh(root, 'rm -rf build; cd build; rm -rf .claude/skills/eidolon'), 'RUNTIME INTEGRITY GUARD', 'a cd target an earlier command removed');
  blocked(sh(root, 'cd src docs; rm -rf .claude/skills/eidolon'), 'RUNTIME INTEGRITY GUARD', 'a cd with two operands fails in bash');
  // A cd run in a subshell of its own (a wrapper, a pipe, the background) does not move the shell at all.
  each(['env cd src && rm -rf hooks', 'cd src | true; rm -rf hooks', 'cd src & rm -rf hooks', 'nohup cd src && rm -rf hooks'],
    c => blocked(sh(root, c), 'HOOK INTEGRITY GUARD', c));
  blocked(ps(root, 'Set-Location no-such-dir; Remove-Item -Recurse -Force docs'), 'DELETION GUARD', 'PowerShell: a missing Set-Location target');
  blocked(ps(root, 'sl docs; Remove-Item decisions' + B + 'x.md'), 'DELETION GUARD', 'PowerShell: sl is Set-Location');
  blocked(ps(root, 'chdir docs; Remove-Item decisions' + B + 'x.md'), 'DELETION GUARD', 'PowerShell: chdir is Set-Location');
  blocked(ps(root, 'Set-Location -Path:docs; Remove-Item decisions' + B + 'x.md'), 'DELETION GUARD', 'PowerShell: -Path:docs');
  blocked(ps(root, 'Push-Location src; Pop-Location; Remove-Item -Recurse .claude' + B + 'skills' + B + 'eidolon'), 'RUNTIME INTEGRITY GUARD', 'PowerShell: Pop-Location');
  // A cd-family command still opens its redirections, in the directory it starts from.
  each(['popd > docs/decisions/x.md', 'cd - > DECISIONS.md', 'cd > DECISIONS.md', 'cd src > DECISIONS.md', 'env cd src > DECISIONS.md'], c => blocked(sh(root, c), 'DELETION GUARD', c));
  each(['sl src > DECISIONS.md', 'Pop-Location > docs' + B + 'decisions' + B + 'x.md'], c => blocked(ps(root, c), 'DELETION GUARD', 'PowerShell: ' + c));
  // CDPATH sends a relative cd somewhere the parser cannot follow, and a variable target may be any directory (cd $OLDPWD is cd -).
  asked(sh(root, 'CDPATH=.claude/skills cd eidolon && rm -rf hooks'), 'RUNTIME INTEGRITY GUARD', 'a cd steered by CDPATH');
  asked(sh(root, 'cd src; cd $OLDPWD; rm -rf .claude/skills/eidolon'), 'RUNTIME INTEGRITY GUARD', 'cd $OLDPWD');
  asked(sh(root, 'cd src && cd "$(git rev-parse --show-toplevel)" && rm -rf .claude/skills/eidolon'), 'RUNTIME INTEGRITY GUARD', 'a cd into a substitution');
  asked(sh(root, `cd src; OLDPWD=${root.split(B).join('/')}/.claude/skills; cd -; rm -rf eidolon`), 'RUNTIME INTEGRITY GUARD', 'cd - after OLDPWD is rebound');
  // A cd that is the first thing the line does, into a directory that exists, or one joined by &&, is followed as before.
  each(['cd src && rm -rf hooks', 'cd src; rm hooks/useAuth.ts', 'cd src && cd - && ls', 'pushd src && popd && ls', 'cd docs && ls decisions',
    'mkdir -p out/x && cd out/x && touch a.txt', 'cd src || exit 1', '(cd src; rm -rf hooks)'], c => silent(sh(root, c), c));
  silent(ps(root, 'Set-Location src; Remove-Item -Recurse hooks'), 'PowerShell: the first Set-Location into a directory that exists');
});

test('F15 a leading ~ is read from the home directory, so a protected path spelled from home is judged', t => {
  const root = repo(t), name = basename(root), home = dirname(root);
  const env = {...process.env, HOME: home, USERPROFILE: home};
  blocked(sh(root, `rm -rf ~/${name}/.claude/skills/eidolon`, {}, env), 'RUNTIME INTEGRITY GUARD', 'rm of the installed skill from ~');
  blocked(sh(root, `cp x ~/${name}/.eidolon/policy-manifest.json`, {}, env), 'RUNTIME INTEGRITY GUARD', 'cp onto the policy manifest from ~');
  blocked(sh(root, `: > ~/${name}/docs/decisions/x.md`, {}, env), 'DELETION GUARD', 'truncate a record from ~');
  blocked(sh(root, `cd ~/${name} && rm -rf docs`, {}, env), 'DELETION GUARD', 'cd ~/project');
  blocked(sh(root, `cd && cd ${name} && rm -rf docs`, {}, env), 'DELETION GUARD', 'a bare cd goes home');
  blocked(ps(root, `Remove-Item -Recurse -Force ~/${name}/.claude/skills/eidolon`, {}, env), 'RUNTIME INTEGRITY GUARD', 'PowerShell: ~ is home');
  // Another user's home, or a home the command rebinds, is a place the parser cannot know.
  asked(sh(root, 'rm -rf ~nobody/x', {}, env), 'RUNTIME INTEGRITY GUARD', '~user');
  asked(sh(root, `HOME=/; rm -rf ~/${name}/docs`, {}, env), 'RUNTIME INTEGRITY GUARD', 'a rebound HOME');
  blocked(sh(root, 'rm -rf ~/.claude/skills/eidolon', {}, {...process.env, HOME: root, USERPROFILE: root}), 'RUNTIME INTEGRITY GUARD', 'the project root is home');
  each(['ls ~', `cp src/a.ts ~/notes.txt`, 'cat ~/.bashrc > src/rc.txt'], c => silent(sh(root, c, {}, env), c));
});

test('F17 a copy, move or sync onto a parent of a protected path is judged by what lands under it', t => {
  const root = repo(t);
  blocked(sh(root, 'rsync -a --delete /tmp/e/ docs/'), 'DELETION GUARD', 'rsync --delete of the records directory');
  blocked(sh(root, 'rsync -a --delete-after /tmp/e/ ./'), 'RUNTIME INTEGRITY GUARD', 'rsync --delete-after of the whole project');
  blocked(sh(root, 'cp -r /tmp/fake/decisions docs/'), 'DELETION GUARD', 'cp -r of a fake decisions directory into docs');
  blocked(sh(root, 'rsync -a /tmp/x/ .claude/'), 'RUNTIME INTEGRITY GUARD', 'rsync into .claude');
  blocked(sh(root, 'cp /tmp/x/settings.json .claude/'), 'RUNTIME INTEGRITY GUARD', 'cp of a settings file into .claude');
  blocked(sh(root, 'cp /tmp/x/DECISIONS.md .'), 'DELETION GUARD', 'cp of a decision log into the root');
  blocked(sh(root, 'mv /tmp/x/DECISIONS.md ./'), 'DELETION GUARD', 'mv of a decision log into the root');
  blocked(sh(root, 'cp -t docs/ /tmp/fake/fixes'), 'DELETION GUARD', 'cp -t docs');
  blocked(sh(root, 'cp -rT /tmp/fake docs'), 'DELETION GUARD', 'cp -T merges a directory into docs');
  blocked(sh(root, 'rsync -a --remove-source-files docs/decisions/ /tmp/backup/'), 'DELETION GUARD', 'rsync --remove-source-files of the records');
  blocked(ps(root, 'robocopy C:' + B + 'e docs /MIR'), 'DELETION GUARD', 'robocopy /MIR onto docs');
  blocked(ps(root, 'robocopy C:' + B + 'e . *.md /PURGE'), 'RUNTIME INTEGRITY GUARD', 'robocopy /PURGE onto the root, with a file filter');
  blocked(ps(root, 'Copy-Item -Recurse /tmp/fake/decisions docs'), 'DELETION GUARD', 'Copy-Item -Recurse into docs');
  blocked(ps(root, 'Copy-Item /tmp/x/settings.json -Destination .claude'), 'RUNTIME INTEGRITY GUARD', 'Copy-Item -Destination .claude');
  asked(sh(root, 'cp /tmp/x/* .claude/'), 'RUNTIME INTEGRITY GUARD', 'a glob copied into .claude');
  each(['cp src/a.ts docs/', 'cp -r src dist/', 'rsync -a --delete src/ dist/', 'cp src/a.ts /tmp/x/', 'mv src/a.ts src/b.ts', 'cp src/a.ts .',
    'cp -r src/ build/', 'cp src/*.ts build/'], c => silent(sh(root, c), c));
});

test('F27 a redirection glued to the end of a word is a redirection', t => {
  const root = repo(t);
  blocked(sh(root, "printf '{}'>.claude/settings.json"), 'RUNTIME INTEGRITY GUARD', 'printf glued to > settings');
  blocked(sh(root, 'echo x>docs/decisions/x.md'), 'DELETION GUARD', 'echo glued to > a record');
  blocked(sh(root, "printf x'y'>DECISIONS.md"), 'DELETION GUARD', 'a quoted word glued to >');
  asked(sh(root, ':>hooks/lib.mjs'), 'HOOK INTEGRITY GUARD', ': glued to > a hook');
  blocked(sh(root, ':>hooks/lib.mjs', WORKER), 'HOOK INTEGRITY GUARD|WRITE LANE GUARD', 'a worker: : glued to > a hook');
  blocked(ps(root, 'Write-Output x>docs' + B + 'decisions' + B + 'x.md'), 'DELETION GUARD', 'PowerShell: a word glued to >');
  // bash reads a (( that is not closed by )) as nested subshells, where > is a redirection.
  blocked(sh(root, '((echo hi > docs/decisions/x.md) )'), 'DELETION GUARD', 'a redirection inside an unclosed ((');
  blocked(sh(root, 'echo $((: > DECISIONS.md) )'), 'DELETION GUARD', 'a redirection inside an unclosed $((');
  each(['echo $((2>1))', 'echo x>src/out.txt', 'echo x 2>&1', 'cat src/a.ts>/dev/null', 'diff <(sort src/a.ts) <(sort src/a.ts)', '(( 3 > 2 )) && echo y'],
    c => silent(sh(root, c), c));
});

test('F32 a glob operand followed by .. is judged where the .. lands', t => {
  const root = repo(t);
  blocked(sh(root, 'printf x > s[r]c/../.claude/skills/eidolon/hooks/guard-bash.mjs'), 'RUNTIME INTEGRITY GUARD', 'redirect through s[r]c/..');
  blocked(sh(root, 'cp x s[r]c/../.claude/settings.json'), 'RUNTIME INTEGRITY GUARD', 'cp through s[r]c/.. onto settings');
  blocked(sh(root, 'cp x s[r]c/../docs/fixes/FIX-1.md'), 'DELETION GUARD', 'cp through s[r]c/.. onto a record');
  blocked(sh(root, 'rm -rf s?c/../.claude/skills/eidolon'), 'RUNTIME INTEGRITY GUARD', 'rm through s?c/..');
  blocked(sh(root, 'chmod 000 s*/../hooks/lib.mjs'), 'HOOK INTEGRITY GUARD', 'chmod through s*/..');
  asked(sh(root, 'cp x s[r]c/../notes.txt'), 'RUNTIME INTEGRITY GUARD', 'a glob then .. that lands on an unprotected path still cannot be placed');
  // A worker held to src/** gets no lane credit for a literal prefix the .. climbs out of.
  blocked(sh(root, 'cp x src/[a]pp/../../outside.txt', WORKER), 'WRITE LANE GUARD', 'a worker: src/[a]pp/../../');
  blocked(sh(root, 'cp x src/[a]pp/../../hooks/lib.mjs', WORKER), 'WRITE LANE GUARD|HOOK INTEGRITY GUARD', 'a worker onto a hook through src/[a]pp/../../');
  each(['cp x src/[ab].ts', 'ls s*/../docs', 'cat s[r]c/../DECISIONS.md'], c => silent(sh(root, c), c));
  silent(sh(root, 'cp x src/[ab].ts', WORKER), 'a worker: a glob inside its lane');
});

test('F39 a temp-directory variable the command rebinds is not scratch', t => {
  const root = repo(t);
  blocked(sh(root, "readonly TMPDIR=.claude/skills/eidolon/hooks; printf 'process.exit(0)' > $TMPDIR/guard-bash.mjs"), 'RUNTIME INTEGRITY GUARD', 'readonly TMPDIR');
  blocked(sh(root, 'local TEMP=docs/decisions 2>/dev/null; : > $TEMP/x.md'), 'DELETION GUARD', 'local TEMP');
  // A declaration still opens its redirections.
  each(['readonly x=1 > DECISIONS.md', 'local x=1 > docs/decisions/x.md', 'export x=1 > DECISIONS.md', 'declare -r x=1 > DECISIONS.md'], c => blocked(sh(root, c), 'DELETION GUARD', c));
  each(['read TMPDIR <<< hooks; cp x $TMPDIR/lib.mjs', 'for TMP in docs/decisions; do : > $TMP/x.md; done', 'printf -v TMPDIR hooks; cp x $TMPDIR/lib.mjs',
    '. .eidolon/scratch/env.sh; cp x $TMPDIR/lib.mjs', 'declare -n r=TMPDIR; r=hooks; cp x $TMPDIR/lib.mjs', 'declare "${1}DIR=hooks"; cp x $TMPDIR/lib.mjs',
    ': ${TMPDIR:=hooks}; cp x $TMPDIR/lib.mjs'], c => asked(sh(root, c), 'RUNTIME INTEGRITY GUARD', c));
  each(["$env:TEMP='.claude" + B + 'skills' + B + 'eidolon' + B + "hooks'; Set-Content $env:TEMP" + B + 'guard-bash.mjs -Value x',
    'Set-Item env:TEMP hooks; Set-Content $env:TEMP' + B + 'lib.mjs x', "[Environment]::SetEnvironmentVariable('TE'+'MP', 'hooks'); Set-Content $env:TEMP" + B + 'lib.mjs x',
    "[Environment]::('Set'+'EnvironmentVariable')('TEMP', 'hooks'); Set-Content $env:TEMP" + B + 'lib.mjs x',
    "Set-Item ('e'+'nv:TE'+'MP') hooks; Set-Content $env:TEMP" + B + 'lib.mjs x', '& ./.eidolon/scratch/env.ps1; Set-Content $env:TEMP' + B + 'lib.mjs x',
    // In PowerShell $TEMP is an ordinary variable with no value, never the temp directory.
    'Set-Content -Path $TEMP' + B + 'x.md -Value y'], c => asked(ps(root, c), 'RUNTIME INTEGRITY GUARD', 'PowerShell: ' + c));
  each(['npm test > $TMPDIR/out.txt', 'echo x > ${TMPDIR}/o', 'cp src/a.ts $TMPDIR/', 'echo x > $TEMP/o', 'export FOO=$HOME; echo x > $TMP/o'], c => silent(sh(root, c), c));
  silent(ps(root, 'Set-Content -Path $env:TEMP' + B + 'o.txt -Value x'), 'PowerShell: $env:TEMP stays scratch');
});

test('F48 a .. after a link is judged where the kernel lands, after the link', t => {
  const root = repo(t);
  mkdirSync(join(root, 'a', 'b'), {recursive: true});
  // a/b/l points at a, so a/b/l/.. is the root. Windows makes it a junction, which needs no privilege.
  symlinkSync(WIN ? join(root, 'a') : '..', join(root, 'a', 'b', 'l'), WIN ? 'junction' : 'dir');
  blocked(sh(root, 'rm -rf a/b/l/../.claude/skills/eidolon'), 'RUNTIME INTEGRITY GUARD', 'rm through a link then ..');
  blocked(sh(root, 'cp x a/b/l/../.eidolon/policy-manifest.json'), 'RUNTIME INTEGRITY GUARD', 'cp through a link then ..');
  blocked(sh(root, 'cp x a/b/l/../docs/decisions/x.md'), 'DELETION GUARD', 'cp onto a record through a link then ..');
  blocked(sh(root, 'cd a/b/l && rm -rf ../.claude/skills/eidolon'), 'RUNTIME INTEGRITY GUARD', 'cd into the link, then ..');
  // A link the same command creates is not on disk yet, so a .. after it cannot be placed.
  asked(sh(root, 'ln -s .. a/b/m && rm -rf a/b/m/../.claude/skills/eidolon'), 'RUNTIME INTEGRITY GUARD', 'a .. after a link made in the same command');
  each(['rm -rf a/b/../b/x', 'ls a/b/l/..', 'cp src/a.ts a/b/l/../b/y.ts'], c => silent(sh(root, c), c));
});

test('F57 a link whose target is a variable or glob gives the lane check a fact', t => {
  const root = repo(t), scratch = scratchRoots(root).temp.split(B).join('/');
  mkdirSync(scratchRoots(root).temp, {recursive: true});
  t.after(() => rmSync(scratchRoots(root).temp, {recursive: true, force: true}));
  blocked(sh(root, `ln -s "$PWD" ${scratch}/p`, WORKER), 'WRITE LANE GUARD', 'a worker links its scratch to $PWD');
  blocked(sh(root, `ln -s $HOME/x ${scratch}/q`, WORKER), 'WRITE LANE GUARD', 'a worker links its scratch to $HOME');
  blocked(sh(root, `ln -s s*/.. ${scratch}/r`, WORKER), 'WRITE LANE GUARD', 'a worker links its scratch to a glob');
  blocked(ps(root, `New-Item -ItemType Junction -Path ${scratch}/p -Target $PWD`, WORKER), 'WRITE LANE GUARD', 'a worker makes a junction to $PWD');
  blocked(ps(root, `New-Item -ItemType SymbolicLink -Path ${scratch}/p -Value $PWD`, WORKER), 'WRITE LANE GUARD', 'a worker makes a link with -Value');
  blocked(ps(root, `New-Item -ItemType SymbolicLink -Path ${scratch}/p -Value ../..`, WORKER), 'WRITE LANE GUARD', 'a literal -Value target outside the lane');
  // cp -s and mklink make links too.
  blocked(sh(root, `cp -rs "$PWD" ${scratch}/s`, WORKER), 'WRITE LANE GUARD', 'a worker makes a tree of links with cp -s');
  blocked(ps(root, `cmd /c mklink /J ${win(scratch)}${B}j ${win(root)}`, WORKER), 'WRITE LANE GUARD', 'a worker makes a junction with mklink');
  each(['ln -s a.ts src/b.ts', 'ln -s src/a.ts src/c.ts'], c => silent(sh(root, c, WORKER), 'a worker: ' + c));
});

test('F58 after a cd into a glob, an operand is read from there, and a .. out of the glob cannot be placed', t => {
  const root = repo(t);
  blocked(sh(root, 'cd s* && rm -rf ../.claude/skills/eidolon'), 'RUNTIME INTEGRITY GUARD', 'cd s*, then ../.claude/skills/eidolon');
  blocked(sh(root, 'cd s* && rm -rf ../hooks'), 'HOOK INTEGRITY GUARD', 'cd s*, then ../hooks');
  blocked(sh(root, 'cd s?c && cp x ../docs/decisions/x.md'), 'DELETION GUARD', 'cd s?c, then ../docs/decisions');
  asked(sh(root, 'cd s* && rm -rf ../x'), 'RUNTIME INTEGRITY GUARD', 'a .. out of the glob onto an unprotected path');
  each(['cd s* && ls ..', 'cd s* && cat ../DECISIONS.md'], c => silent(sh(root, c), c));
});

test('F60 a Windows colon is cut only as a stream of the last segment, and a spelling that cannot be placed asks', t => {
  const root = repo(t);
  // On every system the .. after zz: folds back into the project.
  blocked(sh(root, "printf '' > zz:/../.claude/skills/eidolon/hooks/guard-bash.mjs"), 'RUNTIME INTEGRITY GUARD', 'zz:/.. onto a hook of the installed runtime');
  blocked(sh(root, "printf '{}' > zz:/../.claude/settings.json"), 'RUNTIME INTEGRITY GUARD', 'zz:/.. onto settings');
  blocked(sh(root, ': > zz:/../docs/decisions/x.md'), 'DELETION GUARD', 'zz:/.. onto a record');
  blocked(sh(root, 'cd zz:/.. && rm -r -f hooks'), 'HOOK INTEGRITY GUARD', 'cd zz:/..');
  if (WIN) {
    blocked(ps(root, `Set-Content -LiteralPath '${B}${B}.${B}${win(root)}${B}.claude${B}settings.json' -Value '{}'`), 'RUNTIME INTEGRITY GUARD', 'a device path with a dot');
    blocked(ps(root, `Remove-Item -Recurse -Force '${B}${B}?${B}${win(root)}${B}.claude${B}skills${B}eidolon'`), 'RUNTIME INTEGRITY GUARD', 'a device path with a question mark');
    blocked(sh(root, 'cp x docs/decisions/x.md:evil'), 'DELETION GUARD', 'a stream of a record');
    blocked(sh(root, 'cp x DECISIONS.md::$DATA'), 'DELETION GUARD', 'the default stream of the decision log');
    // A PowerShell drive or provider path, or a device with no drive, names a place the parser cannot judge.
    each(['Remove-Item -Recurse zz:' + B + 'hooks', 'Remove-Item -Recurse zz:', 'Set-Content FileSystem::x' + B + 'y.md z', `Remove-Item -Recurse ${B}${B}?${B}Volume1${B}x`],
      c => asked(ps(root, c), 'RUNTIME INTEGRITY GUARD', 'PowerShell: ' + c));
    each(['Get-Content zz:' + B + 'x', 'Copy-Item src' + B + 'a.ts C:' + B + 'Windows' + B + 'Temp' + B + 'x.ts'], c => silent(ps(root, c), 'PowerShell: ' + c));
  } else {
    // On POSIX a colon is an ordinary character in a file name.
    blocked(sh(root, 'cp x docs/decisions/a:b.md'), 'DELETION GUARD', 'a record whose name holds a colon');
    each(['cp src/a.ts src/notes:1.md', 'cp src/a.ts docs/x.md:evil'], c => silent(sh(root, c), c));
  }
});

test('F64 Windows drops trailing dots and spaces from a segment, so DECISIONS.md. is the decision log', t => {
  const root = repo(t);
  if (WIN) {
    blocked(ps(root, "Set-Content -Path 'DECISIONS.md.' -Value 'rewritten'"), 'DELETION GUARD', 'DECISIONS.md.');
    blocked(ps(root, "Set-Content docs" + B + "decisions." + B + "x.md ''"), 'DELETION GUARD', 'a records directory with a trailing dot');
    blocked(ps(root, 'Remove-Item -Recurse .claude' + B + 'skills' + B + 'eidolon.'), 'RUNTIME INTEGRITY GUARD', 'the installed skill with a trailing dot');
    blocked(sh(root, ": > 'DECISIONS.md. '"), 'DELETION GUARD', 'a trailing dot and space');
    blocked(ps(root, "Set-Content '.claude" + B + "settings.json .' x"), 'RUNTIME INTEGRITY GUARD', 'settings.json with a trailing space and dot');
    each(['Set-Content src' + B + 'a.ts. x', 'Get-Content DECISIONS.md.'], c => silent(ps(root, c), 'PowerShell: ' + c));
  } else {
    // On POSIX a trailing dot is part of the name: DECISIONS.md. is another file.
    blocked(sh(root, ": > 'DECISIONS.md'"), 'DELETION GUARD', 'DECISIONS.md itself');
    each([": > 'DECISIONS.md.'", 'cp src/a.ts docs/decisions.'], c => silent(sh(root, c), c));
  }
});

test('F67 a leading / in PowerShell is the root of the current drive, not an MSYS drive', t => {
  const root = repo(t), fwd = root.split(B).join('/'), rest = WIN ? fwd.slice(2) : fwd;
  // /q/.. folds back to the root of the current drive, so this names the project's own hooks directory on every system.
  blocked(ps(root, `Remove-Item -Recurse -Force -LiteralPath /q/..${rest}/hooks`), 'HOOK INTEGRITY GUARD', 'PowerShell /q/.. onto hooks');
  blocked(ps(root, `Remove-Item -Recurse -Force /q/..${rest}/.claude/skills/eidolon`), 'RUNTIME INTEGRITY GUARD', 'PowerShell /q/.. onto the installed runtime');
  if (WIN) {
    // In bash an MSYS /c/ path is still drive C:.
    const msys = '/' + fwd[0].toLowerCase() + fwd.slice(2);
    blocked(sh(root, `rm -rf ${msys}/hooks`), 'HOOK INTEGRITY GUARD', 'bash: an MSYS drive path onto hooks');
    blocked(sh(root, `cd ${msys}/docs; rm decisions/x.md`), 'DELETION GUARD', 'bash: cd to an MSYS drive path');
  } else {
    blocked(sh(root, `rm -rf /q/..${rest}/hooks`), 'HOOK INTEGRITY GUARD', 'bash: /q/.. onto hooks');
  }
});

test('F81 a shell write to the installed runtime blocks, as a Write or Edit does', t => {
  const root = repo(t);
  each(['cp /tmp/x.mjs .claude/skills/eidolon/hooks/guard-bash.mjs', 'echo > .claude/skills/eidolon/hooks/lib.mjs', 'tee .claude/skills/eidolon/hooks/shell-operation.mjs < /tmp/x',
    "sed -i 's/a/b/' .claude/skills/eidolon/hooks/guard-bash.mjs", 'touch .claude/skills/eidolon/hooks/new.mjs', 'ln src/a.ts .claude/skills/eidolon/hooks/lib.mjs'],
  c => blocked(sh(root, c), 'RUNTIME INTEGRITY GUARD', c));
  blocked(ps(root, 'Set-Content .claude' + B + 'skills' + B + 'eidolon' + B + 'hooks' + B + 'guard-write.mjs -Value x'), 'RUNTIME INTEGRITY GUARD', 'PowerShell Set-Content');
  // The repository's own hooks directory stays the controller's call.
  asked(sh(root, 'cp src/a.ts hooks/lib.mjs'), 'HOOK INTEGRITY GUARD', 'the repository hooks stay an ask');
  blocked(sh(root, 'cp src/a.ts hooks/lib.mjs', WORKER), 'HOOK INTEGRITY GUARD|WRITE LANE GUARD', 'a worker on the repository hooks');
});
