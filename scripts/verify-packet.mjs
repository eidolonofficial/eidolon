// scripts/verify-packet.mjs
//
// Assembles a self-contained cold-context verify packet: the diff, the spec, the
// rubric, and a manifest (base SHA + file list + content hash). A separate session
// (cross-session) or a fresh subagent verifies from this packet alone, with no
// conversation inheritance (references/cross-session.md). Node built-ins only.
//
//   node scripts/verify-packet.mjs --base <ref> --spec <path> [--rubric <path>] [--out <dir>]
//   node scripts/verify-packet.mjs --check <packet dir>

import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { trustedExe } from "../hooks/trusted-exe.mjs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve } from "node:path";

const sha256 = (s) => createHash("sha256").update(s).digest("hex");

// pure: a reconstructable, tamper-evident manifest for the packet contents.
// file_hashes names a changed file in check mode; files and content_hash keep the documented recipe.
export function buildManifest(baseSha, files) {
  const h = createHash("sha256");
  for (const f of files) h.update(f.name + "\0" + f.content + "\0");
  return {
    purpose: "cold-context verify packet",
    base_sha: baseSha,
    files: files.map((f) => f.name),
    file_hashes: Object.fromEntries(files.map((f) => [f.name, sha256(f.content)])),
    content_hash: h.digest("hex"),
  };
}

// Check mode: a packet folder against its own manifest.json. Returns what differs; [] means intact.
// shortcut: the manifest is the root of trust, so a packet whose files and manifest were both rewritten
// passes; rebuild the packet and compare content_hash for that (references/cross-session.md).
export function checkPacket(dir) {
  let manifest;
  try { manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")); }
  catch (e) { return ["manifest.json: " + e.message]; }
  if (!Array.isArray(manifest.files)) return ["manifest.json: no files list"];
  const bad = [], files = [];
  for (const name of manifest.files) {
    if (typeof name !== "string" || name !== basename(name)) { bad.push("bad file name in manifest: " + JSON.stringify(name)); continue; }
    if (!existsSync(join(dir, name))) { bad.push("missing: " + name); continue; }
    const content = readFileSync(join(dir, name), "utf8");
    files.push({ name, content });
    const want = manifest.file_hashes?.[name];
    if (want && want !== sha256(content)) bad.push("changed: " + name);
  }
  for (const name of readdirSync(dir)) {
    if (!manifest.files.includes(name) && name !== "manifest.json" && name !== "verdict.md") bad.push("extra: " + name);
  }
  if (!bad.length && buildManifest(manifest.base_sha, files).content_hash !== manifest.content_hash) bad.push("content_hash differs from the manifest");
  return bad;
}

// The change since base: tracked changes plus every untracked file that is not ignored (a build adds files).
// Everything runs on a throwaway copy of the index, so the project's index and working tree are never written.
export function diffSinceBase(base, { cwd = process.cwd(), out } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "verify-packet-"));
  try {
    const index = join(dir, "index");
    const run = (args, input) => execFileSync(trustedExe("git"), args, {
      cwd, input, encoding: "utf8", maxBuffer: 1 << 30, env: { ...process.env, GIT_INDEX_FILE: index },
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "ignore"],
    });
    copyFileSync(resolve(cwd, execFileSync(trustedExe("git"), ["rev-parse", "--git-path", "index"], { cwd, encoding: "utf8" }).trim()), index);
    // The packet folder itself, when it sits inside the project and is not ignored, is not part of the change.
    const skip = out && resolve(cwd, out);
    const fresh = run(["ls-files", "--others", "--exclude-standard", "-z"]).split("\0")
      .filter((f) => f && !f.endsWith("/") && !(skip && !relative(skip, resolve(cwd, f)).startsWith("..")));
    // literal: a file named [id].js or a*b is a name, not a glob
    if (fresh.length) run(["--literal-pathspecs", "add", "-N", "--pathspec-from-file=-", "--pathspec-file-nul"], fresh.join("\0"));
    return run(["diff", base, "--"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const DEFAULT_RUBRIC = [
  "# Verify rubric (cold-context)",
  "",
  "Re-derive the verdict from this packet alone. For each item: PASS or RED with file:line.",
  "1. SECURITY: no argv or input reaches a shell or an unconfined path; no secret staged.",
  "2. FUNCTIONAL: the change meets the spec's acceptance criteria.",
  "3. ENCODING: ASCII source, no em or en dash (U+2014 / U+2013).",
  "4. SPEC CONFORMANCE: the change matches the spec; no drift, no over-claim.",
  "End with one line: VERDICT: PASS, or VERDICT: RED with the failing item numbers.",
  "",
].join("\n");

// CLI (only when this module is the entry point, never when imported).
const invokedDirectly = process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("verify-packet.mjs");
if (invokedDirectly) {
  const USAGE = "usage: node scripts/verify-packet.mjs --base <ref> --spec <path> [--rubric <path>] [--out <dir>]\n" +
    "       node scripts/verify-packet.mjs --check <packet dir>";
  const argv = process.argv.slice(2);
  if (argv.includes("--help") || argv.includes("-h")) { console.log(USAGE); process.exit(0); }
  // Every option takes a value; anything else is refused before a file is written.
  for (let i = 0; i < argv.length; i += 2) {
    if (!["--base", "--spec", "--rubric", "--out", "--check"].includes(argv[i])) { console.error("FAIL  unknown option: " + argv[i] + "\n" + USAGE); process.exit(1); }
    if (argv[i + 1] === undefined || /^-/.test(argv[i + 1])) { console.error("FAIL  " + argv[i] + " needs a value\n" + USAGE); process.exit(1); }
  }
  const arg = (flag) => { const i = argv.indexOf(flag); return i !== -1 ? argv[i + 1] : undefined; };
  const checkDir = arg("--check");
  if (process.argv.includes("--check")) {
    if (!checkDir || /^-/.test(checkDir)) { console.error("FAIL  --check needs a packet folder"); process.exit(1); }
    const bad = checkPacket(checkDir);
    if (bad.length) { console.error("FAIL  packet " + checkDir + " differs from its manifest:\n  " + bad.join("\n  ")); process.exit(1); }
    console.log("PASS  packet " + checkDir + " matches its manifest.");
    process.exit(0);
  }
  const base = arg("--base") || "HEAD";
  const specPath = arg("--spec");
  const rubricPath = arg("--rubric");
  const out = arg("--out") || "verify-packet";
  // A packet with no spec cannot be judged, and a mistyped path must not fall back quietly.
  if (!specPath || !existsSync(specPath)) { console.error("FAIL  --spec needs the path of an existing spec file" + (specPath ? ": " + specPath : "") + "\n" + USAGE); process.exit(1); }
  if (rubricPath && !existsSync(rubricPath)) { console.error("FAIL  --rubric names no file: " + rubricPath); process.exit(1); }
  try {
    const diff = diffSinceBase(base, { out });
    const baseSha = execFileSync(trustedExe("git"), ["rev-parse", base], { encoding: "utf8" }).trim();
    const spec = readFileSync(specPath, "utf8");
    const rubric = rubricPath ? readFileSync(rubricPath, "utf8") : DEFAULT_RUBRIC;
    const files = [
      { name: "diff.patch", content: diff },
      { name: "spec.md", content: spec },
      { name: "rubric.md", content: rubric },
    ];
    const manifest = buildManifest(baseSha, files);
    mkdirSync(out, { recursive: true });
    for (const f of files) writeFileSync(join(out, f.name), f.content);
    writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2));
    console.log("PASS  verify packet assembled at " + out + " (" + files.length +
      " files + manifest, base " + baseSha.slice(0, 7) + ").");
    process.exit(0);
  } catch (e) {
    console.error("FAIL  could not assemble verify packet: " + e.message);
    process.exit(1);
  }
}
