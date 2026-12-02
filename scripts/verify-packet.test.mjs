// scripts/verify-packet.test.mjs
// Test-first for verify-packet: the manifest is reconstructable (same inputs, same
// hash) and tamper-evident (different content, different hash), so a cold session can
// trust a packet it reads. The diff carries a build's new files without touching the
// project, and check mode catches a packet that no longer matches its manifest.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildManifest, checkPacket } from "./verify-packet.mjs";

const script = resolve(dirname(fileURLToPath(import.meta.url)), "verify-packet.mjs");
const tmp = (t) => { const p = realpathSync.native(mkdtempSync(join(tmpdir(), "verify-packet-test-"))); t.after(() => rmSync(p, { recursive: true, force: true })); return p; };
const git = (cwd, ...args) => { const r = spawnSync("git", args, { cwd, encoding: "utf8" }); assert.equal(r.status, 0, "git " + args.join(" ") + ": " + r.stderr); return r.stdout; };
const put = (root, name, text) => { mkdirSync(dirname(join(root, name)), { recursive: true }); writeFileSync(join(root, name), text); };
const cli = (cwd, ...args) => spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8" });

test("buildManifest lists files, carries base_sha, and hashes content", () => {
  const files = [{ name: "diff.patch", content: "X" }, { name: "spec.md", content: "S" }];
  const a = buildManifest("base1", files);
  const b = buildManifest("base1", [{ name: "diff.patch", content: "X" }, { name: "spec.md", content: "S" }]);
  const c = buildManifest("base1", [{ name: "diff.patch", content: "Y" }, { name: "spec.md", content: "S" }]);
  assert.deepEqual(a.files, ["diff.patch", "spec.md"], "manifest lists the packet files");
  assert.equal(a.base_sha, "base1", "manifest carries the base sha");
  assert.equal(a.content_hash, b.content_hash, "same inputs -> same hash (reconstructable)");
  assert.notEqual(a.content_hash, c.content_hash, "different content -> different hash (tamper-evident)");
});

test("content_hash keeps the documented recipe: SHA-256 over name, NUL, content, NUL in listed order", () => {
  const h = createHash("sha256").update("a.md\0AAA\0b.md\0BBB\0").digest("hex");
  assert.equal(buildManifest("x", [{ name: "a.md", content: "AAA" }, { name: "b.md", content: "BBB" }]).content_hash, h);
});

// A project with one tracked file, an ignore rule, then a build's worth of changes.
function project(t) {
  const root = tmp(t), work = join(root, "project");
  mkdirSync(work);
  git(work, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "t"], ["user.email", "t@example.invalid"], ["commit.gpgsign", "false"], ["core.autocrlf", "false"]]) git(work, "config", k, v);
  put(work, ".gitignore", "*.log\n");
  put(work, "src/a.txt", "one\n");
  git(work, "add", "-A"); git(work, "commit", "-q", "-m", "base");
  put(work, "src/a.txt", "one\ntwo\n");          // tracked, changed
  put(work, "src/new file.txt", "brand new\n");  // untracked, not ignored
  put(work, "src/[id].txt", "a name with glob characters\n");  // untracked, not ignored
  put(work, "debug.log", "noise\n");             // untracked, ignored
  put(work, "spec.md", "# spec\n");
  return { root, work };
}

test("the diff holds a tracked change and an untracked new file, and leaves out an ignored file", (t) => {
  const { root, work } = project(t), out = join(root, "packet");
  const r = cli(work, "--base", "HEAD", "--spec", "spec.md", "--out", out);
  assert.equal(r.status, 0, r.stderr);
  const diff = readFileSync(join(out, "diff.patch"), "utf8");
  assert.match(diff, /^diff --git a\/src\/a\.txt b\/src\/a\.txt$/m, "tracked change");
  assert.match(diff, /^diff --git a\/src\/new file\.txt b\/src\/new file\.txt$/m, "untracked new file");
  assert.match(diff, /^\+brand new$/m, "its content, not only its name");
  assert.match(diff, /^diff --git a\/src\/\[id\]\.txt b\/src\/\[id\]\.txt$/m, "a file name with glob characters is taken literally");
  assert.doesNotMatch(diff, /debug\.log/, "ignored file");
  assert.equal(checkPacket(out).length, 0, "the packet it wrote matches its own manifest");
});

test("assembling a packet leaves the project's index and working tree as they were", (t) => {
  const { root, work } = project(t), index = join(work, ".git", "index");
  const before = { status: git(work, "status", "--porcelain=v1", "-uall"), index: readFileSync(index) };
  const files = () => readdirSync(work, { recursive: true }).filter((f) => !String(f).startsWith(".git")).sort();
  const treeBefore = files();
  assert.equal(cli(work, "--base", "HEAD", "--spec", "spec.md", "--out", join(root, "packet")).status, 0);
  assert.equal(git(work, "status", "--porcelain=v1", "-uall"), before.status, "git status is the same");
  assert.ok(readFileSync(index).equals(before.index), "the index file is byte for byte the same");
  assert.deepEqual(files(), treeBefore, "no file added or removed in the project");
  assert.match(before.status, /\?\? "src\/new file\.txt"/, "the new file is still untracked, not marked intent-to-add");
});

test("a packet folder inside the project, not ignored, is not part of its own diff", (t) => {
  const { work } = project(t);
  assert.equal(cli(work, "--base", "HEAD", "--spec", "spec.md", "--out", "packet").status, 0);
  assert.equal(cli(work, "--base", "HEAD", "--spec", "spec.md", "--out", "packet").status, 0, "a second assembly into the same folder");
  assert.doesNotMatch(readFileSync(join(work, "packet", "diff.patch"), "utf8"), /packet\//);
});

test("--help prints the usage and an unknown option is refused, and neither writes a packet", (t) => {
  const { work } = project(t);
  const help = cli(work, "--help");
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /usage: .*--base <ref> --spec <path>/);
  const bogus = cli(work, "--base", "HEAD", "--spec", "spec.md", "--bogus");
  assert.equal(bogus.status, 1);
  assert.match(bogus.stderr, /unknown option: --bogus/);
  const bare = cli(work, "--base", "HEAD", "--spec");
  assert.equal(bare.status, 1, "an option with no value");
  assert.match(bare.stderr, /--spec needs a value/);
  assert.equal(existsSync(join(work, "verify-packet")), false, "no packet folder was written");
});

test("a missing or mistyped spec, or a mistyped rubric, is refused and writes nothing", (t) => {
  const { work } = project(t);
  for (const args of [["--base", "HEAD", "--out", "p"], ["--base", "HEAD", "--spec", "nope.md", "--out", "p"],
    ["--base", "HEAD", "--spec", "spec.md", "--rubric", "nope.md", "--out", "p"]]) {
    const r = cli(work, ...args);
    assert.equal(r.status, 1, args.join(" "));
    assert.match(r.stderr, /FAIL {2}--(spec|rubric) /, args.join(" "));
    assert.equal(existsSync(join(work, "p")), false, "no packet for " + args.join(" "));
  }
});

// Check mode.
function packet(t) {
  const dir = join(tmp(t), "packet");
  const files = [{ name: "diff.patch", content: "diff\n" }, { name: "spec.md", content: "spec\n" }, { name: "rubric.md", content: "rubric\n" }];
  for (const f of files) put(dir, f.name, f.content);
  put(dir, "manifest.json", JSON.stringify(buildManifest("abc123", files), null, 2));
  return dir;
}

test("check mode accepts an intact packet, and one that also holds verdict.md", (t) => {
  const dir = packet(t);
  assert.deepEqual(checkPacket(dir), []);
  put(dir, "verdict.md", "VERDICT: PASS\n");
  assert.deepEqual(checkPacket(dir), []);
  const r = cli(dir, "--check", dir);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^PASS/);
});

test("check mode catches a tampered file and names it", (t) => {
  const dir = packet(t);
  writeFileSync(join(dir, "spec.md"), "spec, quietly edited\n");
  assert.deepEqual(checkPacket(dir), ["changed: spec.md"]);
  const r = cli(dir, "--check", dir);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /changed: spec\.md/);
});

test("check mode catches a missing file and an extra file", (t) => {
  const dir = packet(t);
  rmSync(join(dir, "rubric.md"));
  put(dir, "notes.md", "not in the manifest\n");
  assert.deepEqual(checkPacket(dir).sort(), ["extra: notes.md", "missing: rubric.md"]);
  const r = cli(dir, "--check", dir);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /missing: rubric\.md/);
  assert.match(r.stderr, /extra: notes\.md/);
});

test("check mode still verifies a packet whose manifest has no per-file hashes, by content_hash", (t) => {
  const dir = packet(t);
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  delete manifest.file_hashes;
  put(dir, "manifest.json", JSON.stringify(manifest));
  assert.deepEqual(checkPacket(dir), []);
  writeFileSync(join(dir, "diff.patch"), "other\n");
  assert.deepEqual(checkPacket(dir), ["content_hash differs from the manifest"]);
});

test("check mode refuses a manifest that names a file outside the folder, and a folder with no manifest", (t) => {
  const dir = packet(t);
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  manifest.files.push("../escape.md");
  put(dir, "manifest.json", JSON.stringify(manifest));
  assert.match(checkPacket(dir).join("\n"), /bad file name in manifest/);
  const empty = tmp(t);
  assert.match(checkPacket(empty)[0], /^manifest\.json:/);
  assert.equal(cli(empty, "--check", empty).status, 1);
  assert.ok(!existsSync(join(dir, "..", "escape.md")));
});
