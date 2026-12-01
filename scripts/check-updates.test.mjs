// The update check is advisory: one GET to the Hearth releases API, and for this skill's own check a second GET for the
// Eidolon changelog that release bundles, at most once a day, never a throw, never a block. These tests inject fetch,
// point the CLI at a local server, and keep the cache in a temp dir.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { parseVersion, isNewer, installedVersion, latestRelease, bundledVersion, checkForUpdate, describe, RELEASE_API } from './check-updates.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const script = join(root, 'scripts', 'check-updates.mjs');
const BUNDLED = 'https://api.github.com/repos/eidolonofficial/Hearth/contents/skills/eidolon/CHANGELOG.md?ref=';
// The local server lives in this process, so the CLI runs asynchronously; a blocking spawn would starve it.
function run(args, env) {
  return new Promise(ok => {
    const p = spawn(process.execPath, [script, ...args], { env });
    let stdout = '', stderr = '';
    p.stdout.on('data', d => { stdout += d; });
    p.stderr.on('data', d => { stderr += d; });
    p.on('close', status => ok({ status, stdout, stderr }));
  });
}
function temp(t) { const p = mkdtempSync(join(tmpdir(), 'eidolon-update-')); t.after(() => rmSync(p, { recursive: true, force: true })); return p; }
const changelog = version => `# Changelog\n\n## Unreleased\n\ntext\n\n## v${version} (2026-12-01)\n\ntext\n\n## v0.0.1 (2026-01-01)\n`;
function fakeFetch(status, body) {
  const calls = [];
  const f = async (url, init) => { calls.push({ url, init }); return { ok: status === 200, status, json: async () => body, text: async () => body }; };
  f.calls = calls;
  return f;
}
// A fake GitHub: the latest Hearth release, then the Eidolon changelog that release bundles. `second` replaces the
// answer to the second request.
function fakeHearth(hearthTag, eidolonVersion, second) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, init });
    if (!String(url).includes('/contents/')) return { ok: true, status: 200, json: async () => ({ tag_name: hearthTag, html_url: 'u' }) };
    return second ? second() : { ok: true, status: 200, text: async () => changelog(eidolonVersion) };
  };
  f.calls = calls;
  return f;
}
// A local GitHub: /latest answers with the release, /contents/... with the changelog text (null: 404).
function serve(t, release, text, seen = []) {
  return new Promise(ok => {
    const server = createServer((req, res) => {
      seen.push(req.url);
      if (!req.url.startsWith('/contents/')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(release)); }
      else if (text === null) { res.writeHead(404, { 'content-type': 'application/json' }); res.end('{}'); }
      else { res.writeHead(200, { 'content-type': 'text/plain' }); res.end(text); }
    });
    server.listen(0, '127.0.0.1', () => ok('http://127.0.0.1:' + server.address().port + '/latest'));
    t.after(() => server.close());
  });
}

test('versions parse from tags and compare numerically', () => {
  assert.deepEqual(parseVersion('v0.1.10'), [0, 1, 10]);
  assert.deepEqual(parseVersion('Hearth 2.0.0'), [2, 0, 0]);
  assert.equal(parseVersion('main'), null);
  assert.equal(isNewer('v0.1.10', '0.1.9'), true);
  assert.equal(isNewer('v0.1.1', '0.1.1'), false);
  assert.equal(isNewer('v0.0.9', '0.1.0'), false);
  assert.equal(isNewer('nonsense', '0.1.0'), false);
  assert.equal(isNewer('v1.0.0', null), false);
});

test('the installed version is the first release heading of the skill changelog', t => {
  const dir = temp(t);
  writeFileSync(join(dir, 'CHANGELOG.md'), '# Changelog\n\n## Unreleased\n\ntext\n\n## v0.1.1 (2026-10-14)\n\n## v0.1.0 (2026-10-13)\n');
  assert.equal(installedVersion(dir), '0.1.1');
  assert.equal(installedVersion(join(dir, 'missing')), null);
  assert.match(installedVersion(), /^\d+\.\d+\.\d+$/, 'the repo changelog itself');
});

test('latestRelease reads the tag and page from the GitHub answer and sends a user agent', async () => {
  const f = fakeFetch(200, { tag_name: 'v0.2.0', html_url: 'https://github.com/eidolonofficial/Hearth/releases/tag/v0.2.0' });
  const r = await latestRelease({ fetch: f });
  assert.deepEqual(r, { tag: 'v0.2.0', version: '0.2.0', url: 'https://github.com/eidolonofficial/Hearth/releases/tag/v0.2.0' });
  assert.equal(f.calls[0].url, RELEASE_API);
  assert.equal(f.calls[0].init.headers['User-Agent'], 'eidolon-update-check');
  assert.ok(f.calls[0].init.signal instanceof AbortSignal);
  await assert.rejects(latestRelease({ fetch: fakeFetch(404, {}) }), /HTTP 404/);
  await assert.rejects(latestRelease({ fetch: fakeFetch(200, { tag_name: 'latest' }) }), /no version/);
});

// Without `bundled` the caller's version is a Hearth version (the Hearth doors pass their own) and the Hearth tag answers.
test('checkForUpdate reports newer, equal, opt-out, unknown and offline without throwing', async t => {
  const dir = temp(t), cacheFile = join(dir, 'cache.json');
  const one = fakeFetch(200, { tag_name: 'v0.1.2', html_url: 'u' });
  const newer = await checkForUpdate({ current: '0.1.1', fetch: one, cacheFile, env: {} });
  assert.deepEqual(newer, { current: '0.1.1', latest: '0.1.2', url: 'u', newer: true });
  assert.deepEqual(one.calls.map(c => c.url), [RELEASE_API], 'one request: the tag is the answer, no bundle is read');
  assert.match(describe(newer), /^UPDATE AVAILABLE: Hearth v0\.1\.2 \(installed v0\.1\.1\)\. Release: u$/);
  const same = await checkForUpdate({ current: '0.1.2', fetch: fakeFetch(200, { tag_name: 'v0.1.2', html_url: 'u' }), cacheFile: join(dir, 'c2.json'), env: {} });
  assert.equal(same.newer, false);
  assert.equal(describe(same), 'Eidolon is up to date (v0.1.2).');
  const off = await checkForUpdate({ current: '0.1.1', fetch: () => { throw Error('must not be called'); }, cacheFile: join(dir, 'c3.json'), env: { EIDOLON_UPDATE_CHECK: '0' } });
  assert.equal(off.skipped, 'EIDOLON_UPDATE_CHECK=0');
  const unknown = await checkForUpdate({ current: null, fetch: () => { throw Error('must not be called'); }, cacheFile: join(dir, 'c4.json'), env: {} });
  assert.equal(unknown.skipped, 'installed version unknown');
  const offline = await checkForUpdate({ current: '0.1.1', fetch: async () => { throw Error('ECONNREFUSED'); }, cacheFile: join(dir, 'c5.json'), env: {} });
  assert.match(offline.skipped, /no answer from GitHub: ECONNREFUSED/);
  assert.equal(existsSync(join(dir, 'c5.json')), false, 'a failed check is not cached');
  // Switched off, the bundled check asks the network nothing either.
  const offBundled = await checkForUpdate({ current: '0.1.1', bundled: true, fetch: () => { throw Error('must not be called'); }, cacheFile: join(dir, 'c6.json'), env: { EIDOLON_UPDATE_CHECK: '0' } });
  assert.equal(offBundled.skipped, 'EIDOLON_UPDATE_CHECK=0');
});

test('a fresh cache answers for a day; a stale one and --force ask again', async t => {
  const dir = temp(t), cacheFile = join(dir, 'cache.json');
  const first = fakeFetch(200, { tag_name: 'v0.1.2', html_url: 'u' });
  await checkForUpdate({ current: '0.1.1', fetch: first, cacheFile, env: {}, now: 1000 });
  assert.equal(JSON.parse(readFileSync(cacheFile, 'utf8')).latest.version, '0.1.2');
  const second = fakeFetch(200, { tag_name: 'v0.1.3', html_url: 'u3' });
  const cached = await checkForUpdate({ current: '0.1.1', fetch: second, cacheFile, env: {}, now: 1000 + 23 * 3600 * 1000 });
  assert.equal(cached.latest, '0.1.2');
  assert.equal(second.calls.length, 0);
  const stale = await checkForUpdate({ current: '0.1.1', fetch: second, cacheFile, env: {}, now: 1000 + 25 * 3600 * 1000 });
  assert.equal(stale.latest, '0.1.3');
  const forced = await checkForUpdate({ current: '0.1.1', fetch: fakeFetch(200, { tag_name: 'v0.1.4', html_url: 'u4' }), cacheFile, env: {}, now: 1000 + 25 * 3600 * 1000, force: true });
  assert.equal(forced.latest, '0.1.4');
});

test('bundledVersion reads the first release heading of skills/eidolon/CHANGELOG.md at the release tag', async () => {
  const f = fakeFetch(200, changelog('0.1.4'));
  assert.equal(await bundledVersion('v0.1.3', { fetch: f }), '0.1.4');
  assert.equal(f.calls[0].url, BUNDLED + 'v0.1.3', 'the contents path beside the releases path, at the tag');
  assert.equal(f.calls[0].init.headers['User-Agent'], 'eidolon-update-check');
  assert.equal(f.calls[0].init.headers.Accept, 'application/vnd.github.raw+json', 'the file itself, not a JSON envelope');
  assert.ok(f.calls[0].init.signal instanceof AbortSignal);
  // A mirror or a test server names one URL; the changelog is read from the contents path beside it.
  const local = fakeFetch(200, changelog('2.0.0'));
  await bundledVersion('v1.0.0', { fetch: local, url: 'http://127.0.0.1:9/latest' });
  assert.equal(local.calls[0].url, 'http://127.0.0.1:9/contents/skills/eidolon/CHANGELOG.md?ref=v1.0.0');
  // The tag is data from the network: it goes into the query as one encoded value.
  const odd = fakeFetch(200, changelog('2.0.0'));
  await bundledVersion('v1.0.0&ref=main#x', { fetch: odd });
  assert.equal(odd.calls[0].url, BUNDLED + 'v1.0.0%26ref%3Dmain%23x');
  await assert.rejects(bundledVersion('v0.1.3', { fetch: fakeFetch(404, '') }), /HTTP 404/);
  await assert.rejects(bundledVersion('v0.1.3', { fetch: fakeFetch(200, '# Changelog\n\nno release yet\n') }), /no version/);
});

// With `bundled` the caller's version is an Eidolon version, as this skill's own check passes. Hearth and Eidolon number
// their releases separately, so the Hearth tag only says where to look.
test('with bundled, checkForUpdate compares the Eidolon version that the latest Hearth release bundles with the installed Eidolon version', async t => {
  const dir = temp(t);
  // Hearth v0.1.3 bundles Eidolon v0.1.4: an update for an installed v0.1.3, although the two numbers on the tags are equal.
  const ahead = fakeHearth('v0.1.3', '0.1.4');
  const newer = await checkForUpdate({ current: '0.1.3', bundled: true, fetch: ahead, cacheFile: join(dir, 'c1.json'), env: {} });
  assert.deepEqual(newer, { current: '0.1.3', latest: '0.1.4', hearth: '0.1.3', url: 'u', newer: true });
  assert.equal(describe(newer), 'UPDATE AVAILABLE: Eidolon v0.1.4 in Hearth v0.1.3 (installed Eidolon v0.1.3). Release: u');
  assert.deepEqual(ahead.calls.map(c => c.url), [RELEASE_API, BUNDLED + 'v0.1.3']);
  // Hearth v0.1.2 bundles Eidolon v0.1.3: nothing new for an installed v0.1.3.
  const same = await checkForUpdate({ current: '0.1.3', bundled: true, fetch: fakeHearth('v0.1.2', '0.1.3'), cacheFile: join(dir, 'c2.json'), env: {} });
  assert.deepEqual(same, { current: '0.1.3', latest: '0.1.3', hearth: '0.1.2', url: 'u', newer: false });
  assert.equal(describe(same), 'Eidolon is up to date (v0.1.3).');
  // A Hearth tag far ahead of the installed number is not an update when the bundle is not.
  const tagOnly = await checkForUpdate({ current: '0.1.3', bundled: true, fetch: fakeHearth('v9.0.0', '0.1.3'), cacheFile: join(dir, 'c3.json'), env: {} });
  assert.equal(tagOnly.newer, false);
  assert.equal(describe(tagOnly), 'Eidolon is up to date (v0.1.3).');
});

test('with bundled, a failed second request reports no update, and the failure is not cached', async t => {
  const dir = temp(t), cacheFile = join(dir, 'cache.json');
  for (const [label, second, reason] of [
    ['HTTP 404', () => ({ ok: false, status: 404, text: async () => '' }), /^no answer from GitHub: HTTP 404$/],
    ['a refused connection', () => { throw Error('ECONNREFUSED'); }, /^no answer from GitHub: ECONNREFUSED$/],
    ['a changelog with no release heading', () => ({ ok: true, status: 200, text: async () => '# Changelog\n' }), /^no answer from GitHub: no version/],
  ]) {
    const f = fakeHearth('v9.0.0', '9.0.0', second);
    const r = await checkForUpdate({ current: '0.1.3', bundled: true, fetch: f, cacheFile, env: {} });
    assert.match(r.skipped, reason, label);
    assert.equal(r.newer, undefined, label + ': no update is claimed');
    assert.match(describe(r), /^Update check skipped: no answer from GitHub: /, label);
    assert.equal(f.calls.length, 2, label + ': it was the second request that failed');
    assert.equal(existsSync(cacheFile), false, label + ': a failed check is not cached');
  }
});

test('with bundled, the cache answers for a day, and only an entry that holds a plain bundled version is trusted', async t => {
  const dir = temp(t), cacheFile = join(dir, 'cache.json');
  await checkForUpdate({ current: '0.1.1', bundled: true, fetch: fakeHearth('v0.1.2', '0.1.3'), cacheFile, env: {}, now: 1000 });
  assert.deepEqual(JSON.parse(readFileSync(cacheFile, 'utf8')).latest, { tag: 'v0.1.2', version: '0.1.2', url: 'u', eidolon: '0.1.3' });
  const second = fakeHearth('v0.1.3', '0.1.4');
  const cached = await checkForUpdate({ current: '0.1.1', bundled: true, fetch: second, cacheFile, env: {}, now: 1000 + 23 * 3600 * 1000 });
  assert.deepEqual(cached, { current: '0.1.1', latest: '0.1.3', hearth: '0.1.2', url: 'u', newer: true });
  assert.equal(second.calls.length, 0);
  // The same entry answers a caller that compares the Hearth tag (a Hearth door): the two share one cache file.
  const door = await checkForUpdate({ current: '0.1.1', fetch: second, cacheFile, env: {}, now: 1000 + 23 * 3600 * 1000 });
  assert.deepEqual(door, { current: '0.1.1', latest: '0.1.2', url: 'u', newer: true });
  assert.equal(second.calls.length, 0);
  const stale = await checkForUpdate({ current: '0.1.1', bundled: true, fetch: second, cacheFile, env: {}, now: 1000 + 25 * 3600 * 1000 });
  assert.equal(stale.latest, '0.1.4');
  // An entry written by a caller that compared the Hearth tag holds no bundled version. It is asked again, not trusted.
  writeFileSync(cacheFile, JSON.stringify({ checkedAt: 5000, latest: { tag: 'v9.9.9', version: '9.9.9', url: 'old' } }));
  const again = fakeHearth('v0.1.2', '0.1.3');
  const fresh = await checkForUpdate({ current: '0.1.3', bundled: true, fetch: again, cacheFile, env: {}, now: 6000 });
  assert.equal(fresh.newer, false);
  assert.equal(again.calls.length, 2);
  // The cache file sits in a shared temp folder and its bundled version is printed, so only a plain version number is taken from it.
  writeFileSync(cacheFile, JSON.stringify({ checkedAt: 7000, latest: { tag: 'v9.9.9', version: '9.9.9', url: 'old', eidolon: '9.9.9 and a line of text' } }));
  const strict = fakeHearth('v0.1.2', '0.1.3');
  const checked = await checkForUpdate({ current: '0.1.3', bundled: true, fetch: strict, cacheFile, env: {}, now: 8000 });
  assert.deepEqual(checked, { current: '0.1.3', latest: '0.1.3', hearth: '0.1.2', url: 'u', newer: false });
  assert.equal(strict.calls.length, 2);
});

test('the CLI prints one line, exits 0, and stays quiet about a server that does not answer', async t => {
  const dir = temp(t), seen = [];
  const url = await serve(t, { tag_name: 'v98.0.0', html_url: 'https://example.invalid/r' }, changelog('99.0.0'), seen);
  const env = { ...process.env, EIDOLON_RELEASE_API: url, EIDOLON_UPDATE_CACHE: join(dir, 'cache.json') };
  delete env.EIDOLON_UPDATE_CHECK;
  let r = await run([], env);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^UPDATE AVAILABLE: Eidolon v99\.0\.0 in Hearth v98\.0\.0 \(installed Eidolon v\d+\.\d+\.\d+\)\. Release: https:\/\/example\.invalid\/r\n$/);
  assert.deepEqual(seen, ['/latest', '/contents/skills/eidolon/CHANGELOG.md?ref=v98.0.0'], 'two requests, the second at the release tag');
  r = await run(['--json'], env);
  assert.equal(JSON.parse(r.stdout).newer, true);
  assert.equal(seen.length, 2, 'the second run is answered from the cache');
  // A Hearth tag far ahead with the installed Eidolon in its bundle is not an update: the CLI compares Eidolon with Eidolon.
  const current = await serve(t, { tag_name: 'v98.0.0', html_url: 'https://example.invalid/r' }, changelog(installedVersion()));
  r = await run(['--force'], { ...env, EIDOLON_RELEASE_API: current, EIDOLON_UPDATE_CACHE: join(dir, 'c1.json') });
  assert.equal(r.stdout, 'Eidolon is up to date (v' + installedVersion() + ').\n');
  // A closed port: the check reports a skip on stdout and nothing on stderr.
  r = await run(['--force'], { ...env, EIDOLON_RELEASE_API: 'http://127.0.0.1:9/latest', EIDOLON_UPDATE_CACHE: join(dir, 'c2.json') });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^Update check skipped: no answer from GitHub: /);
  assert.equal(r.stderr, '');
  // A release whose bundle cannot be read: the same quiet skip, and no update is claimed.
  const bare = await serve(t, { tag_name: 'v98.0.0', html_url: 'https://example.invalid/r' }, null);
  r = await run(['--force'], { ...env, EIDOLON_RELEASE_API: bare, EIDOLON_UPDATE_CACHE: join(dir, 'c3.json') });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, 'Update check skipped: no answer from GitHub: HTTP 404\n');
  assert.equal(r.stderr, '');
  r = await run([], { ...env, EIDOLON_UPDATE_CHECK: '0' });
  assert.equal(r.stdout, 'Update check skipped: EIDOLON_UPDATE_CHECK=0\n');
});
