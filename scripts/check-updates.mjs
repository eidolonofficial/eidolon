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
// GitHub API lays the two out; EIDOLON_UPDATE_CACHE replaces the cache file (default: the OS temp dir).
// The two requests carry no data beyond a fixed user agent. Nothing is written except the cache file.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

export const RELEASE_API = 'https://api.github.com/repos/eidolonofficial/Hearth/releases/latest';
export const RELEASES_PAGE = 'https://github.com/eidolonofficial/Hearth/releases';
const DAY = 24 * 60 * 60 * 1000;

export function parseVersion(text) {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(text ?? ''));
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

// Like with like. `current` says which stream is compared: with `bundled` it is an Eidolon version and is compared with
// the Eidolon version the release bundles (this skill's own check); without it, it is a Hearth version and is compared
// with the Hearth tag (the Hearth doors, which read latest as the Hearth version to fetch).
export async function checkForUpdate({ current, bundled = false, fetch: f, url, timeoutMs, cacheFile = process.env.EIDOLON_UPDATE_CACHE || join(tmpdir(), 'eidolon-update-check.json'), force = false, now = Date.now(), env = process.env } = {}) {
  if (env.EIDOLON_UPDATE_CHECK === '0') return { skipped: 'EIDOLON_UPDATE_CHECK=0', current };
  if (!current) return { skipped: 'installed version unknown', current };
  let latest = null;
  if (!force) {
    // The two callers share one cache file. An entry with no bundled version was written for the Hearth tag, so the
    // bundled check asks again. The bundled version is printed and the file sits in a shared temp folder, so only a
    // plain version number is taken from it.
    try { const c = JSON.parse(readFileSync(cacheFile, 'utf8')); if (now - c.checkedAt < DAY && c.latest?.version && (!bundled || /^\d+\.\d+\.\d+$/.test(c.latest.eidolon))) latest = c.latest; } catch {}
  }
  if (!latest) {
    try {
      latest = await latestRelease({ fetch: f, url, timeoutMs });
      if (bundled) latest.eidolon = await bundledVersion(latest.tag, { fetch: f, url, timeoutMs });
    } catch (e) { return { skipped: 'no answer from GitHub: ' + (e?.message || e), current }; }
    try { mkdirSync(dirname(cacheFile), { recursive: true }); writeFileSync(cacheFile, JSON.stringify({ checkedAt: now, latest })); } catch {}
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
