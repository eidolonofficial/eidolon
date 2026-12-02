// Resolve a tool path inside the project root; refuses escapes and symlinks.
import { existsSync, lstatSync, readlinkSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

// The error for a path spelled outside the root that still leads inside it. It is not an escape: the write lands in the project.
export const ALIAS_PATH = 'Path is another spelling of a place inside the project';

// The real spelling of a path: the deepest existing ancestor goes through the OS (so an 8.3 short
// name such as DECISI~1 becomes decisions) and the absent tail is appended unchanged.
export function canonicalPath(path) {
  let parent = path; const rest = [];
  while (!existsSync(parent) && dirname(parent) !== parent) { rest.unshift(basename(parent)); parent = dirname(parent); }
  try { return join(realpathSync.native(parent), ...rest); } catch { return path; }
}

// Where a write through a path lands: canonicalPath, except that a link in the absent tail (a link whose target does not
// exist yet, which the write would create) is followed, up to eight links deep. Null for a deeper chain.
export function linkedPath(path, hops = 8) {
  for (let p = path, rest = []; dirname(p) !== p && !existsSync(p); rest.unshift(basename(p)), p = dirname(p)) {
    let to = null; try { if (lstatSync(p).isSymbolicLink()) to = readlinkSync(p); } catch { /* not there */ }
    if (to !== null) return hops ? linkedPath(join(resolve(canonicalPath(dirname(p)), to), ...rest), hops - 1) : null;
  }
  return canonicalPath(path);
}

// True when a path outside the root by its spelling leads inside it: where it lands is inside (a link or junction, one whose
// target is not there yet, an 8.3 short name, a volume GUID path, /proc/self/root), or one of its real ancestors is the root
// directory by device and inode (an administrative share such as \\localhost\C$, a drive mapped to one, a bind mount, a case
// variant). A chain of links too deep to follow counts as inside, and so does a real ancestor on the root's device when
// either of them reports no inode number (a file system that keeps none), since identity cannot tell it from the root.
function leadsInside(root, path, inside) {
  const real = linkedPath(path);
  if (real === null || inside(root, real)) return true;
  let id; try { id = statSync(root, {bigint: true}); } catch { return true; }
  for (let dir = real; ; dir = dirname(dir)) {
    try { const s = statSync(dir, {bigint: true}); if (s.dev === id.dev && (s.ino === id.ino || !s.ino || !id.ino)) return true; } catch { /* not there */ }
    if (dirname(dir) === dir) return false;
  }
}

export function confinedPath(root, cwd, name) {
  if (typeof name !== 'string' || !name || /[\0\r\n]/.test(name)) throw Error('Invalid path');
  // A colon past the drive letter names an NTFS alternate data stream of the file before it.
  if (process.platform === 'win32' && /:/.test(name.replace(/^[a-zA-Z]:/, ''))) throw Error('Invalid path');
  const rootAlias=resolve(root),cwdAlias=resolve(cwd);
  root=realpathSync.native(rootAlias);const realCwd=realpathSync.native(cwdAlias);
  const inside=(base,path)=>{const r=relative(base,path);return r===''||r!=='..'&&!r.startsWith('..'+sep)&&!isAbsolute(r);};
  if(!inside(root,realCwd))throw Error('Working directory escapes project');
  let path=resolve(realCwd,name);
  // Only the supplied project/cwd alias is canonicalized. Symlinks inside it remain forbidden.
  if(isAbsolute(name))for(const [alias,canonical] of [[rootAlias,root],[cwdAlias,realCwd]]){
    if(inside(alias,path)){path=resolve(canonical,relative(alias,path));break;}
  }
  const rel = relative(root, path);
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
    // Another name for a place inside the root is refused like a symlink inside it, never let through as outside.
    if (rel && leadsInside(root, path, inside)) throw Error(ALIAS_PATH);
    throw Error('Path escapes project');
  }
  let cursor = root;
  for (const part of rel.split(sep)) {
    cursor = resolve(cursor, part);
    // lstat, not exists alone: dangling symlinks must also be rejected.
    try { if (lstatSync(cursor).isSymbolicLink()) throw Error('Symlinked path is not supported'); }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  // Classification runs on the real spelling; a short name that resolves out of the root is an escape.
  const real = canonicalPath(path), back = relative(root, real);
  if (!back || back === '..' || back.startsWith('..' + sep) || isAbsolute(back)) throw Error('Path escapes project');
  return real;
}
