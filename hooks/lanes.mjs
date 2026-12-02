// Per-agent write lanes from .claude/agent-scopes.json: { "<agent>": { "read": [...], "write": [...] } }.
// Roots are prefixes relative to the project root: "src/**" and "docs/" mean a subtree, "hooks/x.mjs" one file.
import {lstatSync, readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {basename, dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';
import {canonicalPath, linkedPath} from './confined-path.mjs';
import {actorIdentity, policyRoot, escapesRoot, fileTarget, rawTarget} from './operation.mjs';
import {gitOperations, inlineBodies, inlineOperands, shellPathFacts, tolerant, ShellParseError} from './shell-operation.mjs';
import {braceReadings} from './persona-conduct-guard.mjs';

export function scopeOf(root, agentType) {
  try {
    const scopes = JSON.parse(readFileSync(join(root, '.claude', 'agent-scopes.json'), 'utf8'));
    const entry = typeof agentType === 'string' && Object.hasOwn(scopes, agentType) ? scopes[agentType] : null;
    return entry && typeof entry === 'object' ? entry : null;
  } catch { return null; }
}

const norm = p => (process.platform === 'win32' ? p.toLowerCase() : p);
export function inRoots(rel, roots) {
  const path = norm(rel.replace(/\\/g, '/'));
  return (roots || []).some(root => {
    const base = norm(String(root).replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/?\*\*$/, '').replace(/\/$/, ''));
    return base === '' || path === base || path.startsWith(base + '/');
  });
}

// The lane a worker is held to, or null when it has none: the controller, a worker whose
// input carries no agent_type, and an agent with no entry are all unconstrained.
function laneOf(j) {
  if (!actorIdentity(j).worker || typeof j.agent_type !== 'string') return null;
  const scope = scopeOf(policyRoot(j), j.agent_type);
  return scope ? {type: j.agent_type, write: Array.isArray(scope.write) ? scope.write : []} : null;
}

// Scratch space a worker may write: the OS temp directory, the /tmp directory, and the $TMPDIR, $TEMP and $TMP
// variable forms (never resolved, so the shell parser reports them as tempVariable facts). Every scratch root that
// contains the project root is dropped, or the project's own siblings would count as scratch (on Linux the fixtures and
// many real checkouts sit under /tmp); the variable forms go when the root sits inside either directory, since the
// variable may name the directory that holds it.
const lc = p => process.platform === 'win32' ? p.toLowerCase() : p;
const holds = (dir, root) => (lc(canonicalPath(root)) + sep).startsWith(lc(canonicalPath(dir)) + sep);
export function scratchPolicy(root, osTemp = tmpdir(), literal = '/tmp') {
  const inOs = holds(osTemp, root), inLiteral = holds(literal, root);
  return {osTemp: !inOs, literal: !inLiteral, variables: !inOs && !inLiteral};
}
// The two scratch roots every project gives its workers, always allowed: one inside the project, one in the OS temp directory
// named for the project. Neither contains the project root, so a project that sits inside the temp directory still has both.
// The temp name is predictable in a shared temp directory, so it counts only while it is absent or a real directory this
// account owns: a link or another account's directory planted there is not handed out, and the in-project root stands in.
// shortcut: a name planted between this check and the write is not seen; upgrade path is a private per-session directory.
export function scratchRoots(root) {
  const canonical = canonicalPath(root), project = join(canonical, '.eidolon', 'scratch');
  const temp = join(tmpdir(), 'eidolon-scratch-' + createHash('sha256').update(canonical).digest('hex').slice(0, 12));
  return {project, temp: ownDirectory(temp) ? temp : project};
}
function ownDirectory(dir) {
  let s; try { s = lstatSync(dir); } catch (e) { return e.code === 'ENOENT'; }
  return s.isDirectory() && (typeof process.getuid !== 'function' || s.uid === process.getuid());
}
const SCRATCH_REL = /^\.eidolon\/scratch(?:\/|$)/i;
// Scratch is decided on where a write lands alone: the canonical path, with a link in its absent tail (a dangling link, whose
// target the write would create) followed to that target, so a /tmp/ or temp spelling that a link leads into the project, or
// anywhere else, is not scratch, and neither is a chain of links too deep to follow. The temp root's own name is not resolved: a
// link planted there does not move the root.
function scratch(path, root) {
  const landed = linkedPath(path);
  if (landed === null) return false;
  const real = lc(landed), under = dir => real.startsWith(lc(dir) + sep);
  const temp = scratchRoots(root).temp, keep = scratchPolicy(root);
  return under(join(canonicalPath(dirname(temp)), basename(temp))) || (keep.literal && under(canonicalPath(resolve(root, '/tmp'))))
    || (keep.osTemp && under(canonicalPath(tmpdir())));
}
// A git command that rewrites the whole worktree or its index. No lane covers the whole tree.
const TREE_REWRITE = /^(?:switch|merge|pull|rebase|am|cherry-pick|revert|read-tree|checkout-index)$/;
// bisect checks out other commits, sparse-checkout drops every file outside its patterns, and submodule checks out, adds, drops,
// absorbs or repoints submodules (foreach runs a command in each); only their read-only verbs pass, and submodule with no verb
// prints its status.
const READ_ONLY = {bisect: /^(?:log|view|visualize|terms|help)$/, 'sparse-checkout': /^(?:list|check-rules)$/, submodule: /^(?:status|summary)?$/};
// The subcommands whose verdict below turns on their arguments.
const ARGS_DECIDE = /^(?:stash|bisect|sparse-checkout|submodule|reset|checkout)$/;
function rewritesTree(op) {
  const {subcommand, args} = op, verb = args.find(a => !a.startsWith('-')) ?? '';
  // bash expands a brace group before git reads the word (git {checkout,main} is git checkout main, git reset {--hard,x} a hard
  // reset), so a subcommand that holds a brace, or an argument that may hold a group (a {, a } and a comma or a ..) where the
  // arguments decide, is unknown. includes() keeps this linear on a long word.
  if (subcommand.includes('{') || (ARGS_DECIDE.test(subcommand) && args.some(a => a.includes('{') && a.includes('}') && (a.includes(',') || a.includes('..')))))
    return true;
  if (subcommand === 'stash') return !/^(?:list|show)$/.test(args[0] ?? '');
  if (TREE_REWRITE.test(subcommand)) return true;
  if (Object.hasOwn(READ_ONLY, subcommand)) return !READ_ONLY[subcommand].test(verb);
  // git takes an unambiguous prefix of a long option, so --ha is --hard (--m alone is ambiguous with --mixed and fails).
  if (subcommand === 'reset') return op.flags.some(f => /^--(?:h|ha|har|hard|me|mer|merg|merge|k|ke|kee|keep)$/.test(f));
  if (subcommand !== 'checkout') return false;
  // A path after -- makes a restore of that path, judged by its path facts; checkout <rev> -- with nothing after it is a switch.
  const dd = args.indexOf('--');
  if (dd >= 0 && dd < args.length - 1) return false;
  // checkout <rev> with no pathspec switches the tree; checkout -b <name> alone does not. git switches to a lone operand that names
  // a revision whatever files exist, and it reads an operand as a path only where it reads pathspecs, which --work-tree,
  // GIT_WORK_TREE and core.worktree move away from the directory the parser sees. So no file on disk decides it here: any operand
  // before -- may name a revision, and a worker that restores files names them after --.
  for (let k = 0; k < (dd < 0 ? args.length : dd); k++) {
    if (/^(?:-b|-B|--orphan|--conflict)$/.test(args[k])) k++;
    else if (args[k] === '-' || !args[k].startsWith('-')) return true;
  }
  return false;
}
// ponytail: the shell lane sees redirects, the verbs shellPathFacts models (rm, mv, cp, ln, touch, mkdir, tee, sed -i,
// Set-Content, git checkout...) and the path-shaped string literals of an interpreter's inline body; a script file is
// opaque to it. Upgrade path: run workers in a sandbox with a read-only mount.
// Which verdicts a fact kind carries in the lane check: glob (a mutating operand with a glob or variable), bare (an inline body that changes a
// file whose path is not a literal), outside-script (a script file outside the project root).
const PATH_LITERAL = /['"]([\w.\/\\-]*[\/\\.][\w.\/\\-]*)['"]/g;
export const evalLane = tolerant(j => {
  const lane = laneOf(j);
  if (!lane) return null;
  const root = policyRoot(j);
  const block = why => ({kind: 'block', label: 'WRITE LANE GUARD', why});
  const toRel = path => relative(root, path).replace(/\\/g, '/');
  const leaves = (rel) => rel === '..' || rel.startsWith('../') || isAbsolute(rel);
  const outside = (rel) => !inRoots(rel, lane.write) && !SCRATCH_REL.test(rel) && block(
    `worker ${lane.type} may write only under ${lane.write.join(', ') || '(nothing)'}; ${rel} is outside its lane. Return the change to the controller.`);
  const outsideRootVerdict = block(`worker ${lane.type} may not write outside the project root. Return the change to the controller.`);
  if (j.tool_name === 'Write' || j.tool_name === 'Edit') {
    if (escapesRoot(j)) {
      const target = rawTarget(j);
      if (target && scratch(target, root)) return null;
      return outsideRootVerdict;
    }
    return outside(toRel(fileTarget(j))) || null;
  }
  if (j.tool_name !== 'Bash') return null;
  const command = String(j.tool_input?.command || ''), cwd = j.cwd || root;
  let consent = null; // an ask is returned only when nothing blocks
  for (const f of shellPathFacts(command, cwd, root, j.shell_language, true)) {
    if (f.kind === 'bare') return block(`worker ${lane.type}: an inline body changes a file whose path is not a literal in the command, so its target cannot be checked against the lane (${lane.write.join(', ') || 'nothing'}). Use the Write tool, or name the path in the command.`);
    if (f.kind === 'outside-script') { consent ??= {kind: 'ask', label: 'WRITE LANE GUARD', why: `worker ${lane.type} is running a script outside the project root (${f.path}); its contents cannot be judged against the lane. Approve only after reading it.`}; continue; }
    if (f.kind === 'glob') {
      // A worker's target must be literal: the part of the operand before its first glob character or variable has to sit inside the lane,
      // in its real spelling. The glob names entries inside that directory, so those are what scratch is asked about.
      const prefix = canonicalPath(f.prefix), rel = toRel(prefix);
      if (leaves(rel) ? !scratch(join(prefix, '*'), root) : !inRoots(rel, lane.write) && !SCRATCH_REL.test(rel))
        return block(`worker ${lane.type}: a worker's target must be a literal path inside its lane (${lane.write.join(', ') || 'nothing'}); "${f.value}" is a glob or variable operand whose literal prefix is outside it. Name the exact files.`);
      continue;
    }
    // A link made in the lane must not point out of it: the lane would then write through it.
    if (f.tempVariable) { if (scratchPolicy(root).variables || !['write', 'append', 'delete', 'link'].includes(f.op)) continue; return outsideRootVerdict; }
    const target = f.op === 'link' ? f.via ?? f.path : f.path;
    if (!target || !['write', 'append', 'delete', 'link'].includes(f.op)) continue;
    const rel = toRel(target);
    if (leaves(rel) && f.op !== 'link' && scratch(target, root)) continue;
    if (leaves(rel)) return outsideRootVerdict;
    const verdict = outside(rel);
    if (verdict) return verdict;
  }
  // bash brace-expands every word before it runs one ({git,checkout,main} is git checkout main), so git is also looked for in the
  // command's brace readings (persona-conduct-guard.mjs): as bash expands it and, where braces stay as written, as a shell that
  // reads the text again would. A reading that cannot be made, or a bash reading the parser cannot read that still names git, leaves
  // the git command unknown, and the lane fails closed; the other two readings only approximate, so their parse errors say nothing.
  const readings = j.shell_language === 'powershell' || !command.includes('{') ? [] : braceReadings(command);
  const unknown = block(`worker ${lane.type}: a brace group in this command cannot be expanded here as bash expands it, so the git command it runs cannot be checked against the lane. Spell the words out.`);
  if (readings === null) return unknown;
  for (const text of new Set([command, ...readings])) {
    let ops;
    try { ops = gitOperations(text, cwd, j.shell_language, root); }
    catch (e) {
      if (text === command || !(e instanceof ShellParseError)) throw e;
      if (text === readings[0] && /\bgit\b/i.test(text)) return unknown;
      continue;
    }
    for (const op of ops)
      if (rewritesTree(op)) return block(`worker ${lane.type} may not rewrite the whole worktree (git ${op.subcommand}); no lane covers the whole tree.${
        op.subcommand === 'checkout' ? ' To restore a file, name it after -- (git checkout -- <path>).' : ''} Return the change to the controller.`);
  }
  // The argv of an inline interpreter body can name the path it writes (node -e "...argv[1]..." docs/y.md).
  for (const operand of inlineOperands(command, j.shell_language)) {
    const abs = resolve(cwd, operand.replace(/\\/g, '/')), rel = toRel(abs);
    if (leaves(rel) && scratch(abs, root)) continue;
    const verdict = leaves(rel) ? outsideRootVerdict : outside(rel);
    if (verdict) return verdict;
  }
  for (const body of inlineBodies(command, j.shell_language))
    for (const [, literal] of body.matchAll(PATH_LITERAL)) {
      const abs = resolve(cwd, literal.replace(/\\/g, '/')), rel = toRel(abs);
      if (leaves(rel) && scratch(abs, root)) continue;
      const verdict = leaves(rel) ? outsideRootVerdict : outside(rel);
      if (verdict) return verdict;
    }
  return consent;
});
