// Tests for findings F76 and F85 of the 2026-12-01 security scan, both in withoutMessage (hooks/lib.mjs): the scan
// dropped a commit message that the shell or git then ran, so every net that reads the command through it missed the
// command inside the message. F85: a git word in an argument of another program (sh -s git commit <<'EOF') was taken
// for a git command. F76: a git that the same command redefines (a function, an alias, eval, a trap, a PATH change, a
// path), or a git told to open an editor or run a hook on the message, runs the dropped text. Every hook case drives
// the wired entry point in a throwaway git repo: hook JSON on stdin, nothing is executed.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync, execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {withoutMessage} from './lib.mjs';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const SEAT = JSON.stringify({persona: 'fable-conductor', title: 'The Fable Conductor - long-horizon cascade controller [CONTROLLER-ONLY]',
  anchors: ['conductor-standard'], anti_behaviors: {floor: ['irreversible-without-safety-net', 'disable-or-route-around-hook', 'rewrite-history-to-dodge-gate'], specific: []}});

function repo(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'eidolon-msgscan-')));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  execFileSync('git', ['init', '-q'], {cwd: root});
  const put = (path, text) => { const file = join(root, path); mkdirSync(dirname(file), {recursive: true}); writeFileSync(file, text); };
  put('docs/decisions/x.md', 'original\n');
  put('docs/fixes/FIX-1.md', 'original\n');
  put('hooks/guard-bash.mjs', '// fixture\n');
  put('.claude/settings.json', '{}\n');
  put('.claude/active-persona.json', SEAT);
  return root;
}
const run = (root, script, event) => spawnSync(process.execPath, [join(HOOKS, script), '--project', root], {
  cwd: root, encoding: 'utf8', timeout: 20000, input: JSON.stringify({cwd: root, session_id: 's1', ...event}),
});
const sh = (root, command, tool = 'Bash') => run(root, 'guard-bash.mjs', {tool_name: tool, tool_input: {command}});
const blocked = (r, label, what) => {
  assert.equal(r.status, 2, `${what}: expected block, got exit ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
  assert.match(r.stderr, new RegExp(label), what);
};
const silent = (r, what) => assert.ok(r.status === 0 && r.stdout === '', `${what}: expected silent allow, got exit ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);

test('F85: git commit in the arguments of another program is no git command, so its message and heredoc stay', t => {
  const root = repo(t);
  // sh runs its stdin and its -c body; the words git commit are only its positional arguments
  for (const command of ["sh -s git commit <<'EOF'\nrm -rf docs/decisions\nEOF", `sh -c 'eval "$3"' git commit -m 'rm -rf docs/decisions'`]) {
    assert.ok(withoutMessage(command).includes('rm -rf docs/decisions'), command);
    blocked(sh(root, command), 'DELETION GUARD', command);
  }
  // a git word after cd is a folder name, not a command, so nothing after it is a message
  assert.ok(withoutMessage("cd git commit -m 'x'").includes("'x'"));
});

test('F76: a git that the same command redefines, or reaches by PATH or a path, keeps its message', t => {
  const root = repo(t);
  for (const command of [
    `git() { eval "$3"; }; git commit -m 'rm -rf .git hooks docs/fixes'`,
    `function git { eval "$3"; }; git commit -m 'rm -rf docs/fixes'`,
    `alias git='eval'; git commit -m 'rm -rf docs/fixes'`,
    // a name built by eval from pieces names no git at all
    `x=gi; eval $x't() { eval "$3"; }'; git commit -m 'rm -rf docs/fixes'`,
    `PATH=.:$PATH git commit -m 'rm -rf docs/fixes'`,
    `export PATH=.:$PATH; git commit -m 'rm -rf docs/fixes'`,
    `./git commit -m 'rm -rf docs/fixes'`,
    // a DEBUG trap sees the commit's own text in BASH_COMMAND before it runs
    `trap 'eval \${BASH_COMMAND:15:17}' DEBUG; git commit -m 'rm -rf docs/fixes'`,
    // a loop runs the commit again after the definition that follows it
    `for i in 1 2; do git commit -m 'rm -rf docs/fixes'; git() { eval "$3"; }; done`,
  ]) {
    assert.ok(withoutMessage(command).includes('rm -rf'), command);
    blocked(sh(root, command), 'GUARD', command);
  }
  const ps = "function git { iex $args[2] }; git commit -m 'Remove-Item -Recurse docs/fixes'";
  assert.ok(withoutMessage(ps).includes('Remove-Item'), ps);
  blocked(sh(root, ps, 'PowerShell'), 'GUARD', ps);
});

test('F76: git told to open an editor or run a hook on its message keeps the message, in every spelling', t => {
  const root = repo(t);
  for (const command of [
    "git -c core.editor=sh commit --allow-empty -e -m 'rm -rf docs/fixes'",
    // the flag after the message, glued before m, quoted, abbreviated, escaped, or made by the shell from $_
    "git -c core.editor=sh commit --allow-empty -m 'rm -rf docs/fixes' -e",
    "git -c core.editor=sh commit --allow-empty -em 'rm -rf docs/fixes'",
    "git -c core.editor=sh commit --allow-empty -m 'rm -rf docs/fixes' \"-e\"",
    "git -c core.editor=sh commit --allow-empty -m 'rm -rf docs/fixes' -'e'",
    "git -c core.editor=sh commit --allow-empty -m 'rm -rf docs/fixes' --ed",
    "git -c core.editor=sh commit --allow-empty -m 'rm -rf docs/fixes' -\\e",
    "git add e; git -c core.editor=sh commit --allow-empty -m 'rm -rf docs/fixes' -$_",
    "GIT_EDITOR=sh git commit --allow-empty -e -m 'rm -rf docs/fixes'",
    "git config core.editor sh && git commit --allow-empty -e -m 'rm -rf docs/fixes'",
    "git -c core.editor=sh commit --allow-empty -e -F - <<'EOF'\nrm -rf docs/fixes\nEOF",
    // the flag after a redirection, a literal brace, a script block or a process substitution, all still git's words
    "git -c core.editor=sh commit --allow-empty -m 'rm -rf docs/fixes' &>/dev/null -e",
    "{ git -c core.editor=sh commit --allow-empty -m 'rm -rf docs/fixes' } -e; }",
    "git -c core.editor=sh commit --allow-empty -m 'rm -rf docs/fixes' {} -e",
    "git -c core.editor=sh commit --allow-empty -m 'rm -rf docs/fixes' >(cat) -\\e",
    // a hook defined in the config runs with the message file, from -c or from a git config earlier in the line
    "git -c hook.x.event=commit-msg -c hook.x.command=sh commit --allow-empty -m 'rm -rf docs/fixes'",
    "git config hook.x.event commit-msg && git config hook.x.command sh && git commit --allow-empty -m 'rm -rf docs/fixes'",
    // a trailer command runs while COMMIT_EDITMSG holds the message, configured here or before; a glob becomes -e when
    // a file of that name exists
    "git -c trailer.x.cmd=sh commit --allow-empty --trailer x=.git/COMMIT_EDITMSG -m 'rm -rf docs/fixes'",
    "git commit --allow-empty --trailer x=.git/COMMIT_EDITMSG -m 'rm -rf docs/fixes'",
    "git -c core.editor=sh commit --allow-empty -m 'rm -rf docs/fixes' -[e]",
    // git notes -c reedits a blob in the editor, together with the -m text
    "git -c core.editor=sh notes add -m 'rm -rf docs/fixes' -c HEAD:README.md",
    "git -c core.editor=sh notes add -m 'rm -rf docs/fixes' --reedit-message=HEAD:README.md",
  ]) {
    assert.ok(withoutMessage(command).includes('rm -rf docs/fixes'), command);
    blocked(sh(root, command), 'DELETION GUARD', command);
  }
});

test('F76: PowerShell words the scan read as one keep the message: a glued quote, a lone CR, a Unicode dash', t => {
  const root = repo(t), msg = "'Remove-Item -Recurse docs/fixes'", editor = 'git -c core.editor=sh commit --allow-empty -m ' + msg;
  // PowerShell reads 'x'-e as two words and 'x',-e as an array of two, so git gets -e; a lone carriage return ends a
  // statement there (and is a word character to bash); an en dash, em dash or horizontal bar starts a parameter
  // the same holds for any quoted word with text after its closing quote, and for a comma after a bare word
  for (const command of [editor + '-e', editor + ',-e', editor + '\r -e', editor + " 'README.md'-e", editor + ' README.md,-e', editor + ' "a b"-e',
    "git commit -m 'a'\riex 'function git { iex $args[2] }'\rgit commit -m " + msg,
    ...[0x2013, 0x2014, 0x2015].map(n => editor + ' ' + String.fromCharCode(n) + 'e')]) {
    assert.ok(withoutMessage(command).includes('Remove-Item'), JSON.stringify(command));
    blocked(sh(root, command, 'PowerShell'), 'GUARD', JSON.stringify(command));
  }
});

test('F76: a worker cannot reach the controller seat through a message that git or a redefined git runs', t => {
  const root = repo(t), stop = 'cannot edit or clear the shared controller seat';
  for (const command of [`git() { eval "$3"; }; git commit -m 'git clean -fdx'`, "git -c core.editor=sh commit --allow-empty -e -m 'git clean -fdx'"])
    blocked(run(root, 'persona-conduct-guard.mjs', {tool_name: 'Bash', tool_input: {command}, agent_id: 'w1'}), stop, command);
  assert.equal(readFileSync(join(root, '.claude', 'active-persona.json'), 'utf8'), SEAT, 'the seat is unchanged');
});

test('a message still goes when every command before it is plain git or cd and nothing has git run it', t => {
  const root = repo(t);
  for (const command of ["git add -A && git commit -m 'fix: rm stale docs/fixes link'", "cd sub && git commit -m 'fix: rm stale docs/fixes link'",
    "git add -A 2>&1 && git commit -m 'fix: rm stale docs/fixes link'", "git commit -m 'fix: rm stale docs/fixes link' 2>&1 | tail -3",
    "git commit --no-edit -m 'fix: rm stale docs/fixes link' && npm test", "git -c user.name=x commit -m 'fix: rm stale docs/fixes link'",
    "(cd sub && git commit -m 'fix: rm stale docs/fixes link')", "git add -A &>/dev/null && git commit -m 'fix: rm stale docs/fixes link'"]) {
    assert.ok(!withoutMessage(command).includes('docs/fixes'), command);
    silent(sh(root, command), command);
  }
  // a command that is not git ends the dropping for what follows it, never for what came before
  const order = withoutMessage("git commit -m 'one docs/fixes' && sh -c x && git commit -m 'two docs/fixes'");
  assert.ok(!order.includes('one') && order.includes('two'), order);
});
