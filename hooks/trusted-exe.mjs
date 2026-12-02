// Find a program the way a shell finds it on PATH, and never in the working folder.
//
// On Windows, Node's spawn of a bare program name such as git looks in the child's working folder before PATH
// (libuv's search_path), so a git.exe or tar.exe that a cloned project ships in its root would run in place of the real
// program, with the user's rights and outside every guard. trustedExe returns the absolute path of the first match on
// PATH, reading absolute PATH entries only ('.', empty and relative entries name the working folder), and on Windows only
// .exe and .com files, which are all that a spawn without a shell can start. When nothing matches it returns the bare
// name, so the spawn fails as it would have, and never runs a program from the working folder.
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

const pathOf = env => env.PATH ?? env.Path ?? Object.entries(env).find(([k]) => k.toUpperCase() === 'PATH')?.[1] ?? '';

export function trustedExe(name, { env = process.env, platform = process.platform } = {}) {
  const program = String(name);
  if (/[\\/]/.test(program)) return program; // a path is used as given; the caller chose it
  const win = platform === 'win32';
  const extensions = win ? (/\.(?:exe|com)$/i.test(program) ? [''] : ['.exe', '.com']) : [''];
  for (const entry of String(pathOf(env)).split(win ? ';' : ':')) {
    const dir = entry.trim().replace(/^"(.*)"$/, '$1');
    if (!dir || !(win ? /^(?:[A-Za-z]:[\\/]|\\\\)/.test(dir) : isAbsolute(dir))) continue;
    for (const extension of extensions) {
      const candidate = join(dir, program + extension);
      try {
        if (!statSync(candidate).isFile()) continue;
        if (!win) accessSync(candidate, constants.X_OK);
        return candidate;
      } catch { /* not here */ }
    }
  }
  return program;
}

// A program named by a project's own configuration (codebase-memory.json's exe) runs only from outside the project: a
// bare name is looked up on PATH, a relative path is refused, and an absolute path inside the project, in any spelling
// (a junction, a symlink, an 8.3 name, another letter case), is a program the repository ships and is refused.
const real = p => { try { return realpathSync.native(p); } catch { return resolve(p); } };
export function outsideProgram(exe, projectRoot, options = {}) {
  const value = String(exe ?? '');
  if (!value) return null;
  if (!/[\\/]/.test(value)) return trustedExe(value, options);
  if (!isAbsolute(value)) return null;
  const fold = p => (process.platform === 'win32' ? p.toLowerCase() : p).replace(/\\/g, '/').replace(/\/+$/, '');
  const root = fold(real(projectRoot)) + '/', file = fold(real(value));
  return file.startsWith(root) ? null : value;
}
