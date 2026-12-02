// scripts/live-e2e.mjs
//
// One command that proves the installed Eidolon skill can carry a work item from a request to a
// committed close in a fresh project. It copies scripts/fixtures/tiny-app into a temp folder, installs
// Eidolon into it from this checkout with the default plan, starts one headless build with claude -p,
// waits for it, and judges the result by state only.
//
//   node scripts/live-e2e.mjs [--claude PATH] [--tier trivial|standard] [--keep] [--budget USD]
//
// Exit 0 PROVEN. Exit 1 FAILED, each failed check named. Exit 3 NOT RUN: the claude command line is
// missing, is not signed in or refused to start, so nothing was judged and nothing is said about the
// build under test. Exit 2 is a usage error.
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
//   not used:          --permission-prompts none (2.1.259 and later; absent from 2.1.206, so it would refuse
//                      to start), --bare (skips skills), and any bypass of permissions.

import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planInstall, applyPlan } from './install.mjs';
import { checkPacket } from './verify-packet.mjs';
import { trustedExe } from '../hooks/trusted-exe.mjs';

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'tiny-app');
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
export const allowedTools = () => ['Read', 'Write', 'Edit', 'Grep', 'Glob', 'Agent', 'Task', 'Skill(eidolon)', 'Workflow(eidolon-pipeline)',
  ...['Bash', 'PowerShell'].flatMap(shell => SHELL_COMMANDS.map(c => `${shell}(${c})`))];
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
  const r = spawnSync(trustedExe(cmd), args, { cwd, encoding: 'utf8', windowsHide: true });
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
const defaultRun = (cmd, args, o) => spawnSync(trustedExe(cmd), args, { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 30, ...o });
const defaultInstall = (project, source) => applyPlan(planInstall({ project, sources: source ? [{ name: 'eidolon', source }] : undefined }), { dryRun: false });
const firstLine = text => (text || '').trim().split('\n')[0].slice(0, 200);
const report = rows => rows.map(r => `  ${r.ok ? 'ok  ' : 'FAIL'}  ${r.name}${r.detail ? ': ' + r.detail : ''}`);

// run, gate, install and source can be replaced; the tests do, so no real claude is needed.
export function liveE2e({ claude = 'claude', tier = 'trivial', budget, keep = false, run = defaultRun, gate = defaultGate, install = defaultInstall, source,
  configDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude') } = {}) {
  const info = [`tier ${tier}`];
  const finish = (word, code, head, rows = []) => ({ code, text: [`${word}  ${head}`, ...info.map(i => '  ' + i), ...rows].join('\n') });
  const notRun = why => finish('NOT RUN', 3, why, ['  nothing was judged: this says nothing about the build under test']);
  const failed = rows => finish('FAILED', 1, `${rows.filter(r => !r.ok).length} check(s) failed: ${rows.filter(r => !r.ok).map(r => r.name).join(', ')}`, report(rows));

  const version = run(claude, ['--version'], {});
  if (version.error || version.status !== 0) return notRun(`the claude command line is missing or does not run (${claude}): ${version.error?.message || firstLine(version.stderr)}`);
  info.push(`command ${claude}, version ${version.stdout.trim()}`);
  const auth = run(claude, ['auth', 'status'], {});
  let signedIn = false; try { signedIn = JSON.parse(auth.stdout).loggedIn === true; } catch { /* not JSON: not signed in as far as this can tell */ }
  if (!signedIn) return notRun('claude is not signed in: claude auth status did not report loggedIn true');

  let dir, project, base;
  try {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'eidolon-live-e2e-')));
    project = join(dir, 'project');
    cpSync(FIXTURE, project, { recursive: true });
    const git = (...a) => sh('git', a, project);
    git('init', '-q', '-b', 'main');
    for (const [k, v] of [['user.name', 'Eidolon live e2e'], ['user.email', 'live-e2e@example.invalid'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false']]) git('config', k, v);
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

// ---- command line ------------------------------------------------------------------------------------------------
const HELP = 'node scripts/live-e2e.mjs [--claude PATH] [--tier trivial|standard] [--keep] [--budget USD]\n' +
  'Exit 0 PROVEN, 1 FAILED (each failed check named), 3 NOT RUN (claude missing, not signed in or refused to start), 2 usage.';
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
    else usage('Unknown option: ' + a);
  }
  if (opt.tier !== undefined && !(opt.tier in TIERS)) usage('--tier must be trivial or standard');
  if (opt.budget !== undefined && !(opt.budget > 0)) usage('--budget must be a number above 0');
  // A crash of the proof itself judged nothing, so it is NOT RUN, never a failure of the build.
  let outcome;
  try { outcome = liveE2e(opt); } catch (e) { outcome = { code: 3, text: 'NOT RUN  the proof itself stopped before it could judge: ' + e.message }; }
  console.log(outcome.text);
  process.exit(outcome.code);
}
