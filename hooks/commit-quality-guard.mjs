// Inspect parsed Git arguments; message text is not a command flag.
import {runHook, emitVerdict, withoutMessage} from './lib.mjs';
import {spawnSync} from 'node:child_process';
import {trustedExe} from './trusted-exe.mjs';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {branchTracking, gitOperations, overridesGitDir, overridesHooksPath, protectedKind, tolerant} from './shell-operation.mjs';
import {isShell, policyRoot} from './operation.mjs';
import {braceReadings} from './persona-conduct-guard.mjs';
// Git takes an unambiguous prefix of a long option as the option. --no-veri is the shortest for commit and push, am takes --no-v, and a
// prefix that is ambiguous makes git refuse the command, so matching from --no-v blocks nothing git would run.
const NO_VERIFY = /^--no-v(?:e(?:r(?:i(?:fy?)?)?)?)?$/;
// A long option as git reads it: the whole name or any prefix of it. git takes an unambiguous prefix and refuses an ambiguous one, and
// its option tables differ between versions, so every prefix counts.
const opt = (f, name) => f.length > 2 && f.startsWith('--') && name.startsWith(f.slice(2));
// The letters of a short-option cluster up to the first one in `valued`, which takes the rest of the word as its value: -nC@ is -n -C @,
// -foci.skip is -f -o ci.skip, and a digit is an option too (-4f is -4 -f).
const cluster = (f, valued) => { let out = ''; if (/^-[^-]/.test(f)) for (const c of f.slice(1)) { out += c; if (valued.includes(c)) break; } return out; };
// The subcommands that take --no-verify, with the short options that take a value where -n is --no-verify as well.
const SKIPS_HOOKS = new Map([['commit', 'CcFmStUu'], ['am', 'CpS'], ['push', null], ['merge', null], ['pull', null], ['rebase', null], ['cherry-pick', null]]);
const FORCE = f => f === '--force' || f === '--force-if-includes' || /^-[a-zA-Z]*f[a-zA-Z]*$/.test(f) || cluster(f, 'o').includes('f');
// An alias that runs commit or push with a hook-skipping or force flag; a short cluster may end in a glued value (-nC@).
const ALIAS_BYPASS = /(?:^|\s)(?:--no-v(?:e(?:r(?:i(?:fy?)?)?)?)?|-[a-zA-Z\d]*[nf]\S*|--force(?:-if-includes)?|\+\S)(?=\s|$)/;
// A shell argument array ($@, $*, ${arr[@]}) or $args: the words it expands to are not on the command line.
const ARG_ARRAY = /(?:^|[^\\])\$(?:@|\*|args\b)|\$\{[^}]*\[[@*]\]\}/;
// PowerShell (and .NET) ways to set the variables that point Git at another config file, config value or git dir, or at another work tree or
// home directory (where git finds its global config), for the commands that follow. The env: drive also takes a separator (Env:\HOME). After
// an item cmdlet, the names in GIT_PLACE_ENV count in an env: path only, not in a $env: read: "$env:USERPROFILE\x" only names a folder.
const GIT_ENV = String.raw`GIT_CONFIG_PARAMETERS|GIT_CONFIG_COUNT|GIT_CONFIG_KEY_\d+|GIT_CONFIG_GLOBAL|GIT_CONFIG_SYSTEM|GIT_DIR`;
const GIT_PLACE_ENV = String.raw`GIT_COMMON_DIR|GIT_WORK_TREE|HOME|XDG_CONFIG_HOME|USERPROFILE|HOMEDRIVE|HOMEPATH`;
// The names a PowerShell command writes in the environment; '' stands for a name the reader cannot be sure of: one that is no
// plain word, a Copy-Item, Move-Item or Rename-Item on env: (which can name its target in many ways), a relative item after
// Set-Location env:, and a SetEnvironmentVariable whose first argument is not one plain quoted word followed by a comma.
const PS_ITEM_WRITE = /\b(Set-Item|si|New-Item|ni|Copy-Item|copy|cpi|cp|Move-Item|mi|move|mv|Rename-Item|ren|rni|Remove-Item|ri|rm|del|erase|rd|rmdir|Clear-Item|cli|Set-Content|sc|Add-Content|ac|Clear-Content|clc)\b([^;\n|]*)/gi;
const PLAIN = name => (/^\w+$/.test(name) ? name : '');
function psEnvWrites(command) {
  const names = [];
  for (const m of command.matchAll(/\$\{?env:([^\s=}]*)\}?\s*(?:[-+*\/%]|\?\?)?=(?!=)/gi)) names.push(PLAIN(m[1]));
  for (const m of command.matchAll(PS_ITEM_WRITE)) {
    if (!/(?<![$\w{])env:/i.test(m[2])) continue;
    if (/^(?:Copy-Item|copy|cpi|cp|Move-Item|mi|move|mv|Rename-Item|ren|rni)$/i.test(m[1])) { names.push(''); continue; }
    for (const e of m[2].matchAll(/(?<![$\w{])env:[\\/]?([^\s'";,)]*)/gi)) names.push(PLAIN(e[1]));
  }
  if (/\b(?:Set-Location|sl|cd|chdir|Push-Location|pushd)\b[^;\n]*\benv:/i.test(command)) names.push('');
  // The Environment provider has other names (Microsoft.PowerShell.Core\Environment::NAME, a drive New-PSDrive maps to it) and
  // Start-Process takes -Environment; past the two plain [Environment] calls read above, any mention of them is a write it cannot name.
  if (/\bNew-PSDrive\b|\bEnvironment\b/i.test(command.replace(/\[(?:System\.)?Environment\]::(?:Get|Set)EnvironmentVariables?\b/gi, ''))) names.push('');
  for (const m of command.matchAll(/SetEnvironmentVariable\s*\(\s*(?:'(\w+)'|"(\w+)")?(\s*,)?/gi)) names.push((m[1] || m[2]) && m[3] ? m[1] || m[2] : '');
  return names;
}
// git and the programs it starts read many variables (a config or home folder, an editor, a pager, PATH, PROGRAMDATA on
// Windows), so a write next to git asks unless the name is one of a few known to be harmless. shortcut: an allowlist of plain
// names; widen it when an everyday variable keeps asking.
const HARMLESS_ENV = /^(?:NODE_ENV|CI|DEBUG|NO_COLOR|FORCE_COLOR|TERM|TZ|LANG|LC_ALL)$/i;
const GIT_REACHED = name => !HARMLESS_ENV.test(name);
const GIT_ENV_SETTER = new RegExp(String.raw`\$\{?env:(?:${GIT_ENV}|${GIT_PLACE_ENV})\}?\s*\+?=|\b(?:Set-Item|si|New-Item|ni|Set-Content|sc)\b[^;\n]*(?:\benv:[\\/]?(?:${GIT_ENV})|(?<!\$\{?)\benv:[\\/]?(?:${GIT_PLACE_ENV}))\b|SetEnvironmentVariable\(\s*['"](?:${GIT_ENV}|${GIT_PLACE_ENV})['"]`, 'i');
// A git subcommand that discards uncommitted work when nothing narrows it: a forced switch, a stash that takes untracked or ignored files, a clean with no pathspec.
const FORCED = f => opt(f, 'force') || /^-[a-zA-Z]*f[a-zA-Z]*$/.test(f);
// The reset modes that make the worktree match the commit named: --hard, --merge and --keep, by any prefix.
const RESETS_TREE = f => opt(f, 'hard') || opt(f, 'merge') || opt(f, 'keep');
const MIRROR_CONFIG =/^remote\.[^=]*\.(?:mirror|push)$/i;
const INCLUDE_CONFIG = /^include(?:if\.[^=]*)?\.path$/i;
// A git boolean is true unless it reads false: a key given with no value is true, and so is any number but zero.
const gitTrue = v => v === undefined || !/^(?:false|no|off|0*)$/i.test(v);
// Operands after a -- make checkout a pathspec restore; a lone -- only ends the revisions (git checkout <rev> -- switches the tree).
const pathspecForm = args => { const k = args.indexOf('--'); return k >= 0 && k < args.length - 1; };
// ---- Whole-tree commands, for the controller and for a worker with no lane (a worker with a lane is blocked by the lane guard first).
// checkout <rev>, switch, merge, rebase, cherry-pick, revert and pull change the worktree to match another commit; the files that would
// change are read with read-only git commands (rev-parse, diff) and compared with the protected paths. A repository with no commit has
// no tree to rewrite.
// The one spawner the guard's git reads use, so a test can count its git calls.
export const gitSpawn = {fn: spawnSync};
// git is found on PATH only (hooks/trusted-exe.mjs), so a git.exe in the project folder never runs; with no git on PATH
// the spawn gives the result a missing program gives.
const spawnGit = (cwd, args) => {
  const exe = trustedExe('git');
  if (!exe) return {error: Object.assign(new Error('git was not found on PATH'), {code: 'ENOENT'}), status: null, stdout: '', stderr: ''};
  return gitSpawn.fn(exe, ['-c', 'core.fsmonitor=false', '-C', cwd, ...args], {encoding: 'utf8', timeout: 5000, windowsHide: true, maxBuffer: 16 * 1024 * 1024, env: {...process.env, GIT_OPTIONAL_LOCKS: '0'}});
};
const git = (cwd, args) => { const r = spawnGit(cwd, args); return r.error || r.status !== 0 ? null : r.stdout; };
const UPSTREAM = '@{upstream}';
// The ref the current branch tracks when git has no answer for @{upstream}: the branch's remote and merge keys in the repository config,
// with the remote-tracking ref they name.
function trackedRef(cwd) {
  const branch = git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])?.trim(); if (!branch || branch === 'HEAD') return null;
  const t = branchTracking(cwd, branch); if (!t) return null;
  const ref = 'refs/remotes/' + t.remote + '/' + t.merge.replace(/^refs\/heads\//, '');
  return resolves(cwd, ref) ? ref : null;
}
const resolves = (cwd, ref) => git(cwd, ['rev-parse', '--verify', '--quiet', '--end-of-options', ref + '^{commit}']) !== null;
// Positional words of a git command, past the options that take a value.
function positionals(args, valued) {
  const out = []; let dd = false;
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (dd) out.push(a);
    else if (a === '--') dd = true;
    else if (valued.test(a)) k++;
    else if (!a.startsWith('-')) out.push(a);
  }
  return out;
}
// git hands the word after an option that takes a value to that option, a -- included (rebase -x --, cherry-pick -X --), and reads the
// words after it as options again, so an option word after the first -- may be one git applies: an --onto, or a revision-walk option.
const AFTER_DASHES = 'an option after a -- that may be the value of the option before it';
const optionAfterDashes = args => { const end = args.indexOf('--'); return end >= 0 && args.slice(end + 1).some(a => a.startsWith('-')); };
const NO_TARGET = /^--(?:abort|continue|skip|quit|edit-todo|show-current-patch)$/;
// cherry-pick's and revert's own options, which git reads by their exact names; every other option word goes to the revision walk.
const PICK_OPTION = /^(?:--(?:no-)?(?:cleanup|commit|edit|signoff|mainline|rerere-autoupdate|strategy|strategy-option|gpg-sign|ff|allow-empty|allow-empty-message|keep-redundant-commits|reference)(?:=[^]*)?|--empty(?:=[^]*)?|-[nesxr]*(?:[mXS][^]*)?)$/;
// What a whole-tree command would compare HEAD with, read from its arguments alone: {refs, diffs} (the refs to resolve and the
// diffs to run), {unresolved: why}, or null when it names no other tree. `orPath` marks a checkout operand that may be a path.
function treeTarget(op, cwd) {
  const {subcommand: sub, args} = op;
  // A control word names no other tree only where it cannot be the value of an option before it: in git rebase -x --continue <upstream>
  // and git merge -m --abort <commit> it is that value, and the command runs.
  if (args.some((a, k) => NO_TARGET.test(a) && (k === 0 || !args[k - 1].startsWith('-')))) return null;
  if (sub === 'checkout' || sub === 'switch') {
    if (sub === 'checkout' && pathspecForm(args)) return null; // switch takes no pathspec, so a -- never makes it a restore
    const pos = positionals(args, sub === 'checkout' ? /^(?:-b|-B|--orphan|--conflict|--pathspec-from-file)$/ : /^(?:-c|-C|--create|--force-create|--conflict)$/);
    if (!pos.length) return null;
    const ref = pos[0] === '-' ? '@{-1}' : pos[0];
    if (sub === 'checkout' && pos.length > 1 && pos.slice(1).some(p => existsSync(resolve(cwd, p)))) return null; // a rev and paths: a pathspec restore
    return {refs: [ref], diffs: [['HEAD', ref]], orPath: sub === 'checkout' && !args.includes('--') && existsSync(resolve(cwd, ref))};
  }
  if (sub === 'merge') {
    // -S and --gpg-sign take only a glued value (-S<key>, --gpg-sign=<key>), so the word after them is a commit to merge.
    const refs = positionals(args, /^(?:-m|-F|-s|-X|--message|--file|--strategy|--strategy-option)$/);
    return refs.length ? {refs, diffs: refs.map(r => ['HEAD...' + r])} : {unresolved: '(no commit named)'};
  }
  if (sub === 'rebase') {
    // Every --onto word is judged, by an unambiguous prefix (--o, --on, --ont) and with a glued =value, since one may be another option's
    // value (-x --onto=HEAD) or be cancelled by --no-onto. The branch ends as the onto commit plus the replayed commits, so HEAD is compared
    // with each onto commit itself (an older one undoes HEAD's own protected changes), and with every positional, or the upstream when there
    // is none, which git uses when no --onto holds (an abbreviated valued option such as --exe can move which word is the upstream).
    // The scan below stops at the first --, so an option word after it (-x -- --onto=X) leaves the onto commit unknown.
    if (optionAfterDashes(args)) return {unresolved: AFTER_DASHES};
    const ontos = [];
    for (let k = 0; k < args.length && args[k] !== '--'; k++) { const m = /^--o(?:n(?:to?)?)?(?:=([^]*))?$/.exec(args[k]); if (m) ontos.push(m[1] ?? args[++k] ?? ''); }
    if (ontos.includes('')) return {unresolved: 'an --onto with no commit'};
    const pos = positionals(args, /^(?:--onto|-s|-X|-x|--exec|--strategy|--strategy-option|-C|--empty)$/); // --update-refs takes no value
    const ups = pos.length ? pos : [UPSTREAM];
    return {refs: [...ontos, ...ups], diffs: [...ontos.map(o => ['HEAD', o]), ...ups.map(u => ['HEAD...' + u])]};
  }
  if (sub === 'cherry-pick' || sub === 'revert') {
    // An option word that is not one of their own (--not, --all, --do-walk) goes to the revision walk, and a negated or parent-set revision
    // (^A B, B^@, B^-, B^!) makes the picks a range; the guard does not list a range's commits, so both ask.
    const end = args.indexOf('--');
    if (optionAfterDashes(args)) return {unresolved: AFTER_DASHES}; // -X -- --not HEAD walks a range
    if (args.slice(0, end < 0 ? args.length : end).some(a => a.startsWith('-') && !PICK_OPTION.test(a))) return {unresolved: 'a revision-walk option, so a range of commits'};
    const picks = positionals(args, /^(?:-m|--mainline|-X|--strategy|--strategy-option|--cleanup)$/); // -s takes no value, -S only a glued one
    if (!picks.length) return {unresolved: '(no commit named)'};
    if (picks.some(p => /^\^|\^[!@-]/.test(p))) return {unresolved: 'a negated or parent-set revision, so a range of commits'};
    const refs = [], diffs = [];
    for (const r of picks) {
      const range = /^(.+?)\.\.(.+)$/.exec(r);
      if (range) {refs.push(range[1], range[2]); diffs.push([range[1], range[2]]);} else {refs.push(r, r + '^'); diffs.push([r + '^', r]);}
    }
    return {refs, diffs};
  }
  if (sub === 'reset') {
    // reset --hard, --merge and --keep make the worktree match the commit named (HEAD when none is); git refuses paths with them.
    if (!args.some(RESETS_TREE)) return null;
    const pos = positionals(args, /^--pathspec-from-file$/);
    return pos.length ? {refs: pos, diffs: pos.map(r => ['HEAD', r])} : null;
  }
  if (sub === 'pull') {
    const pos = positionals(args, /^(?:-s|-X|--strategy|--strategy-option|--depth|--deepen|--shallow-since|-j|--jobs|--upload-pack|--negotiation-tip)$/);
    const ref = pos.length >= 2 ? pos[0] + '/' + pos[1] : UPSTREAM;
    return {refs: [ref], diffs: [['HEAD...' + ref]]};
  }
  return null;
}
const WHOLE_TREE = /^(?:checkout|switch|merge|rebase|cherry-pick|revert|pull|reset)$/;
// An ask reason, or null. Added record files are appends; every other change to a protected path counts. The common case costs two
// git spawns: one rev-parse for the top level, HEAD and every ref, and one diff per comparison. Only a failed rev-parse looks further.
function treeChange(op, root) {
  if (!WHOLE_TREE.test(op.subcommand)) return null;
  const cwd = op.cwd, target = treeTarget(op, cwd);
  if (!target) return null;
  const unresolved = what => `git ${op.subcommand} names ${what}, which cannot be resolved here, so the guard cannot tell which protected files it would change. Confirm the command.`;
  let {refs = [], diffs = []} = target, top;
  const out = refs.some(r => r.startsWith('-')) ? null : git(cwd, ['rev-parse', '--show-toplevel', 'HEAD^{commit}', ...refs.map(r => r + '^{commit}')]);
  if (out !== null) top = out.split('\n')[0].trim();
  else {
    // A repository with no commit has no tree to rewrite.
    if (!resolves(cwd, 'HEAD')) return null;
    if (target.unresolved) return unresolved(target.unresolved);
    if (refs.includes(UPSTREAM) && !resolves(cwd, UPSTREAM)) {
      const tracked = trackedRef(cwd);
      if (!tracked) return unresolved('the upstream of the current branch');
      const swap = x => x.replace(UPSTREAM, tracked);
      refs = refs.map(swap); diffs = diffs.map(d => d.map(swap));
    }
    // A ref that starts with a dash is never handed to git diff, which would read it as an option (--output=<file> writes that file).
    const bad = refs.find(r => r.startsWith('-') || !resolves(cwd, r));
    if (bad !== undefined) return target.orPath ? null : unresolved(bad);
    top = git(cwd, ['rev-parse', '--show-toplevel'])?.trim();
  }
  if (target.unresolved) return unresolved(target.unresolved);
  if (!top) return null;
  const hits = new Set();
  for (const diff of diffs) {
    const listing = git(cwd, ['diff', '--name-status', '--no-renames', '-z', '--end-of-options', ...diff, '--']);
    if (listing === null) return `git ${op.subcommand} compares HEAD with a commit the guard could not read, so it cannot tell which protected files change. Confirm the command.`;
    const parts = listing.split('\0');
    for (let k = 0; k + 1 < parts.length; k += 2) {
      const [status, file] = [parts[k], parts[k + 1]];
      const kind = protectedKind(resolve(top, file), cwd, root);
      if (kind && !(kind === 'record' && status === 'A')) hits.add(file);
    }
  }
  if (!hits.size) return null;
  const list = [...hits];
  return `git ${op.subcommand} would change protected files (hooks, settings, the policy manifest or a record): ${list.slice(0, 10).join(', ')}${list.length > 10 ? ', and ' + (list.length - 10) + ' more' : ''}. Confirm the command.`;
}
// remote.<name>.mirror and remote.<name>.push as the git config holds them, read when a push runs: a mirror or a forced refspec blocks, a
// deleting refspec asks. The remotes judged are the configured ones the push names, or all of them when it names none (git then picks a
// default) or carries an option that takes a value.
function storedPush(op) {
  const r = spawnGit(op.cwd, ['config', '-z', '--get-regexp', String.raw`^remote\..*\.(url|mirror|push)$`]);
  if (r.error || (r.status !== 0 && r.status !== 1)) return {kind: 'ask', why: 'the guard could not read the remote config, so it cannot tell whether this push mirrors, forces or deletes. Confirm the command.'};
  const remotes = new Map();
  for (const entry of r.status === 0 ? r.stdout.split('\0') : []) { // exit 1: no such key is set
    const m = /^remote\.(.+)\.(url|mirror|push)(?:\n([^]*))?$/i.exec(entry); if (!m) continue;
    const s = remotes.get(m[1]) ?? {mirror: false, push: []}; remotes.set(m[1], s);
    if (m[2].toLowerCase() === 'mirror') s.mirror = gitTrue(m[3]); else if (m[2].toLowerCase() === 'push' && m[3] !== undefined) s.push.push(m[3]);
  }
  // A push option that takes a value (--repo, -o or --push-option, --exec, --receive-pack, --recurse-submodules) can name the remote, or make
  // a remote's name an option value, so with one present every configured remote is judged.
  const valued = op.args.some(a => ['repo', 'push-option', 'exec', 'receive-pack', 'recurse-submodules'].some(n => opt(a.split('=')[0], n)) || cluster(a, 'o').includes('o'));
  const named = valued ? [] : op.args.filter(a => remotes.has(a)), why = named.length ? '' : ', and this command may push to it';
  let ask = null;
  for (const name of named.length ? named : remotes.keys()) {
    const s = remotes.get(name), forced = s.push.find(p => p.startsWith('+'));
    if (s.mirror) return {kind: 'block', why: `A mirror push overwrites or deletes every remote ref: remote.${name}.mirror is set in the git config${why}.`};
    if (forced) return {kind: 'block', why: `remote.${name}.push holds ${forced}, which makes this push a force push that can replace history${why}.`};
    if (s.push.some(p => p.startsWith(':'))) ask ??= {kind: 'ask', why: `remote.${name}.push holds a refspec that deletes a remote ref${why}. Confirm the command.`};
  }
  return ask;
}

export const evalCommitQuality = tolerant(j => {
  if (j.tool_name && !isShell(j.tool_name)) return null;
  const command = String(j.tool_input?.command || '');
  const B = why => ({kind:'block', label:'COMMIT QUALITY GUARD', why});
  const language = j.shell_language || (/^powershell$/i.test(j.tool_name) ? 'powershell' : 'bash');
  let consent = null; // an ask is returned only when no later operation blocks
  const A = why => consent ??= {kind:'ask', label:'COMMIT QUALITY GUARD', why};
  const root = policyRoot(j);
  const ops = gitOperations(command, j.cwd, language, root);
  for (const op of ops) {
    const flags = op.flags, push = op.subcommand === 'push';
    { const why = treeChange(op, root); if (why) A(why); }
    if (op.subcommand.startsWith('-')) A('a git global option this guard does not know precedes the subcommand, so the real subcommand is hidden. Confirm the command.');
    if (op.subcommand.includes('{')) A('the git subcommand word holds a brace, which bash may expand (git {checkout,main} is git checkout main) and PowerShell reads as a script block, so the real subcommand is hidden. Confirm the command.');
    if ([op.subcommand, ...op.args.filter(a => !op.messages.includes(a))].some(a => ARG_ARRAY.test(a) || (language === 'powershell' && /^@\w+$/.test(a))))
      A('a splat or an expanded argument array supplies git arguments this guard cannot read. Confirm the command.');
    // Whole-tree commands that throw away uncommitted work. Switching, merging, pulling, rebasing and stashing leave the prior tree in history.
    if ((op.subcommand === 'reset' && flags.some(RESETS_TREE))
      || (op.subcommand === 'checkout-index' && flags.some(f => opt(f, 'force') || /^-[a-zA-Z]*f[a-zA-Z]*$/.test(f)))
      || (op.subcommand === 'read-tree' && flags.some(f => opt(f, 'reset') || /^-[a-zA-Z]*u[a-zA-Z]*$/.test(f))))
      A('this command overwrites the worktree and can discard uncommitted work. Confirm the command.');
    const pathspec = []; // clean's operands, past the values of -e and --exclude
    for (let k = 0; k < op.args.length; k++) { if (/^(?:-e|--exclude)$/.test(op.args[k])) k++; else if (!op.args[k].startsWith('-')) pathspec.push(op.args[k]); }
    if ((op.subcommand === 'checkout' && !pathspecForm(op.args) && flags.some(FORCED))
      || (op.subcommand === 'switch' && flags.some(f => FORCED(f) || opt(f, 'discard-changes')))
      || (op.subcommand === 'stash' && flags.some(f => opt(f, 'include-untracked') || opt(f, 'all') || /^-[a-zA-Z]*[ua][a-zA-Z]*$/.test(f)))
      || (op.subcommand === 'clean' && flags.some(FORCED) && !flags.some(f => /^(?:--dry-run|-[a-zA-Z]*n[a-zA-Z]*)$/.test(f)) && !pathspec.length))
      A('this command throws away uncommitted work (a forced switch, a stash of untracked or ignored files, or a clean with no pathspec). Confirm the command.');
    const shortValued = SKIPS_HOOKS.get(op.subcommand);
    if (shortValued !== undefined && flags.some(f => NO_VERIFY.test(f) || (shortValued !== null && (/^-[a-zA-Z]*n[a-zA-Z]*$/.test(f) || cluster(f, shortValued).includes('n')))))
      return B('The Git operation skips hooks. Fix the cause rather than bypassing verification.');
    if (push && (flags.some(FORCE) || op.args.some(a => a.startsWith('+'))))
      return B('Unconditional force push can replace history. A lease flag does not cancel an explicit unconditional force flag, and a refspec that begins with + is a force push.');
    if (push && (flags.some(f => opt(f, 'mirror')) || op.config.some(c => { const m = /^remote\.[^=]*\.mirror(?:=([^]*))?$/i.exec(c); return m && gitTrue(m[1]); })))
      return B('A mirror push overwrites or deletes every remote ref.');
    if (op.config.some(c => /^remote\.[^=]*\.push=/i.test(c) || /^include(?:if\.[^=]*)?\.path=/i.test(c)))
      return B('A push refspec or an included config file changes what Git does next without a visible command; use operator-reviewed maintenance.');
    if (overridesHooksPath(op))
      return B('Overriding core.hooksPath, or the global or system config file that could set it, through a Git option or the environment changes hook authority.');
    if (overridesGitDir(op, root))
      return B('Pointing GIT_DIR at a repository other than this project\'s own .git makes git read that repository\'s config and hooks; use operator-reviewed maintenance.');
    if (op.subcommand === 'config') {
      // set <key>, --type <t>, -f <file> and --comment <text> can come before the key, so every word is read as a possible key or value.
      const words = op.args.filter(a => !a.startsWith('-'));
      if (/core\.hooksPath/i.test(op.args.join(' '))) return B('Changing core.hooksPath changes hook authority; use operator-reviewed maintenance.');
      if (words.some(w => MIRROR_CONFIG.test(w) || INCLUDE_CONFIG.test(w))) return B('A mirror or push-refspec setting, or an included config file, changes what Git does next without a visible command; use operator-reviewed maintenance.');
      if (words.some(w => /^alias\./i.test(w)) && words.some(v => /\b(?:commit|push)\b/.test(v) && ALIAS_BYPASS.test(v))) return B('An alias that skips hooks or forces a push hides the bypass from every later command.');
    }
    if (push) { const stored = storedPush(op); if (stored?.kind === 'block') return B(stored.why); if (stored) A(stored.why); }
    if (push && (flags.some(f => opt(f, 'delete') || opt(f, 'prune') || /^-[a-zA-Z]*d[a-zA-Z]*$/.test(f) || cluster(f, 'o').includes('d')) || op.args.some(a => /^:./.test(a))))
      A('this push deletes remote refs (--delete, --prune or a :ref refspec). Confirm the branch or tag.');
    if (['filter-branch','filter-repo'].includes(op.subcommand))
      return B('History surgery requires explicit operator maintenance, not ordinary agent work.');
    if (op.subcommand === 'send-pack' || op.subcommand === 'http-push')
      return B(`git ${op.subcommand} updates remote refs past every push check (force, mirror, delete); use git push.`);
  }
  if (/core\.hooksPath\s*=/i.test(withoutMessage(command))) return B('Overriding core.hooksPath changes hook authority.');
  if (ops.length && GIT_ENV_SETTER.test(withoutMessage(command))) return B('Setting a Git config, config-file, git-dir, work-tree or home environment variable in the same command that runs git changes the config, hooks and files git uses; use operator-reviewed maintenance.');
  // The setter list above blocks the usual spellings of the git and home variables; any other environment write in a PowerShell
  // command that runs git asks, unless it plainly names a variable known to be harmless.
  if (ops.length && language === 'powershell' && psEnvWrites(withoutMessage(command)).some(GIT_REACHED))
    A('this PowerShell command writes an environment variable and also runs git; git and the programs it starts read many of them (a config or home folder, an editor, a pager, PATH), so the config, hooks or files git uses may change. Confirm the command.');
  // bash expands an unquoted brace group before git reads its words (git commit {--no-verify,-m} x is git commit --no-verify
  // -m x), so the command is judged again as bash expands it; a group the reader cannot expand asks.
  if (language !== 'powershell' && !j.braceReading && command.includes('{')) {
    const readings = braceReadings(command);
    if (readings === null) A('this command holds brace groups that bash expands before git reads its words, and they could not be read. Confirm the command.');
    else if (readings[0] !== withoutMessage(command)) {
      const expanded = evalCommitQuality({...j, braceReading: true, tool_input: {...j.tool_input, command: readings[0]}});
      if (expanded?.kind === 'block') return expanded;
      if (expanded?.kind === 'ask') A(expanded.why);
    }
  }
  return consent;
});
if (process.argv[1]?.replace(/\\/g,'/').endsWith('/commit-quality-guard.mjs')) runHook(j => emitVerdict(evalCommitQuality(j)));
