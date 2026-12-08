// hooks/starter-guard.mjs is a template a person or Claude adapts into a project hook. These cases pin its contract with
// the example rules it ships: block (reason on stderr, exit 2), ask (permissionDecision JSON), warn (JSON with systemMessage
// for the person and additionalContext for Claude), and exit 0 with nothing written for anything else. Each case fires the
// file the way the host does: one event on stdin.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const FILE = join(dirname(fileURLToPath(import.meta.url)), 'starter-guard.mjs');
const fire = input => spawnSync(process.execPath, [FILE], {input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8', timeout: 15000});
const shell = (tool_name, command) => ({hook_event_name: 'PreToolUse', tool_name, tool_input: {command}});
const quiet = (r, what) => assert.ok(r.status === 0 && r.stdout === '' && r.stderr === '', `${what}: expected exit 0 and no output, got exit ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);

test('G1 a matching Bash event and a matching PowerShell event each exit 2 with the reason on stderr', () => {
  for (const tool of ['Bash', 'PowerShell']) {
    const r = fire(shell(tool, 'git push --force origin main'));
    assert.equal(r.status, 2, `${tool}: expected exit 2, got ${r.status}\nstderr: ${r.stderr}`);
    assert.match(r.stderr, /^no-force-push: .*--force-with-lease/, tool);
    assert.equal(r.stdout, '', tool);
  }
  assert.equal(fire(shell('Bash', 'git push -f')).status, 2, 'the short flag');
  // Some shells put a byte order mark in front of piped text; the event behind it is still judged.
  assert.equal(fire(String.fromCharCode(0xFEFF) + JSON.stringify(shell('Bash', 'git push --force'))).status, 2, 'a byte order mark before the event');
});

test('G1b no-force-push also blocks a + refspec, options between git and push, and short flags that are combined', () => {
  for (const command of [
    'git push origin +main', 'git push origin +HEAD:main', "git push origin '+main'", 'git push origin "+main:main"', 'git push +main',
    'git -C . push -f', 'git -C ../other push --force origin main', 'git -c user.name=x --no-pager push -f', 'git --git-dir=.git push origin +main',
    'git push -fu origin main', 'git push -uf origin main', 'git push -nfv origin main', 'git push origin main -fq',
    'git push --force-with-lease --force origin main', 'git push --force-if-includes -f origin main', 'git push --force-with-lease -fu origin main',
    'cd repo && git push -fu origin main', 'git fetch && git -C . push origin +main',
    'bash -c "git push -f"', "sh -c 'git push --force origin main'", // a closing quote ends the flag
    'git push origin main 2>&1 --force', 'git push origin main >&2 -f', 'git push -f 2>&1 | tail', 'git push origin +main 2>&1', // a redirection does not end the command
    'git push origin main &> out.log -f', 'git push origin main &>> out.log --force', // nor does &> or &>>
    'git push origin "a;b" --force', 'git push origin "$(git rev-parse HEAD | cut -c1-8)" --force', // a ; or | inside quotes does not cut the command
    'GIT_TRACE=1 git push -f', 'sudo git push --force origin main', '/usr/bin/git push -f', 'git.exe push -f origin main', 'Git push -f',
    // a wrapper, a keyword, a group or a substitution in front of git does not hide the push
    '(git push --force origin main)', 'if git push --force origin main; then echo ok; fi', 'env GIT_SSH_COMMAND=ssh git push --force origin main',
    'nohup git push --force origin main &', 'timeout 60 git push --force origin main', 'sudo -u deploy git push --force origin main',
    'echo origin | xargs git push --force', '{ git push --force origin main; }', '! git push -f origin main', 'out=$(git push --force origin main 2>&1)',
    'nice -n 10 git push -f origin main', 'if ($?) { git push --force origin main }', 'try { git push --force origin main } catch { Write-Error $_ }',
    '$out = git push --force origin main 2>&1', 'cmd /c git push -f origin main', 'powershell -NoProfile -Command git push --force origin main',
    "foreach ($r in 'origin','backup') { git push $r main --force }",
    // a quoted flag is still a flag, and a mirror push force-updates every ref
    'git push origin "--force"', "git push '-f' origin main", 'git push --mirror backup',
  ]) for (const tool of ['Bash', 'PowerShell']) {
    const r = fire(shell(tool, command));
    assert.equal(r.status, 2, `${tool}: ${command}: expected exit 2, got ${r.status}\nstdout: ${r.stdout}`);
    assert.match(r.stderr, /^no-force-push: /, command);
    assert.equal(r.stdout, '', command);
  }
});

test('G1c no-force-push lets a lease, a lone --force-if-includes and the ordinary pushes through', () => {
  for (const command of [
    'git push --force-with-lease origin main', 'git push --force-with-lease=main:abc123 origin main', 'git push --force-with-lease --force-if-includes origin main',
    'git push --force-if-includes --force-with-lease origin main', 'git push --force-if-includes origin main', 'git push --force-with-lease -u origin main',
    'git -C . push origin main', 'git -c user.name=x push -u origin feature-fix', 'git push origin feature+x', 'git push -u origin main', 'git push --follow-tags origin main',
    'git push origin main --tags', 'git push origin :old-branch', 'git fetch -f origin', 'git -c push.default=simple fetch -f', 'git commit -m "push"', 'git status -f',
    // a flag or a + that belongs to another command is not a force: the rule reads one simple command
    'git push && rm -f x', 'git push 2>&1 && rm -f x', 'git push origin main; ls -f', 'git push origin main | tee -a log.txt', 'git push && chmod +x run.sh', 'git push origin "rel-$(date +%F)"', 'git status && ./deploy push -f',
    'git push origin main |& tee log -f', // the -f after a pipe belongs to tee
    // push is not the git subcommand here, or the flag is inside a message
    'git commit -m "feat: add push +1 support"', 'git commit -m "never push -f"', 'git commit -m "fix push" -F msg.txt', 'git log --grep push -F',
    'git stash push -m wip', 'git lfs push origin main --all', 'git remote set-url --push origin x', 'mygit push -f', 'git push origin feature-fix',
  ]) quiet(fire(shell('Bash', command)), command);
});

test('G2 an ask rule answers with the permissionDecision JSON and the reason', () => {
  const r = fire(shell('Bash', 'npm publish --tag next'));
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(out), ['hookSpecificOutput']);
  assert.equal(out.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.equal(out.hookSpecificOutput.permissionDecision, 'ask');
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /^confirm-publish: \S/);
  assert.equal(r.stderr, '');
});

test('G3 a warn rule lets the call proceed and sends its note to the person and to Claude', () => {
  const r = fire(shell('PowerShell', 'git add -A'));
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  // systemMessage is shown to the person only; additionalContext is the field Claude reads. Both carry the same text.
  assert.deepEqual(Object.keys(out).sort(), ['hookSpecificOutput', 'systemMessage']);
  assert.match(out.systemMessage, /^note-stage-everything: \S/);
  assert.deepEqual(out.hookSpecificOutput, {hookEventName: 'PreToolUse', additionalContext: out.systemMessage});
  assert.equal(out.hookSpecificOutput.permissionDecision, undefined, 'a warn never asks or denies');
  assert.equal(r.stderr, '');
});

test('G4 the first matching rule answers, top to bottom', () => {
  const r = fire(shell('Bash', 'npm publish && git push --force'));
  assert.equal(r.status, 2, 'the block rule is listed before the ask rule');
  assert.match(r.stderr, /^no-force-push: /);
  assert.equal(r.stdout, '');
});

test('G5 a non-matching event, another tool and malformed input exit 0 with nothing written', () => {
  for (const command of ['git status', 'git push origin main', 'git push --force-with-lease origin main', 'npm test', 'git add src/a.js'])
    quiet(fire(shell('Bash', command)), command);
  quiet(fire({tool_name: 'Write', tool_input: {file_path: 'notes.md', content: 'git push --force'}}), 'a Write that only mentions the command');
  quiet(fire({tool_name: 'Agent', tool_input: {prompt: 'git push --force', command: 'git push --force'}}), 'another tool with a command field');
  quiet(fire({tool_name: 'Bash'}), 'no tool_input');
  quiet(fire({tool_name: 'Bash', tool_input: {command: 7}}), 'a command that is not text');
  for (const input of ['', '{', 'not json', 'null', '[]', '"git push --force"']) quiet(fire(input), 'input ' + JSON.stringify(input));
});

test('G7 a content rule reads the new text of a Write, an Edit and a MultiEdit, and never a shell command', () => {
  const debug = 'function f() {\n  debugger;\n}\n';
  for (const [what, event] of [
    ['Write', {tool_name: 'Write', tool_input: {file_path: 'src/a.js', content: debug}}],
    ['Edit', {tool_name: 'Edit', tool_input: {file_path: 'src/a.js', old_string: 'x', new_string: debug}}],
    ['MultiEdit', {tool_name: 'MultiEdit', tool_input: {file_path: 'src/a.js', edits: [{old_string: 'a', new_string: 'b'}, {old_string: 'x', new_string: debug}]}}],
  ]) {
    const r = fire(event);
    assert.equal(r.status, 0, what + ': ' + r.stderr);
    assert.match(JSON.parse(r.stdout).systemMessage, /^note-debugger: \S/, what);
  }
  quiet(fire(shell('Bash', 'echo debugger;')), 'a content rule never reads a shell command');
  quiet(fire({tool_name: 'Edit', tool_input: {file_path: 'src/a.js', old_string: 'debugger;', new_string: 'x'}}), 'only the new text is read, not the text being replaced');
  quiet(fire({tool_name: 'Write', tool_input: {file_path: 'src/a.js', content: 'npm publish'}}), 'a command rule never reads file content');
  quiet(fire({tool_name: 'Write', tool_input: {file_path: 'src/a.js', content: 7}}), 'content that is not text');
  quiet(fire({tool_name: 'MultiEdit', tool_input: {file_path: 'src/a.js', edits: 'debugger;'}}), 'edits that are not a list');
});

test('G8 block, ask and warn answer the same way for a content rule as for a command rule', () => {
  // A copy of the template with three content rules in place of the shipped ones, fired the same way.
  const text = readFileSync(FILE, 'utf8').replace(/const RULES = \[[\s\S]*?\n\];/, [
    'const RULES = [',
    "  {name: 'no-secret', on: 'content', pattern: /DO_NOT_COMMIT_ME/, action: 'block', message: 'Keep keys out of files.'},",
    "  {name: 'ask-todo', on: 'content', pattern: /\\bTODO\\b/, action: 'ask', message: 'A TODO goes in.'},",
    "  {name: 'warn-log', on: 'content', pattern: /console\\.log\\(/, action: 'warn', message: 'A console.log goes in.'},",
    '];',
  ].join('\n'));
  assert.ok(text.includes("name: 'no-secret'"), 'the rules were replaced in the copy');
  const run = content => spawnSync(process.execPath, ['--input-type=module', '-e', text], {input: JSON.stringify({tool_name: 'Write', tool_input: {file_path: 'a', content}}), encoding: 'utf8', timeout: 15000});
  const block = run('token = DO_NOT_COMMIT_ME');
  assert.equal(block.status, 2);
  assert.match(block.stderr, /^no-secret: Keep keys out of files\./);
  assert.equal(JSON.parse(run('// TODO later').stdout).hookSpecificOutput.permissionDecision, 'ask');
  const warn = JSON.parse(run('console.log(1)').stdout);
  assert.equal(warn.hookSpecificOutput.additionalContext, warn.systemMessage);
});

test('G6 the template stands alone: node built-ins only, and it names its limit', () => {
  const text = readFileSync(FILE, 'utf8');
  const specifiers = [...text.matchAll(/\b(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map(m => m[1]);
  assert.deepEqual(specifiers.filter(s => !s.startsWith('node:')), [], 'an import that is not a node built-in');
  assert.ok(!/\brequire\s*\(/.test(text), 'require() in an ES module template');
  // The line says what a lexical no-force-push rule still misses and what it blocks by mistake; the probes below keep it true.
  assert.ok(text.split(/\r?\n/).includes('// shortcut: lexical match on the command text and the new file text only, so no-force-push misses a git alias, a variable, a quoted git or push word, a script file, a line break that hides the push or the flag, and inside quotes a push that does not open its command (bash -c "if git push -f; then :; fi"); it blocks text outside quotes that spells a forced push (echo git push -f, a # comment, a heredoc line), a quoted text that holds one as a command of its own (echo "git push -f", git commit -m "x; git push --force"), and a PowerShell -f format operator on a push line; upgrade path is a permission rule or a hookify rule (references/hook-generation.md)'), 'the shortcut line');
  // The template travels into other projects, so a file it names has to be one this repository still ships.
  // The lookbehind leaves out .claude/hooks/my-guard.mjs, the example path of the copy in the other project.
  const named = [...new Set(text.match(/(?<![A-Za-z0-9_.\/-])(?:hooks|references|scripts)\/[A-Za-z0-9_.\/-]+\.(?:mjs|md)\b/g))];
  assert.deepEqual(named.sort(), ['hooks/starter-guard.mjs', 'references/hook-generation.md']);
  assert.ok(named.includes('references/hook-generation.md'), 'it names the reference for the upgrade path');
  for (const rel of named) assert.ok(existsSync(join(dirname(FILE), '..', rel)), 'the template names a file that does not exist: ' + rel);
  for (const command of ['alias g=git\ng push -f', 'run $G push -f', 'git "push" -f', '"git" push -f', 'git push \\\n  --force', 'git push `\n  --force', 'sh ./push.sh', 'bash -c "if git push -f; then :; fi"'])
    quiet(fire(shell('Bash', command)), 'the shortcut line says this is missed: ' + JSON.stringify(command));
  for (const command of ['echo "git push -f"', 'git commit -m "x; git push --force"', 'echo git push -f', 'git push origin main # not -f', 'git push origin ("{0}" -f $b)'])
    assert.equal(fire(shell('Bash', command)).status, 2, 'the shortcut line says this is blocked: ' + command);
  // Built from code points: an escape or the character itself would put the mark in this file.
  const marks = new RegExp('[' + String.fromCharCode(0x2013, 0x2014, 0xFEFF, 0xFFFD) + ']');
  assert.ok(!marks.test(text), 'an em or en dash, a raw byte order mark or a replacement character in the template');
});
