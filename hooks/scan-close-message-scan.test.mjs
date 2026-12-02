// Tests for three follow-ups to the 2026-12-01 message-scan fixes, all in withoutMessage (hooks/lib.mjs), the scan that
// drops the message of a git commit, tag, merge, notes or stash command before the raw nets read the command.
// 1. The scan found the ends of words with the JavaScript whitespace class. PowerShell 5.1 also splits words at U+0085
//    and U+0000, which that class leaves out, so a -e after one of them (it opens the editor on the message) was read as
//    part of the word before it and the message was dropped. JavaScript also splits at U+00A0 and U+FEFF, where bash
//    does not.
// 2. git notes -c and --reedit-message open the editor on the -m text. git 2.56 refuses --r and --re as ambiguous
//    (--reedit-message or --reuse-message); the scan cannot know which option another git resolves them to.
// 3. At 2a6a57a withoutMessage took 16.7 s and 29.2 s on 200 KB brace-heavy commands; the hook timeout is 20 s.
// Every hook case drives the wired entry point in a throwaway git repo: hook JSON on stdin, nothing is executed.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync, execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {withoutMessage} from './lib.mjs';

const HOOKS = dirname(fileURLToPath(import.meta.url));
// characters outside printable ASCII are built here, so this file stays ASCII
const ch = n => String.fromCharCode(n);

function repo(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'eidolon-msgclose-')));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  execFileSync('git', ['init', '-q'], {cwd: root});
  const put = (path, text) => { const file = join(root, path); mkdirSync(dirname(file), {recursive: true}); writeFileSync(file, text); };
  put('docs/fixes/FIX-1.md', 'original\n');
  put('README.md', 'readme\n');
  return root;
}
const sh = (root, command, tool = 'Bash') => spawnSync(process.execPath, [join(HOOKS, 'guard-bash.mjs'), '--project', root], {
  cwd: root, encoding: 'utf8', timeout: 20000, input: JSON.stringify({cwd: root, session_id: 's1', tool_name: tool, tool_input: {command}}),
});
const blocked = (r, label, what) => {
  assert.equal(r.status, 2, `${what}: expected block, got exit ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
  assert.match(r.stderr, new RegExp(label), what);
};
const silent = (r, what) => assert.ok(r.status === 0 && r.stdout === '', `${what}: expected silent allow, got exit ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);

test('1: a character outside printable ASCII outside the message keeps every message, since PowerShell splits at U+0085 and NUL', t => {
  const root = repo(t), editor = "git -c core.editor=sh commit --allow-empty -m 'Remove-Item -Recurse docs/fixes'";
  // PowerShell hands git the -e after U+0085 or NUL as a parameter of its own, and git runs the message with sh
  for (const command of [editor + ' ' + ch(0x85) + '-e', editor + ' x' + ch(0x85) + '-e', editor + ' x' + ch(0) + '-e',
    // the rule is any character outside printable ASCII, tab, LF and CR, not a list of one shell's spaces, so a plain
    // accented file name keeps the message too
    editor + ' caf' + ch(0xe9) + '.md']) {
    assert.ok(withoutMessage(command).includes('Remove-Item'), JSON.stringify(command));
    blocked(sh(root, command, 'PowerShell'), 'DELETION GUARD', JSON.stringify(command));
  }
  // the other way round: JavaScript splits at U+00A0 and U+FEFF where bash does not, so the scan took git for the first
  // word of a command whose first word is another program, and took cat for the program a message heredoc is fed to
  // (the opener goes with the body, so it is judged here, before the body is dropped)
  for (const command of ['git' + ch(0xa0) + "commit -m 'rm -rf docs/fixes'", 'git' + ch(0xfeff) + "commit -m 'rm -rf docs/fixes'",
    ...[0xa0, 0xfeff, 0x0b, 0x0d, 0x2028].map(n => 'git commit -m "$(' + ch(n) + "cat <<'EOF'\nrm -rf docs/fixes\nEOF\n)\"")]) {
    assert.ok(withoutMessage(command).includes('rm -rf docs/fixes'), JSON.stringify(command));
    blocked(sh(root, command), 'DELETION GUARD', JSON.stringify(command));
  }
});

test('1: a character outside printable ASCII only inside the quoted message still lets the message go', t => {
  const root = repo(t);
  // inside quotes both shells read U+0085 and an accented letter as text
  for (const command of ["git commit -m 'fix: rm stale docs/fixes link, caf" + ch(0xe9) + "'", "git commit -m 'fix: rm stale docs/fixes link" + ch(0x85) + "x'"]) {
    assert.ok(!withoutMessage(command).includes('docs/fixes'), JSON.stringify(command));
    silent(sh(root, command), JSON.stringify(command));
  }
  // a space, tab or newline before cat is a blank to bash, so these message heredocs still go (only the scan is asked:
  // the runtime-integrity guard reads a command substitution's body on its own and asks when it names a record)
  for (const command of ["git commit -m \"$( \tcat <<'EOF'\nfix: rm stale docs/fixes link, caf" + ch(0xe9) + "\nEOF\n)\"",
    "git commit -m \"$(\ncat <<'EOF'\nfix: rm stale docs/fixes link\nEOF\n)\""])
    assert.ok(!withoutMessage(command).includes('docs/fixes'), JSON.stringify(command));
});

test('2: git notes -c, --reedit-message and its prefixes keep the message, before or after -m', t => {
  const root = repo(t), msg = "-m 'rm -rf docs/fixes'";
  // git 2.56 opens the editor on the -m text for -c, a cluster ending in c, a glued -c value, --ree and longer; --r and
  // --re are refused there as ambiguous and keep the message all the same
  for (const flags of ['-c HEAD:README.md', '-fc HEAD:README.md', '-cHEAD:README.md', '--ree HEAD:README.md',
    '--reedit-message=HEAD:README.md', '--re HEAD:README.md', '--r HEAD:README.md', '--re=HEAD:README.md', '"--re" HEAD:README.md',
    // a > glued to the word is a redirection, so git still gets --re
    '--re>out.txt HEAD:README.md']) {
    for (const command of [`git -c core.editor=sh notes add ${flags} ${msg}`, `git -c core.editor=sh notes append ${msg} ${flags}`]) {
      assert.ok(withoutMessage(command).includes('rm -rf docs/fixes'), command);
      blocked(sh(root, command), 'DELETION GUARD', command);
    }
  }
  // the options that only share the letters re open no editor, so their message still goes: --reuse-message (-C), the
  // --ref of git notes, and commit's --reset-author
  for (const command of ["git notes add --reuse-message=HEAD:README.md -m 'rm -rf docs/fixes'", "git notes --ref=x add -m 'rm -rf docs/fixes'",
    "git commit --amend --reset-author -m 'rm -rf docs/fixes'"])
    assert.ok(!withoutMessage(command).includes('docs/fixes'), command);
});

test('3: withoutMessage reads a brace-heavy command of 200 KB, or ten times that, in linear time', () => {
  for (const n of [1, 10]) {
    for (const command of ['git ' + '{a,'.repeat(50000 * n) + '}'.repeat(50000 * n), 'git ' + '{,'.repeat(100000 * n), 'echo' + ' x {a,b}'.repeat(20000 * n)]) {
      const start = process.hrtime.bigint();
      const kept = withoutMessage(command);
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      assert.equal(kept, command, 'nothing in these is a message');
      assert.ok(ms < 2000, `${command.slice(0, 12)}... of ${command.length} characters took ${ms} ms`);
    }
  }
});
