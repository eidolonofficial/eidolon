// Dependency-free installer for Claude Code. Skill files are copied byte for byte; CLAUDE.md and .gitignore receive a delimited block.
// Dry-run unless --yes; replacing an existing skill also requires --replace. It wires no hooks, and it refuses a project
// that still runs the guard pack of 0.1 or 0.2 until that wiring is taken out (docs/migrating-from-the-guard-pack.md).
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync,
  realpathSync, renameSync, rmSync, statSync, writeFileSync, openSync, closeSync, fsyncSync } from 'node:fs';
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { confinedPath } from '../hooks/confined-path.mjs';
import { spawnTrusted } from '../hooks/trusted-exe.mjs';

const SOURCE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SKIP = new Set(['.git', '.github', '.claude', '.eidolon', '.venv', '__pycache__', 'node_modules', '.ci-evidence']);
// Where the guard pack of 0.1 and 0.2 recorded its wiring. 0.3 writes no such file; it reads one to refuse a wired project.
const MANIFEST = '.eidolon/policy-manifest.json';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const json = value => JSON.stringify(value, null, 2) + '\n';
// Stable JSON for the plan digest: keys sorted, undefined values dropped.
function stable(value) {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).filter(k => value[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + stable(value[k])).join(',') + '}';
  return JSON.stringify(value);
}
// Text the target project supplies (CLAUDE.md, .gitignore, file names, settings rules) reaches the terminal only through
// this: every control character but a tab and a line feed is written as an escape, so the project cannot send the
// terminal a sequence (a clipboard write, a line erased from the preview). A CR before a line feed is a line end and is
// dropped. The escape is also a JSON escape, so a JSON result passed through it stays valid JSON.
const visible = text => String(text).replace(/\r(?=\n)/g, '').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
// A source with .git ships its tracked files, less those a .gitattributes marks export-ignore (git archive leaves them out
// too): they stay in the repository. A plain bundle directory (as Hearth ships) is walked.
// shortcut: the walk reads no .gitattributes, so a plain copy of a repository ships all it holds; a bundle is filtered when it is made.
const gitOut = (source, ...args) => {
  const r = spawnTrusted('git', ['-C', source, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw Error('Cannot run git in ' + source + ': ' + (r.stderr || r.error?.message || 'exit ' + r.status).trim());
  return r.stdout;
};
const isGit = source => existsSync(join(source, '.git'));
export function inventory(root, filtered = false) {
  const files = new Map();
  if (filtered && isGit(root)) {
    for (const key of gitOut(root, 'ls-files', '-z', '--', ':(attr:!export-ignore)').split('\0').filter(Boolean).sort()) {
      if (key.split('/').some(name => SKIP.has(name) || name.includes('.eidolon-stage-'))) continue;
      const path = join(root, key);
      if (!lstatExists(path)) throw Error('Tracked file is missing from the worktree of ' + root + ': ' + key + '; restore it or commit its removal, then retry');
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) throw Error('Symlinked source or destination is not supported');
      if (!stat.isFile()) throw Error('Special files are not supported');
      files.set(key, { bytes: readFileSync(path), mode: stat.mode & 0o777 });
    }
    return files;
  }
  function walk(dir, rel = '') {
    for (const name of readdirSync(dir).sort()) {
      if (filtered && (SKIP.has(name) || name.includes('.eidolon-stage-'))) continue;
      const path = join(dir, name), key = rel ? rel + '/' + name : name;
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) throw Error('Symlinked source or destination is not supported');
      if (stat.isDirectory()) walk(path, key);
      else if (stat.isFile()) files.set(key, { bytes: readFileSync(path), mode: stat.mode & 0o777 });
      else throw Error('Special files are not supported');
    }
  }
  walk(root); return files;
}
const lstatExists = path => { try { lstatSync(path); return true; } catch { return false; } };
// Two file sets are the same skill when they hold the same paths with the same bytes and executable bits.
const sameFile = (a, b) => hash(a.bytes) === hash(b.bytes) && (a.mode & 0o111) === (b.mode & 0o111);
const isFolder = path => { try { return lstatSync(path).isDirectory(); } catch { return false; } };
const sameFiles = (have, want) => have.size === want.size && [...want].every(([key, file]) => have.has(key) && sameFile(have.get(key), file));
export function fingerprint(path) {
  if (!existsSync(path)) return null;
  if (lstatSync(path).isFile()) return hash(readFileSync(path));
  return hash([...inventory(path)].map(([key, v]) => key + ':' + hash(v.bytes) + ':' + (v.mode & 0o111)).join('\n'));
}
const planSeals = new WeakMap();
function bundle(source) {
  const files = inventory(source, true);
  if (!files.has('SKILL.md')) throw Error('Bundle has no SKILL.md');
  return files;
}
// Verify every bundled file against a vendor lock: {sources:{name:commit}, files:{'name/rel/path':sha256}}.
function verifyLock(lockPath, sources, bundles) {
  let lock;
  try { lock = JSON.parse(readFileSync(resolve(lockPath), 'utf8').replace(/^\uFEFF/, '')); }
  catch (e) { throw Error('Cannot read lock file ' + lockPath + ': ' + e.message); }
  if (!lock || typeof lock.files !== 'object' || !lock.files || typeof lock.sources !== 'object' || !lock.sources) throw Error('Invalid lock file ' + lockPath + ': expected sources and files objects');
  for (const { name, source } of sources) {
    if (!Object.hasOwn(lock.sources, name)) throw Error('Lock file does not cover source ' + name);
    // A git source must be at the pinned commit (a pin of 7 or more characters may be abbreviated); a plain directory only records the pin.
    if (isGit(resolve(source))) {
      const head = gitOut(resolve(source), 'rev-parse', 'HEAD').trim(), pin = String(lock.sources[name]);
      if (head !== pin && !(pin.length >= 7 && head.startsWith(pin))) throw Error('Source ' + name + ' is at commit ' + head + ' but the lock pins ' + pin);
    }
    const actual = bundles.get(sources.find(s => s.name === name));
    for (const [rel, file] of actual) {
      const key = name + '/' + rel;
      if (!Object.hasOwn(lock.files, key)) throw Error('Source file is not in the lock: ' + key);
      if (hash(file.bytes) !== lock.files[key]) throw Error('Source file does not match the lock: ' + key);
    }
    for (const key of Object.keys(lock.files)) if (key.startsWith(name + '/') && !actual.has(key.slice(name.length + 1))) throw Error('Locked source file is missing: ' + key);
  }
  return lock.sources;
}
// Create a directory tree and report the topmost directory this call made, so a failed run can undo it.
function mkdirTracked(dir, created) {
  let top = null;
  for (let d = resolve(dir); !existsSync(d); d = dirname(d)) top = d;
  mkdirSync(dir, { recursive: true });
  if (top) created.push(top);
}
function pruneEmpty(dir) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) { const child = join(dir, name); if (lstatSync(child).isDirectory()) pruneEmpty(child); }
  if (!readdirSync(dir).length) rmSync(dir, { recursive: true });
}
function readJson(path) {
  if (!existsSync(path)) return {};
  let value;
  try { value = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')); } catch (e) { throw Error('Cannot read ' + path + ': ' + e.message); }
  if (!value || Array.isArray(value) || typeof value !== 'object') throw Error(path + ': configuration must be a JSON object');
  return value;
}
const plain = v => !!v && typeof v === 'object' && !Array.isArray(v);
// The six hook files that the guard pack wired, from 0.1.0 to 0.2.0. No later version ships them.
const RETIRED_HOOKS = new Set(['guard-bash.mjs', 'guard-write.mjs', 'guard-dispatch.mjs', 'post-tool-entry.mjs', 'subagent-start.mjs', 'subagent-stop.mjs']);
// The wired state. A hook entry that runs a file under the installed skill's hooks folder dangles once that file is gone,
// and the guard pack wrote its entries with onFailure: block, which then blocks every call the entry matches. A project
// counts as wired when its settings still run such a file that this version retired or that the bundle does not ship
// (shipped: the bundle's files, by relative path), or when the pack's policy manifest still lists a configuration.
const SKILL_HOOK = /(?:^|\/)\.claude\/skills\/eidolon\/hooks\/([^\/]+)$/i;
const hookTokens = h => [h?.command, ...(Array.isArray(h?.args) ? h.args : [])].filter(s => typeof s === 'string')
  .flatMap(s => s.split(/\s+/)).map(tok => posix.normalize(tok.replace(/["']/g, '').replaceAll('\\', '/')));
export function wiredState(root, shipped = null) {
  const handlers = [], unreadable = [];
  for (const file of ['.claude/settings.json', '.claude/settings.local.json']) {
    const path = join(root, file);
    if (!lstatExists(path)) continue;
    let conf;
    try { conf = readJson(path); }
    catch {
      // A settings file that does not parse cannot be judged entry by entry; it counts when its text names the hooks folder.
      let text = ''; try { text = readFileSync(path, 'utf8'); } catch {}
      if (/\.claude[\\\/]+skills[\\\/]+eidolon[\\\/]+hooks[\\\/]/i.test(text)) unreadable.push(file);
      continue;
    }
    if (!plain(conf.hooks)) continue;
    for (const [event, groups] of Object.entries(conf.hooks)) for (const group of Array.isArray(groups) ? groups : []) {
      for (const h of Array.isArray(group?.hooks) ? group.hooks : []) for (const tok of hookTokens(h)) {
        const name = SKILL_HOOK.exec(tok)?.[1];
        if (!name) continue;
        const retired = RETIRED_HOOKS.has(name.toLowerCase());
        if (retired || shipped && !shipped.has('hooks/' + name)) handlers.push({ file, event, matcher: typeof group.matcher === 'string' ? group.matcher : '', hook: name, retired });
      }
    }
  }
  let manifest = false;
  try { const listed = readJson(join(root, MANIFEST)).configurations; manifest = Array.isArray(listed) && listed.length > 0; } catch {}
  return { wired: handlers.length > 0 || unreadable.length > 0 || manifest, handlers, unreadable, manifest };
}
// The commands that take the pack's wiring out, printed by every refusal. The 0.2.0 installer is the last one that can
// unwire; its npm package and its release zip do not change. where: how the text names the folder the commands run in.
const unwireSteps = (where = 'at the project root') => [
  'The 0.2.0 installer takes the wiring out and shows a preview before it writes. From a terminal ' + where + ':',
  '  an install made by 0.2:    node .claude/skills/eidolon/scripts/install.mjs --project . --unwire',
  "  any install, PowerShell:   $env:EIDOLON_UPDATE_CHECK = '0'; npx -y eidolon-hearth@0.2.0 . --unwire",
  '  any install, bash or zsh:  EIDOLON_UPDATE_CHECK=0 npx -y eidolon-hearth@0.2.0 . --unwire',
  'The variable stops the 0.2.0 picker from offering a newer version, which has no --unwire.',
];
const MIGRATION_NOTE = 'docs/migrating-from-the-guard-pack.md of the Eidolon folder and at https://github.com/eidolonofficial/eidolon/blob/main/docs/migrating-from-the-guard-pack.md';
// What a person reads when an install is refused: what was found, why it matters, and the commands that take the wiring out.
// The names come from the project's settings, so each is cut short and passed through visible(). home: the folder was
// given to --home, so the text does not call it a project.
export function wiredRefusal(state, { home = false } = {}) {
  const show = s => visible(String(s).slice(0, 80));
  const local = state.handlers.some(h => h.file === '.claude/settings.local.json');
  const other = [...new Set(state.handlers.filter(h => !h.retired).map(h => show(h.hook)))];
  const found = state.handlers.map(h => '  ' + h.file + ': ' + show(h.event) + ' [' + (h.matcher ? show(h.matcher) : 'every call') + '] runs ' + show(h.hook));
  return [
    (home ? 'This folder' : 'This project') + ' is still wired to Eidolon hook files that this version does not ship, so nothing was installed.',
    ...found.slice(0, 12), ...(found.length > 12 ? ['  and ' + (found.length - 12) + ' more'] : []),
    ...state.unreadable.map(file => '  ' + file + ' is not valid JSON and names the Eidolon hooks folder'),
    ...(state.manifest ? ['  ' + MANIFEST + ' still lists the guard pack wiring'] : []),
    'Replacing the skill removes those files. A hook entry written with "onFailure": "block" then blocks every shell, write and agent call it matches. Take the wiring out before you install.',
    ...unwireSteps(home ? 'in that folder' : undefined),
    'Each shows its plan before it writes: the node line prints the line to run next (--yes --expect-plan DIGEST), and the npx lines ask you to type yes.',
    ...(local ? ['The 0.2.0 unwire edits .claude/settings.json only. Remove the entries in .claude/settings.local.json by hand.'] : []),
    ...(other.length ? ['Not guard pack files, so the unwire leaves their entries: ' + other.join(', ') + '. Remove those entries by hand.'] : []),
    ...(state.unreadable.length ? ['Repair the file that is not valid JSON, or remove its Eidolon entries by hand.'] : []),
    // Without this line an entry spelled in a way the 0.2.0 unwire does not know gives a loop: refused, unwired, refused again.
    'If the unwire finds nothing to change, or refuses the folder because it is your home folder, remove the entries listed above by hand.',
    'Then run this install again. Every step, and the recovery for a project that is already blocked, is in ' + MIGRATION_NOTE,
  ].join('\n');
}
export function assertNotWired(root, shipped = null, where = {}) {
  const state = wiredState(root, shipped);
  if (state.wired) throw Error(wiredRefusal(state, where));
}
// --guards, --unwire and --work-type left with the guard pack in 0.3. Each is refused by name, on the command line and
// through planInstall, and nothing is written: a caller that asks to unwire must never get an install in its place.
// --guards prints the unwire steps too: whoever still types it is most likely repeating a 0.2 command on a project that is wired.
const RETIRED_FLAGS = {
  '--guards': ['--guards was removed in 0.3: Eidolon no longer ships the guard pack, so there is nothing to wire. For rules of your own see references/hook-generation.md (a permission rule, a hookify rule or a copy of hooks/starter-guard.mjs). Nothing was written.',
    'If this project was wired by 0.2 or earlier, take that wiring out before you install 0.3.', ...unwireSteps(), 'Every step is in ' + MIGRATION_NOTE].join('\n'),
  '--unwire': ['--unwire was removed in 0.3 with the guard pack. Nothing was written.', ...unwireSteps(), 'Every step is in ' + MIGRATION_NOTE].join('\n'),
  '--work-type': '--work-type was removed in 0.3: it set a profile in the policy manifest of the guard pack, and neither exists any more. Nothing was written.',
};
// The stub marks a project install. Any other content is a manifest that setup wrote; it is never touched.
const STUB = 'version: 1\n';
const stubAt = path => existsSync(path) ? readFileSync(path, 'utf8').replaceAll('\r\n', '\n') : null;
// Strict decode: a lossy utf8 round trip would corrupt other bytes in a file we only mean to append to.
function readText(path) {
  if (!existsSync(path)) return '';
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(path)); }
  catch { throw Error('Refusing to rewrite ' + path + ': it is not valid UTF-8'); }
}
const MARKDOWN = ['<!-- eidolon:begin -->', '<!-- eidolon:end -->'], HASHED = ['# eidolon:begin', '# eidolon:end'];
// Markers count only as whole lines (a CR or trailing blanks are allowed); text that merely mentions one is human text.
function markerLines(text, begin, end) {
  const found = { begin: [], end: [] };
  for (let at = 0; at < text.length;) {
    const stop = text.indexOf('\n', at), next = stop < 0 ? text.length : stop + 1, line = text.slice(at, next).replace(/[ \t]*\r?\n?$/, '');
    if (line === begin) found.begin.push({ from: at, to: at + line.length });
    else if (line === end) found.end.push({ from: at, to: at + line.length });
    at = next;
  }
  return found;
}
// Replace exactly the delimited span; an older undelimited copy of the block is migrated once; otherwise append.
function markedText(path, block, [begin, end]) {
  const before = readText(path), wrapped = begin + '\n' + block + '\n' + end, { begin: b, end: e } = markerLines(before, begin, end);
  if (b.length > 1 || e.length > 1) throw Error('Refusing to rewrite ' + path + ': it holds ' + b.length + ' "' + begin + '" lines and ' + e.length + ' "' + end + '" lines; keep one of each, then retry');
  if (b.length || e.length) {
    if (!b.length) throw Error('Refusing to rewrite ' + path + ': "' + end + '" has no "' + begin + '" line before it; repair or remove it, then retry');
    if (!e.length) throw Error('Unterminated ' + begin + ' in ' + path + '; repair or remove it, then retry');
    if (e[0].from < b[0].from) throw Error('Refusing to rewrite ' + path + ': "' + end + '" comes before "' + begin + '"; repair it, then retry');
    return before.slice(0, b[0].from) + wrapped + before.slice(e[0].to);
  }
  if (before.includes(block)) return before.replace(block, () => wrapped);
  return before + (before && !before.endsWith('\n') ? '\n' : '') + '\n' + wrapped + '\n';
}

// wireHooks, unwire and workType are the options that 0.2 had behind --guards, --unwire and --work-type. They are still
// named here so that a caller that passes one (an older wrapper) is refused by name and never gets a plain install in its place.
export function planInstall({ sources = [{ name: 'eidolon', source: SOURCE }], project, home = homedir(), wireHooks = false, unwire = false, workType, replace = false, lock, afterLockCheck } = {}) {
  if (Number(process.versions.node.split('.')[0]) < 22) throw Error('Node.js 22 or newer is required; nothing was installed');
  if (unwire) throw Error(RETIRED_FLAGS['--unwire']);
  if (wireHooks) throw Error(RETIRED_FLAGS['--guards']);
  if (workType !== undefined) throw Error(RETIRED_FLAGS['--work-type']);
  let root;
  const given = (project ? '--project' : '--home');
  try { root = realpathSync.native(resolve(project || home)); }
  catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') throw Error('The folder given to ' + given + ' does not exist: ' + resolve(project || home) + '; create it or choose another, then retry');
    throw e;
  }
  if (!statSync(root).isDirectory()) throw Error('The path given to ' + given + ' is not a folder: ' + root + '; choose the folder itself, then retry');
  if (project) {
    // Hooks wired at the home directory, one of its parents or a filesystem root would apply to every project on the machine.
    if (dirname(root) === root) throw Error('Refusing to install into a filesystem root; choose a project directory');
    const fold = p => process.platform === 'win32' ? p.toLowerCase() : p;
    let userHome = null; try { userHome = realpathSync.native(homedir()); } catch {}
    const down = userHome && relative(fold(root), fold(userHome));
    let same = userHome && (down === '' || down !== '..' && !down.startsWith('..' + sep) && !isAbsolute(down));
    // Spellings lie (8.3 short names, UNC admin shares, case); the same directory has the same device and inode.
    const identity = p => { try { const st = statSync(p, { bigint: true }); return st.ino ? st.dev + ':' + st.ino : null; } catch { return null; } };
    const rootId = identity(root);
    for (let d = userHome; !same && rootId && d; d = dirname(d) === d ? null : dirname(d)) same = identity(d) === rootId;
    if (same) throw Error('Refusing to install into the home directory or one of its parents (including an alias of it); choose a project directory (use --home to install user skills)');
  }
  // Each source is read once: the same Map is verified against the lock, sealed into the plan and installed.
  const bundles = new Map();
  for (const src of sources) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(src.name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(src.name)) throw Error('Invalid skill name');
    bundles.set(src, bundle(resolve(src.source)));
  }
  const pins = lock ? verifyLock(lock, sources, bundles) : {};
  afterLockCheck?.();
  // Replacing the Eidolon skill of a folder removes the hook files of the retired guard pack. A folder whose settings still
  // run them is refused here, before anything is planned, whoever the caller is: the command line or one of Hearth's doors.
  // --home is checked as --project is: it replaces the same skill folder under the path it is given, so an exemption
  // would be a way around the refusal.
  const eidolon = sources.find(src => src.name === 'eidolon');
  if (eidolon) assertNotWired(root, bundles.get(eidolon), { home: !project });
  const items = [];
  const textItem = (path, text) => items.push({ path: confinedPath(root, root, path), text, merge: true });
  const notes = [];
  for (const src of sources) {
    const path = confinedPath(root, root, '.claude/skills/' + src.name), files = bundles.get(src);
    // The same skill, file for file and byte for byte, is already there: nothing to replace, so no --replace and no backup.
    // Only a folder can be the same skill; a file or a link in its place stays an item, and the apply refuses or replaces it as before.
    if (isFolder(path) && sameFiles(inventory(path), files)) { notes.push('.claude/skills/' + src.name + ' is already installed and identical to this bundle, so it is left as it is.'); continue; }
    items.push({ path, files, merge: false });
  }
  if (project) {
    const legacy = join(root, '.claude/eidolon-manifest.yaml');
    if (stubAt(legacy) === null) textItem(legacy, STUB);
    const claudeGuide = [
      '## Eidolon for Claude Code',
      '',
      'Autonomous execution, consent-gated side effects. Claude is the engineer.',
      'Read .claude/skills/eidolon/SKILL.md for the native setup and build workflow.',
      'Read .claude/skills/eidolon/references/current-platform-contract.md before assuming host behavior.',
      'Inspect the real project before changing it. Reuse answered questions and preserve existing instructions.',
      'Name the outcome before starting. Run the check and observe the state change before calling it done.',
      'Preview installation first. Apply only the exact approved plan; require separate replacement consent and retain backups.',
      'Keep Claude native permission checks intact. Never bypass a denied hook or manufacture consent through another tool.',
      'Keep controller and worker identity separate. A worker cannot clear state belonging to another actor or inherit controller authority.',
      'Optional models and memory services require separate approval; preserve automatic-install holds.',
      'Write what broke to docs/fixes and what worked to docs/insights. Append or supersede history; retire only active guidance.',
      'Report executed evidence separately from inspection, native-client observations, and unresolved uncertainty.',
    ].join('\n');
    textItem(join(root, 'CLAUDE.md'), markedText(join(root, 'CLAUDE.md'), claudeGuide, MARKDOWN));
    textItem(join(root, '.gitignore'), markedText(join(root, '.gitignore'), ['# Eidolon local state and rollback copies', '.eidolon/backups/', '.eidolon/sessions/', '.eidolon/scratch/', '.eidolon/tasks/', '.eidolon/install.lock/', '.claude/.session-state', '.claude/.dispatch-log.jsonl', '.claude/.hook-debug.jsonl', '.claude/waves/'].join('\n'), HASHED));
  }
  for (const item of items) item.original = fingerprint(item.path);
  const plan = {version:1, root, items, replace,
    sourcePins:sources.map(src=>({name:src.name,path:realpathSync(resolve(src.source)),fingerprint:filesFingerprint(bundles.get(src)),commit:pins[src.name]??null}))};
  if (notes.length) plan.notes = notes;
  plan.digest=planDigest(plan); planSeals.set(plan,plan.digest); return plan;
}

const filesFingerprint = files => hash([...files].map(([key,v])=>key+':'+hash(v.bytes)+':'+(v.mode&0o111)).join('\n'));
const sourceFingerprint = source => filesFingerprint(inventory(resolve(source),true));
export function planDigest(plan) {
  return hash(stable({version:plan.version,root:plan.root,sourcePins:plan.sourcePins,replace:plan.replace,
    items:plan.items.map(i=>({path:i.path,original:i.original,merge:i.merge,text:i.text,files:i.files?[...i.files].map(([name,f])=>[name,hash(f.bytes),f.mode]):null}))}));
}
function assertFresh(plan) {
  if(plan.version!==1 || planSeals.get(plan)!==plan.digest || plan.digest!==planDigest(plan)) throw Error('Installation plan changed; review a new preview');
  for(const source of plan.sourcePins) if(realpathSync(source.path)!==source.path || sourceFingerprint(source.path)!==source.fingerprint) throw Error('Installation source changed; review a new preview');
  for(const item of plan.items) {
    confinedPath(plan.root,plan.root,item.path);
    if(fingerprint(item.path)!==item.original) throw Error('Destination changed during installation or since preview; review a new preview');
  }
}
function durableJson(path,value) {
  const stage=path+'.journal-stage-'+randomUUID();
  const fd=openSync(stage,'wx',0o600);
  try {writeFileSync(fd,json(value),'utf8');fsyncSync(fd);} finally {closeSync(fd);}
  try {
    renameSync(stage,path);
    if(process.platform!=='win32') {
      const dir=openSync(dirname(path),'r');try{fsyncSync(dir);}finally{closeSync(dir);}
    }
  } finally {if(existsSync(stage))rmSync(stage);}
}
const STALE_MS = 15 * 60 * 1000;
// A lock kept for a journal in recovery-required guards unrecovered state; it is never swept, however old.
function recoveryJournal(lock, root) {
  const read = file => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw Error('Cannot read ' + file + ' (' + e.message + '); inspect the install lock by hand, nothing was replaced.'); } };
  const owner = read(join(lock, 'owner.json')), dir = typeof owner?.backups === 'string' ? resolve(owner.backups) : null;
  const rel = dir && relative(join(root, '.eidolon', 'backups'), dir);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null;
  return read(join(dir, 'journal.json'))?.phase === 'recovery-required' ? join(dir, 'journal.json') : null;
}
// A plan may carry notes (a skill left as it is); they travel with its result, so a wrapper that binds the plan object prints them too.
export function applyPlan(plan, options) {
  const result=applyItems(plan, options);
  return plan.notes ? {...result,notes:plan.notes} : result;
}
function applyItems(plan, {dryRun=true,replace=false,beforeCommit,afterRename,afterStaleCheck}={}) {
  const {root,items}=plan;
  assertFresh(plan);
  for(const item of items) if(!item.merge&&existsSync(item.path)&&(!replace||!plan.replace)) throw Error('Skill already exists; review it and use --replace to back it up before replacement');
  if(dryRun)return {dryRun:true,paths:items.map(i=>i.path),backups:null,planDigest:plan.digest,previews:previewsOf(plan)};
  // An empty plan (a user-level install of a skill that is already there, byte for byte) takes no lock and creates no directory.
  if(!items.length)return {dryRun:false,changed:0,paths:[],backups:null,planDigest:plan.digest};
  const id=randomUUID(),prepared=[],changed=[],created=[];
  const backups=confinedPath(root,root,'.eidolon/backups/'+id), lock=confinedPath(root,root,'.eidolon/install.lock');
  mkdirTracked(dirname(lock),created);
  const held=()=>{for(const dir of created)pruneEmpty(dir);return Error('Another installation or an interrupted transaction holds .eidolon/install.lock. Inspect its owner and journal before recovery; nothing was replaced.');};
  // A lock from a run that died stays behind; past the grace period it can only be that, unless it guards a journal in recovery-required.
  // The stale lock is renamed away first (atomic, so one sweeper wins), checked again, and only then removed; a lock that turned fresh is put back.
  if(existsSync(lock)&&Date.now()-statSync(lock).mtimeMs>STALE_MS){
    const journalPath=recoveryJournal(lock,root);
    if(journalPath){for(const dir of created)pruneEmpty(dir);throw Error('The install lock guards a journal in recovery-required; recover from it by hand before installing. Journal: '+journalPath);}
    afterStaleCheck?.();
    const tomb=lock+'.stale-'+randomUUID();
    let moved=false;
    try{renameSync(lock,tomb);moved=true;}catch(e){if(e.code!=='ENOENT')throw e;}
    if(moved){
      if(Date.now()-statSync(tomb).mtimeMs<=STALE_MS){try{renameSync(tomb,lock);}catch{}throw held();}
      rmSync(tomb,{recursive:true,force:true});
      console.error(visible('EIDOLON INSTALL: removed a stale install lock older than 15 minutes; an earlier run was interrupted. Review its journal under '+join(root,'.eidolon/backups')+' for a half-finished install.'));
    }
  }
  try {mkdirSync(lock);} catch {throw held();}
  durableJson(join(lock,'owner.json'),{pid:process.pid,planDigest:plan.digest,backups});
  let retainLock=false,failed=false;
  const journal={version:1,planDigest:plan.digest,root,phase:'staging',changes:[]};
  const persist=()=>{mkdirTracked(backups,created);durableJson(join(backups,'journal.json'),journal);};
  const stageRoot=confinedPath(root,root,'.eidolon/stage');
  try {
    // Stage directories live outside .claude/skills so a crash can never leave a second SKILL.md for Claude Code to load.
    if(existsSync(stageRoot))for(const name of readdirSync(stageRoot)){const dir=join(stageRoot,name);if(Date.now()-statSync(dir).mtimeMs>STALE_MS){rmSync(dir,{recursive:true,force:true});console.error(visible('EIDOLON INSTALL: removed stale staging directory '+dir));}}
    assertFresh(plan);
    for(let i=0;i<items.length;i++) {
      const item=items[i],stage=confinedPath(root,root,'.eidolon/stage/'+id+'/'+i);
      mkdirTracked(dirname(stage),created);mkdirTracked(dirname(item.path),created);
      const record={...item,stage,backup:join(backups,String(i)),phase:'staged'};prepared.push(record);
      if(item.files) {
        mkdirSync(stage);
        for(const [name,file] of item.files) {const target=join(stage,name);mkdirSync(dirname(target),{recursive:true});writeFileSync(target,file.bytes);chmodSync(target,file.mode);if(hash(readFileSync(target))!==hash(file.bytes))throw Error('Staged byte verification failed');}
        if(inventory(stage).size!==item.files.size)throw Error('Incomplete staged bundle');
      } else writeFileSync(stage,item.text,'utf8');
      record.installed=fingerprint(stage);
    }
    beforeCommit?.();
    assertFresh(plan);
    for(const item of prepared) {confinedPath(root,root,item.stage);if(fingerprint(item.stage)!==item.installed)throw Error('Staged installation changed; no reviewed bytes were replaced');}
    journal.phase='applying';
    journal.changes=prepared.map(x=>({path:x.path,stage:x.stage,backup:x.original===null?null:x.backup,original:x.original,installedSha256:x.installed,phase:x.phase}));persist();
    for(let i=0;i<prepared.length;i++) {
      const item=prepared[i];
      confinedPath(root,root,item.stage);
      if(fingerprint(item.stage)!==item.installed)throw Error('Staged installation changed before commit');
      confinedPath(root,root,item.path);
      if(fingerprint(item.path)!==item.original)throw Error('Destination changed during installation');
      if(item.original===item.installed){rmSync(item.stage,{recursive:true,force:true});journal.changes[i].phase='unchanged';persist();continue;}
      changed.push(item);journal.changes[i].phase='before-backup';persist();
      if(item.original!==null){renameSync(item.path,item.backup);item.phase='backed-up';journal.changes[i].phase='backed-up';persist();afterRename?.({index:i,path:item.path,step:'backup'});}
      renameSync(item.stage,item.path);item.phase='installed';journal.changes[i].phase='installed';persist();afterRename?.({index:i,path:item.path,step:'install'});
    }
    if(!changed.length){rmSync(backups,{recursive:true,force:true});return {dryRun:false,changed:0,paths:items.map(i=>i.path),backups:null,planDigest:plan.digest};}
    journal.phase='complete';persist();
    durableJson(join(backups,'receipt.json'),{createdAt:new Date().toISOString(),planDigest:plan.digest,sources:plan.sourcePins.filter(x=>x.commit).map(({name,commit})=>({name,commit})),changes:changed.map(x=>({path:x.path,backup:x.original===null?null:x.backup,installedSha256:x.installed}))});
    return {dryRun:false,changed:changed.length,paths:items.map(i=>i.path),backups,planDigest:plan.digest};
  } catch(error) {
    failed=true;const failures=[];
    for(const item of [...changed].reverse()) {
      try {
        const now=fingerprint(item.path);
        if(item.phase==='installed') {
          if(now!==item.installed)throw Error('Concurrent content must be preserved');
          rmSync(item.path,{recursive:true,force:true});
        } else if(now!==null) {
          if(item.phase==='staged'&&now===item.original)continue;
          throw Error('Concurrent target must be preserved');
        }
        if(item.original!==null&&existsSync(item.backup))renameSync(item.backup,item.path);
      } catch {failures.push(item.path);}
    }
    if(existsSync(backups)){journal.phase=failures.length?'recovery-required':'rolled-back';journal.recoveryPaths=failures;persist();}
    if(failures.length){retainLock=true;throw Error('Install stopped. Concurrent content was preserved; manual recovery is required. Journal and backups: '+backups);}
    throw error;
  } finally {
    rmSync(join(stageRoot,id),{recursive:true,force:true});pruneEmpty(stageRoot);
    if(!retainLock)rmSync(lock,{recursive:true});
    if(failed)for(const dir of created)pruneEmpty(dir);
  }
}
function previewsOf(plan) {
  const out = [];
  for (const item of plan.items) {
    if (item.files) {
      // Replacing an existing skill: list what changes by fingerprint, without a content diff.
      if (!existsSync(item.path)) continue;
      const have = inventory(item.path);
      const files = { added: [...item.files.keys()].filter(k => !have.has(k)), changed: [...item.files].filter(([k, f]) => have.has(k) && !sameFile(have.get(k), f)).map(([k]) => k), removed: [...have.keys()].filter(k => !item.files.has(k)) };
      if (Object.values(files).some(list => list.length)) out.push({ path: item.path, files });
      continue;
    }
    const current = existsSync(item.path) ? readFileSync(item.path, 'utf8') : null;
    if (current === item.text) continue;
    out.push({ path: item.path, text: item.text });
  }
  return out;
}
export function install(options = {}) {
  if(options.dryRun===false&&!options.expectedPlan)throw Error('install() with dryRun false needs expectedPlan: preview first, then pass the previewed plan digest as expectedPlan');
  const plan=planInstall(options);
  if(options.expectedPlan&&options.expectedPlan!==plan.digest)throw Error('Installation plan changed; review a new preview. The digest may also have been mistyped: pass exactly the one the preview printed.');
  return applyPlan(plan, options); }

const HELP = [
  'node scripts/install.mjs [--project PATH | --home PATH] [--dry-run | --yes --expect-plan DIGEST] [--replace] [--lock FILE]',
  'Default: preview only, nothing is written. --dry-run asks for that same preview by name and cannot be combined with --yes.',
  '--project PATH   install the skill for one project: the skill files, a block in CLAUDE.md, a block in .gitignore and a stub .claude/eidolon-manifest.yaml. No hooks are wired and .claude/settings.json is not written. Refused: the home directory, a parent of it, an alias of either (8.3 short name, UNC share) and a filesystem root.',
  '--home PATH      install the skill only.',
  '--yes --expect-plan DIGEST   apply exactly the previewed plan. Run the preview first and pass the digest it prints. --yes without --expect-plan is refused and prints no digest.',
  '--replace        allow replacing an existing skill that differs from the bundle; the old one is kept under .eidolon/backups. An identical installed skill is left as it is and needs no --replace.',
  '--lock FILE      verify every bundled file against a vendor lock; a git source must be at the pinned commit (a pin of 7 or more characters may be abbreviated).',
  'A project that still runs the guard pack of Eidolon 0.1 or 0.2 is refused, under --home as under --project, and nothing is written: replacing the skill would remove hook files that .claude/settings.json or .claude/settings.local.json still runs. The refusal prints the commands of the 0.2.0 installer that take the wiring out, and docs/migrating-from-the-guard-pack.md has every step. No option overrides it.',
  '--guards, --unwire and --work-type were removed in 0.3 with the guard pack; each is refused by name.',
  'The installer never writes .claude/settings.json. Versions before 0.2 set env.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH, effortLevel and maxEffortLevel there, and the 0.2.0 unwire leaves them, because it cannot tell them apart from your own values.',
  'The CLAUDE.md and .gitignore blocks are matched as whole marker lines; a file with duplicate or out of order markers is refused.',
  'Every changed install leaves .eidolon/backups/<id>/journal.json and receipt.json, under --home too.',
].join('\n');

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2), allowed = new Set(['--project', '--home', '--yes', '--dry-run', '--replace', '--help', '--expect-plan', '--lock']);
    const options = { dryRun: true };
    for (let i = 0; i < args.length; i++) {
      const flag = args[i];
      if (Object.hasOwn(RETIRED_FLAGS, flag)) throw Error(RETIRED_FLAGS[flag]);
      if (!allowed.has(flag)) throw Error('Unknown option: ' + flag);
      if (flag === '--help') { console.log(HELP); process.exit(0); }
      if (flag === '--yes') options.dryRun = false;
      else if (flag === '--dry-run') continue; // the default; checked against --yes below
      else if (flag === '--replace') options.replace = true;
      else { const value = args[++i]; if (!value || value.startsWith('--')) throw Error('Missing option value'); options[flag === '--expect-plan' ? 'expectedPlan' : flag.slice(2)] = value; }
    }
    if (args.includes('--dry-run') && !options.dryRun) throw Error('--dry-run is the preview and cannot be combined with --yes');
    if (options.project && options.home) throw Error('Choose project or home, not both');
    const applyLine = digest => 'To apply exactly this plan: --yes --expect-plan ' + digest;
    if (!options.dryRun && !options.expectedPlan) {
      planInstall(options); // surface the refusals a preview would show; the digest is never printed
      throw Error('--yes needs --expect-plan so that exactly the previewed plan is applied. Run the preview first (without --yes), read it, then pass the digest it prints as --expect-plan.');
    }
    const result = install(options), notes = (result.notes ?? []).map(note => 'NOTE: ' + note).join('\n');
    if (!result.dryRun) console.log(visible(json(result)));
    else {
      console.log(visible('EIDOLON INSTALL PREVIEW (nothing written)\nplan: ' + result.planDigest + '\n' + (notes && '\n' + notes + '\n')));
      for (const path of result.paths) {
        console.log(visible(path));
        const preview = result.previews.find(p => p.path === path);
        if (preview?.files) for (const [kind, list] of Object.entries(preview.files)) { if (list.length) console.log(visible('    | ' + kind + ' (' + list.length + '): ' + list.join(', '))); }
        else if (preview) console.log(visible(preview.text.trimEnd().split('\n').map(l => '    | ' + l).join('\n')));
      }
      console.log('\n' + applyLine(result.planDigest));
    }
  } catch (e) { console.error(visible('EIDOLON INSTALL: ' + e.message)); process.exitCode = 1; }
}
