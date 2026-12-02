// Shared, bounded host/file normalization. Never executes a proposed command.
import { existsSync, readFileSync, statSync, realpathSync } from 'node:fs';
import { resolve, dirname, join, basename, relative, isAbsolute, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { confinedPath, canonicalPath, linkedPath } from './confined-path.mjs';
export const SHELL_TOOLS = ['Bash', 'PowerShell'];
export const DISPATCH_TOOLS = ['Agent', 'Task'];
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export const isShell = name => SHELL_TOOLS.some(n => n.toLowerCase() === String(name || '').toLowerCase());
export const isDispatch = name => DISPATCH_TOOLS.some(n => n.toLowerCase() === String(name || '').toLowerCase());
export function normalizeEvent(raw, project) {
  if (!raw || Array.isArray(raw) || typeof raw !== 'object') throw Error('Invalid event');
  if (raw.tool_input != null && (Array.isArray(raw.tool_input) || typeof raw.tool_input !== 'object')) throw Error('Invalid tool input');
  const cwdAlias=resolve(raw.cwd||process.cwd()),rootAlias=resolve(project||cwdAlias);
  const cwd=realpathSync.native(cwdAlias),root=realpathSync.native(rootAlias);
  if (cwd !== root) confinedPath(root, root, cwd);
  const j = {...raw, cwd, eidolon_root: root, eidolon_path_root:rootAlias, eidolon_path_cwd:cwdAlias};
  delete j.eidolon_changes;
  delete j.eidolon_dispatch_packet;
  if (isShell(raw.tool_name)) {
    j.original_tool_name = raw.tool_name;
    j.shell_language = /^powershell$/i.test(raw.tool_name) ? 'powershell' : 'bash';
    j.tool_name = 'Bash';
  }
  // MultiEdit (edits on one file_path) and NotebookEdit (a notebook_path) change one existing file, so every write check
  // judges them as an Edit of that path; proposedFile applies the edits of a MultiEdit. new_string carries their new text,
  // where a content check reads an Edit's.
  if (raw.tool_name === 'MultiEdit' || raw.tool_name === 'NotebookEdit') {
    const ti = raw.tool_input || {};
    j.original_tool_name = raw.tool_name;
    j.tool_name = 'Edit';
    j.tool_input = raw.tool_name === 'MultiEdit'
      ? {...ti, new_string: Array.isArray(ti.edits) ? ti.edits.map(e => e?.new_string).filter(s => typeof s === 'string').join('\n') : undefined}
      : {...ti, file_path: ti.notebook_path, path: undefined, new_string: ti.new_source};
  }
  return j;
}
// The one canonical spelling of the root (normalizeEvent already stores it; an event built without it gets the same
// treatment), so the root and every target compare equal under 8.3 aliases and symlinked temp directories.
export function policyRoot(j) { return canonicalPath(resolve(j.eidolon_root || j.cwd || process.cwd())); }
export function boundedRead(path, max = MAX_FILE_BYTES) {
  if (statSync(path).size > max) throw Error('File exceeds policy input limit');
  const bytes = readFileSync(path);
  if (bytes.length > max) throw Error('File exceeds policy input limit');
  return bytes;
}
export function proposedFile(j) {
  const ti = j.tool_input || {};
  if (!['Write', 'Edit'].includes(j.tool_name)) throw Error('Unsupported file operation');
  const given = ti.file_path ?? ti.path;
  if (typeof given !== 'string' || !given) throw Error('Missing file path');
  const root = policyRoot(j);
  const path = escapesRoot(j) && settingsShaped(j) ? rawTarget(j) : confinedPath(j.eidolon_path_root||root, j.eidolon_path_cwd||j.cwd||root, given);
  if (path === null) throw Error('Write target cannot be followed');
  const present = existsSync(path);
  // A NotebookEdit's result is not modeled (below), so its notebook, often large, is not read either.
  const before = present && j.original_tool_name !== 'NotebookEdit' ? boundedRead(path) : Buffer.alloc(0);
  let after;
  if (j.tool_name === 'Write') {
    if (typeof ti.content !== 'string') throw Error('Write requires content');
    after = Buffer.from(ti.content, 'utf8');
  } else if (j.original_tool_name === 'NotebookEdit') {
    after = null; // the host serializes the notebook, so its new bytes are unknown; a check that needs them fails closed
  } else {
    // An Edit is one edit; a MultiEdit applies its edits in order, each to the text the one before it left.
    const edits = j.original_tool_name === 'MultiEdit' ? ti.edits : [ti];
    if (!present || !Array.isArray(edits) || !edits.length) throw Error('Edit requires exact existing text');
    let text = new TextDecoder('utf-8', {fatal: true}).decode(before);
    for (const e of edits) {
      if (!e || typeof e.old_string !== 'string' || !e.old_string || typeof e.new_string !== 'string') throw Error('Edit requires exact existing text');
      if (e.replace_all != null && typeof e.replace_all !== 'boolean') throw Error('Invalid replace_all');
      const pieces = text.split(e.old_string);
      const count = pieces.length - 1;
      if (count === 0 || (count > 1 && e.replace_all !== true)) throw Error('Ambiguous or missing edit context');
      text = e.replace_all === true ? pieces.join(e.new_string) : text.replace(e.old_string, () => e.new_string);
    }
    after = Buffer.from(text, 'utf8');
  }
  if (after && after.length > MAX_FILE_BYTES) throw Error('Proposed file exceeds limit');
  return {root, path, present, before, after, beforeSha256: sha256(before)};
}
export function actorIdentity(j) {
  for (const key of ['session_id', 'agent_id']) {
    if (j[key] != null && (typeof j[key] !== 'string' || !j[key] || j[key].length > 1024 || /[\0\r\n]/.test(j[key]))) throw Error('Invalid host actor identity');
  }
  const session = j.session_id ?? 'legacy';
  const explicit = j.agent_id ?? null;
  const transcript = typeof j.transcript_path === 'string' ? j.transcript_path : '';
  const legacyWorker = /[\\/]subagents[\\/]/i.test(transcript);
  const worker = explicit !== null || legacyWorker;
  const actor = explicit ?? (legacyWorker ? 'transcript:' + sha256(transcript.replace(/\\/g, '/')) : 'controller');
  return {session, actor, worker, explicit: explicit !== null, legacyWorker};
}
export function actorPath(j, name) {
  if (!/^[a-z-]+\.json$/.test(name)) throw Error('Invalid actor state name');
  const who = actorIdentity(j), root = policyRoot(j);
  const prefix = '.eidolon/sessions/' + sha256(who.session) + '/actors/';
  // Domain separation: a worker literally named "controller" cannot address controller state.
  const key = sha256(JSON.stringify(['actor-v2', who.worker ? 'worker' : 'controller', who.actor]));
  const path = confinedPath(root, root, prefix + key + '/' + name);
  const legacy = confinedPath(root, root, prefix + sha256(who.explicit ? who.actor : who.legacyWorker ? 'unknown-worker' : 'controller') + '/' + name);
  if (!existsSync(path) && existsSync(legacy)) throw Error('Legacy actor state is ambiguous; operator-reviewed migration is required, not a silent reset');
  return path;
}

export function fileTarget(j) {
  const root=policyRoot(j), given=j.tool_input?.file_path ?? j.tool_input?.path;
  return confinedPath(j.eidolon_path_root||root,j.eidolon_path_cwd||j.cwd||root,given);
}
// The paths a Write or Edit names, resolved against the event cwd with no confinement: as spelled (the name a reader such
// as Claude Code or git opens, through any link), with its folder in real spelling and its own name as spelled (a link or
// short name in the folder part, the name itself a link), wholly in real spelling (an 8.3 short name such as SETTIN~1.JSO
// is the settings file it names), and where the write lands, following a link whose target is not there yet to where the
// write would create it. A reader of any of these names gets what the write puts where it lands, so a check that protects
// a shape tests them all. The landing is null when a chain of links is too deep to follow: no check can name it, so
// callers fail closed.
export function rawTargets(j) {
  const given = j.tool_input?.file_path ?? j.tool_input?.path;
  if (typeof given !== 'string' || !given) return [];
  const path = resolve(j.eidolon_path_cwd || j.cwd || policyRoot(j), given);
  return [path, join(canonicalPath(dirname(path)), basename(path)), canonicalPath(path), linkedPath(path)];
}
// Where a Write or Edit lands: '' with no path, null when a chain of links is too deep to follow.
export const rawTarget = j => { const paths = rawTargets(j); return paths.length ? paths[paths.length - 1] : ''; };
// A Claude Code settings file is a policy authority wherever it lives, in this project or in a home directory.
const SETTINGS_FILE = /[\\/]\.claude[\\/]settings(?:\.local)?\.json$/i;
const settingsShaped = j => rawTargets(j).some(p => p !== null && SETTINGS_FILE.test(p));
// True when the target leaves the project root. Symlinks and malformed paths inside the root still fail in
// confinedPath, and keep blocking, as does a path spelled outside the root that leads inside it (ALIAS_PATH). So does a
// relative path that rawTargets places from an event cwd that is another spelling of the root, where it leads inside.
export function escapesRoot(j) {
  try { fileTarget(j); return false; } catch (e) {
    if (e.message !== 'Path escapes project') return false;
    const root = policyRoot(j), within = p => { const r = relative(root, p); return r === '' || (r !== '..' && !r.startsWith('..' + sep) && !isAbsolute(r)); };
    return !rawTargets(j).some(p => p !== null && within(p));
  }
}
// A Write or Edit aimed outside the project root (a plan file, a scratchpad) is not this suite's business,
// except a settings file in any of the rawTargets spellings, which settings-integrity still judges.
export function outsideRoot(j) { return escapesRoot(j) && !settingsShaped(j); }
// The path settings-integrity judges: the confined target, or an outside settings file as named.
export function settingsTarget(j) { return escapesRoot(j) ? rawTargets(j).find(p => p !== null && SETTINGS_FILE.test(p)) ?? '' : fileTarget(j); }
