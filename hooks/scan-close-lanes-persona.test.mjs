// Tests for the follow-up items the review of the 2026-12-01 scan fixes left on the write lanes and the worker seat net
// (docs/fixes/FIX-2026-12-02-close-lanes-persona.md): a dangling link in a scratch root, the submodule verbs, git spelled with
// brace groups, a group joined to a substitution, a quoted group a nested shell expands, quotes the brace reading cannot follow,
// checkout operands under a moved work tree, and the SubagentStart scratch line. Same rules as the scan-fix files: every case
// drives a wired entry point (guard-bash.mjs, guard-write.mjs, subagent-start.mjs, or persona-conduct-guard.mjs on its own) with
// hook JSON on stdin in a throwaway project; nothing is executed. Each test failed before its fix.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync, execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, symlinkSync} from 'node:fs';
import {createHash, randomBytes} from 'node:crypto';
import {homedir, tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const WIN = process.platform === 'win32';
const WORKER = {agent_id: 'w1', agent_type: 'builder'}; // its lane writes src/** only
const FREE = {agent_id: 'w2', agent_type: 'free'}; // a worker with no lane entry
const SEAT = JSON.stringify({persona: 'fullstack-engineer', title: 'Full-stack engineer', anchors: ['TDD'],
  anti_behaviors: {floor: ['irreversible-without-safety-net'], specific: []}});

function project(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'eidolon-close-')));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  execFileSync('git', ['init', '-q'], {cwd: root});
  const put = (path, text) => { const file = join(root, path); mkdirSync(dirname(file), {recursive: true}); writeFileSync(file, text); };
  put('docs/decisions/x.md', 'original\n');
  put('docs/a.md', 'plain\n');
  put('src/a.ts', 'export {};\n');
  put('.claude/agent-scopes.json', JSON.stringify({builder: {read: ['**'], write: ['src/**']}}));
  return {root, put};
}
const run = (root, script, event) => spawnSync(process.execPath, [join(HOOKS, script), '--project', root], {
  cwd: root, encoding: 'utf8', timeout: 20000, input: JSON.stringify({cwd: root, session_id: 's1', ...event}),
});
const sh = (root, command, who) => run(root, 'guard-bash.mjs', {tool_name: 'Bash', tool_input: {command}, ...who});
const wr = (root, file_path, who) => run(root, 'guard-write.mjs', {tool_name: 'Write', tool_input: {file_path, content: '{}'}, ...who});
const seatNet = (root, command) => run(root, 'persona-conduct-guard.mjs', {tool_name: 'Bash', tool_input: {command}, ...FREE});
const blocked = (r, label, what, why) => {
  assert.equal(r.status, 2, `${what}: expected block, got exit ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
  assert.match(r.stderr, new RegExp(label), what);
  if (why) assert.match(r.stderr, why, what);
};
const silent = (r, what) => assert.ok(r.status === 0 && r.stdout === '', `${what}: expected silent allow, got exit ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
// A directory link that needs no privilege: a junction on Windows, a symbolic link elsewhere. Its target need not exist.
const link = (target, at) => symlinkSync(target, at, WIN ? 'junction' : 'dir');
const scratchName = root => 'eidolon-scratch-' + createHash('sha256').update(root).digest('hex').slice(0, 12);
const slashed = p => p.replace(/\\/g, '/');

test('item 1: a dangling link in a scratch root is judged where it leads, so a laned worker cannot write through it', t => {
  const {root} = project(t);
  // The temp scratch root counts while it is a real directory this account owns; the fixture's own temp folder is no scratch.
  const temp = join(tmpdir(), scratchName(root));
  rmSync(temp, {recursive: true, force: true});
  mkdirSync(temp);
  t.after(() => rmSync(temp, {recursive: true, force: true}));
  // links whose targets are not there yet: into the project, through a second link, and out of every scratch root
  const planted = join(temp, 'planted'), hop = join(temp, 'hop'), away = join(temp, 'away');
  link(join(root, 'docs', 'planted'), planted);
  link(planted, hop);
  link(join(homedir(), 'eidolon-absent-' + randomBytes(6).toString('hex')), away);
  for (const c of [`echo x > "${slashed(planted)}"`, `echo x > "${slashed(planted)}/y.md"`, `touch "${slashed(hop)}/y.md"`, `echo x > "${slashed(away)}/y.md"`,
    `rm -f "${slashed(planted)}"/*.md`, `node -e "require('fs').writeFileSync('${slashed(planted)}/y.md', 'x')"`])
    blocked(sh(root, c, WORKER), 'WRITE LANE GUARD', c);
  for (const p of [join(planted, 'y.md'), join(hop, 'y.md'), join(away, 'y.md')])
    blocked(wr(root, p, WORKER), 'WRITE LANE GUARD|RUNTIME INTEGRITY GUARD', 'Write ' + p);
  // an absent path with no link anywhere in it is still scratch
  for (const c of [`echo x > "${slashed(temp)}/plain.txt"`, `echo x > "${slashed(temp)}/plain/out.txt"`, `rm -f "${slashed(temp)}"/*.log`])
    silent(sh(root, c, WORKER), c);
  silent(wr(root, join(temp, 'plain', 'w.txt'), WORKER), 'Write a plain file in the temp scratch root');
});

test('item 2: a laned worker\'s git submodule passes only its read-only verbs', t => {
  const {root} = project(t);
  for (const c of ['git submodule foreach "rm -rf docs"', 'git submodule -q foreach true', 'git submodule deinit --all -f', 'git submodule add https://example.invalid/x.git src/x',
    'git submodule absorbgitdirs', 'git submodule set-url src/x https://example.invalid/y.git', 'git submodule sync --recursive', 'git submodule update',
    'git submodule init', 'git submodule set-branch -b main src/x', 'git submodule {status,foreach} true'])
    blocked(sh(root, c, WORKER), 'WRITE LANE GUARD', c, /rewrite the whole worktree \(git submodule\)/);
  for (const c of ['git submodule', 'git submodule status', 'git submodule --quiet status --recursive', 'git submodule summary', 'git submodule summary --files'])
    silent(sh(root, c, WORKER), c);
});

test('item 3: a laned worker\'s git spelled with brace groups is read as bash expands it, and a group it cannot read fails closed', t => {
  const {root} = project(t);
  for (const c of ['{git,checkout,main}', '{,git} checkout main', '{git,-C,src,checkout,main}', '{git,stash}', 'git reset {--hard,HEAD~5}', 'git reset {--hard,x}',
    'git reset --{hard,soft}', 'git reset --h{ard,}', 'git {reset,--hard}', 'git -C src {checkout,main}',
    // after a comment's apostrophe, and after a << that opens no heredoc, whose lines the bash reading leaves as written
    "echo x # it's\n{git,checkout,main}", 'echo $((1<<2))\n{git,checkout,main}'])
    blocked(sh(root, c, WORKER), 'WRITE LANE GUARD', c.replace(/\n/g, ' / '), /rewrite the whole worktree/);
  // a group the reading cannot expand (one joined to a substitution, or one past the bound) hides which git command runs
  for (const c of ['{git,$(echo reset)} --hard', '{git,`echo reset`} --hard', 'git reset ' + '{a,b}'.repeat(10)]) blocked(sh(root, c, WORKER), 'WRITE LANE GUARD', c);
  // braces that expand to no tree rewrite, or that bash leaves alone, add no block; nor does a reading of quoted code that only
  // approximates and cannot be parsed
  for (const c of ['git stash show stash@{0}', 'git reset HEAD@{1}', 'git status src/{a,b}.ts', 'git log --format=%h{a,b}', 'git commit -m "fix {a,b}"', 'mkdir -p src/{a,b}',
    'node -e "f({a:1,b:2})" && git status'])
    silent(sh(root, c, WORKER), c);
});

test('item 4: a brace group joined to a substitution, a backtick body or a parameter expansion is expanded as bash does or refused', t => {
  const {root, put} = project(t);
  put('.claude/active-persona.json', SEAT);
  for (const c of ['git {$(echo cl)ean,x} -fdx .', 'git {`echo cl`ean,x} -fdx .', 'git {clean,$(echo .)} -fdx', 'git {clean,`echo .`} -fdx', 'git {clean,${x}} -fdx .',
    '{git,${x}} clean -fdx .', 'echo "$(git c{lean,lean} -fdx .)"', 'echo "`git c{lean,lean} -fdx .`"'])
    blocked(seatNet(root, c), 'PERSONA CONDUCT GUARD', c);
  // bash reads a ${ } as one unit, so a group beside one still expands and is not refused
  for (const c of ['mkdir -p ${HOME}/x/{a,b}', 'echo ${HOME}/{a,b}', 'echo "${HOME}" {a,b}', 'echo "$(date)" {a,b}']) silent(seatNet(root, c), c);
});

test('item 5: a brace group inside quotes is also read as a nested shell would expand it, joined words included', t => {
  const {root, put} = project(t);
  put('.claude/active-persona.json', SEAT);
  for (const c of ['bash -c "git cl{ean,ean} -fdx ."', 'bash -c "git c{lean,x} -fdx ."', "sh -c 'git c{l,x}ean -fdx .'", 'eval "git cl{ean,ean} -fdx ."',
    'bash -c "git {c,x}{l,y}ean -fdx ."', "bash -c 'git st{ash,x} -u'", 'bash -c "git re{set,x} --hard"', 'bash -c "{git,x} cl{e,}an -fdx ."'])
    blocked(seatNet(root, c), 'PERSONA CONDUCT GUARD', c);
  // the quoted reading is bounded like the unquoted one: past it, the command is refused
  blocked(seatNet(root, 'bash -c "echo ' + '{a,b}'.repeat(10) + '"'), 'PERSONA CONDUCT GUARD', 'a quoted product past the bound');
  // quoted text whose expansion clears nothing stays silent
  for (const c of ['bash -c "npm test"', 'bash -c "echo {a,b}"', 'git commit -m "fix {a,b}"', 'git log --grep="{a,b}"',
    "curl -d '[{\"a\":1,\"b\":2},{\"a\":3,\"b\":4}]' http://localhost:3000/x"])
    silent(seatNet(root, c), c);
});

test('item 6: quotes the brace reading cannot follow, in a comment or a heredoc body, do not hide a group', t => {
  const {root, put} = project(t);
  put('.claude/active-persona.json', SEAT);
  for (const c of ["echo x # it's\ngit c{lean,lean} -fdx .\necho y # that's", "echo x # it's\ngit re{set,x} --hard\necho y # that's",
    "cat > /dev/null <<'EOF'\nit's\nEOF\ngit c{lean,lean} -fdx .\ncat > /dev/null <<'EOF'\nit's\nEOF", "bash <<'EOF'\ngit c{lean,lean} -fdx .\nEOF"])
    blocked(seatNet(root, c), 'PERSONA CONDUCT GUARD', c.replace(/\n/g, ' / '));
  // a comment or a heredoc body is text, so one that only holds text stays silent, a group in backticks or beside a $( ) included
  const texts = ["echo x # it's {a,b}", "git status # it's {a,b}", "cat > src/n.md <<'EOF'\nit's {a,b}, isn't it\nEOF", "echo ok # see `{a,b}` and $(x){c,d}",
    "cat > src/README.md <<'EOF'\nImport `{ foo, bar }` from x, or `{a,b}`.\nEOF", "cat > src/n.md <<-EOF\n\tUse $(x){a,b}\n\tEOF\necho done"];
  for (const c of texts) silent(seatNet(root, c), c.replace(/\n/g, ' / '));
  for (const c of texts) silent(sh(root, c, WORKER), 'a laned worker: ' + c.replace(/\n/g, ' / '));
});

test('item 7: a laned worker\'s checkout operand may name a revision wherever git reads it, so a moved work tree cannot pass a switch as a restore', t => {
  const {root, put} = project(t);
  put('src/main', '');
  put('src/b.ts', '');
  // git reads the operands in the work tree (src/wt), where neither is a file; the lane looked in src, where both are
  for (const c of ['git -C src --work-tree=wt checkout main a.ts', 'GIT_WORK_TREE=wt git -C src checkout main a.ts', 'git -C src -c core.worktree=wt checkout main a.ts',
    'git checkout src/a.ts src/b.ts'])
    blocked(sh(root, c, WORKER), 'WRITE LANE GUARD', c, /name it after --/);
  for (const c of ['git checkout -- src/a.ts src/b.ts', 'git checkout main -- src/a.ts', 'git -C src checkout -b feature']) silent(sh(root, c, WORKER), c);
});

test('item 8: SubagentStart names the in-project scratch root once when the temp root falls back to it', t => {
  const {root} = project(t);
  const temp = join(tmpdir(), scratchName(root)), inProject = slashed(join(root, '.eidolon', 'scratch')) + '/';
  rmSync(temp, {recursive: true, force: true});
  t.after(() => rmSync(temp, {recursive: true, force: true}));
  const context = () => {
    const start = run(root, 'subagent-start.mjs', {hook_event_name: 'SubagentStart', ...WORKER});
    assert.equal(start.status, 0, start.stderr);
    return slashed(JSON.parse(start.stdout).hookSpecificOutput.additionalContext);
  };
  link(root, temp); // a planted link: the temp name is not handed out, and the in-project root stands in for it
  const fallback = context();
  assert.equal(fallback.split(inProject).length - 1, 1, 'the in-project scratch root is named once:\n' + fallback);
  assert.match(fallback, /One scratch root is always writable/);
  rmSync(temp, {recursive: true, force: true});
  const both = context(); // no name there: both roots are handed out
  assert.equal(both.split(inProject).length - 1, 1, both);
  assert.ok(both.includes(slashed(temp) + '/'), 'the temp scratch root is named:\n' + both);
  assert.match(both, /Two scratch roots are always writable/);
});
