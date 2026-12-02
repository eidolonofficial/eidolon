// Tests for the follow-up items that the automated review of the 2026-12-01 security-scan fixes and the fixers' notes left in
// hooks/shell-operation.mjs (items 1 to 6 of the close-parser-b pass, recorded in docs/fixes/FIX-2026-12-02-close-parser-b.md). Each
// item gets the exploit or the wrong verdict described, run through the wired guard-bash entry point in a throwaway git repo the way
// Claude Code runs it (hook JSON on stdin), plus the everyday spellings that must keep their verdict. The hook runs with an empty home
// directory, so no alias from the machine's own git config takes part. Nothing here executes the commands under test.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync, execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const B = String.fromCharCode(92);

function repo(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'eidolon-close-b-')));
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'eidolon-close-b-home-')));
  t.after(() => { rmSync(root, {recursive: true, force: true}); rmSync(home, {recursive: true, force: true}); });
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
  put('.claude/settings.json', '{}\n');
  put('src/a.ts', 'export {};\n');
  put('build/out.txt', 'x\n');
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

test('item 1 a name git runs is judged as typed even when an alias has that name, and the builtin list is the one git prints', t => {
  const r = repo(t);
  // ls-remote and difftool were missing from the builtin list, so an alias of their name replaced them and the command string they
  // run was never judged, from -c and from a config file alike.
  each(["git -c alias.ls-remote=status ls-remote --upload-pack='rm -rf docs' /tmp/x", "git -c alias.difftool=status difftool -x 'rm -rf docs' HEAD"],
    c => blocked(sh(r, c), 'DELETION GUARD', c));
  r.git('config', 'alias.ls-remote', 'status');
  r.git('config', 'alias.difftool', 'log');
  each(["git ls-remote --upload-pack='rm -rf docs' /tmp/x", "git difftool -x 'rm -rf docs' HEAD"], c => blocked(sh(r, c), 'DELETION GUARD', 'beside a config-file alias: ' + c));
  // A name git has no command for still runs its alias, and an alias that expands to one of those commands is followed to it.
  r.git('config', 'alias.lsr', "ls-remote --upload-pack='rm -rf docs'");
  blocked(sh(r, 'git lsr /tmp/x'), 'DELETION GUARD', 'an alias that expands to ls-remote');
  // git ignores a config-file alias that has the name of one of its commands, the newly listed ones too, so such a shell alias runs nothing.
  r.git('config', 'alias.maintenance', '!rm -rf docs');
  r.git('config', 'alias.fetch-pack', '!rm -rf docs');
  each(['git ls-remote origin', 'git difftool HEAD~1', 'git maintenance run', 'git fetch-pack origin'], c => silent(sh(r, c), c));
});

test('item 2 git takes any unique prefix of a long option, so a one-letter prefix of one that runs a command or writes a file is that option', t => {
  const r = repo(t);
  each(["git push --e='rm -rf docs' /tmp/x", "git clone --u='rm -rf docs' /tmp/x build/y", "git ls-remote --u='rm -rf docs' /tmp/x",
    "git fetch --u 'rm -rf docs' /tmp/x", "git archive --e='rm -rf docs' --remote=/tmp/x HEAD", "git rebase --e='rm -rf docs' HEAD~1",
    "git difftool --e='rm -rf docs' HEAD",
    // ls-remote's hidden --exec and the --upload-pack and --exec of fetch-pack run their value too (checked against git 2.56)
    "git ls-remote --exec='rm -rf docs' /tmp/x", "git fetch-pack --exec='rm -rf docs' /tmp/x", "git fetch-pack --upload-pack='rm -rf docs' /tmp/x",
    // a prefix of an option that writes a file names that file
    'git archive --o=docs/decisions/x.md HEAD', 'git log --out=docs/decisions/x.md -1', 'git diff --o DECISIONS.md', 'git format-patch --output-d=docs/fixes HEAD~1',
    // a prefix of --no-dry-run, and a prefix of --exclude with the value it takes, leave a real clean
    'git clean -n --no -f docs/decisions', 'git clean -f --e -n docs/decisions', 'git clean -f --exc -n docs/decisions'],
  c => blocked(sh(r, c), 'DELETION GUARD', c));
  // The value of -e or --exclude is not a dry run either when the clean has no pathspec.
  each(['git clean -f --e -n', 'git clean -f -e -n', 'git clean -fe -n'], c => asked(sh(r, c), 'COMMIT QUALITY GUARD', 'a forced clean of the whole tree: ' + c));
  each(['git log --oneline -5', 'git diff --output-indicator-new=+ HEAD', 'git push origin main', 'git fetch origin', 'git ls-remote --heads origin',
    "git clean -fd -e '*.log' src", 'git clean -n --exclude=build -fd', 'git clean --dry-run -fdx', 'git rebase -i HEAD~3', 'git archive --format=zip -o build/a.zip HEAD'],
  c => silent(sh(r, c), c));
});

test('item 3 a git config read flag counts only where git reads it as one, so an option value cannot hide what config stores', t => {
  const r = repo(t);
  // An option that takes a value takes the next word whatever it is, and git config stops reading options at its first other word, so a
  // read flag after the name and the value is a value pattern; each of these stores the command (checked against git 2.56).
  each(["git config --comment --get core.fsmonitor 'rm -rf docs'", "git config -f -l core.editor 'rm -rf docs'", "git config --com --list core.fsmonitor 'rm -rf docs'",
    "git config set --comment --get core.fsmonitor 'rm -rf docs'", "git config core.fsmonitor 'rm -rf docs' --get"],
  c => blocked(sh(r, c), 'DELETION GUARD', c));
  each(['git config --get core.editor', "git config --get-regexp '^alias'", 'git config --unset core.editor', 'git config -l', 'git config --list --show-origin',
    'git config get core.editor', 'git config --type bool core.autocrlf false'], c => silent(sh(r, c), c));
});

test('item 4 a command string git config stores runs later where no guard sees it, so storing one asks, and its text is still judged', t => {
  const r = repo(t);
  each(["git config core.fsmonitor 'sh build/watch.sh'", "git config core.sshCommand 'ssh -i build/key'", 'git config --global core.fsmonitor x',
    'git config core.editor vim', 'git config --global core.editor "code --wait"', 'git config hook.x.command sh', 'git config hook.x.event pre-commit',
    "git config trailer.x.cmd 'echo hi'", 'git config remote.origin.uploadpack git-upload-pack', 'git config set core.pager less',
    "git config submodule.lib.update '!make'", 'git config core.alternateRefsCommand true', "git config gpg.ssh.defaultKeyCommand 'ssh-add -L'",
    // a key the parser cannot read may be any of them
    'git config "$K" "sh build/watch.sh"'],
  c => asked(sh(r, c), 'RUNTIME INTEGRITY GUARD', c));
  // The stored text is still judged as the command line it is, and one given with -c for this command runs now and is judged as such.
  each(["git config core.fsmonitor 'rm -rf docs'", "git config hook.x.command 'rm -rf docs'", "git config trailer.x.cmd 'rm -rf docs'",
    "git config remote.origin.uploadpack 'rm -rf docs'", "git -c hook.x.command='rm -rf docs' -c hook.x.event=pre-commit commit -m x",
    "git -c trailer.x.cmd='rm -rf docs' commit --trailer x=y -m x", "git -c remote.origin.uploadpack='rm -rf docs' fetch origin"],
  c => blocked(sh(r, c), 'DELETION GUARD', c));
  each(['git config --get core.editor', 'git config user.name x', 'git config core.autocrlf false', "git config alias.lg 'log --oneline'", 'git config --unset core.fsmonitor',
    'git config --global user.name "$NAME"', 'git -c core.editor=vim commit', 'git -c core.fsmonitor=false status'], c => silent(sh(r, c), c));
});

// Item 5 has two halves. The command word is judged here. Counting a parent of a protected location (docs, .claude, .) among any unmodeled
// verb's operands is left open: it asks on commands earlier tests pin as silent (npm run docs, make docs, docker build -t app ., a worker's
// npm run build whose script is tsc -p .), so it waits for an operator decision and is not asserted either way.
test('item 5 the net judges a command word that is a path, or an unmodeled verb, naming a protected location', t => {
  const r = repo(t);
  // A protected path in the command word is what a split the parser got wrong leaves behind (F1), and a hook, a record or an authority
  // file run as a program is no everyday command.
  each(['.claude/skills/eidolon/hooks/guard-bash.mjs', './hooks/guard-bash.mjs', 'hooks/rm -rf src', 'docs/decisions/x.md --help', 'DECISIONS.md',
    'sudo ./hooks/lib.mjs', '.git/hooks/pre-commit'], c => asked(sh(r, c), 'RUNTIME INTEGRITY GUARD', c));
  asked(ps(r, '.' + B + 'hooks' + B + 'guard-bash.mjs'), 'RUNTIME INTEGRITY GUARD', 'PowerShell: a hook run as a program');
  each(['build/tool src', './node_modules/.bin/tsc -p src', 'node hooks/guard-bash.mjs', '/usr/bin/git status', 'cat docs/decisions/x.md', 'ls hooks'],
    c => silent(sh(r, c), c));
});

test('item 6 git stash push reads its pathspecs without --, and git clone -c and --config are judged as git -c is', t => {
  const r = repo(t);
  each(['git stash push docs/decisions/x.md', 'git stash push -m wip docs/decisions', 'git stash push -q -mwip DECISIONS.md', 'git stash -p docs/fixes/FIX-1.md',
    'git stash push --keep-index -- docs/insights'], c => blocked(sh(r, c), 'DELETION GUARD', c));
  each(["git clone -c core.fsmonitor='rm -rf docs' /tmp/x build/y", "git clone --config filter.x.smudge='rm -rf docs' /tmp/x build/y",
    "git clone --config=core.editor='rm -rf docs' /tmp/x build/y", "git clone --con core.sshCommand='rm -rf docs' git@host:x build/y"],
  c => blocked(sh(r, c), 'DELETION GUARD', c));
  // A command clone -c writes into the new repository's config runs there later, as one git config stores does.
  asked(sh(r, "git clone -c core.sshCommand='ssh -i build/key' git@host:x build/y"), 'RUNTIME INTEGRITY GUARD', 'a command clone -c stores');
  each(['git stash push src/a.ts', 'git stash push -m docs/decisions/x.md', 'git stash', 'git stash list', 'git stash save docs-wip',
    'git clone -c core.autocrlf=false /tmp/x build/y', 'git clone --depth 1 /tmp/x build/y'], c => silent(sh(r, c), c));
});
