// Tests for the 2026-12-01 security scan findings on the write lanes and the worker seat net: F18, F45, F53, F65, F77, F89,
// F90 and F92 (docs/fixes/FIX-2026-12-01-scan-lanes-persona.md). Same rules as the review files: every case drives a wired entry
// point (guard-bash.mjs, guard-write.mjs, subagent-start.mjs, or persona-conduct-guard.mjs on its own) with hook JSON on stdin
// in a throwaway project; nothing is executed. Each test failed before its fix.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync, execFileSync} from 'node:child_process';
import {existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, symlinkSync} from 'node:fs';
import {createHash, randomBytes} from 'node:crypto';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const WIN = process.platform === 'win32';
const WORKER = {agent_id: 'w1', agent_type: 'builder'}; // its lane writes src/** only
const FREE = {agent_id: 'w2', agent_type: 'free'}; // a worker with no lane entry
const SEAT = JSON.stringify({persona: 'fullstack-engineer', title: 'Full-stack engineer', anchors: ['TDD'],
  anti_behaviors: {floor: ['irreversible-without-safety-net'], specific: []}});

function project(t, base = tmpdir()) {
  const root = realpathSync.native(mkdtempSync(join(base, 'eidolon-scan-')));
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
const conduct = (root, event) => run(root, 'persona-conduct-guard.mjs', event);
const blocked = (r, label, what) => {
  assert.equal(r.status, 2, `${what}: expected block, got exit ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
  assert.match(r.stderr, new RegExp(label), what);
};
const silent = (r, what) => assert.ok(r.status === 0 && r.stdout === '', `${what}: expected silent allow, got exit ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
// A directory link that needs no privilege: a junction on Windows, a symbolic link elsewhere.
const link = (target, at) => symlinkSync(target, at, WIN ? 'junction' : 'dir');
const scratchName = root => 'eidolon-scratch-' + createHash('sha256').update(root).digest('hex').slice(0, 12);

test('F18 a laned worker\'s git checkout <rev> -- with nothing after -- switches the whole tree and is blocked', t => {
  const {root} = project(t);
  for (const c of ['git checkout main --', 'git checkout HEAD~3 --', 'git -C src checkout main --', 'git checkout --detach main --'])
    blocked(sh(root, c, WORKER), 'WRITE LANE GUARD', c);
  // a path after -- is a restore of that path, judged by the lane; -b alone makes a branch and changes no file
  for (const c of ['git checkout -- src/a.ts', 'git checkout main -- src/a.ts', 'git checkout -b feature --']) silent(sh(root, c, WORKER), c);
  blocked(sh(root, 'git checkout main -- docs/a.md', WORKER), 'WRITE LANE GUARD', 'a restore outside the lane');
});

test('F45 a laned worker\'s abbreviated reset mode is the whole-tree reset it abbreviates, and the lane guard says so', t => {
  const {root} = project(t);
  for (const c of ['git reset --ha HEAD~20', 'git reset --h', 'git reset --har HEAD', 'git reset --me HEAD~1', 'git reset --merg', 'git reset --k HEAD~1', 'git reset --kee'])
    blocked(sh(root, c, WORKER), 'WRITE LANE GUARD', c);
  for (const c of ['git reset HEAD~1', 'git reset --soft HEAD~1', 'git reset --mixed HEAD~1', 'git reset -q HEAD src/a.ts']) silent(sh(root, c, WORKER), c);
});

test('F89 a laned worker\'s git checkout <name> is a switch even when a file has that name', t => {
  const {root, put} = project(t);
  put('.eidolon/scratch/main', '');
  // git switches to a lone operand that names a revision whatever files exist, and a worker can make the file or the branch
  for (const c of ['git -C .eidolon/scratch checkout main', 'cd .eidolon/scratch && git checkout main', 'git checkout src/a.ts'])
    blocked(sh(root, c, WORKER), 'WRITE LANE GUARD', c);
  // bash expands a brace group before git reads it, so a subcommand spelled with one is no known subcommand
  for (const c of ['git {checkout,main}', 'git {switch,main}', 'git {merge,x}']) blocked(sh(root, c, WORKER), 'WRITE LANE GUARD', c);
  const r = sh(root, 'git checkout src/a.ts', WORKER);
  assert.match(r.stderr, /name it after --/, 'the block says how to restore a file');
  for (const c of ['git checkout -- src/a.ts', 'git checkout -b feature', 'git checkout --orphan fresh']) silent(sh(root, c, WORKER), c);
});

test('F90 a laned worker\'s git bisect, sparse-checkout and submodule update rewrite the tree and are blocked; their read-only forms pass', t => {
  const {root} = project(t);
  for (const c of ['git bisect start HEAD HEAD~30', 'git bisect good', 'git bisect bad HEAD~2', 'git bisect reset', 'git bisect run npm test',
    'git sparse-checkout set docs', 'git sparse-checkout init --cone', 'git sparse-checkout disable', 'git submodule update --init', 'git submodule --quiet update',
    'git submodule {update,--init}'])
    blocked(sh(root, c, WORKER), 'WRITE LANE GUARD', c);
  for (const c of ['git bisect log', 'git bisect view', 'git bisect visualize', 'git sparse-checkout list', 'git submodule status']) silent(sh(root, c, WORKER), c);
});

test('F53 a laned worker cannot write into the project through a /tmp link: scratch is decided on the canonical path', t => {
  // The literal /tmp/ prefix is scratch only while the project root is outside /tmp. On Windows /tmp is <drive>:\tmp, apart from
  // the OS temp directory that holds the fixture; elsewhere the fixture goes under /var/tmp so that /tmp stays scratch.
  const {root} = project(t, WIN ? tmpdir() : '/var/tmp');
  const slashTmp = resolve(root, '/tmp');
  if (!existsSync(slashTmp)) { mkdirSync(slashTmp); t.after(() => rmSync(slashTmp, {recursive: true, force: true})); }
  const name = 'eidolon-scan-' + randomBytes(6).toString('hex'), via = '/tmp/' + name;
  link(root, join(slashTmp, name));
  t.after(() => rmSync(join(slashTmp, name), {recursive: true, force: true}));
  // the lane policy itself, a record, a file outside the lane, and one inside it: a link into the project is not scratch
  for (const p of ['.claude/agent-scopes.json', 'docs/decisions/x.md', 'docs/new.md', 'src/new.ts'])
    // the runtime-integrity guard (F42, F49) now refuses an alias spelling of the project before the lane guard reads it
    blocked(wr(root, via + '/' + p, WORKER), 'WRITE LANE GUARD|RUNTIME INTEGRITY GUARD', 'Write ' + via + '/' + p);
  for (const c of [`rm -f ${via}/docs/*.md`, `node -e "require('fs').writeFileSync('${via}/docs/new.md', 'x')"`, `echo x > ${via}/docs/new.md`])
    blocked(sh(root, c, WORKER), 'WRITE LANE GUARD', c);
  // a /tmp path that no link leads elsewhere is still scratch
  silent(wr(root, via + '-plain/out.txt', WORKER), 'Write a plain /tmp scratch file');
  for (const c of [`echo x > ${via}-plain.txt`, `rm -f ${via}-plain/*.log`]) silent(sh(root, c, WORKER), c);
});

test('F92 a link at the predictable temp scratch name is not trusted: no lane exception, and SubagentStart does not hand it out', t => {
  const {root} = project(t);
  const temp = join(tmpdir(), scratchName(root));
  rmSync(temp, {recursive: true, force: true});
  t.after(() => rmSync(temp, {recursive: true, force: true}));
  link(root, temp);
  for (const p of ['docs/decisions/x.md', 'docs/new.md', '.claude/agent-scopes.json'])
    blocked(wr(root, join(temp, p), WORKER), 'WRITE LANE GUARD|RUNTIME INTEGRITY GUARD', 'Write through the planted link: ' + p);
  blocked(sh(root, `rm -f "${join(temp, 'docs').replace(/\\/g, '/')}"/*.md`, WORKER), 'WRITE LANE GUARD', 'a glob through the planted link');
  const start = run(root, 'subagent-start.mjs', {hook_event_name: 'SubagentStart', ...WORKER});
  assert.equal(start.status, 0, start.stderr);
  const context = JSON.parse(start.stdout).hookSpecificOutput.additionalContext.replace(/\\/g, '/');
  assert.ok(!context.includes(temp.replace(/\\/g, '/')), 'the planted temp name is not handed to the worker');
  assert.ok(context.includes('.eidolon/scratch'), 'the worker is pointed at the in-project scratch root');
  // a link to a directory outside the project is no scratch root either
  const other = realpathSync.native(mkdtempSync(join(tmpdir(), 'eidolon-scan-other-')));
  t.after(() => rmSync(other, {recursive: true, force: true}));
  rmSync(temp, {recursive: true, force: true});
  link(other, temp);
  blocked(wr(root, join(temp, 'x.txt'), WORKER), 'WRITE LANE GUARD', 'Write through a planted link to another directory');
  // a real directory this account owns is the temp scratch root, as before
  rmSync(temp, {recursive: true, force: true});
  mkdirSync(temp);
  silent(wr(root, join(temp, 'w.txt'), WORKER), 'Write into a real temp scratch root');
});

test('F65 a worker\'s brace-spelled git sweep is read as bash expands it, so it cannot clear the controller seat', t => {
  const {root, put} = project(t);
  put('.claude/active-persona.json', SEAT);
  for (const c of ['git {clean,-fdx}', '{git,clean,-fdx}', 'git {stash,-a}', '{,git} clean -fdx', 'git {c..c}lean -fdx', 'git {c,}lean -fdx .',
    'git {clean,-f{d,x}}', "git {'clean',-fdx}", '{git,checkout,.}', 'bash -c "git {clean,-fdx}"', 'git {clean,-fdx};ls',
    // a quoted or escaped space keeps the group one word, as bash reads it
    'git {clean,-fdx,-e,"a b"}', '{git,clean,-fdx,-e,"a b"}', 'git {clean,-fdx,-e,a\\ b}', "git {clean,-fdx,-e,'a b'}", 'git {stash,push,-m,"x y"}'])
    blocked(sh(root, c, FREE), 'PERSONA CONDUCT GUARD', c);
  // braces that expand to nothing a sweep needs add no block: a revision, a loop, a regex count, a folder list
  for (const c of ['git stash show stash@{0}', 'git reset HEAD@{1}', 'git checkout @{-1}', 'mkdir -p src/{a,b}', 'echo {a,b}', 'for i in {1..3}; do npm test; done',
    'git grep -nE "[0-9]{2,4}"', 'git log --format=%h{a,b}', 'for i in {1..5000}; do :; done', 'echo ${HOME}'])
    silent(conduct(root, {tool_name: 'Bash', tool_input: {command: c}, ...FREE}), c);
  // bash expands no brace inside quotes, so code, JSON and text in quotes neither multiply nor fail closed: inline code, a
  // nested JSON body, a heredoc whose apostrophes open and close quotes, and quoted text whose copies would hold 300 words each
  const json = '{"a":{"b":1,"c":2},"d":{"e":3,"f":4},"g":{"h":5,"i":6},"j":{"k":7,"l":8},"m":{"n":9,"o":10},"p":{"q":11,"r":12},"s":{"t":13,"u":14},"v":{"w":15,"x":16},"y":{"z":17,"zz":18}}';
  for (const c of ['node -e "' + 'f({a:1,b:2});'.repeat(9) + '"', "curl -d '" + json + "' http://localhost:3000/x",
    "cat > src/x.js <<'EOF'\n// it's the first\nconst a = {b:1,c:2};\nconst d = {e:1,f:2};\n// don't stop\nconst g = {h:1,i:2};\nEOF",
    'echo "' + ('w '.repeat(40) + '{a, b} ').repeat(7) + '" > src/n.md'])
    silent(conduct(root, {tool_name: 'Bash', tool_input: {command: c}, ...FREE}), c.slice(0, 60));
  // what the check cannot finish reading fails closed, and the expansion is bounded: a 1024-word product, a group of 200000
  // commas, a group nested 300 deep, and 300 groups that add 300 words are each refused at once
  for (const c of ['echo ' + '{a,b}'.repeat(10), 'git {' + ','.repeat(200000) + '}', 'git ' + '{a,'.repeat(300) + '}'.repeat(300), 'git status' + ' src/{a,b}.ts'.repeat(300)])
    blocked(conduct(root, {tool_name: 'Bash', tool_input: {command: c}, ...FREE}), 'PERSONA CONDUCT GUARD', 'a brace word of ' + c.length + ' characters');
});

test('F77 a worker\'s Write or Edit of the seat under another spelling of its path is blocked', t => {
  const {root, put} = project(t);
  put('.claude/active-persona.json', SEAT);
  // absolute spellings are joined by hand: path.join would normalize them to the plain path
  for (const p of ['.claude/./active-persona.json', '.claude//active-persona.json', '.claude/x/../active-persona.json', root + '/.claude/./active-persona.json',
    root + '/src/../.claude/active-persona.json'])
    blocked(wr(root, p, FREE), 'PERSONA CONDUCT GUARD', 'Write ' + p);
  blocked(run(root, 'guard-write.mjs', {tool_name: 'Edit', tool_input: {file_path: '.claude//active-persona.json', old_string: 'TDD', new_string: 'x'}, ...FREE}),
    'PERSONA CONDUCT GUARD', 'Edit .claude//active-persona.json');
  // Windows and macOS open the seat under any case of its name, and Windows drops a trailing dot; on Linux these name other files.
  const cased = conduct(root, {tool_name: 'Write', tool_input: {file_path: '.claude/Active-Persona.json', content: '{}'}, ...FREE});
  if (WIN || process.platform === 'darwin') blocked(cased, 'PERSONA CONDUCT GUARD', 'case variant');
  else silent(cased, 'case variant names another file on Linux');
  const dotted = conduct(root, {tool_name: 'Write', tool_input: {file_path: '.claude/active-persona.json.', content: '{}'}, ...FREE});
  if (WIN) blocked(dotted, 'PERSONA CONDUCT GUARD', 'trailing dot');
  else silent(dotted, 'a trailing dot names another file off Windows');
  // the controller still repairs the seat, under any spelling
  silent(conduct(root, {tool_name: 'Write', tool_input: {file_path: '.claude/./active-persona.json', content: SEAT}}), 'the controller repairs the seat');
  silent(wr(root, 'src/x.ts', FREE), 'an ordinary worker Write');
});
