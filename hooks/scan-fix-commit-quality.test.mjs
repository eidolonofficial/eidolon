// Tests for the 2026-12-01 security scan findings against commit-quality-guard.mjs: F19, F20, F23, F24, F30, F31, F52, F71, F74, F75
// and F86. Same rules as the review files: every case drives the wired entry point (guard-bash.mjs) in a throwaway git repo, hook JSON on
// stdin, and nothing the guard judges is executed. F86 also calls the exported evaluator, since the guard's own git call is what it tests.
// Each verdict is checked by its reason text, so an ask that fires for another reason does not pass a case.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync, execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {evalCommitQuality} from './commit-quality-guard.mjs';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const WORKER = {agent_id: 'w1', agent_type: 'builder'};

function repo(t, {scopes = {builder: {read: ['**'], write: ['src/**']}}, history = true} = {}) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'eidolon-scan-cq-')));
  t.after(() => rmSync(root, {recursive: true, force: true}));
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
  if (history) commit('base', {});
  return {root, put, g, commit, branch};
}
const run = (root, event) => spawnSync(process.execPath, [join(HOOKS, 'guard-bash.mjs'), '--project', root], {
  cwd: root, encoding: 'utf8', timeout: 20000, input: JSON.stringify({cwd: root, session_id: 's1', ...event}),
});
const sh = (root, command, extra = {}) => run(root, {tool_name: 'Bash', tool_input: {command}, ...extra});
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

test('F19 a worker with no lane gets the whole-tree protected-file ask the controller gets', t => {
  const {root, branch} = repo(t, {scopes: null});
  branch('side-hooks', {'hooks/lib.mjs': '// changed\n'});
  branch('side-src', {'src/a.ts': 'export const a = 1;\n'});
  each(['git checkout side-hooks', 'git switch side-hooks', 'git merge side-hooks', 'git rebase side-hooks', 'git cherry-pick side-hooks'],
    c => asked(sh(root, c, WORKER), PROTECTED, 'worker, no agent-scopes.json: ' + c));
  each([{agent_id: 'w2'}, {transcript_path: join(root, 'x', 'subagents', 'a.jsonl')}], who => asked(sh(root, 'git checkout side-hooks', who), PROTECTED, `${JSON.stringify(who)}, a worker with no agent_type`));
  silent(sh(root, 'git checkout side-src', WORKER), 'a worker with no lane switching to a branch that changes only src');
  const unlisted = repo(t, {scopes: {scout: {read: ['**'], write: ['src/**']}}});
  unlisted.branch('side-hooks', {'hooks/lib.mjs': '// changed\n'});
  asked(sh(unlisted.root, 'git merge side-hooks', WORKER), PROTECTED, 'worker whose type has no entry in agent-scopes.json');
  const laned = repo(t);
  laned.branch('side-hooks', {'hooks/lib.mjs': '// changed\n'});
  blocked(sh(laned.root, 'git checkout side-hooks', WORKER), /may not rewrite the whole worktree/, 'a worker with a lane keeps the lane block', 'WRITE LANE GUARD');
});

test('F20 rebase --onto in every spelling compares HEAD with the onto commit itself', t => {
  const {root, branch, commit} = repo(t);
  branch('side-hooks', {'hooks/lib.mjs': '// changed\n'});
  commit('harden', {'hooks/lib.mjs': '// hardened\n'});
  branch('side-src', {'src/a.ts': 'export const a = 1;\n'});
  each(['git rebase --onto=side-hooks HEAD', 'git rebase --ont=side-hooks HEAD', 'git rebase --o side-hooks HEAD', 'git rebase --on=side-hooks HEAD', 'git rebase --onto side-hooks HEAD',
    'git rebase -i --onto=side-hooks HEAD'], c => asked(sh(root, c), PROTECTED, c));
  each(['git rebase --onto=HEAD~1 HEAD', 'git rebase --onto HEAD~1 HEAD', 'git rebase --o HEAD~1 HEAD'], c => asked(sh(root, c), PROTECTED, c + ' (an older onto commit drops the hook change)'));
  // Decoys: --no-onto cancels an --onto, an --onto word can be the value of -x or --exec, and an abbreviated valued option moves the upstream.
  each(['git rebase --onto=HEAD --no-onto side-hooks', 'git rebase -x --onto=HEAD side-hooks', 'git rebase --onto=side-hooks -x --onto=HEAD HEAD', 'git rebase --exe side-src side-hooks',
    'git rebase --update-refs side-hooks'], c => asked(sh(root, c), PROTECTED, c));
  each(['git rebase --onto=side-src HEAD', 'git rebase side-src', 'git rebase --continue'], c => silent(sh(root, c), c));
  asked(sh(root, 'git rebase --onto'), UNRESOLVED, 'an --onto with no commit');
  asked(sh(root, 'git rebase --on=side-hooks'), UNRESOLVED, 'an --onto with no upstream named and none configured');
});

test('F23 git config: the key is found past set, --type, -f and --comment, so include, mirror, push-refspec and alias settings block', t => {
  const {root} = repo(t, {history: false});
  each(['git config --type path include.path ../evil.cfg', 'git config set include.path ../evil.cfg', 'git config --ty path include.path ../evil.cfg',
    'git config --file .git/config includeIf.gitdir:~/.path ../evil.cfg', "git config -f .git/config remote.origin.push '+refs/heads/*:refs/heads/*'",
    "git config --type path remote.origin.push '+refs/heads/*:refs/heads/*'", 'git config set --append remote.origin.mirror true', 'git config --comment x remote.origin.mirror true'],
  c => blocked(sh(root, c), /mirror or push-refspec setting, or an included config file/, c));
  each(["git config set alias.ci 'commit --no-verify'", "git config --comment x alias.ci 'commit -n'", "git config --type bool alias.p 'push --force'"],
    c => blocked(sh(root, c), /alias that skips hooks/, c));
  each(['git config --get remote.origin.url', "git config set alias.l 'log -n 5'", 'git config set user.name x', 'git config --type bool core.autocrlf false'], c => silent(sh(root, c), c));
});

test('F24 a mirror push blocks in every spelling: an abbreviated --mirror, -c remote.<name>.mirror with no value or any true value, and a mirror stored in the config', t => {
  const {root, g} = repo(t);
  g('remote', 'add', 'origin', 'https://example.invalid/x.git');
  each(['git push --mirr origin', 'git push --m origin', 'git push --mirro', 'git -c remote.origin.mirror push origin', 'git -c remote.origin.mirror=2 push origin',
    'git -c remote.origin.mirror=0x1 push origin', 'git -c Remote.origin.Mirror=YES push origin', 'git --config-env=remote.origin.mirror=MIRROR push origin'],
  c => blocked(sh(root, c), /mirror push/, c));
  each(['git -c remote.origin.mirror=false push origin main', 'git -c remote.origin.mirror= push origin main'], c => silent(sh(root, c), c + ' (a mirror setting that reads false)'));
  asked(sh(root, 'git push --dele origin main'), /deletes remote refs/, 'an abbreviated --delete');
  g('remote', 'add', '--mirror=push', 'backup', 'https://example.invalid/backup.git');
  // A valued option (--repo, -o) can name the remote or make a remote's name an option value, so it does not narrow the remotes judged.
  each(['git push backup', 'git push --repo=backup', 'git push', 'git push --repo origin --repo=backup', 'git push --repo=backup -o origin', 'git push --rep backup'],
    c => blocked(sh(root, c), /mirror push.*remote\.backup\.mirror/, c + ' (remote.backup.mirror stored in .git/config)'));
  each(['git push origin main', 'git push -u origin HEAD'], c => silent(sh(root, c), c + ' (names a remote that is not a mirror)'));
  g('config', 'remote.origin.push', '+refs/heads/*:refs/heads/*');
  blocked(sh(root, 'git push origin'), /force push/, 'a forced push refspec stored for origin');
});

test('F30 -n in a short cluster that ends in a glued value skips hooks, and merge, pull, am, rebase and cherry-pick --no-verify block too', t => {
  const {root} = repo(t);
  each(['git commit -a -nC@', 'git commit -nCHEAD~1', 'git commit -nc@', 'git commit -nt./tpl', 'git commit -anF./msg.txt', "git -c alias.ci='commit -nC@' ci",
    'git merge --no-verify main', 'git pull --no-verify', 'git rebase --no-verify main', 'git am --no-verify x.patch', 'git am -n x.patch', 'git am --no-v x.patch', 'git am -3n x.patch',
    'git cherry-pick --no-verify HEAD'], c => blocked(sh(root, c), /skips hooks/, c));
  each(["git config alias.ci 'commit -nC@'", "git config alias.ci 'commit -anCHEAD'"], c => blocked(sh(root, c), /alias that skips hooks/, c));
  each(['git commit -aC@', 'git commit -C HEAD', 'git merge --no-ff main', 'git am --3way x.patch', 'git am -3 x.patch'], c => silent(sh(root, c), c));
});

test('F31 -f or -d in a push cluster that ends in a glued -o value, or after a digit, still forces or deletes; send-pack is blocked', t => {
  const {root} = repo(t);
  each(['git push -foci.skip origin main', 'git push -fox=1 origin main', 'git push -4f origin main', 'git push -6uf origin main'], c => blocked(sh(root, c), /force push/, c));
  each(['git push -dox=1 origin br', 'git push -4d origin br'], c => asked(sh(root, c), /deletes remote refs/, c));
  each(['git send-pack --force host:repo main', 'git send-pack --mirror host:repo', 'git send-pack host:repo +main:main'], c => blocked(sh(root, c), /send-pack/, c));
  each(['git push -oci.skip origin main', 'git push -4 origin main'], c => silent(sh(root, c), c));
});

test('F52 cherry-pick and revert with a negated revision or a revision-walk option ask, since the picks are a range', t => {
  const {root, branch, commit} = repo(t);
  branch('side-two', {'hooks/lib.mjs': '// changed\n'}, {'src/a.ts': 'export const b = 2;\n'});
  commit('src only', {'src/a.ts': 'export const a = 1;\n'});
  each(['git cherry-pick side-two --not HEAD', 'git cherry-pick ^HEAD side-two', 'git revert side-two --not HEAD~1', 'git cherry-pick --do-walk side-two', 'git cherry-pick --branches=side-two',
    'git cherry-pick side-two^@', 'git cherry-pick side-two^-1', 'git cherry-pick -- ^HEAD side-two'], c => asked(sh(root, c), UNRESOLVED, c));
  asked(sh(root, 'git cherry-pick HEAD..side-two'), PROTECTED, 'a two-dot range is diffed end to end');
  // -s takes no value and -S only a glued one, so the word after either is a pick.
  each(['git cherry-pick -s side-two~1 side-two', 'git cherry-pick -S side-two~1 side-two', 'git revert --gpg-sign side-two~1 side-two'], c => asked(sh(root, c), PROTECTED, c));
  each(['git cherry-pick side-two', 'git cherry-pick -x side-two', 'git cherry-pick --no-commit side-two', 'git cherry-pick -n --ff side-two', 'git cherry-pick --strategy=ort side-two'],
    c => silent(sh(root, c), c + ' (the tip commit alone changes only src)'));
});

test('F71 checkout <rev> -- with nothing after the -- switches the tree, so it gets the protected-file ask and the forced-checkout ask', t => {
  const {root, g, branch} = repo(t);
  branch('side-hooks', {'hooks/lib.mjs': '// changed\n'});
  branch('side-src', {'src/a.ts': 'export const a = 1;\n'});
  const sha = g('rev-parse', 'side-hooks').trim();
  each(['git checkout side-hooks --', `git checkout ${sha} --`, 'git switch side-hooks --'], c => asked(sh(root, c), PROTECTED, c));
  // with every fix merged, the lane guard (F18) blocks a laned worker's whole-tree checkout, the lone -- included
  blocked(sh(root, 'git checkout side-hooks --', WORKER), /rewrite the whole worktree/, 'a worker with a lane: the lane guard blocks the lone --', 'WRITE LANE GUARD');
  each(['git checkout -f side-src --', 'git checkout -f --', 'git checkout --force HEAD --'], c => asked(sh(root, c), /throws away uncommitted work/, c));
  each(['git checkout side-src --', 'git checkout -- src/a.ts', 'git checkout side-hooks -- src/a.ts', 'git checkout -f -- src/a.ts'], c => silent(sh(root, c), c));
});

test('F74 push --prune and an abbreviated --delete ask like --delete', t => {
  const {root} = repo(t);
  each(["git push --prune origin 'refs/heads/*:refs/heads/*'", 'git push --pru origin', 'git push --prun --all origin', 'git push --del origin main', 'git push --dele origin main',
    'git push --de origin main', 'git push --delet origin main', 'git push --delete origin main'], c => asked(sh(root, c), /deletes remote refs/, c));
  each(['git push --no-prune origin main', 'git push origin main', 'git push --porcelain origin main', 'git push --dry-run origin main'], c => silent(sh(root, c), c));
});

test('F75 an abbreviated long option that discards work gets the discard ask', t => {
  const {root} = repo(t, {history: false});
  // git's option tables differ between versions (stash push gained --auto-advance and --inter-hunk-context), so every prefix counts.
  each(['git checkout --f', 'git checkout --fo main', 'git clean --f -d -x', 'git clean --forc', 'git switch --disc main', 'git switch --di main', 'git stash --inc', 'git stash push --al',
    'git stash --a', 'git stash --i'], c => asked(sh(root, c), /throws away uncommitted work/, c));
  each(['git reset --ha', 'git reset --h HEAD~1', 'git reset --me', 'git reset --k', 'git read-tree --res HEAD', 'git checkout-index --f -a', 'git checkout-index --fo -a'],
    c => asked(sh(root, c), /overwrites the worktree/, c));
  each(['git clean --f -n', 'git clean --f src', 'git reset --soft HEAD~1', 'git reset --mixed', 'git stash --keep-index', 'git switch --detach main'], c => silent(sh(root, c), c));
});

test('F86 a revision that starts with a dash never reaches the guard\'s own git diff, and the record it names is left alone', t => {
  const {root, g} = repo(t);
  g('update-ref', 'refs/heads/--output=DECISIONS.md', 'HEAD');
  const record = () => readFileSync(join(root, 'DECISIONS.md'), 'utf8');
  for (const c of ['git cherry-pick HEAD..--output=DECISIONS.md', 'git revert HEAD..--output=DECISIONS.md', 'git cherry-pick -- --output=DECISIONS.md..HEAD', 'git rebase --onto=--output=DECISIONS.md HEAD']) {
    const v = evalCommitQuality({tool_name: 'Bash', tool_input: {command: c}, cwd: root, eidolon_root: root, session_id: 's1'});
    assert.equal(record(), 'original\n', c + ': the guard\'s own git call wrote DECISIONS.md');
    assert.equal(v?.kind, 'ask', c + ': a dash-leading revision asks');
    assert.match(v.why, UNRESOLVED, c);
  }
  asked(sh(root, 'git cherry-pick HEAD..--output=DECISIONS.md'), UNRESOLVED, 'the same command through guard-bash');
  assert.equal(record(), 'original\n', 'DECISIONS.md is intact after the wired hook ran');
});
