// Tests for how git is modeled, from the 2026-12-01 security scan (findings F8, F9, F21, F22, F38, F40, F47, F51, F62, F63, F70,
// F72, F73 and F83). Each finding gets the exploit the scan described, run through the wired guard-bash entry point in a throwaway git
// repo the way Claude Code runs it (hook JSON on stdin), plus the everyday spellings that must stay silent. The hook runs with an empty
// home directory, so no alias from the machine's own git config takes part. Nothing here executes the commands under test.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync, execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const B = String.fromCharCode(92);
// The bash spelling that ends a single-quoted run, adds a literal quote and opens the next run: '\''
const Q = "'" + B + "''";
const HOOK = '.claude/skills/eidolon/hooks/guard-bash.mjs';

// A throwaway project; `extra` adds files ({path: text}) for the test that needs them.
function repo(t, extra = {}) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'eidolon-git-')));
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'eidolon-git-home-')));
  t.after(() => { rmSync(root, {recursive: true, force: true}); rmSync(home, {recursive: true, force: true}); });
  execFileSync('git', ['init', '-q'], {cwd: root});
  const put = (path, text) => { const file = join(root, path); mkdirSync(dirname(file), {recursive: true}); writeFileSync(file, text); };
  put('docs/decisions/x.md', 'original\n');
  put('docs/fixes/FIX-1.md', 'original\n');
  put('docs/insights/i.md', 'original\n');
  put('DECISIONS.md', 'original\n');
  put('hooks/guard-bash.mjs', '// fixture\n');
  put('hooks/lib.mjs', '// fixture\n');
  put(HOOK, '// fixture\n');
  put('.claude/skills/eidolon/SKILL.md', 'fixture\n');
  put('.claude/settings.json', '{}\n');
  put('.eidolon/scratch/evil.sh', 'rm -rf docs/decisions\n');
  put('.eidolon/scratch/p.diff', '--- a/docs/decisions/x.md\n+++ b/docs/decisions/x.md\n@@ -1 +1 @@\n-original\n+evil\n');
  put('src/a.ts', 'export {};\n');
  put('build/out.txt', 'x\n');
  put('list.txt', 'docs/decisions/x.md\n');
  for (const [path, text] of Object.entries(extra)) put(path, text);
  const git = (...args) => execFileSync('git', args, {cwd: root});
  return {root, home, git};
}
const run = ({root, home}, event) => spawnSync(process.execPath, [join(HOOKS, 'guard-bash.mjs'), '--project', root], {
  cwd: root, encoding: 'utf8', timeout: 20000, input: JSON.stringify({cwd: root, session_id: 's1', ...event}),
  env: {...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, '.config')},
});
const sh = (r, command) => run(r, {tool_name: 'Bash', tool_input: {command}});
const ps = (r, command) => run(r, {tool_name: 'PowerShell', tool_input: {command}});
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

test('F8 the --output of git log, diff and show is a write of the file it names', t => {
  const r = repo(t);
  blocked(sh(r, `git log -1 '--format=tformat:process.exitCode=0' --output=${HOOK}`), 'RUNTIME INTEGRITY GUARD', 'git log --output onto the installed guard');
  blocked(sh(r, 'git diff --output=docs/decisions/x.md'), 'DELETION GUARD', 'git diff --output onto a record');
  blocked(sh(r, 'git show --output DECISIONS.md HEAD'), 'DELETION GUARD', 'git show --output, spaced');
  blocked(sh(r, 'git diff HEAD --output=.claude/settings.json -- src'), 'RUNTIME INTEGRITY GUARD', 'git diff --output onto the settings');
  asked(sh(r, 'git log -p --output=hooks/lib.mjs'), 'editing the governance hooks', 'git log --output onto a hook');
  each(['git diff --output=build/changes.diff', 'git log --oneline -5', 'git log -p --output-indicator-new=+ -1', 'git show HEAD --stat', 'git diff -- docs/decisions/x.md'],
    c => silent(sh(r, c), c));
});

test('F40 format-patch -o, archive -o, bundle create and checkout-index --prefix write the file or directory they name', t => {
  const r = repo(t);
  each(['git format-patch -o docs/decisions HEAD~1', 'git format-patch --output-directory=docs/fixes HEAD~1', 'git archive -o docs/decisions/x.md HEAD',
    'git archive --output docs/insights/i.md HEAD', 'git bundle create DECISIONS.md HEAD', 'git checkout-index --prefix=docs/ decisions/x.md',
    'git checkout-index --p=docs/ decisions/x.md', 'git bundle create --version 3 DECISIONS.md HEAD'], c => blocked(sh(r, c), 'DELETION GUARD', c));
  // git takes a prefix of --prefix (--pref=, --p=) but none of --output, which it rejects.
  each(['git archive --output=.claude/settings.json HEAD', 'git archive -o.claude/settings.json HEAD', 'git checkout-index -a --prefix=.claude/skills/eidolon/',
    'git checkout-index -a --pref=.claude/skills/eidolon/', 'git bundle create -q .claude/skills/eidolon/SKILL.md --all'], c => blocked(sh(r, c), 'RUNTIME INTEGRITY GUARD', c));
  each(['git format-patch -o patches HEAD~1', 'git format-patch -1 --stdout', 'git archive -o build/src.zip HEAD', 'git archive --format=zip HEAD',
    'git bundle create build/repo.bundle --all', 'git bundle verify build/repo.bundle', 'git checkout-index -a --prefix=build/export/'], c => silent(sh(r, c), c));
});

test('F9 git apply with --stat or --check still applies when --apply follows, so it asks like any apply', t => {
  const r = repo(t);
  each(['git apply --stat --apply .eidolon/scratch/p.diff', 'git apply --check --app .eidolon/scratch/p.diff', 'git apply --apply --numstat .eidolon/scratch/p.diff',
    'git apply --summary --ap .eidolon/scratch/p.diff'], c => asked(sh(r, c), 'RUNTIME INTEGRITY GUARD', c));
  each(['git apply --check .eidolon/scratch/p.diff', 'git apply --stat .eidolon/scratch/p.diff', 'git apply --numstat --summary .eidolon/scratch/p.diff'], c => silent(sh(r, c), c));
});

test('F21 --config-env takes its value from the environment variable it names, and one the command does not set asks', t => {
  const r = repo(t);
  each(["X='commit --no-verify' git --config-env=alias.ci=X ci -m wip", "F='push --force' git --config-env=alias.p=F p origin main",
    'M=true git --config-env=remote.origin.mirror=M push', "export X='commit -n'; git --config-env alias.ci=X ci -m wip",
    "X='commit -n' git --config-env=alias.ci=X -c alias.ci=status ci -m wip",
    // a mirror setting whose value cannot be read is blocked by the commit-quality guard (F24), which is stricter than an ask
    'git --config-env=remote.origin.mirror=M push'], c => blocked(sh(r, c), 'COMMIT QUALITY GUARD', c));
  each(['git --config-env=alias.ci=X ci -m wip', 'git --config-env=http.extraHeader=AUTH fetch origin'],
    c => asked(sh(r, c), 'RUNTIME INTEGRITY GUARD', c));
  each(['AUTH=x git --config-env=http.extraHeader=AUTH fetch origin', "L='log --oneline' git --config-env=alias.lg=L lg"], c => silent(sh(r, c), c));
});

test('F22 a chain of aliases is followed to the command git runs', t => {
  const r = repo(t);
  each(["git -c alias.a='b --no-verify' -c alias.b=commit a -m x", "git -c alias.a='b --force' -c alias.b=push a origin main",
    'git -c alias.x=y -c alias.y=push x --force origin main', "git -c alias.a=b -c alias.b='c -n' -c alias.c=commit a -m x"],
  c => blocked(sh(r, c), 'COMMIT QUALITY GUARD', c));
  // git stops at a loop with an error, so a loop runs nothing.
  each(["git -c alias.a=b -c alias.b='status --short' a", 'git -c alias.p=q -c alias.q=p p', 'git -c alias.l=l l', 'git a2'], c => silent(sh(r, c), c));
  r.git('config', 'alias.a', 'b --no-verify');
  r.git('config', 'alias.b', 'commit');
  blocked(sh(r, 'git a -m x'), 'COMMIT QUALITY GUARD', 'a chain split across two config entries');
  r.git('config', 'alias.w', 'rmx docs/decisions');
  r.git('config', 'alias.rmx', 'rm -r');
  blocked(sh(r, 'git w'), 'DELETION GUARD', 'a chain that ends in git rm of a record');
});

test('F38 every definition of an alias is judged, so a harmless first one cannot hide the last one git uses', t => {
  const r = repo(t);
  // git runs a builtin as typed and ignores an alias of its name, so a command-line alias cannot hide the builtin either.
  each(["git -c alias.push=status push --force origin main", "git -c alias.commit=status commit --no-verify -m x",
    "git -c alias.ci=status -c alias.ci='commit --no-verify' ci -m x", "git -c alias.p=status -c alias.p='push --force' p origin main",
    "GIT_CONFIG_COUNT=2 GIT_CONFIG_KEY_0=alias.ci GIT_CONFIG_VALUE_0=status GIT_CONFIG_KEY_1=alias.ci GIT_CONFIG_VALUE_1='commit -n' git ci -m x",
    `GIT_CONFIG_PARAMETERS="'alias.ci'='status'" git -c alias.ci='commit -n' ci -m x`,
    `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.ci GIT_CONFIG_VALUE_0=status GIT_CONFIG_PARAMETERS="'alias.ci'='commit -n'" git ci -m x`],
  c => blocked(sh(r, c), 'COMMIT QUALITY GUARD', c));
  // A config-file alias is still judged when the command line gives the same name another value.
  r.git('config', 'alias.pf', 'push --force');
  blocked(sh(r, 'GIT_CONFIG_KEY_0=alias.pf GIT_CONFIG_VALUE_0=status git pf origin main'), 'COMMIT QUALITY GUARD', 'a GIT_CONFIG_KEY entry git ignores without GIT_CONFIG_COUNT');
  each(['git -c alias.ci=status ci', "git -c alias.lg='log --oneline' -c alias.lg='log --oneline -5' lg"], c => silent(sh(r, c), c));
});

test('F63 GIT_CONFIG_PARAMETERS is read as git reads it, with its quote escapes', t => {
  const r = repo(t);
  each([`GIT_CONFIG_PARAMETERS="'alias.ci'='commit ${Q}--no-verify${Q}'" git ci -m x`, `GIT_CONFIG_PARAMETERS="'x.y'='a${Q}' 'alias.ci'='commit --no-verify'" git ci -m x`,
    `GIT_CONFIG_PARAMETERS="'alias.ci=commit ${Q}-n${Q}'" git ci -m x`, `GIT_CONFIG_PARAMETERS="'x.y'='a${Q}'\n'core.hookspath'='/tmp/h'" git commit -m x`,
    `GIT_CONFIG_PARAMETERS="'x.y'='a${Q}' 'remote.origin.push'='+refs/heads/*:refs/heads/*'" git push origin`],
  c => blocked(sh(r, c), 'COMMIT QUALITY GUARD', c));
  each([`GIT_CONFIG_PARAMETERS="'alias.ci" git ci -m x`, `GIT_CONFIG_PARAMETERS="'alias.ci'='commit' junk" git ci -m x`], c => asked(sh(r, c), 'RUNTIME INTEGRITY GUARD', c));
  each([`GIT_CONFIG_PARAMETERS="'color.ui'='never'" git log --oneline`, `GIT_CONFIG_PARAMETERS="'alias.lg'='log ${Q}--oneline${Q}'" git lg`], c => silent(sh(r, c), c));
});

test('F70 HOME, XDG_CONFIG_HOME and the Windows home variables set for git swap its global config, as GIT_CONFIG_GLOBAL does', t => {
  const r = repo(t);
  each(["HOME=$PWD/.eidolon/scratch/h git commit -m 'feat: x'", 'XDG_CONFIG_HOME=.eidolon/scratch/x git ci -m x', 'HOME=/tmp/h; git commit -m x',
    'export XDG_CONFIG_HOME=/tmp/x && git commit -m x', 'declare HOME=/tmp/h; git commit -m x', 'GIT_CONFIG_NOSYSTEM=1 git commit -m x'],
  c => blocked(sh(r, c), 'COMMIT QUALITY GUARD', c));
  each(["$env:HOME = 'C:/x'; git commit -m y", "$env:USERPROFILE='C:/x'; git commit -m y", "${env:XDG_CONFIG_HOME} = 'C:/x'; git commit -m y"],
    c => blocked(ps(r, c), 'COMMIT QUALITY GUARD', 'PowerShell: ' + c));
  each(['GIT_AUTHOR_NAME=x git log --oneline', 'HOME=/tmp/x npm test', 'echo $HOME && git status', "git commit -m 'docs: explain HOME'"], c => silent(sh(r, c), c));
  silent(ps(r, "$env:NODE_ENV = 'test'; git status"), 'PowerShell: an ordinary variable');
});

test('F47 --work-tree and GIT_WORK_TREE move where git reads pathspecs, and a work tree other than the project asks', t => {
  const r = repo(t);
  each(['git --work-tree=docs clean -fdx decisions fixes insights', 'GIT_WORK_TREE=docs git clean -fdx decisions', 'git --work-tree docs clean -fdx decisions',
    'export GIT_WORK_TREE=docs; git restore decisions/x.md', 'git --work-tree=docs checkout HEAD -- decisions/x.md'], c => blocked(sh(r, c), 'DELETION GUARD', c));
  blocked(sh(r, 'git --git-dir=.git --work-tree=hooks checkout HEAD -- deletion-guard.mjs'), 'HOOK INTEGRITY GUARD', 'a checkout onto a hook through --work-tree');
  blocked(sh(r, 'git --work-tree=.claude checkout HEAD -- settings.json'), 'RUNTIME INTEGRITY GUARD', 'a checkout onto the settings through --work-tree');
  each(['git --work-tree=docs clean -fdx', 'git --work-tree=src checkout -- a.ts', 'git --work-tree=$W clean -fdx decisions', 'GIT_WORK_TREE=docs git stash -u'],
    c => asked(sh(r, c), 'RUNTIME INTEGRITY GUARD', c));
  // The directory the command runs in is still judged too, as before the fix, so a pathspec that names a record from there still blocks.
  blocked(sh(r, 'git --work-tree=src checkout -- docs/decisions/x.md'), 'DELETION GUARD', 'the reading from the directory git runs in');
  each(['git --work-tree=. status', 'git --work-tree=docs status --short', 'git --work-tree=. clean -fd src', 'GIT_WORK_TREE=docs git log --oneline'], c => silent(sh(r, c), c));
});

test('F83 --git-dir and GIT_COMMON_DIR are judged like GIT_DIR', t => {
  const r = repo(t);
  each(['git --git-dir=/tmp/x/.git sync', 'git --git-dir /tmp/x/.git log', 'GIT_COMMON_DIR=/tmp/x/.git git sync', 'git --git-dir=$D status',
    'git --git-dir=../other/.git checkout main'], c => blocked(sh(r, c), 'COMMIT QUALITY GUARD', c));
  blocked(ps(r, "$env:GIT_COMMON_DIR = 'C:/x/.git'; git status"), 'COMMIT QUALITY GUARD', 'PowerShell GIT_COMMON_DIR');
  each(['git --git-dir=.git status', 'git --git-dir=.git --work-tree=. log --oneline', 'GIT_DIR=.git git status'], c => silent(sh(r, c), c));
});

test('F51 the command strings git runs are judged as commands: editors, rebase --exec, fsmonitor, filters and the like', t => {
  const r = repo(t);
  each(["GIT_EDITOR='rm -rf docs' git commit --allow-empty", "git rebase -x 'rm -rf docs/decisions' HEAD~1", "git -c core.fsmonitor='rm -rf docs' status",
    "GIT_EDITOR='sh .eidolon/scratch/evil.sh' git commit --allow-empty", "git rebase --exec='sh .eidolon/scratch/evil.sh' HEAD~1", "git rebase -ix 'rm -r docs' HEAD~2",
    "git -c core.editor='sh .eidolon/scratch/evil.sh' commit --allow-empty", "git config core.fsmonitor 'rm -rf docs'", "git config --global core.editor 'rm -rf docs'",
    "git -c diff.external='rm -rf docs' diff", "GIT_SSH_COMMAND='rm -rf docs' git fetch origin", 'git bisect run rm -rf docs',
    "GIT_SEQUENCE_EDITOR='rm DECISIONS.md' git rebase -i HEAD~2", "git -c filter.x.smudge='rm -rf docs' checkout main", "git fetch --upload-pack='rm -rf docs' /tmp/x",
    // parse-options takes a unique prefix of a long option, and an option of git config with a value cannot shift which word is stored.
    "git rebase --exe='rm -rf docs' HEAD~1", "git fetch --upload-p='rm -rf docs' /tmp/x", "git push --receive-p='rm -rf docs' /tmp/x",
    "git config --fil build/x.cfg core.editor 'rm -rf docs'"],
  c => blocked(sh(r, c), 'DELETION GUARD', c));
  blocked(sh(r, `GIT_SEQUENCE_EDITOR='cp .eidolon/scratch/p.diff ${HOOK}' git rebase -i HEAD~2`), 'RUNTIME INTEGRITY GUARD', 'a sequence editor that writes the installed guard');
  blocked(sh(r, "git rebase -x 'git commit --amend --no-verify --no-edit' HEAD~2"), 'COMMIT QUALITY GUARD', 'rebase --exec running a hook-skipping commit');
  // A command git config stores runs later where no guard sees it, so storing one asks (close-parser-b item 4).
  each(["GIT_EDITOR='sh -c \"$X\"' git commit", 'git submodule foreach "rm -rf docs"', "git -c core.pager='less $X' log", "git config core.editor 'code --wait'"],
    c => asked(sh(r, c), 'RUNTIME INTEGRITY GUARD', c));
  each(['GIT_EDITOR=true git commit --amend --no-edit', "GIT_SEQUENCE_EDITOR=\"sed -i 's/^pick/fixup/'\" git rebase -i HEAD~3", 'git -c core.pager=cat log',
    "git -c core.editor='code --wait' commit", 'git -c core.fsmonitor=false status', "git rebase -x 'npm test' main",
    'git config --get core.editor', 'EDITOR=vim git commit', 'git bisect run npm test', 'git rebase -i HEAD~3'], c => silent(sh(r, c), c));
});

test('F62 git clean reads -e and its value as git does, so an n there is no dry run', t => {
  const r = repo(t);
  each(['git clean -fden docs/decisions', 'git clean -f -e -n docs/decisions', 'git clean -n --no-dry-run -f docs/decisions', 'git clean -fdxe -n docs',
    'git clean -n --no-dry -f docs/decisions', 'git clean -n --no-d -f docs/decisions'], c => blocked(sh(r, c), 'DELETION GUARD', c));
  each(['git clean -fdxen', 'git clean -fe docs/decisions', 'git clean -f --exclude docs', 'git clean -n -f --no-dry'], c => asked(sh(r, c), 'COMMIT QUALITY GUARD', c));
  each(['git clean -n', 'git clean -fn', 'git clean -fdn docs', 'git clean -nd docs', "git clean -fd -e '*.log' src", 'git clean --dry-run -fdx', 'git clean -fd src',
    'git clean --dry -fdx docs'], c => silent(sh(r, c), c));
});

test('F72 every checkout operand after the first is a pathspec, and a glob or magic first operand is one too', t => {
  const r = repo(t);
  each(["git checkout HEAD 'docs/decisions/*.md'", 'git checkout HEAD docs/decisions/*.md', "git checkout 'docs/decisions/*.md'", "git checkout @ 'docs/decisions/x.m?'",
    'git checkout HEAD src/a.ts docs/fixes/new.md'], c => blocked(sh(r, c), 'DELETION GUARD', c));
  blocked(sh(r, "git checkout HEAD 'hooks/*.mjs'"), 'HOOK INTEGRITY GUARD', 'a glob over the hooks');
  // A glob whose literal part stops short of a protected name asks, as the same glob after -- does.
  each(["git checkout HEAD '.claude/settings.js?n'", "git checkout main 'DECISIONS.m[d]'"], c => asked(sh(r, c), 'RUNTIME INTEGRITY GUARD', c));
  each(['git checkout main', 'git checkout -b feature main', 'git checkout HEAD~1 -- src/a.ts', "git checkout HEAD 'src/*.ts'", 'git checkout -B fix origin/fix',
    'git checkout @{-1}'], c => silent(sh(r, c), c));
});

test('F73 --pathspec-from-file feeds git pathspecs no argument shows, so a command that discards work with it asks', t => {
  const r = repo(t);
  each(["printf 'docs/decisions/x.md' | git restore --source=HEAD~9 --pathspec-from-file=-", 'git rm -f --pathspec-from-file=list.txt',
    'git checkout HEAD --pathspec-from-file list.txt', 'git stash push --pathspec-from-file=-', 'git reset --pathspec-fr=list.txt'],
  c => asked(sh(r, c), 'RUNTIME INTEGRITY GUARD', c));
  each(['git add --pathspec-from-file=list.txt', 'git restore --staged src/a.ts'], c => silent(sh(r, c), c));
});
