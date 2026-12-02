// scripts/check-updates.mjs
// Advisory update check: compares this copy's Eidolon version with the Eidolon version that the latest Hearth release
// bundles (Hearth is the distribution of Eidolon and Setup) and prints one line. Hearth and Eidolon number their
// releases separately, so the Hearth tag is only where to look: the version compared is the first release heading of
// skills/eidolon/CHANGELOG.md at that tag. It never throws and never blocks: no answer within the timeout, or any
// error on either request, is reported as a skip with exit code 0, and no update is claimed.
// The Hearth doors import checkForUpdate with their own Hearth version and no `bundled`: that call compares the
// Hearth tag, as before, in one request.
//
//   node scripts/check-updates.mjs            # one line; cached for a day
//   node scripts/check-updates.mjs --force    # ask GitHub even if the cache is fresh
//   node scripts/check-updates.mjs --json     # the result object
//
// Environment: EIDOLON_UPDATE_CHECK=0 turns the check off (no request is made); EIDOLON_RELEASE_API replaces the
// releases URL (tests, mirrors), and the bundled changelog is then read from the contents path beside it, as the
// GitHub API lays the two out; EIDOLON_UPDATE_CACHE replaces the cache file (default: eidolon/update-check.json in the
// cache folder of the person who runs it, $XDG_CACHE_HOME or ~/.cache, never the shared temp folder).
// The two requests carry no data beyond a fixed user agent. Nothing is written except the cache file.
import { readFileSync, writeFileSync, mkdirSync, openSync, fstatSync, closeSync, lstatSync, renameSync, rmSync, constants } from 'node:fs';
import { join, dirname, resolve, isAbsolute } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const RELEASE_API = 'https://api.github.com/repos/eidolonofficial/Hearth/releases/latest';
export const RELEASES_PAGE = 'https://github.com/eidolonofficial/Hearth/releases';
const DAY = 24 * 60 * 60 * 1000;

// Only the start of a tag is read: the unanchored pattern backtracks in quadratic time over a long run of digits.
export function parseVersion(text) {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(text ?? '').slice(0, 64));
  return m ? m.slice(1, 4).map(Number) : null;
}

export function isNewer(candidate, current) {
  const a = parseVersion(candidate), b = parseVersion(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

// An Eidolon version is the first release heading of an Eidolon CHANGELOG.md: the installed copy's own, or the bundled one.
const firstRelease = text => /^## v(\d+\.\d+\.\d+)/m.exec(String(text))?.[1] ?? null;

export function installedVersion(skillRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')) {
  try { return firstRelease(readFileSync(join(skillRoot, 'CHANGELOG.md'), 'utf8')); }
  catch { return null; }
}

export async function latestRelease({ fetch: f = globalThis.fetch, url = process.env.EIDOLON_RELEASE_API || RELEASE_API, timeoutMs = 3000 } = {}) {
  const res = await f(url, { headers: { 'User-Agent': 'eidolon-update-check', Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw Error('HTTP ' + res.status);
  const body = await res.json();
  const version = parseVersion(body.tag_name);
  if (!version) throw Error('no version in tag ' + body.tag_name);
  return { tag: body.tag_name, version: version.join('.'), url: body.html_url || RELEASES_PAGE };
}

// The Eidolon version a Hearth release bundles. The file is read through the contents API beside the releases API
// (.../releases/latest and .../contents/PATH?ref=TAG), so the one URL that EIDOLON_RELEASE_API replaces covers both requests.
export async function bundledVersion(tag, { fetch: f = globalThis.fetch, url = process.env.EIDOLON_RELEASE_API || RELEASE_API, timeoutMs = 3000 } = {}) {
  const file = new URL('../contents/skills/eidolon/CHANGELOG.md?ref=' + encodeURIComponent(tag), url).href;
  const res = await f(file, { headers: { 'User-Agent': 'eidolon-update-check', Accept: 'application/vnd.github.raw+json' }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw Error('HTTP ' + res.status);
  const version = firstRelease(await res.text());
  if (!version) throw Error('no version in the Eidolon changelog bundled at ' + tag);
  return version;
}

// The cache belongs to the person who runs the check: $XDG_CACHE_HOME when it is absolute, else ~/.cache. A fixed name
// in the shared temp folder could be written first by another account on the same machine. With no home folder the
// system can name (no HOME and no account entry, as in some containers) there is no cache, rather than a throw.
const defaultCacheFile = () => {
  try { return join(isAbsolute(process.env.XDG_CACHE_HOME || '') ? process.env.XDG_CACHE_HOME : join(homedir(), '.cache'), 'eidolon', 'update-check.json'); }
  catch { return null; }
};
const plainVersion = v => typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v);

// A cache entry is taken only from a regular file (never through a link, never a FIFO, whose open would wait for a
// writer) of at most 4 KB, owned by this user where the system records an owner, written no later than now and less
// than a day ago, and only when every field the check compares or prints has the shape the check writes. The two
// callers share the file: an entry with no bundled version was written for the Hearth tag, so the bundled check asks again.
function readCache(cacheFile, now, bundled) {
  let fd;
  try {
    if (lstatSync(cacheFile).isSymbolicLink()) return null;
    fd = openSync(cacheFile, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > 4096 || (process.getuid && st.uid !== process.getuid())) return null;
    const c = JSON.parse(readFileSync(fd, 'utf8')), l = c.latest;
    const fresh = Number.isFinite(c.checkedAt) && c.checkedAt <= now && now - c.checkedAt < DAY;
    // The url is printed: printable ASCII with no space, so no line break, escape sequence or sentence rides along.
    const shaped = plainVersion(l?.version) && typeof l.url === 'string' && /^[\x21-\x7e]{1,512}$/.test(l.url) && (!bundled || plainVersion(l.eidolon));
    return fresh && shaped ? l : null;
  } catch { return null; } finally { if (fd !== undefined) closeSync(fd); }
}

// Like with like. `current` says which stream is compared: with `bundled` it is an Eidolon version and is compared with
// the Eidolon version the release bundles (this skill's own check); without it, it is a Hearth version and is compared
// with the Hearth tag (the Hearth doors, which read latest as the Hearth version to fetch).
export async function checkForUpdate({ current, bundled = false, fetch: f, url, timeoutMs, cacheFile = process.env.EIDOLON_UPDATE_CACHE || defaultCacheFile(), force = false, now = Date.now(), env = process.env } = {}) {
  if (env.EIDOLON_UPDATE_CHECK === '0') return { skipped: 'EIDOLON_UPDATE_CHECK=0', current };
  if (!current) return { skipped: 'installed version unknown', current };
  let latest = force || !cacheFile ? null : readCache(cacheFile, now, bundled);
  if (!latest) {
    try {
      latest = await latestRelease({ fetch: f, url, timeoutMs });
      if (bundled) latest.eidolon = await bundledVersion(latest.tag, { fetch: f, url, timeoutMs });
    } catch (e) { return { skipped: 'no answer from GitHub: ' + (e?.message || e), current }; }
    // A new file renamed into place: a link or a FIFO at the cache path is replaced, never written through.
    const stage = cacheFile && cacheFile + '.' + randomUUID() + '.tmp';
    if (stage) {
      try { mkdirSync(dirname(cacheFile), { recursive: true }); writeFileSync(stage, JSON.stringify({ checkedAt: now, latest }), { flag: 'wx' }); renameSync(stage, cacheFile); }
      catch {} finally { try { rmSync(stage, { force: true }); } catch {} }
    }
  }
  if (!bundled) return { current, latest: latest.version, url: latest.url, newer: isNewer(latest.version, current) };
  return { current, latest: latest.eidolon, hearth: latest.version, url: latest.url, newer: isNewer(latest.eidolon, current) };
}

export function describe(result) {
  if (result.skipped) return 'Update check skipped: ' + result.skipped;
  if (!result.newer) return `Eidolon is up to date (v${result.current}).`;
  return result.hearth
    ? `UPDATE AVAILABLE: Eidolon v${result.latest} in Hearth v${result.hearth} (installed Eidolon v${result.current}). Release: ${result.url}`
    : `UPDATE AVAILABLE: Hearth v${result.latest} (installed v${result.current}). Release: ${result.url}`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const result = await checkForUpdate({ current: installedVersion(), bundled: true, force: args.includes('--force') });
  console.log(args.includes('--json') ? JSON.stringify(result) : describe(result));
}
