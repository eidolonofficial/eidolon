// Find a program the way a shell finds it on PATH, and never in the working folder.
//
// On Windows, Node's spawn of a bare program name such as git looks in the child's working folder before PATH
// (libuv's search_path), so a git.exe or tar.exe that a cloned project ships in its root would run in place of the real
// program, with the user's rights and outside every guard; on POSIX a PATH entry of '.' or an empty entry does the same.
// trustedExe returns the absolute path of the first match on PATH, reading absolute PATH entries only, and on Windows only
// .exe and .com files, which are all that a spawn without a shell can start. When nothing matches it returns null: a bare
// name handed to spawn would search the working folder again, so spawnTrusted and execFileTrusted fail the way a
// missing program fails, and nothing runs.
import { execFileSync, spawnSync } from 'node:child_process';
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, resolve } from 'node:path';

const pathOf = env => env.PATH ?? env.Path ?? Object.entries(env).find(([k]) => k.toUpperCase() === 'PATH')?.[1] ?? '';
// An absolute local path: a drive letter on Windows (never a UNC share or a \\?\ or \\.\ device path), a / elsewhere.
const localAbsolute = (p, win) => (win ? /^[A-Za-z]:[\\/]/.test(p) : isAbsolute(p) && !p.startsWith('//'));

export function trustedExe(name, { env = process.env, platform = process.platform } = {}) {
  const program = String(name);
  if (!program || /[\\/]/.test(program)) return null; // a name, not a path: a path is the caller's to vet
  const win = platform === 'win32';
  const extensions = win ? (/\.(?:exe|com)$/i.test(program) ? [''] : ['.exe', '.com']) : [''];
  for (const entry of String(pathOf(env)).split(win ? ';' : ':')) {
    const dir = entry.trim().replace(/^"(.*)"$/, '$1');
    if (!dir || !localAbsolute(dir, win)) continue;
    for (const extension of extensions) {
      const candidate = join(dir, program + extension);
      try {
        if (!statSync(candidate).isFile()) continue;
        if (!win) accessSync(candidate, constants.X_OK);
        return candidate;
      } catch { /* not here */ }
    }
  }
  return null;
}

const missing = name => Object.assign(new Error(name + ' was not found on PATH'), { code: 'ENOENT' });
// spawnSync for a program found on PATH. A program that is not there gives the result a missing program gives.
export function spawnTrusted(name, args, options = {}) {
  const exe = trustedExe(name, { env: options.env ?? process.env });
  if (exe) return spawnSync(exe, args, options);
  const empty = options.encoding ? '' : Buffer.alloc(0);
  return { pid: 0, output: [null, empty, empty], stdout: empty, stderr: empty, status: null, signal: null, error: missing(name) };
}
// execFileSync for a program found on PATH. A program that is not there throws as a missing program throws.
export function execFileTrusted(name, args, options = {}) {
  const exe = trustedExe(name, { env: options.env ?? process.env });
  if (!exe) throw missing(name);
  return execFileSync(exe, args, options);
}

// The program a project's own configuration names (codebase-memory.json's exe) is taken only when it is that program,
// by name, at an absolute path on a local disk, outside the project in every spelling (a junction, a symlink, an 8.3
// name, another letter case), and a file. Anything else (a UNC share, a relative path, another program, a file the
// repository ships) falls back to the program of that name on PATH, or to null.
const real = p => { try { return realpathSync.native(p); } catch { return resolve(p); } };
export function configuredProgram(exe, name, projectRoot, { env = process.env, platform = process.platform } = {}) {
  const value = String(exe ?? ''), win = platform === 'win32';
  const named = new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + (win ? '(?:\\.exe)?$' : '$'), win ? 'i' : '');
  if (value && localAbsolute(value, win) && named.test(basename(value))) {
    const fold = p => (win ? p.toLowerCase() : p).replace(/\\/g, '/').replace(/\/+$/, '');
    const root = fold(real(projectRoot)) + '/', file = fold(real(value));
    let isFile = false; try { isFile = statSync(value).isFile(); } catch { /* missing */ }
    if (isFile && !file.startsWith(root)) return value;
  }
  return trustedExe(name, { env, platform });
}
