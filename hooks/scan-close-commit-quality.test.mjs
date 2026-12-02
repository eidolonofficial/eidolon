// Tests for the follow-up items left on commit-quality-guard.mjs after the 2026-12-01 security scan fixes (docs/fixes/
// FIX-2026-12-02-close-commit-quality.md): git http-push, a -- that may be a rebase option's value, reset --hard, --merge and --keep by
// any prefix and as a whole-tree command, a brace in the subcommand word, merge -S and --gpg-sign, any nonzero integer as a true mirror
// setting, and the PowerShell setters of GIT_COMMON_DIR, GIT_WORK_TREE and the home variables. Same rules as
// scan-fix-commit-quality.test.mjs: every case drives the wired entry point (guard-bash.mjs) in a throwaway git repo, hook JSON on stdin,
// nothing the guard judges is executed, and each verdict is checked by its reason text, so an ask that fires for another reason does not
// pass a case. The hook runs with an empty home directory, so no alias from the machine's own git config takes part.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync, execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {evalCommitQuality} from './commit-quality-guard.mjs';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const B = String.fromCharCode(92);
const WORKER = {agent_id: 'w1', agent_type: 'builder'};

function repo(t, {scopes = {builder: {read: ['**'], write: ['src/**']}}} = {}) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'eidolon-close-cq-')));
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'eidolon-close-cq-home-')));
  t.after(() => { rmSync(root, {recursive: true, force: true}); rmSync(home, {recursive: true, force: true}); });
  execFileSync('git', ['init', '-q', '-b', 'main'], {cwd: root});
  const put = (path, text) => { const file = join(root, path); mkdirSync(dirname(file), {recursive: true}); writeFileSync(file, text); };
  put('docs/decisions/x.md', 'original\n');
  put('DECISIONS.md', 'original\n');
  put('hooks/guard-bash.mjs', '// fixture\n');
  put('hooks/lib.mjs', '// fixture\n');
  put('src/a.ts', 'export {};\n');
  put('.claude/settings.json', '{}\n');
  if (scopes) put('.claude/agent-scopes.json', JSON.stringify(scopes));
  const g = (...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...a], {cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']});
  // Commit `files` on the current branch.
  const commit = (message, files) => { for (const [path, text] of Object.entries(files)) put(path, text); g('add', '-A'); g('commit', '-q', '-m', message); };
  // A branch made off main that commits each of `commits` in turn; the checkout returns to main.
  const branch = (name, ...commits) => { g('checkout', '-q', '-b', name, 'main'); commits.forEach((files, k) => commit(name + k, files)); g('checkout', '-q', 'main'); };
  commit('base', {});
  return {root, home, g, commit, branch};
}
const run = ({root, home}, event) => spawnSync(process.execPath, [join(HOOKS, 'guard-bash.mjs'), '--project', root], {
  cwd: root, encoding: 'utf8', timeout: 20000, input: JSON.stringify({cwd: root, session_id: 's1', ...event}),
  env: {...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, '.config')},
});
const sh = (r, command, extra = {}) => run(r, {tool_name: 'Bash', tool_input: {command}, ...extra});
const ps = (r, command) => run(r, {tool_name: 'PowerShell', tool_input: {command}});
const reason = r => { try { const o = JSON.parse(r.stdout || '{}').hookSpecificOutput; return o?.permissionDecision === 'ask' ? o.permissionDecisionReason : null; } catch { return null; } };
const asked = (r, why, what) => {
  assert.equal(r.status, 0, `${what}: expected ask (exit 0), got exit ${r.status}\nstderr: ${r.stderr}`);
  const text = reason(r);
  assert.ok(text, `${what}: expected ask, got stdout: ${r.stdout}`);
  assert.match(text, why, what);
};
const blocked = (r, why, what, label = 'COMMIT QUALITY GUARD') => {
  assert.equal(r.status, 2, `${what}: expected block, got exit ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
  assert.match(r.stderr, new RegExp(label), what);
  assert.match(r.stderr, why, what);
};
const silent = (r, what) => assert.ok(r.status === 0 && r.stdout === '', `${what}: expected silent allow, got exit ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
const each = (list, fn) => list.forEach(fn);
const PROTECTED = /would change protected files.*hooks\/lib\.mjs/;
const UNRESOLVED = /cannot be resolved here/;
const DISCARD = /overwrites the worktree/;

test('item 1: git http-push updates remote refs past every push check, so it blocks as send-pack does', t => {
  const r = repo(t);
  each(['git http-push https://example.invalid/x.git +main:main', 'git http-push --force https://example.invalid/x.git main', 'git http-push -D https://example.invalid/x.git main',
    'git http-push --all https://example.invalid/x.git', 'git -c alias.hp=http-push hp --force https://example.invalid/x.git main'],
  c => blocked(sh(r, c), /git http-push updates remote refs past every push check/, c));
  blocked(ps(r, 'git http-push --force https://example.invalid/x.git main'), /git http-push updates remote refs/, 'PowerShell: git http-push');
  blocked(sh(r, 'git send-pack --force host:repo main'), /git send-pack updates remote refs past every push check/, 'send-pack keeps its block');
  each(['git push origin main', 'git help http-push'], c => silent(sh(r, c), c));
});

test('item 2: a -- that may be the value of the rebase option before it does not hide an --onto after it', t => {
  const r = repo(t);
  r.branch('side-hooks', {'hooks/lib.mjs': '// changed\n'});
  r.branch('side-src', {'src/a.ts': 'export const a = 1;\n'});
  // git hands the word after an option that takes a value to that option, a -- included, and then reads the words after it as options
  // again, so each of these moves the branch onto side-hooks.
  each(['git rebase -x -- --onto=side-hooks HEAD', 'git rebase --exec -- --onto side-hooks HEAD', 'git rebase --exe -- --onto=side-hooks HEAD', 'git rebase --ex -- --o side-hooks HEAD',
    'git rebase -ix -- --onto=side-hooks HEAD', 'git rebase -s -- --onto=side-hooks HEAD', 'git rebase --strategy -- --onto=side-hooks HEAD', 'git rebase -X -- --onto=side-hooks HEAD',
    'git rebase --strategy-option -- --onto=side-hooks HEAD', 'git rebase -C -- --onto=side-hooks HEAD', 'git rebase --empty -- --onto=side-hooks HEAD',
    // options this guard does not list as taking a value (git 2.56 lists --whitespace and --trailer), and a -- that may end the options,
    // followed by an option word, ask the same way
    'git rebase --whitespace -- --onto=side-hooks HEAD', 'git rebase --trailer -- --onto=side-hooks HEAD', 'git rebase -- --onto=side-hooks HEAD', 'git rebase -x -- -- HEAD side-hooks'],
  c => asked(sh(r, c), /cannot be resolved here|would change protected files.*hooks\/lib\.mjs/, c));
  asked(sh(r, 'git rebase -x -- side-hooks'), PROTECTED, 'the upstream after a -- that is the value of -x');
  // The same holds for a control word: --continue, --abort, --skip or --quit that is the value of the option before it ends nothing, and
  // the command runs.
  each(['git rebase -x --continue side-hooks', 'git rebase -s --abort --onto=side-hooks HEAD', 'git rebase --exec --skip side-hooks', 'git rebase -X --quit side-hooks',
    'git merge -m --abort side-hooks', 'git cherry-pick -X --continue side-hooks', 'git revert -m --abort side-hooks'],
  c => asked(sh(r, c), /cannot be resolved here|would change protected files.*hooks\/lib\.mjs/, c));
  each(['git rebase -- side-src', 'git rebase --onto=side-src HEAD', 'git rebase --onto side-src -- HEAD', 'git rebase --continue', 'git rebase --skip', 'git merge --abort',
    'git cherry-pick --continue', 'git revert --quit'], c => silent(sh(r, c), c));
  // cherry-pick and revert read their own options before the first -- too, so a revision-walk option after a -- that is an option's value
  // turns the picks into a range (F52's fixture: side-two changes a hook, then src, and main has a src-only commit).
  const p = repo(t);
  p.branch('side-two', {'hooks/lib.mjs': '// changed\n'}, {'src/a.ts': 'export const b = 2;\n'});
  p.commit('src only', {'src/a.ts': 'export const a = 1;\n'});
  each(['git cherry-pick -X -- side-two --not HEAD', 'git revert --strategy-option -- side-two --not HEAD', 'git cherry-pick --strategy -- --do-walk side-two',
    'git cherry-pick -m -- side-two --not HEAD', 'git cherry-pick --cleanup -- --branches=side-two'], c => asked(sh(p, c), UNRESOLVED, c));
  each(['git cherry-pick side-two', 'git cherry-pick -X theirs -- side-two', 'git revert -- side-two'], c => silent(sh(p, c), c + ' (the tip commit alone changes only src)'));
});

test('item 3: reset --hard, --merge and --keep ask in every prefix git accepts', t => {
  const r = repo(t);
  each(['git reset --h', 'git reset --ha', 'git reset --har', 'git reset --hard', 'git reset --me', 'git reset --mer', 'git reset --merg', 'git reset --merge', 'git reset --k',
    'git reset --ke', 'git reset --kee', 'git reset --keep', 'git reset -q --har HEAD'], c => asked(sh(r, c), DISCARD, c));
  blocked(sh(r, 'git reset --kee', WORKER), /may not rewrite the whole worktree/, 'a worker with a lane keeps the lane block', 'WRITE LANE GUARD');
  each(['git reset --soft HEAD', 'git reset --mixed', 'git reset -q', 'git reset HEAD src/a.ts'], c => silent(sh(r, c), c));
});

test('item 3: reset --hard, --merge and --keep to another commit get the whole-tree protected-file ask', t => {
  const r = repo(t, {scopes: null}); // no lane, so a worker gets the controller's ask
  r.branch('side-hooks', {'hooks/lib.mjs': '// changed\n'});
  r.commit('harden', {'hooks/lib.mjs': '// hardened\n'});
  r.branch('side-src', {'src/a.ts': 'export const a = 1;\n'});
  each(['git reset --hard side-hooks', 'git reset --keep side-hooks', 'git reset --merge side-hooks', 'git reset --ha side-hooks', 'git reset --kee side-hooks', 'git reset --mer side-hooks',
    'git reset --hard HEAD~1', 'git reset -q --hard side-hooks --'], c => asked(sh(r, c), PROTECTED, c));
  // A worker with no lane gets the same ask from this guard; through the wired hook the persona conduct guard, which blocks every worker's
  // hard reset, answers first.
  const v = evalCommitQuality({tool_name: 'Bash', tool_input: {command: 'git reset --hard side-hooks'}, cwd: r.root, eidolon_root: r.root, session_id: 's1', ...WORKER});
  assert.equal(v?.kind, 'ask', 'a worker with no lane: the evaluator asks');
  assert.match(v.why, PROTECTED, 'a worker with no lane');
  blocked(sh(r, 'git reset --hard side-hooks', WORKER), /shared controller seat/, 'a worker with no lane, through the wired hook', 'PERSONA CONDUCT GUARD');
  // a commit that changes no protected file, or none named, keeps the discard ask alone
  each(['git reset --hard side-src', 'git reset --keep', 'git reset --hard HEAD'], c => {
    const v = sh(r, c);
    asked(v, DISCARD, c);
    assert.doesNotMatch(reason(v), /protected files/, c);
  });
  each(['git reset --soft HEAD~1', 'git reset side-hooks -- src/a.ts'], c => silent(sh(r, c), c));
});

test('item 4: a git subcommand word that holds a brace asks, as an unknown global option does', t => {
  const r = repo(t);
  r.branch('side-hooks', {'hooks/lib.mjs': '// changed\n'});
  // bash expands a brace group before git reads the word: git {checkout,side-hooks} is git checkout side-hooks
  each(['git {checkout,side-hooks}', 'git {reset,--hard}', 'git -c color.ui=never {clean,-fdx}', 'git {rebase,side-hooks}'],
    c => asked(sh(r, c), /subcommand word holds a brace/, c));
  // judged again as bash expands it (FIX-2026-12-02-close-freeze.md), the force push it spells blocks, as git push --force does
  blocked(sh(r, 'git {push,--force,origin,main}'), /force push/i, 'git {push,--force,origin,main}');
  asked(ps(r, 'git {checkout} side-hooks'), /subcommand word holds a brace/, 'PowerShell: a script block in place of the subcommand');
  // a revision with braces is no brace expansion, and it is not the subcommand word either
  each(['git stash show stash@{0}', 'git log -1 HEAD@{0}', 'git rev-parse @{-1}'], c => silent(sh(r, c), c));
});

test('item 5: merge -S and --gpg-sign take only a glued value, so the word after them is a commit to merge', t => {
  const r = repo(t);
  r.branch('side-hooks', {'hooks/lib.mjs': '// changed\n'});
  r.branch('side-src', {'src/a.ts': 'export const a = 1;\n'});
  each(['git merge -S side-hooks side-src', 'git merge --gpg-sign side-hooks side-src', 'git merge --no-ff -S side-hooks', 'git merge --gpg-sign side-hooks'], c => asked(sh(r, c), PROTECTED, c));
  each(['git merge -S side-src', 'git merge -Skey side-src', 'git merge --gpg-sign=key side-src', 'git merge --no-gpg-sign side-src', 'git merge -m msg side-src'], c => silent(sh(r, c), c));
});

test('item 6: any nonzero integer is a true mirror setting, as git reads it', t => {
  const r = repo(t);
  r.g('remote', 'add', 'origin', 'https://example.invalid/x.git');
  each(['git -c remote.origin.mirror=2 push origin', 'git -c remote.origin.mirror=-1 push origin', 'git -c remote.origin.mirror=+7 push origin', 'git -c remote.origin.mirror=1k push origin',
    'git -c remote.origin.mirror=0x10 push origin', 'git -c remote.origin.mirror=010 push origin', 'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=remote.origin.mirror GIT_CONFIG_VALUE_0=3 git push origin',
    `GIT_CONFIG_PARAMETERS="'remote.origin.mirror'='9'" git push origin`, 'M=5 git --config-env=remote.origin.mirror=M push origin'],
  c => blocked(sh(r, c), /mirror push/, c));
  each(['git -c remote.origin.mirror=0 push origin main', 'git -c remote.origin.mirror=000 push origin main', 'git -c remote.origin.mirror=off push origin main',
    'git -c remote.origin.mirror=No push origin main'], c => silent(sh(r, c), c + ' (a mirror setting that reads false)'));
  r.g('config', 'remote.origin.mirror', '42');
  blocked(sh(r, 'git push origin main'), /remote\.origin\.mirror is set in the git config/, 'a mirror stored as 42');
  r.g('config', 'remote.origin.mirror', '0');
  silent(sh(r, 'git push origin main'), 'a mirror stored as 0');
});

test('item 7: the PowerShell setters of GIT_COMMON_DIR, GIT_WORK_TREE and the home variables block when git runs in the same command', t => {
  const r = repo(t);
  each(['Set-Item env:GIT_COMMON_DIR C:/x/.git; git status', 'Set-Item -Path Env:GIT_WORK_TREE -Value docs; git status', 'si env:HOME C:/x; git commit -m y',
    'New-Item -Path env:XDG_CONFIG_HOME -Value C:/x; git commit -m y', 'Set-Content env:USERPROFILE C:/x; git commit -m y',
    "[Environment]::SetEnvironmentVariable('HOMEDRIVE', 'X:'); git commit -m y", '[System.Environment]::SetEnvironmentVariable("HOMEPATH", "/x"); git commit -m y',
    "$env:GIT_WORK_TREE = 'docs'; git status",
    // the env: drive takes a separator before the name, as Microsoft's own examples spell it
    'Set-Item -Path Env:' + B + 'HOME -Value C:/x; git commit -m y', 'New-Item Env:/USERPROFILE -Value C:/x; git commit -m y', 'Set-Item env:' + B + 'GIT_DIR ../evil/.git; git commit -m y'],
  c => blocked(ps(r, c), /environment variable in the same command that runs git/, 'PowerShell: ' + c));
  // Windows reads environment names without case; the parser already blocks this spelling of GIT_COMMON_DIR, and the setter list does too.
  blocked(ps(r, "$env:git_common_dir = 'C:/x/.git'; git status"), /GIT_DIR at a repository other than|environment variable in the same command/, 'PowerShell: a lower-case name');
  each(['Set-Item env:NODE_ENV test; git status', 'Write-Output $env:HOME; git status',
    "[Environment]::SetEnvironmentVariable('NODE_ENV', 'x'); git status", "git commit -m 'docs: Set-Item env:HOME is blocked'"], c => silent(ps(r, c), 'PowerShell: ' + c));
  // HOMEBREW_PREFIX is not a home variable, so it does not block; any environment write next to git that is not a known-harmless
  // name asks since FIX-2026-12-02-close-freeze.md, because git and the programs it starts read many variables
  asked(ps(r, "$env:HOMEBREW_PREFIX = 'x'; git status"), /writes an environment variable and also runs git/, 'PowerShell: HOMEBREW_PREFIX asks, not blocks');
  // A $env: read of a home or work-tree name after an item cmdlet only names a folder, so this guard gives no verdict (through the wired hook
  // a write outside the project may still ask).
  const cq = command => evalCommitQuality({tool_name: 'PowerShell', tool_input: {command}, cwd: r.root, eidolon_root: r.root, session_id: 's1'});
  each(['New-Item -ItemType Directory -Force "$env:USERPROFILE' + B + 'x"; git status', 'Set-Content "${env:HOME}' + B + 'notes.txt" x; git status',
    'ni "$env:GIT_WORK_TREE' + B + 'y"; git status', 'sc $env:XDG_CONFIG_HOME' + B + 'z.txt x; git log -1'], c => assert.equal(cq(c), null, 'PowerShell: ' + c));
});
