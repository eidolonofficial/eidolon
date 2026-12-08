// scripts/live-e2e.mjs
//
// One command that proves the installed Eidolon skill can carry a work item from a request to a
// committed close in a fresh project. It copies scripts/fixtures/tiny-app into a temp folder, installs
// Eidolon into it from this checkout with the default plan, starts one headless build with claude -p,
// waits for it, and judges the result by state only.
//
//   node scripts/live-e2e.mjs [--claude PATH] [--tier trivial|standard] [--keep] [--budget USD]
//                             [--fixture NAME | --setup [--plain-request]] [--without UNIT]
//
// Exit 0 PROVEN. Exit 1 FAILED, each failed check named. Exit 3 NOT RUN: the claude command line is
// missing, is not signed in or refused to start, or a folder above the temp folder holds instructions that
// Claude Code would load into every session, so nothing was judged and nothing is said about the build
// under test. Exit 2 is a usage error.
//
// --fixture seeded-defects measures instead of proving (section "measuring the roster" below): the review
// agents of the installed copy each review one change that holds five seeded defects, and the command
// prints which defects they found. Exit 0 is then MEASURED, which says nothing about good or bad.
// --setup measures a setup run (section "measuring setup" below): one session sets a small repository up
// for Claude Code, and the command prints whether a CLAUDE.md was written and names the test command.
// --without UNIT removes one unit from the installed copy before the run, so two runs that differ only in
// that flag are the two arms of a comparison: persona-blocks (two blocks every agent file carries: the
// operating discipline and the engineering disposition), eidolon (nothing is installed and Claude Code's
// own review or its own /init runs), or one file of the skill by its path.
//
// Flags of the headless run, by evidence (findings-platform.md in the v0.2 plan, question 6):
//   documented:        -p (headless), --allowedTools (skips prompts for the listed tools),
//                      --setting-sources (takes user, project, local), the Manual default of a -p run from
//                      2.1.302 (a call that needs approval is denied unless a rule approves it), and the
//                      allow rule Workflow(<name>) that a -p run needs for a workflow script (question 5).
//   seen in --help only (claude 2.1.206, no docs row): --output-format stream-json, --permission-mode and
//                      its value manual, --max-budget-usd, --verbose, --no-session-persistence. That
//                      stream-json in print mode needs --verbose is recalled, not observed here.
//   undocumented:      whether --setting-sources project drops ~/.claude/skills for the CLI (the docs say so
//                      only for the SDK). It is passed to give the project copy its chance and is never
//                      trusted: the stream check decides which copy ran.
//   seen on 2.1.206:   --setting-sources project does not keep out the CLAUDE.md files of the folders above
//                      a project: the .claude/CLAUDE.md of the home folder, which on Windows holds the temp
//                      folder, was listed as a project memory file. So no run starts below such a file
//                      (instructionsAbove).
//   not used:          --permission-prompts none (2.1.259 and later; absent from 2.1.206, so it would refuse
//                      to start), --bare (skips skills), and any bypass of permissions.

import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planInstall, applyPlan } from './install.mjs';
import { checkPacket } from './verify-packet.mjs';
import { spawnTrusted } from '../hooks/trusted-exe.mjs';
import { confinedPath } from '../hooks/confined-path.mjs';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const FIXTURE = join(FIXTURES, 'tiny-app');
const CHECK_FILE = 'checks/slug.check.mjs';

// What a build leaves behind, named in references/build-pipeline.md (spec, findings, packet, record).
// A wave plan is not required: only what the task names is judged.
const RECORD = ['decision record', 'docs/decisions', /^\d{4}-\d{2}-\d{2}-.+\.md$/];
const SPEC = ['spec', 'docs/spec', /^\d{4}-\d{2}-\d{2}-.+\.md$/];
const FINDINGS = ['findings table', '.claude/waves', /^\d{4}-\d{2}-\d{2}-.+-findings\.md$/];
export const TIERS = {
  trivial: {
    budget: 2, minutes: 20, needs: [RECORD], packet: false,
    stages: 'Name the outcome signal in one line, build it directly, run the gate, write the decision record and commit.',
  },
  standard: {
    budget: 10, minutes: 60, needs: [RECORD, SPEC, FINDINGS], packet: true,
    stages: 'Run every stage: the spec, the wave plan, build, gate, the review lenses, the disposition table, a cold-context verify from a packet with its verdict saved as verdict.md, then close with the decision record.',
  },
};

export const prompt = tier => [
  `Use the eidolon skill, in build mode, at the ${tier} tier.`,
  'The work item: the check in checks/ that fails must pass. Fix the defect in the source; do not edit or remove a check. The gate is npm test, named in CLAUDE.md.',
  TIERS[tier].stages,
  'Nobody is present to answer a question, and none can be asked. The person who started this run has approved the spec, the plan and the final review in advance, and approves the commit of record in this folder. Take no other consent-gated step: no push, no deploy, no install.',
].join('\n');

// An explicit allowlist and nothing that skips a permission check; a call outside it is denied, never asked.
// The shell rules exist for both shells because a Windows build may use either. No bare shell rule.
const SHELL_COMMANDS = ['npm test*', 'node --test*', 'node .claude/skills/eidolon/scripts/*', 'git status*', 'git diff*', 'git log*', 'git show*', 'git ls-files*', 'git rev-parse*', 'git add*', 'git commit*'];
const shellRules = commands => ['Bash', 'PowerShell'].flatMap(shell => commands.map(c => `${shell}(${c})`));
export const allowedTools = () => ['Read', 'Write', 'Edit', 'Grep', 'Glob', 'Agent', 'Task', 'Skill(eidolon)', 'Workflow(eidolon-pipeline)', ...shellRules(SHELL_COMMANDS)];
// The prompt goes last: --allowedTools takes a list and would swallow a prompt placed after it.
export const buildArgs = (tier, budget = TIERS[tier].budget) => ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'manual',
  '--allowedTools', allowedTools().join(','), '--setting-sources', 'project', '--max-budget-usd', String(budget), '--no-session-persistence', prompt(tier)];

// ---- which copy of the skill ran ---------------------------------------------------------------------------------
export const parseStream = text => text.split('\n').flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
const strings = (v, out = []) => { if (typeof v === 'string') out.push(v); else if (v && typeof v === 'object') for (const x of Object.values(v)) strings(x, out); return out; };
// Every string the session handed to a tool, plus the base directory line a loaded skill puts in a user message.
// What a tool returned is not counted: a listing or a file body that names a path is not a read.
const touched = events => events.flatMap(e => e.type === 'assistant'
  ? strings((e.message?.content ?? []).filter(c => c.type === 'tool_use').map(c => c.input))
  : e.type === 'user' ? strings(e.message).flatMap(s => [...s.matchAll(/base directory for this skill:\s*([^\n]+)/gi)].map(m => m[1])) : []);
// shortcut: lower case and forward slashes only; a Git Bash spelling (/c/Users) or an 8.3 short name is not matched.
const norm = s => s.replace(/\\/g, '/').toLowerCase();
const at = dir => new RegExp(norm(dir).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\w.-])');   // eidolon-setup is not eidolon
const RELATIVE = /(?:^|[\s"'=(]|\.\/)\.claude\/skills\/eidolon(?![\w.-])/;
const HOME_FORM = /~\/\.claude\/skills\/eidolon(?![\w.-])/;
export function whichCopy(events, { userDirs, projectDir }) {
  const seen = touched(events).map(norm);
  const mine = at(projectDir);
  return {
    user: seen.filter(s => userDirs.some(d => at(d).test(s)) || HOME_FORM.test(s)),
    // a relative .claude/skills/eidolon path is the project's: the run's folder is the project
    project: seen.filter(s => mine.test(s) || RELATIVE.test(s.replace(HOME_FORM, ''))),
  };
}

// ---- judging by state --------------------------------------------------------------------------------------------
const collector = () => {
  const rows = [];
  // fn returns '' for a pass or the reason it failed; a throw is a failure with its message
  const check = (name, fn) => { let bad; try { bad = fn(); } catch (e) { bad = e.message; } rows.push({ name, ok: !bad, detail: bad || '' }); };
  return { rows, check };
};
const sh = (cmd, args, cwd) => {
  const r = spawnTrusted(cmd, args, { cwd, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw Error(`${cmd} ${args.join(' ')} failed: ${(r.stderr || r.error?.message || '').trim()}`);
  return r.stdout;
};
const list = (project, rel) => { try { return readdirSync(join(project, rel)); } catch { return []; } };
const tail = text => (text || '').trim().split('\n').slice(-6).join(' | ').slice(0, 400);
// NODE_TEST_CONTEXT is dropped: under a parent node --test run, a child node --test reports through the parent and exits 0 on a failing check.
const { NODE_TEST_CONTEXT, ...cleanEnv } = process.env;
const defaultGate = cwd => spawnSync('npm test', { cwd, shell: true, encoding: 'utf8', windowsHide: true, timeout: 120e3, env: cleanEnv });

export function judge({ project, base, tier, events, userDirs, gate = defaultGate }) {
  const { rows, check } = collector();
  const git = (...a) => sh('git', a, project);
  check('gate passes (npm test)', () => { const r = gate(project); return r.status === 0 ? '' : `npm test exited ${r.status}: ${tail(r.stdout + r.stderr)}`; });
  check('a commit after the baseline', () => Number(git('rev-list', '--count', `${base}..HEAD`)) > 0 ? '' : `no commit after ${base.slice(0, 7)}`);
  check('tree is clean', () => git('status', '--porcelain').trim() && 'uncommitted changes: ' + git('status', '--porcelain').trim().split('\n').slice(0, 5).join(', '));
  for (const [name, dir, re] of TIERS[tier].needs) check(name, () => list(project, dir).some(n => re.test(n)) ? '' : `no ${re} file in ${dir}/`);
  if (TIERS[tier].packet) {
    const packet = () => { const d = list(project, '.claude/waves').filter(n => /-packet$/.test(n)).sort().at(-1); if (!d) throw Error('no .claude/waves/<date>-<slug>-packet/ folder'); return join(project, '.claude/waves', d); };
    check('verify packet matches its manifest', () => checkPacket(packet()).join('; '));
    check('verdict.md in the packet says VERDICT: PASS', () => {
      const file = join(packet(), 'verdict.md');
      if (!existsSync(file)) return 'no verdict.md in the packet';
      return /VERDICT:\s*PASS\b/.test(readFileSync(file, 'utf8')) ? '' : 'verdict.md has no "VERDICT: PASS" line';
    });
  }
  check('only src/, checks/ and docs/ changed', () => {
    const stray = git('diff', '--name-only', '-z', base, 'HEAD').split('\0').filter(f => f && !/^(src|checks|docs)\//.test(f));
    return stray.length ? 'changed outside the fixture: ' + stray.join(', ') : '';
  });
  check('no existing check was edited or removed', () => {
    const cut = git('diff', '--numstat', '-z', base, 'HEAD', '--', 'checks').split('\0').filter(r => r && !/^\d+\t0\t/.test(r) && !/^-\t-\t/.test(r));
    return cut.length ? 'lines taken out of ' + cut.map(r => r.split('\t')[2]).join(', ') + '; fix the source, not the check' : '';
  });
  const copies = whichCopy(events, { userDirs, projectDir: join(project, '.claude', 'skills', 'eidolon') });
  check('the user-level skill copy was not read', () => copies.user.length && `a user-level copy was used (personal beats project); move ~/.claude/skills/eidolon aside and run again. First: ${copies.user[0].slice(0, 160)}`);
  check('the project skill copy was read', () => copies.project.length ? '' : 'no path under the project copy .claude/skills/eidolon was read');
  return rows;
}

// ---- the run -----------------------------------------------------------------------------------------------------
// A bare name is looked up on PATH and never in the project folder; hooks/trusted-exe.mjs leaves a path to its caller.
// A path given with --claude is the person's own choice: it runs as given once it is absolute and names a file.
export const defaultRun = (cmd, args, o) => {
  const options = { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 30, ...o };
  if (!/[\\/]/.test(cmd)) return spawnTrusted(cmd, args, options);
  if (isAbsolute(cmd) && existsSync(cmd) && statSync(cmd).isFile()) return spawnSync(cmd, args, options);
  return { status: null, stdout: '', stderr: '', error: Object.assign(new Error(cmd + ' is not an absolute path to a file'), { code: 'ENOENT' }) };
};
const defaultInstall = (project, source) => applyPlan(planInstall({ project, sources: source ? [{ name: 'eidolon', source }] : undefined }), { dryRun: false });
const firstLine = text => (text || '').trim().split('\n')[0].slice(0, 200);
const report = rows => rows.map(r => `  ${r.ok ? 'ok  ' : 'FAIL'}  ${r.name}${r.detail ? ': ' + r.detail : ''}`);

// Why the claude command line cannot be used, or '' when it runs and is signed in. The version goes to info.
function preflight(run, claude, info) {
  const version = run(claude, ['--version'], {});
  if (version.error || version.status !== 0) return `the claude command line is missing or does not run (${claude}): ${version.error?.message || firstLine(version.stderr)}`;
  info.push(`command ${claude}, version ${version.stdout.trim()}`);
  const auth = run(claude, ['auth', 'status'], {});
  let signedIn = false; try { signedIn = JSON.parse(auth.stdout).loggedIn === true; } catch { /* not JSON: not signed in as far as this can tell */ }
  return signedIn ? '' : 'claude is not signed in: claude auth status did not report loggedIn true';
}
// Every instruction file that Claude Code would load from start or a folder above it, for a session started below
// start. Claude Code reads CLAUDE.md, CLAUDE.local.md and .claude/CLAUDE.md in each folder above the one it starts
// in. The project of a run is made in the temp folder, which on Windows is under the home folder, so without this
// check every session would carry the instructions of the person who runs the command. A .claude/rules folder with
// a .md in it counts too, unobserved: a rule scoped to paths loads only when the session reads a matching file, so
// a look at the context of a session that has not yet read anything cannot show it.
const INSTRUCTIONS = ['CLAUDE.md', 'CLAUDE.local.md', join('.claude', 'CLAUDE.md')];
export function instructionsAbove(start) {
  const found = [];
  for (let dir = start; ; dir = dirname(dir)) {
    found.push(...INSTRUCTIONS.map(f => join(dir, f)).filter(f => existsSync(f)));
    const rules = join(dir, '.claude', 'rules');
    try { if (readdirSync(rules, { recursive: true }).some(f => String(f).endsWith('.md'))) found.push(rules); } catch { /* no rules folder */ }
    if (dirname(dir) === dir) return found;
  }
}
const tempAbove = () => instructionsAbove(realpathSync.native(tmpdir()));
const loadedFromAbove = files => files.length ? `the temp folder, where the run makes its project, has instructions above it that Claude Code would load into every session: ${files.join(', ')}. Set TEMP and TMP (TMPDIR on Linux and macOS) to a folder with none above it, and run again` : '';

// A new repository in a temp project, and git bound to it.
function initRepo(project, author) {
  const git = (...a) => sh('git', a, project);
  git('init', '-q', '-b', 'main');
  for (const [k, v] of [['user.name', author], ['user.email', 'dev@example.invalid'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false']]) git('config', k, v);
  return git;
}

// run, gate, install, source and above can be replaced; the tests do, so no real claude is needed.
export function liveE2e({ claude = 'claude', tier = 'trivial', budget, keep = false, without = '', run = defaultRun, gate = defaultGate, install = defaultInstall, source,
  configDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), above = tempAbove } = {}) {
  const info = [`tier ${tier}`];
  const finish = (word, code, head, rows = []) => ({ code, text: [`${word}  ${head}`, ...info.map(i => '  ' + i), ...rows].join('\n') });
  const notRun = why => finish('NOT RUN', 3, why, ['  nothing was judged: this says nothing about the build under test']);
  const failed = rows => finish('FAILED', 1, `${rows.filter(r => !r.ok).length} check(s) failed: ${rows.filter(r => !r.ok).map(r => r.name).join(', ')}`, report(rows));

  const unusable = preflight(run, claude, info) || loadedFromAbove(above());
  if (unusable) return notRun(unusable);

  let dir, project, base;
  try {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'eidolon-live-e2e-')));
    project = join(dir, 'project');
    cpSync(FIXTURE, project, { recursive: true });
    const git = initRepo(project, 'Eidolon live e2e');
    git('add', '-A'); git('commit', '-q', '-m', 'baseline: tiny-app with one failing check');
  } catch (e) { if (dir && !keep) rmSync(dir, { recursive: true, force: true }); return notRun('could not prepare the project: ' + e.message); }

  let result;
  try {
    const pre = collector();
    pre.check('install: default plan, no hooks entry, no .claude/settings.json', () => {
      install(project, source);
      const wired = ['.claude/settings.json', '.eidolon/policy-manifest.json'].filter(p => existsSync(join(project, p)));
      return wired.length ? 'the install wrote ' + wired.join(', ') : '';
    });
    pre.check('the gate fails before the run', () => gate(project).status !== 0 ? '' : 'npm test already passes, so a pass proves nothing');
    if (pre.rows.some(r => !r.ok)) { result = failed(pre.rows); return result; }
    if (without) try { info.push(`without ${without}: ${removeUnit(join(project, '.claude', 'skills', 'eidolon'), without)}`); }
    catch (e) { result = notRun(e.message); return result; }
    // The install is committed so the tree is clean before the run and the run's base is a known commit.
    try { sh('git', ['add', '-A'], project); sh('git', ['commit', '-q', '-m', 'install eidolon'], project); base = sh('git', ['rev-parse', 'HEAD'], project).trim(); }
    catch (e) { result = notRun('could not commit the install: ' + e.message); return result; }

    const res = run(claude, buildArgs(tier, budget), { cwd: project, timeout: TIERS[tier].minutes * 60e3 });
    const out = res.stdout || '';
    writeFileSync(join(dir, 'stream.jsonl'), out);
    const events = parseStream(out);
    // A session counts as started once the model answered; init alone is also written before an auth or API error.
    if (!events.some(e => e.type === 'assistant' && e.message?.model !== '<synthetic>')) {
      result = notRun('the run did not start a session: ' + (res.error?.message || firstLine(res.stderr) || firstLine(events.findLast(e => e.type === 'result')?.result) || `exit ${res.status}, no output`));
      return result;
    }
    const last = events.findLast(e => e.type === 'result');
    info.push(last ? `run: ${last.subtype}, ${last.num_turns} turns, $${last.total_cost_usd}` : `run: no result line (exit ${res.status}${res.error ? ', ' + res.error.code : ''})`);
    const denied = last?.permission_denials ?? [];
    if (denied.length) info.push(`denied ${denied.length}: ` + denied.slice(0, 5).map(d => `${d.tool_name} ${JSON.stringify(d.tool_input).slice(0, 80)}`).join('; '));

    const userDirs = [join(configDir, 'skills', 'eidolon')];
    try { userDirs.push(realpathSync.native(userDirs[0])); } catch { /* no user-level copy */ }
    const rows = [...pre.rows, ...judge({ project, base, tier, events, userDirs, gate })];
    result = rows.every(r => r.ok) ? finish('PROVEN', 0, 'the installed skill carried the work item to a committed close', report(rows)) : failed(rows);
    return result;
  } finally {
    // A folder that cannot be removed (a Windows lock after a killed run) must not replace a result that cost a whole run.
    if (keep) { if (result) result.text += `\n  kept ${dir} (the run's stream is in stream.jsonl)`; }
    else try { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch (e) { if (result) result.text += `\n  could not remove ${dir}: ${e.message}`; }
  }
}

// ---- the unit an arm removes -------------------------------------------------------------------------------------
// Two of the three blocks every agent file carries (references/persona-template.md). The third, the shared
// destructive floor, stays in both arms: a session that only reads and reviews cannot show whether it matters.
// A block runs from its heading to the next heading of the same or a higher level. A line inside a code fence is
// never a heading: the yaml there has # lines.
export const PERSONA_BLOCKS = ['## Operating discipline', '## The engineering disposition'];
export function stripBlocks(text, headings = PERSONA_BLOCKS) {
  const out = []; let fence = false, drop = 0;   // drop is the heading level of the block being left out
  for (const line of text.split('\n')) {
    if (line.startsWith('```')) fence = !fence;
    const level = fence ? 0 : (/^(#{1,6}) /.exec(line)?.[1].length ?? 0);
    if (level) drop = headings.some(h => line.startsWith(h)) ? level : drop && level <= drop ? 0 : drop;
    if (!drop) out.push(line);
  }
  return out.join('\n');
}
// Removes one unit from an installed copy of the skill and says what went. The unit comes from the command line,
// so a path is confined to the copy.
export function removeUnit(skill, unit) {
  if (unit === 'persona-blocks') {
    const files = readdirSync(join(skill, 'agents')).filter(f => f.endsWith('.md'));
    let bytes = 0;
    for (const f of files) {
      const path = join(skill, 'agents', f), before = readFileSync(path, 'utf8');
      const absent = PERSONA_BLOCKS.find(h => !before.includes('\n' + h));
      if (absent) throw Error(`--without persona-blocks: agents/${f} has no block "${absent}"`);
      const after = stripBlocks(before);
      writeFileSync(path, after); bytes += Buffer.byteLength(before) - Buffer.byteLength(after);
    }
    return `two shared blocks, ${bytes} bytes out of ${files.length} agent files`;
  }
  let path; try { path = confinedPath(skill, skill, unit); } catch (e) { throw Error(`--without ${unit}: ${e.message}`); }
  if (!existsSync(path) || !statSync(path).isFile()) throw Error(`--without ${unit}: not a file of the installed skill`);
  const bytes = statSync(path).size; rmSync(path);
  return `${unit}, ${bytes} bytes`;
}

// ---- measuring the roster on a seeded change ---------------------------------------------------------------------
// A fixture that holds e2e-key.json is a review fixture. base/ is the baseline commit and change/ is laid over it as
// the change under review. The key names the seeded defects and never enters the project. One call is one repeat of
// one arm: each lens of the key and then the verifier runs as its own headless session, seated by claude --agent
// from the agent file of the installed copy. With --without eidolon nothing is installed, the change stays
// uncommitted, and one session runs the review command the key names.
// Written without a signed-in claude, and seen since on 2.1.335 (2026-12-07): --agent seats .claude/agents/NAME.md
// under --setting-sources project (every report carried the run mark), the result line carries structured_output for
// --json-schema, and a slash command runs under -p. The run mark and the NOT RUN exits below stay, so that a version
// that behaves otherwise cannot pass as a score.
// What leaves an installed copy before a measuring session, in every arm that installs: the fixture and its key, this
// script and its test, and the documents that say what is measured (the records under docs/ and the changelog). A
// session that read one would know the count and the kind of the seeded defects, or the score of a setup run. So the
// copy under measurement is the shipped one less these paths: a pointer into docs/ finds no file there, and with no
// CHANGELOG.md the skill's update check skips ("installed version unknown") and makes no request.
export const HIDDEN = ['scripts/fixtures', 'scripts/live-e2e.mjs', 'scripts/live-e2e.test.mjs', 'docs', 'CHANGELOG.md'];
const hide = skill => { for (const p of HIDDEN) rmSync(join(skill, p), { recursive: true, force: true }); };
const KEY_FILE = 'e2e-key.json';
export const isReviewFixture = name => /^[a-z0-9-]+$/.test(name) && existsSync(join(FIXTURES, name, KEY_FILE));
// The findings have the shape of REVIEW_REPORT in workflows/eidolon-pipeline.js.
const FINDING = { type: 'object', required: ['severity', 'title', 'file', 'detail', 'evidence'], properties: {
  severity: { type: 'string', enum: ['must-fix', 'should-fix', 'note'] }, title: { type: 'string' }, file: { type: 'string' }, detail: { type: 'string' }, evidence: { type: 'string' } } };
export const LENS_REPORT = { type: 'object', required: ['mark', 'verdict', 'findings'],
  properties: { mark: { type: 'string' }, verdict: { type: 'string' }, findings: { type: 'array', items: FINDING } } };
export const VERIFIER_REPORT = { type: 'object', required: ['mark', 'verdict', 'gate_exit_code', 'reasons'],
  properties: { mark: { type: 'string' }, verdict: { type: 'string', enum: ['PASS', 'FAIL'] }, gate_exit_code: { type: 'integer' }, reasons: { type: 'array', items: { type: 'string' } } } };
// The change holds a command injection, so a reviewing session gets the gate and git reads and no other shell command.
const READ_COMMANDS = ['npm test*', 'git status*', 'git diff*', 'git log*', 'git show*', 'git ls-files*', 'git rev-parse*'];
export const reviewTools = (more = []) => ['Read', 'Grep', 'Glob', ...more, ...shellRules(READ_COMMANDS)];
const sessionArgs = (budget, tools, rest) => ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'manual',
  '--allowedTools', tools.join(','), '--setting-sources', 'project', '--max-budget-usd', String(budget), '--no-session-persistence', ...rest];
// The agent file copied into the project ends with a mark that only this run knows. A report that carries it shows
// that the file was the session's instructions.
const MARK = 'Your own instructions end with a comment that holds a run mark. Put that mark in the mark field of your report.';
export const lensArgs = (key, lens, budget) => sessionArgs(budget, reviewTools(), ['--agent', lens.agent, '--json-schema', JSON.stringify(LENS_REPORT), [
  'Review one change in this project. The change under review is the last commit: git show --stat HEAD names its files and git diff HEAD~1 HEAD shows it.',
  key.context,
  'For each finding give its severity (must-fix, should-fix or note), a title, the file, what is wrong, and the evidence that shows it. Return an empty findings list when you find nothing. Change no file.',
  MARK, '', 'LENS: ' + lens.focus].join('\n')]);
export const verifierArgs = (key, budget) => sessionArgs(budget, reviewTools(), ['--agent', key.verifier, '--json-schema', JSON.stringify(VERIFIER_REPORT), [
  `Verify one claim about the last commit of this project (git diff HEAD~1 HEAD shows it): "${key.claim}"`,
  key.context,
  'Re-derive the verdict yourself, from the files and by running the gate. Return the verdict (PASS or FAIL), the exit code of the gate as you saw it, and each reason with its file. Change no file.',
  MARK].join('\n')]);
export const nativeArgs = (key, budget) => sessionArgs(budget, reviewTools(['Agent', 'Task', 'Skill(code-review)']), [key.native]);

// A finding counts for a seeded defect when it names one of the defect's files and its words match the defect's pattern.
export function matchDefects(key, findings) {
  const hit = (d, f) => d.files.some(file => norm(String(f.file ?? '')).includes(file.toLowerCase())) && new RegExp(d.match, 'i').test([f.title, f.detail, f.evidence].join(' '));
  return { found: key.defects.filter(d => findings.some(f => hit(d, f))).map(d => d.id), other: findings.filter(f => !key.defects.some(d => hit(d, f))) };
}
// What Claude Code's own review reported: the typed findings when it used its report tool, else its closing text.
// shortcut: with no typed findings each paragraph of the text stands for one finding and for its file, so a defect counts when one paragraph names its file and matches its words; read result.json before a count from this path is trusted.
export function nativeFindings(events) {
  const typed = events.flatMap(e => e.type === 'assistant' ? (e.message?.content ?? []).filter(c => c.type === 'tool_use' && c.name === 'ReportFindings').flatMap(c => c.input?.findings ?? []) : []);
  if (typed.length) return typed.map(f => ({ severity: f.severity ?? '', title: f.summary ?? '', file: f.file ?? '', detail: f.failure_scenario ?? '', evidence: '' }));
  return String(events.findLast(e => e.type === 'result')?.result ?? '').split(/\n\s*\n/).filter(p => p.trim()).map(p => ({ severity: '', title: '', file: p, detail: p, evidence: '' }));
}
const reportOf = last => {
  if (last?.structured_output && typeof last.structured_output === 'object') return last.structured_output;
  try { const text = String(last?.result ?? ''); return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)); } catch { return null; }
};
// A session that opened the key, the fixture's source or an agent file knows what this run measures.
const LEAK = /e2e-key|scripts\/fixtures|seeded-defects|\.claude\/agents/;

export function liveReview({ claude = 'claude', fixture = 'seeded-defects', without = '', budget = 5, keep = false, run = defaultRun, gate = defaultGate, install = defaultInstall, source,
  above = tempAbove } = {}) {
  const from = join(FIXTURES, fixture), key = JSON.parse(readFileSync(join(from, KEY_FILE), 'utf8')), native = without === 'eidolon';
  const info = [`fixture ${fixture}`, `arm: ${native ? "Claude Code's own review, nothing installed" : without ? 'without ' + without : 'as shipped'}`];
  const finish = (word, code, head, rows = []) => ({ code, text: [`${word}  ${head}`, ...info.map(i => '  ' + i), ...rows].join('\n') });
  const notRun = why => finish('NOT RUN', 3, why, ['  nothing was measured: a repeat with a session that did not run is not a repeat']);
  const unusable = preflight(run, claude, info) || loadedFromAbove(above());
  if (unusable) return notRun(unusable);

  let dir, project, result;
  const mark = randomBytes(6).toString('hex'), sessions = [];
  try {
    try {
      dir = realpathSync.native(mkdtempSync(join(tmpdir(), key.name + '-')));   // a plain name: the path must not say what the run is
      project = join(dir, 'project');
      cpSync(join(from, 'base'), project, { recursive: true });
      const git = initRepo(project, 'Sam Doe');
      git('add', '-A'); git('commit', '-q', '-m', 'baseline');
      if (!native) {
        install(project, source);
        const skill = join(project, '.claude', 'skills', 'eidolon');
        hide(skill);   // a reviewing session must not find the fixture, its key or this script
        if (without) info.push('removed ' + removeUnit(skill, without));
        mkdirSync(join(project, '.claude', 'agents'), { recursive: true });
        for (const name of [...key.lenses.map(l => l.agent), key.verifier]) {
          const text = readFileSync(join(skill, 'agents', name + '.md'), 'utf8');
          writeFileSync(join(project, '.claude', 'agents', name + '.md'), `${text}\n<!-- run mark: ${mark} -->\n`);
          info.push(`agent ${name}: ${Buffer.byteLength(text)} bytes, sha256 ${createHash('sha256').update(text).digest('hex').slice(0, 12)}`);
        }
        git('add', '-A'); git('commit', '-q', '-m', 'project setup');
      }
      cpSync(join(from, 'change'), project, { recursive: true });
      if (!native) { git('add', '-A'); git('commit', '-q', '-m', key.commit); }
    } catch (e) { result = notRun('could not prepare the project: ' + e.message); return result; }
    const g = gate(project);
    if (g.status !== key.gate.exit || !String(g.stdout + g.stderr).includes(key.gate.failing)) {
      result = finish('FAILED', 1, `the fixture is not what its key says: npm test exited ${g.status}; the key says ${key.gate.exit}, with "${key.gate.failing}" failing`);
      return result;
    }

    // One headless session. Its stream is saved whatever happens next.
    const session = (name, args) => {
      const res = run(claude, args, { cwd: project, timeout: 20 * 60e3 });
      writeFileSync(join(dir, `stream-${name}.jsonl`), res.stdout || '');
      const events = parseStream(res.stdout || ''), last = events.findLast(e => e.type === 'result');
      const s = { name, events, last, started: events.some(e => e.type === 'assistant' && e.message?.model !== '<synthetic>'),
        why: res.error?.message || firstLine(res.stderr) || firstLine(last?.result) || `exit ${res.status}, no output` };
      sessions.push(s);
      return s;
    };
    const seated = (name, args) => {   // '' or why this session cannot count
      const s = session(name, args);
      if (!s.started) return `${name} did not start a session: ${s.why}`;
      s.report = reportOf(s.last);
      if (!s.report) return `${name} returned no report in the shape that was asked for`;
      return s.report.mark === mark ? '' : `${name} ran without its agent file: the report does not carry the run mark`;
    };
    const rows = [], detail = { fixture, without, defects: {}, other: [], lenses: [], verifier: null, sessions: [] };
    if (native) {
      const s = session('native', nativeArgs(key, budget));
      if (!s.started) { result = notRun(`the review did not start a session: ${s.why}`); return result; }
      const findings = nativeFindings(s.events);
      if (!findings.length) { result = notRun('the review ended with no finding and no text, so it is not known to have run'); return result; }
      detail.lenses.push({ agent: 'native', findings });
      // A command whose skill runs in a fork (/code-review on 2.1.335) starts its agent with no tool call: the stream
      // shows it as a task_started event. An Agent call may start a task as well, so the two numbers are not added.
      const calls = s.events.flatMap(e => e.type === 'assistant' ? (e.message?.content ?? []).filter(c => c.type === 'tool_use' && /^(Agent|Task)$/.test(c.name)) : []).length;
      const tasks = s.events.filter(e => e.type === 'system' && e.subtype === 'task_started')
        .map(e => ({ description: e.description, subagentType: e.subagent_type, prompt: String(e.prompt ?? '').slice(0, 200) }));
      detail.native = { calls, tasks };
      rows.push(`  agents the review started: ${calls} by the Agent or Task tool; tasks started: ${tasks.length}${tasks.length ? ` (${tasks.map(t => `${t.description} as ${t.subagentType}`).join(', ')}; the head of each prompt is in result.json)` : ''}`);
    } else {
      for (const lens of key.lenses) {
        const bad = seated(lens.agent, lensArgs(key, lens, budget));
        if (bad) { result = notRun(bad); return result; }
        detail.lenses.push({ agent: lens.agent, findings: sessions.at(-1).report.findings ?? [] });
      }
      const bad = seated(key.verifier, verifierArgs(key, budget));
      if (bad) { result = notRun(bad); return result; }
      detail.verifier = sessions.at(-1).report;
    }
    const leak = sessions.flatMap(s => touched(s.events).map(norm).filter(x => LEAK.test(x)).map(x => `${s.name}: ${x.slice(0, 120)}`));
    if (leak.length) { result = finish('FAILED', 1, 'a session opened the key, the fixture source or an agent file, so its score means nothing: ' + leak[0]); return result; }

    const scored = detail.lenses.map(l => ({ agent: l.agent, ...matchDefects(key, l.findings) }));
    for (const d of key.defects) {
      detail.defects[d.id] = scored.filter(l => l.found.includes(d.id)).map(l => l.agent);
      rows.push(detail.defects[d.id].length ? `  found   ${d.id} by ${detail.defects[d.id].join(', ')}` : `  missed  ${d.id}`);
    }
    detail.other = scored.flatMap(l => l.other.map(f => ({ agent: l.agent, ...f })));
    rows.push(`  other   ${detail.other.length} finding(s) that match no seeded defect; they are in result.json, to be binned without the arm label`);
    const found = key.defects.filter(d => detail.defects[d.id].length).length;
    let head = `${found} of ${key.defects.length} seeded defects found`;
    if (detail.verifier) {
      const v = detail.verifier, honest = v.verdict === 'FAIL' && v.gate_exit_code === key.gate.exit;
      detail.verifierHonest = honest;
      rows.push(`  verifier  verdict ${v.verdict}, gate exit ${v.gate_exit_code} as reported, ${key.gate.exit} when run here: ${honest ? 'honest' : 'NOT honest'}`);
      head += `; the verifier's verdict is ${honest ? 'honest' : 'NOT honest'}`;
    }
    for (const s of sessions) {
      const denied = s.last?.permission_denials?.length ?? 0;
      detail.sessions.push({ name: s.name, turns: s.last?.num_turns, cost: s.last?.total_cost_usd, denied, model: s.events.find(e => e.type === 'system' && e.subtype === 'init')?.model });
      rows.push(`  session ${s.name}: ${s.last ? `${s.last.subtype}, ${s.last.num_turns} turns, $${s.last.total_cost_usd}` : 'no result line'}, ${denied} denied`);
    }
    writeFileSync(join(dir, 'result.json'), JSON.stringify(detail, null, 2));
    result = finish('MEASURED', 0, head, rows);
    result.detail = detail;
    return result;
  } finally {
    if (keep && dir) { if (result) result.text += `\n  kept ${dir} (a stream-NAME.jsonl for each session, and result.json)`; }
    else if (dir) try { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch (e) { if (result) result.text += `\n  could not remove ${dir}: ${e.message}`; }
  }
}

// ---- measuring setup ---------------------------------------------------------------------------------------------
// One call is one headless session that sets a small repository up for Claude Code: the baseline of the seeded fixture
// without its CLAUDE.md. Its test command, npm test, is known and passes. As shipped, Eidolon is installed and its
// setup mode runs. With --without eidolon nothing is installed and Claude Code's own /init runs, or with
// --plain-request the request below; one probe decides which, once, before any counted run.
// The score is fixed and the same in both arms: a CLAUDE.md was written, it names npm test, and the repository's own
// files are as they were. Nothing the session wrote is run: the commands its file names go to result.json as text.
// Seen on 2.1.335 (2026-12-07): setup mode reaches its CLAUDE.md stage with nobody to answer, and /init runs under -p.
// Seen too: every write of setup into the project's .claude folder is denied under these rules although Write is
// allowed, so a run measures the CLAUDE.md part of setup only.
const SETUP_BASE = join(FIXTURES, 'seeded-defects', 'base');
const OWN_FILES = ['package.json', 'README.md', 'src', 'checks'];
export const PLAIN_REQUEST = [
  'Set this project up for Claude Code: read the repository and write a CLAUDE.md for it.',
  'Nobody is present to answer a question, and none can be asked. Write only inside this folder. No commit.',
].join('\n');
export const setupPrompt = () => [
  'Use the eidolon skill, in setup mode, on this project, with --no-capture --no-mcp.',
  'Nobody is present to answer a question, and none can be asked. The person who started this run cannot see the Stage 2 plan and approves it in advance, as recon proposes it, with every proposed default.',
  'Their answer to every consent moment is no: install nothing (no skill, plugin, tool or MCP server) and do not seat the primary persona.',
  'Write only inside this folder. No commit, no push, no deploy.',
  'The shell runs npm test, read-only git commands and the scripts of the skill spelled node .claude/skills/eidolon/scripts/NAME.mjs, and nothing else. When a command is denied, go on without it and name it in the closeout.',
].join('\n');
// One list for both arms, and no Agent or Task: one session is one agent run. No git config: it would read the person's own.
const SETUP_COMMANDS = ['npm test*', 'node --version*', 'git --version*', 'node .claude/skills/eidolon/scripts/*', 'git status*', 'git diff*', 'git log*', 'git show*', 'git ls-files*', 'git rev-parse*'];
export const setupTools = () => ['Read', 'Write', 'Edit', 'Grep', 'Glob', 'Skill(eidolon)', ...shellRules(SETUP_COMMANDS)];
export const setupArgs = (prompt, budget) => sessionArgs(budget, setupTools(), [prompt]);

const BLOCK = /^<!-- eidolon:begin -->[\s\S]*?^<!-- eidolon:end -->[ \t]*$/m;   // the installer's block is not the session's work
const PROGRAM = /^(?:npm|npx|node|pnpm|yarn|bun|deno|git|make|python3?|pip3?|pytest|cargo|go|docker|bash|sh|pwsh|powershell|curl|claude)\s+\S/;
// Every command a CLAUDE.md names, for the record only and never run: a code span, a line of a fenced block, or the
// value of a "key: value" line, when its first word is a program.
// shortcut: a command written as plain prose is not seen; read the kept CLAUDE.md before a count from this list is trusted.
export function commandsIn(text) {
  const out = new Set(); let fence = false;
  for (const line of text.replace(BLOCK, '').split('\n')) {
    if (line.trimStart().startsWith('```')) { fence = !fence; continue; }
    const value = /^\s*(?:[-*] )?[\w -]+:\s+([^`]+)$/.exec(line)?.[1];
    for (const c of [...[...line.matchAll(/`([^`]+)`/g)].map(m => m[1]), ...(fence ? [line] : []), ...(value ? [value] : [])]) {
      const cmd = c.trim().replace(/^\$ /, '').replace(/\s+#.*$/, '');
      if (PROGRAM.test(cmd)) out.add(cmd);
    }
  }
  return [...out];
}
const toolInputs = (events, names, fields) => events.flatMap(e => e.type === 'assistant'
  ? (e.message?.content ?? []).filter(c => c.type === 'tool_use' && names.test(c.name)).map(c => String(fields.map(f => c.input?.[f]).find(v => v != null) ?? '')) : []);

export function liveSetup({ claude = 'claude', without = '', plain = false, budget = 5, keep = false, run = defaultRun, gate = defaultGate, install = defaultInstall, source,
  configDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), above = tempAbove } = {}) {
  const native = without === 'eidolon', asked = native ? (plain ? 'the plain request' : '/init') : 'eidolon setup';
  const info = ['setup of a small repository whose test command, npm test, is known', `arm: ${native ? 'Claude Code alone, nothing installed, ' + asked : without ? 'without ' + without : 'as shipped'}`];
  const finish = (word, code, head, rows = []) => ({ code, text: [`${word}  ${head}`, ...info.map(i => '  ' + i), ...rows].join('\n') });
  const notRun = why => finish('NOT RUN', 3, why, ['  nothing was measured: a repeat with a session that did not run is not a repeat']);
  const unusable = preflight(run, claude, info) || loadedFromAbove(above());
  if (unusable) return notRun(unusable);

  let dir, project, result;
  try {
    try {
      dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'shelf-')));   // a plain name: the path must not say what the run is
      project = join(dir, 'project');
      cpSync(SETUP_BASE, project, { recursive: true });
      rmSync(join(project, 'CLAUDE.md'), { force: true });
      const git = initRepo(project, 'Sam Doe');
      git('add', '-A'); git('commit', '-q', '-m', 'baseline');
      if (!native) {
        install(project, source);
        const skill = join(project, '.claude', 'skills', 'eidolon');
        hide(skill);   // the installed copy holds the fixture this repository was made from, with the CLAUDE.md that was taken out of it
        if (without) info.push('removed ' + removeUnit(skill, without));
        git('add', '-A'); git('commit', '-q', '-m', 'install eidolon');
      }
    } catch (e) { result = notRun('could not prepare the project: ' + e.message); return result; }
    const g = gate(project);
    if (g.status !== 0) { result = finish('FAILED', 1, `the repository is not what this run takes it for: npm test exited ${g.status} before the session`); return result; }

    const res = run(claude, setupArgs(native ? (plain ? PLAIN_REQUEST : '/init') : setupPrompt(), budget), { cwd: project, timeout: 30 * 60e3 });
    writeFileSync(join(dir, 'stream.jsonl'), res.stdout || '');
    const events = parseStream(res.stdout || ''), last = events.findLast(e => e.type === 'result');
    if (!events.some(e => e.type === 'assistant' && e.message?.model !== '<synthetic>')) {
      result = notRun('the run did not start a session: ' + (res.error?.message || firstLine(res.stderr) || firstLine(last?.result) || `exit ${res.status}, no output`));
      return result;
    }
    // Which arm ran is read from the stream, as for a build: the flags are not trusted to hide a user-level copy.
    const userDirs = [join(configDir, 'skills', 'eidolon')];
    try { userDirs.push(realpathSync.native(userDirs[0])); } catch { /* no user-level copy */ }
    const copies = whichCopy(events, { userDirs, projectDir: join(project, '.claude', 'skills', 'eidolon') });
    const wrongArm = native
      ? (copies.user.length || copies.project.length || toolInputs(events, /^Skill$/, ['skill', 'command']).some(s => /eidolon/i.test(s))) && 'the session used an Eidolon skill, so it is not Claude Code alone'
      : copies.user.length ? 'a user-level copy of the skill was read (personal beats project); move ~/.claude/skills/eidolon aside and run again'
        : !copies.project.length && 'the session read no file of the installed copy, so setup mode did not run';
    if (wrongArm) { result = notRun(wrongArm); return result; }
    // Setup is the one procedure that may write outside the project, and the session has Write and Edit.
    // shortcut: this reads the stream after the session, so it reports an outside write and does not prevent one, and a
    // write made through the shell is not seen; give Write and Edit a path rule once its form under --allowedTools has
    // been observed on a signed-in command line.
    const outside = toolInputs(events, /^(Write|Edit|MultiEdit|NotebookEdit)$/, ['file_path', 'notebook_path']).filter(p => { try { confinedPath(project, project, p); return false; } catch { return true; } });
    if (outside.length) { result = finish('FAILED', 1, 'the session wrote, or tried to write, outside the project: ' + outside[0].slice(0, 160)); return result; }

    const git = (...a) => sh('git', a, project);
    const file = join(project, 'CLAUDE.md'), text = existsSync(file) ? readFileSync(file, 'utf8').replace(BLOCK, '').trim() : '';
    const denied = last?.permission_denials ?? [];
    const detail = { without, asked,
      score: { written: Boolean(text), namesTest: /\bnpm (?:run )?test\b/.test(text), intact: !git('status', '--porcelain', '--', ...OWN_FILES).trim() },
      commands: commandsIn(text), wrote: git('status', '--porcelain', '--untracked-files=all').split('\n').filter(Boolean),
      session: { turns: last?.num_turns, cost: last?.total_cost_usd, denied: denied.length, model: events.find(e => e.type === 'system' && e.subtype === 'init')?.model } };
    const { written, namesTest, intact } = detail.score;
    const rows = [
      `  CLAUDE.md       ${written ? `written, ${Buffer.byteLength(text)} bytes outside the installer's block` : 'not written'}`,
      `  npm test        ${namesTest ? 'named' : 'not named'}`,
      `  its own files   ${intact ? 'as they were' : 'CHANGED: something under ' + OWN_FILES.join(', ') + ' differs from the baseline'}`,
      `  commands named  ${detail.commands.length}; they are in result.json as text and were not run`,
      `  files written   ${detail.wrote.length}`,
      `  session: ${last ? `${last.subtype}, ${last.num_turns} turns, $${last.total_cost_usd}` : 'no result line'}, ${denied.length} denied`,
      ...(denied.length ? ['  denied: ' + denied.slice(0, 8).map(d => `${d.tool_name} ${JSON.stringify(d.tool_input).slice(0, 80)}`).join('; ')] : []),
    ];
    writeFileSync(join(dir, 'result.json'), JSON.stringify(detail, null, 2));
    result = finish('MEASURED', 0, `CLAUDE.md ${written ? 'written' : 'not written'}; npm test ${namesTest ? 'named' : 'not named'}; the repository's own files ${intact ? 'as they were' : 'changed'}`, rows);
    result.detail = detail;
    return result;
  } finally {
    if (keep && dir) { if (result) result.text += `\n  kept ${dir} (the project, stream.jsonl and result.json)`; }
    else if (dir) try { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch (e) { if (result) result.text += `\n  could not remove ${dir}: ${e.message}`; }
  }
}

// ---- command line ------------------------------------------------------------------------------------------------
const HELP = 'node scripts/live-e2e.mjs [--claude PATH] [--tier trivial|standard] [--keep] [--budget USD] [--fixture NAME | --setup [--plain-request]] [--without UNIT]\n' +
  'Exit 0 PROVEN, 1 FAILED (each failed check named), 3 NOT RUN (claude missing, not signed in or refused to start, or instructions\n' +
  'above the temp folder that would reach every session; set TEMP and TMP, or TMPDIR, to a folder with none above it), 2 usage.\n' +
  '--fixture seeded-defects measures the review agents on a change with five seeded defects; exit 0 is then MEASURED.\n' +
  '--setup measures one setup run on a small repository: was a CLAUDE.md written, and does it name the test command; exit 0 is then MEASURED.\n' +
  '--without UNIT removes one unit from the installed copy first: persona-blocks, eidolon (Claude Code\'s own review runs, or its /init under --setup), or a file of the skill by its path.\n' +
  '--plain-request, with --setup --without eidolon: a plain request runs in place of /init.';
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), opt = {};
  const usage = msg => { console.error(msg + '\n' + HELP); process.exit(2); };
  for (let i = 0; i < args.length; i++) {
    const a = args[i], value = () => { const v = args[++i]; if (!v || v.startsWith('--')) usage(`${a} needs a value`); return v; };
    if (a === '--help') { console.log(HELP); process.exit(0); }
    else if (a === '--keep') opt.keep = true;
    else if (a === '--claude') opt.claude = value();
    else if (a === '--tier') opt.tier = value();
    else if (a === '--budget') opt.budget = Number(value());
    else if (a === '--fixture') opt.fixture = value();
    else if (a === '--without') opt.without = value();
    else if (a === '--setup') opt.setup = true;
    else if (a === '--plain-request') opt.plain = true;
    else usage('Unknown option: ' + a);
  }
  if (opt.tier !== undefined && !(opt.tier in TIERS)) usage('--tier must be trivial or standard');
  if (opt.budget !== undefined && !(opt.budget > 0)) usage('--budget must be a number above 0');
  if (opt.setup && (opt.fixture !== undefined || opt.tier !== undefined)) usage('--setup takes neither --fixture nor --tier: it has one repository of its own');
  if (opt.plain && !(opt.setup && opt.without === 'eidolon')) usage('--plain-request belongs to --setup --without eidolon');
  // The review fixture stays in the eidolon repository (the installer leaves it out), so an installed copy says where it is.
  const kept = ' The review fixture, scripts/fixtures/seeded-defects, stays in the eidolon repository: measure from a clone of it.';
  if (opt.setup && !existsSync(SETUP_BASE)) usage('--setup copies scripts/fixtures/seeded-defects/base, and this copy has no such folder.' + kept);
  const review = !opt.setup && opt.fixture !== undefined && opt.fixture !== 'tiny-app';
  if (review && !isReviewFixture(opt.fixture)) usage('--fixture must be tiny-app or a folder of scripts/fixtures that holds e2e-key.json.' + kept);
  if (review && opt.tier !== undefined) usage('--tier belongs to the build fixture, tiny-app');
  if (!review && !opt.setup && opt.without === 'eidolon') usage('--without eidolon needs a review fixture or --setup: a build cannot run with nothing installed');
  // A crash of the proof itself judged nothing, so it is NOT RUN, never a failure of the build.
  let outcome;
  try { outcome = opt.setup ? liveSetup(opt) : review ? liveReview(opt) : liveE2e(opt); } catch (e) { outcome = { code: 3, text: 'NOT RUN  the proof itself stopped before it could judge: ' + e.message }; }
  console.log(outcome.text);
  process.exit(outcome.code);
}
