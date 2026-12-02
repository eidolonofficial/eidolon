// The agent cannot modify its installed policy authority. Operator maintenance is separate.
import {readdirSync, statSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename, dirname, isAbsolute, join, relative} from 'node:path';
import {withoutMessage} from './lib.mjs';
import {actorIdentity, policyRoot, proposedFile, escapesRoot, outsideRoot, rawTargets} from './operation.mjs';
import {shellPathFacts, inlineBodies, substitutionBodies, NAMES_PROTECTED, AUTHORITY_TEXT, GIT_WORD, unescaped, ShellParseError} from './shell-operation.mjs';
import {evalHookIntegrity} from './hook-integrity-guard.mjs';
import {evalLane} from './lanes.mjs';
import {ALIAS_PATH} from './confined-path.mjs';
const MANAGED = /^(?:\.claude\/skills\/eidolon(?:\/|$)|\.eidolon\/(?:policy-manifest\.json|sessions(?:\/|$))|\.claude\/eidolon-manifest\.yaml)/i;
// A .git directory (or a .git file naming one) at any depth, except the project's own .git/hooks folder, which the
// hook-file check judges. A nested repository's .git/hooks runs on its commits like any other file of its .git.
const GIT_DIR = /^\.git(?:$|\/(?!hooks\/))|\/\.git(?:$|\/)/i;
// An interpreter's inline body (node -e, python -c, pwsh -Command, bash -c) and a $( ) substitution are
// opaque to the path facts, except a shell body that names nothing protected, which the facts parse one level
// (shell-operation.mjs). Naming git or a protected path in a body is consent tier: a legitimate script may
// do it with the human watching.
// A line the tokenizer cannot parse still gets the clear block patterns on its raw text before it downgrades to an ask.
const RAW_BLOCKS = [
  /\bgit\b[^\n;&|]*\b(?:commit|push)\b[^\n;&|]*\s--no-veri/i,
  /\bgit\b[^\n;&|]*\bcommit\b[^\n;&|]*\s-[a-zA-Z]*n[a-zA-Z]*(?=\s|$)/i,
  // -n before the first letter of the cluster that takes a value (C c F m S t U u, as commit-quality reads it): -nC@ is
  // -n -C @. The cluster is case-sensitive, so the command name is spelled in both cases instead of with a flag.
  /\b[Gg][Ii][Tt]\b[^\n;&|]*\bcommit\b[^\n;&|]*\s-[^\s\-CcFmStUu]*n/,
  /core\.hookspath/i,
  /\b(?:rm|rmdir|del|unlink|shred|Remove-Item|ri|rd|erase)\b[^\n;&|]*[\s'"=\/\\](?:\.git\b|hooks\b|docs[\/\\]+(?:fixes|insights|decisions)\b|DECISIONS?\.md\b|\.claude[\/\\]+settings)/i,
];
const ask = why => ({kind: 'ask', label: 'RUNTIME INTEGRITY GUARD', why});
// Paths whose shape says record, hook, settings, git directory, policy manifest or a user git config file (an alias source), wherever they live.
const OUTSIDE_SHAPES = [/\/docs\/(?:fixes|insights|decisions)(?:\/|$)/i, /\/DECISIONS?\.md$/i, /\/\.claude\/settings(?:\.local)?\.json$/i, /\/\.git(?:\/|$)/i, /\/policy-manifest\.json$/i,
  /\/\.gitconfig$/i, /\/\.config\/git\/config$/i];
// A shell write, append or delete outside the project root to one of those shapes asks; a worker with a lane is blocked by the lane guard.
// A ~/ operand is read from the home directory, which the shell parser does not expand.
function outsideShellShape(facts, root) {
  for (const f of facts) {
    if (!['write', 'append', 'delete'].includes(f.op) || typeof f.value !== 'string') continue;
    const path = /^~[\/\\]/.test(f.value) ? join(homedir(), f.value.slice(2)) : f.path;
    const rel = path && relative(root, path).replace(/\\/g, '/');
    if (rel && (rel === '..' || rel.startsWith('../') || isAbsolute(rel)) && OUTSIDE_SHAPES.some(re => re.test(path.replace(/\\/g, '/'))))
      return ask('a shell command writes outside the project root to a path shaped like a record, a settings file, a git directory, a policy manifest or a user git config file. Approve only if you are watching this change.');
  }
  return null;
}
function hooksDirWithScripts(path) {
  for (let dir = dirname(path); dir !== dirname(dir); dir = dirname(dir)) {
    if (basename(dir).toLowerCase() !== 'hooks') continue;
    try {if (/\.mjs$/i.test(path) || readdirSync(dir).some(f => /\.mjs$/i.test(f))) return true;} catch {/* a directory that is not there holds no hooks */}
  }
  return false;
}
// A Write or Edit outside the project root is not judged, except a path shaped like something the suite protects as spelled,
// in its real spelling or where it lands, or one that goes through a chain of links too deep to follow, so where it lands
// cannot be told: the controller is asked and a worker is blocked. A worker whose lane already blocks the write hears it
// from the lane guard; a worker with no lane, or one whose lane lets it write scratch there, is blocked here.
function outsideShape(j) {
  const shaped = p => { const path = p.replace(/\\/g, '/'); return OUTSIDE_SHAPES.some(re => re.test(path)) || hooksDirWithScripts(path); };
  if (!rawTargets(j).some(p => p === null || shaped(p))) return null;
  if (!actorIdentity(j).worker) return ask('a Write or Edit outside the project root aims at a path shaped like a record, a hooks directory, a settings file, a git directory, a policy manifest or a user git config file, or goes through a chain of links too deep to follow. Approve only if you are watching this change.');
  if (evalLane(j)?.kind === 'block') return null;
  return {kind: 'block', label: 'RUNTIME INTEGRITY GUARD', why: 'A worker may not write outside the project root to a path shaped like a record, a hooks directory, a settings file, a git directory, a policy manifest or a user git config file, or through a chain of links too deep to follow. Return the change to the controller.'};
}
export function evalRuntimeIntegrity(j) {
  const block = why=>({kind:'block',label:'RUNTIME INTEGRITY GUARD',why});
  const root=policyRoot(j);
  let command='';
  try {
    if (j.tool_name==='Write'||j.tool_name==='Edit') {
      const outsideVerdict=escapesRoot(j)?outsideShape(j):null;
      if (outsideRoot(j)) return outsideVerdict;
      const {path}=proposedFile(j), rel=relative(root,path).replace(/\\/g,'/');
      if (MANAGED.test(rel)) return block('The installed runtime, actor state or policy trust root requires operator-controlled maintenance. Do not alter it from an ordinary agent tool call.');
      // git reads its hooks path, its fsmonitor command and its aliases from here, and runs them outside every guard.
      if (GIT_DIR.test(rel)) return block('A file inside a .git directory holds git configuration or history: a direct write can turn off the hooks or make the next git command run another program. Use operator-reviewed maintenance.');
      // A file with a second name may be a record or a hook: writing through it rewrites the other name.
      try {if (statSync(path).nlink>1) return block('This file has more than one hard link, so writing it could rewrite a record, a hook or an authority file under another name. Use operator-reviewed maintenance.');} catch (e) {if (e.code!=='ENOENT') throw e;}
      // The write suite does not list hook-integrity-guard, so the repo's own hooks directory is checked here.
      return evalHookIntegrity(j)??outsideVerdict;
    } else if (j.tool_name==='Bash'||j.tool_name==='PowerShell') {
      command=String(j.tool_input?.command||'');
      const language=j.shell_language||(/^PowerShell$/i.test(j.tool_name)?'powershell':'bash');
      const facts=shellPathFacts(command,j.cwd||root,root,language,true);
      // The fact's own op decides: a read-only source named to a mutating verb (cp settings.json /tmp/x) is not a change to it.
      if (facts.some(f=>f.op&&f.kind==='authority')) return block('This shell operation changes managed agent authority. Use a separate reviewed update outside the agent.');
      // Writing, appending to, truncating or deleting through a second name rewrites the record, hook or authority file behind it.
      // A /dev/fd/N path that is not open (bash passes one for <( )) stats as EBADF on macOS: no file there, like ENOENT.
      for (const f of facts) {
        if (!['write','append','delete'].includes(f.op)||!f.path) continue;
        try {if (statSync(f.path).isFile()&&statSync(f.path).nlink>1) return block('This shell operation writes a file that has more than one hard link, so it could rewrite a record, a hook or an authority file under another name. Use operator-reviewed maintenance.');} catch (e) {if (e.code!=='ENOENT'&&e.code!=='ENOTDIR'&&e.code!=='EBADF') throw e;}
      }
      const unsafe=facts.find(f=>f.kind==='unsafe');
      if (unsafe) return block('This extraction is unsafe: '+unsafe.reason+'. Extract it somewhere that cannot reach a protected path, or list and review the archive first.');
      const outside=outsideShellShape(facts,root);
      if (outside) return outside;
      const opaque=facts.find(f=>f.kind==='opaque');
      if (opaque) return ask('this command mutates through something the parser cannot place ('+opaque.reason+'), so no guard can tell whether it reaches a record, a hook or the settings. Approve only after reading it.');
      // Each body is read as written, with its backslashes dropped, and with its quotes removed as well (g''it is git).
      if ([...inlineBodies(command,language),...substitutionBodies(command)].flatMap(b=>[b,unescaped(b),unescaped(b).replace(/['"]/g,'')]).some(b=>NAMES_PROTECTED.test(b)||AUTHORITY_TEXT.test(b)||GIT_WORD.test(b)))
        return ask('an interpreter inline body or a command substitution names git or a policy authority path (settings, policy manifest, hooks, a record). Approve only if you are watching this change.');
    } else if (j.tool_name && actorIdentity(j).worker) {
      // Only the file tools reach the write suite, and it models Write, Edit, MultiEdit and NotebookEdit; any other fails closed.
      return block('The write suite cannot model this file-editing tool, so a worker may not use it. Use Write or Edit.');
    }
    return null;
  } catch (e) {
    if (e instanceof ShellParseError) {
      if (RAW_BLOCKS.some(re=>re.test(withoutMessage(command)))) return block('This line could not be parsed, and its raw text matches a bypass pattern (a hook-skipping commit, a hooks path override, or a delete of a protected path). Fix the quoting and state the operation plainly.');
      return ask('could not parse this command, so no guard could inspect it. Approve only after reading it.');
    }
    if (e?.message === ALIAS_PATH) return block('This path is another spelling (a link, a junction, a short name, a volume or network path) of a place inside the project, so the guards cannot judge it as written. Use the path inside the project.');
    return block('Unable to validate this managed file or shell operation. Use a supported exact operation; input values were not logged.');
  }
}
