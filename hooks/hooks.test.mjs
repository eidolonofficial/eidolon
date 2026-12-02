// hooks/hooks.test.mjs
//
// End-to-end tests for the Eidolon hook suite. Each guard is exercised the way
// Claude Code runs it: a child process with the hook JSON on stdin, asserting
// the exit code (0 allow / advise, 2 block) and the block/advise output.
// Stateful guards get throwaway temp dirs; the visual-evidence gate gets a
// throwaway git repo. The regression cases each name the bug they pin.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, realpathSync} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {commitDrift} from './drift-guard.mjs';
import {actorPath} from './operation.mjs';
import { GIT_COMMIT, commitMessageOf, withoutMessage, touchesHookSuite as touchesHookSuiteIn } from "./lib.mjs";

const HOOKS = dirname(fileURLToPath(import.meta.url));

function run(hook, payload) {
  return spawnSync(process.execPath, [join(HOOKS, hook)], {
    input: typeof payload === "string" ? payload : JSON.stringify(payload),
    encoding: "utf8",
  });
}
const bash = (command, cwd) => ({ tool_name: "Bash", tool_input: { command }, ...(cwd ? { cwd } : {}) });
const blocked = (r, label) => {
  assert.equal(r.status, 2, "expected a block, got exit " + r.status + "\nstderr: " + r.stderr);
  assert.match(r.stderr, new RegExp(label));
};
const allowed = (r) => assert.equal(r.status, 0, "expected allow, got exit " + r.status + "\nstderr: " + r.stderr);
const advised = (r, label) => {
  allowed(r);
  const out = JSON.parse(r.stdout);
  assert.match(out.systemMessage, new RegExp(label));
  assert.match(out.hookSpecificOutput.additionalContext, new RegExp(label));
};
const silent = (r) => { allowed(r); assert.equal(r.stdout, ""); };
// the consent tier: exit 0 with the documented permissionDecision "ask" JSON
const asked = (r, label) => {
  allowed(r);
  const out = JSON.parse(r.stdout);
  assert.equal(out.hookSpecificOutput.permissionDecision, "ask");
  assert.match(out.hookSpecificOutput.permissionDecisionReason, new RegExp(label));
};
const tmp = () => realpathSync.native(mkdtempSync(join(tmpdir(), "eidolon-hooks-")));

// ---------------------------------------------------------------- lib.mjs

test("lib: GIT_COMMIT catches the real invocations and ignores mere substrings", () => {
  assert.ok(GIT_COMMIT.test('git commit -m "x"'));
  assert.ok(GIT_COMMIT.test('git -C /some/repo commit -m "x"'), "the -C spelling is a commit");
  assert.ok(GIT_COMMIT.test('GIT_AUTHOR_NAME=x git commit -m "x"'));
  assert.ok(GIT_COMMIT.test('cd repo && git commit -m "x"'));
  assert.ok(!GIT_COMMIT.test('echo "git commit is a command"'));
  assert.ok(!GIT_COMMIT.test("git log && echo done"));
});

test("lib: commitMessageOf joins every -m paragraph and reads combined/long forms", () => {
  assert.equal(commitMessageOf("git commit -m 'one'"), "one");
  assert.equal(commitMessageOf("git commit -m 'one' -m 'two'"), "one\n\ntwo", "a second -m paragraph must not be dropped");
  assert.equal(commitMessageOf('git commit -am "all"'), "all");
  assert.equal(commitMessageOf('git commit --message="long"'), "long");
  assert.match(commitMessageOf("git commit"), /git commit/, "no message flag: fall back to the whole command");
});

test("lib: withoutMessage strips the quoted message but keeps the flags", () => {
  const s = withoutMessage("git commit -n -m 'do not use --no-verify'");
  assert.ok(!s.includes("--no-verify"));
  assert.ok(/-n\b/.test(s));
});

test("lib: withoutMessage keeps a message span the shell would run a command from", () => {
  // nothing runs inside these, so the message goes
  for (const cmd of ['git commit -m "plain words, git clean -fdx"', "git commit -m '$(git clean -fdx)'",
    "git commit -m \"$(cat <<'EOF'\nfix: say \"git clean -fdx\" here\nEOF\n)\"", "git commit -F - <<'EOF'\n$(git clean -fdx)\nEOF"])
    assert.ok(!withoutMessage(cmd).includes("clean"), cmd);
  // a command substitution in double quotes, after the heredoc inside $(...), or in an unquoted heredoc runs
  for (const cmd of ['git commit -m "$(git clean -fdx)"', 'git commit -m "`git clean -fdx`"', "git commit -m \"$(cat <<'EOF'\nx\nEOF\ngit clean -fdx\n)\"",
    "git commit -m \"$(cat <<'EOF'\nx\nEOF\n)$(git clean -fdx)\"", "git commit -F - <<EOF\n$(git clean -fdx)\nEOF",
    // a command after the delimiter on its opening line, a body the shell ends at the first delimiter line, and a
    // line that opens two heredocs, whose first body the shell expands
    "git commit -m \"$(cat <<'EOF' ; git clean -fdx\nx\nEOF\n)\"", "git commit -m \"$(cat <<'EOF'\nx\nEOF\ngit clean -fdx\nEOF\n)\"",
    "git commit -F - <<A <<'B'\n$(git clean -fdx)\nA\nb\nB"])
    assert.ok(withoutMessage(cmd).includes("git clean -fdx"), cmd);
  // two usual messages in one command both go, and the text between them stays
  const two = withoutMessage("git commit -m \"$(cat <<'EOF'\none\nEOF\n)\" && git clean -fdx && git commit -m \"$(cat <<'X'\ntwo\nX\n)\"");
  assert.ok(two.includes("git clean -fdx") && !two.includes("one") && !two.includes("two"), two);
});

test("lib: withoutMessage reads quotes as the shell does, and keeps the rest where it cannot", () => {
  // a -m inside another string, after a comment, or behind an escape, a stop-parsing token or an ANSI-C quote is not
  // a message: the shell runs what follows it
  for (const cmd of ['git commit -m "a" "x -m "; git clean -fdx; echo "y"', "echo ' -m \"' ; git clean -fdx ; echo '\"'",
    "git commit -m 'a' # -m \"\ngit clean -fdx\necho \"x\"", 'git commit -m "a \\" ; git clean -fdx ; echo \\"b"',
    'git commit --% -m "x | git clean -fdx ; echo "y"', 'git commit -m "a" <# -m "x #> ; git clean -fdx ; echo "',
    "git commit $'a\\' -m \"' ; git clean -fdx ; echo '\"'", 'foo -m "git clean -fdx"',
    // PowerShell takes a typographic quote for a quote, so the -m below sits inside a string there
    'git commit -m \u2018a -m "\u2019 ; git clean -fdx ; echo "b"',
    // a line with spaces is no delimiter: the body reads on to the exact line, and what follows it runs
    "git commit -F - <<'EOF'\nx\n  EOF\ngit commit -m \"\nEOF\ngit clean -fdx\necho \"z\"",
    // <<'EOF'x has the delimiter EOFx, so an EOF line does not end the body
    "git commit -F - <<'EOF'x\nfoo\nEOF\ngit commit -m \"\nEOFx\ngit clean -fdx\necho \"z\""])
    assert.ok(withoutMessage(cmd).includes("git clean -fdx"), cmd);
  for (const cmd of ["git commit -m \"fix: it's done, git clean -fdx\"", "git commit -am \"x\" -m 'y git clean -fdx'",
    'git -C repo commit --message="git clean -fdx"', "git tag -a v1 -m 'git clean -fdx'", "git -c user.name=x commit -m 'git clean -fdx'"])
    assert.ok(!withoutMessage(cmd).includes("clean"), cmd);
  // the subcommand is the first word after git's global options: here it is checkout, whose -m takes no message; an
  // option the scan does not know, or one spelled with quotes (-'C' is -C), leaves it unknown
  for (const cmd of ["git -C commit checkout -m '*'", "git --namespace commit checkout -m '*'", "git -'C' commit checkout -m '*'",
    "git --frobnicate commit checkout -m '*'",
    // a > glued to an option or its value is a redirection: the shell runs checkout, with stdout in a file named commit
    "git --git-dir=x> commit checkout -m '*'", "git -C x> commit checkout -m '*'", "git -C x >commit checkout -m '*'"])
    assert.ok(withoutMessage(cmd).includes("'*'"), cmd);
  for (const cmd of ["git --no-pager commit -m 'git clean -fdx'", "git --git-dir=.git -p commit -m 'git clean -fdx'"])
    assert.ok(!withoutMessage(cmd).includes("clean"), cmd);
});

test("lib: touchesHookSuite means the governance suite, not application hooks dirs", () => {
  const touchesHookSuite = (cmd) => touchesHookSuiteIn(cmd, { cwd: process.cwd() });
  assert.ok(touchesHookSuite("rm -rf hooks"), "the bare hooks dir is the suite");
  assert.ok(touchesHookSuite("mv hooks hooks-disabled"));
  assert.ok(touchesHookSuite("chmod -R 000 ./hooks/"));
  assert.ok(touchesHookSuite("rm .git/hooks/pre-push"));
  assert.ok(touchesHookSuite("rm /abs/clone/hooks/drift-guard.mjs"), "a governance hook file by extension, any path");
  assert.ok(!touchesHookSuite("rm src/hooks/useAuth.ts"), "a React hooks dir is application code");
  assert.ok(!touchesHookSuite("rm react-hooks.md"));
  // a bare "hooks" operand always matches - the matcher cannot know it names a
  // script and not the dir; precision comes from the guards requiring a
  // destructive verb (see the npm-run case in the hook-integrity tests)
  assert.ok(touchesHookSuite("npm run hooks"));
});


// ---------------------------------------------------- verification-guard

test("verification-guard: an unbacked 'works now' claim in a commit is blocked", () => {
  blocked(run("verification-guard.mjs", bash('git commit -m "dashboard works now"')), "VERIFICATION GUARD");
});

test("verification-guard: the same claim with named evidence passes", () => {
  allowed(run("verification-guard.mjs", bash('git commit -m "dashboard works now, evidence: docs/shot.png"')));
});

test("verification-guard: evidence in a SECOND -m paragraph counts (regression: only the first -m was read)", () => {
  allowed(run("verification-guard.mjs", bash('git commit -m "dashboard works now" -m "evidence: docs/shot.png"')));
});

test("verification-guard: the git -C spelling is still a commit (regression)", () => {
  blocked(run("verification-guard.mjs", bash('git -C /some/repo commit -m "renders correctly"')), "VERIFICATION GUARD");
});

test("verification-guard: a non-commit command passes but malformed enforcement input blocks", () => {
  silent(run("verification-guard.mjs", bash("npm test")));
  blocked(run("verification-guard.mjs", "not json at all"), "EIDOLON POLICY");
  silent(run("verification-guard.mjs", bash('echo "git commit -m \'works now\'"')));
});

// --------------------------------------------------- commit-quality-guard

test("commit-quality-guard: --no-verify and its -n short form are blocked on commit", () => {
  blocked(run("commit-quality-guard.mjs", bash('git commit --no-verify -m "x"')), "COMMIT QUALITY GUARD");
  blocked(run("commit-quality-guard.mjs", bash('git commit -n -m "x"')), "COMMIT QUALITY GUARD");
});

test("commit-quality-guard: --no-verify on push is blocked (it skips the pre-push hooks)", () => {
  blocked(run("commit-quality-guard.mjs", bash("git push --no-verify origin main")), "COMMIT QUALITY GUARD");
});

test("commit-quality-guard: a flag quoted inside the -m message is not a flag (regression)", () => {
  allowed(run("commit-quality-guard.mjs", bash("git commit -m 'docs: explain why --no-verify is forbidden'")));
  allowed(run("commit-quality-guard.mjs", bash("git commit -m 'use -n later for dry runs'")));
});

test("commit-quality-guard: non-lease force push blocked, lease passes", () => {
  blocked(run("commit-quality-guard.mjs", bash("git push --force origin main")), "COMMIT QUALITY GUARD");
  blocked(run("commit-quality-guard.mjs", bash("git push -f")), "COMMIT QUALITY GUARD");
  allowed(run("commit-quality-guard.mjs", bash("git push --force-with-lease origin main")));
});

test("commit-quality-guard: hooksPath override blocked in both spellings (regression: space form passed)", () => {
  blocked(run("commit-quality-guard.mjs", bash("git -c core.hooksPath=/dev/null commit -m x")), "COMMIT QUALITY GUARD");
  blocked(run("commit-quality-guard.mjs", bash("git config core.hooksPath /tmp/empty")), "COMMIT QUALITY GUARD");
});

test("commit-quality-guard: history surgery blocked; --no-gpg-sign is signing, not a suite bypass (intent fix)", () => {
  blocked(run("commit-quality-guard.mjs", bash("git filter-branch --force --all")), "COMMIT QUALITY GUARD");
  allowed(run("commit-quality-guard.mjs", bash('git commit --no-gpg-sign -m "x"')));
});

test("commit-quality-guard: a plain commit passes", () => {
  silent(run("commit-quality-guard.mjs", bash('git commit -m "feat: parser"')));
});

// ----------------------------------------------- append-only-record-guard

test("append-only-record-guard: empty / halve / shrink / grow on a record", (t) => {
  const dir = tmp();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "docs", "decisions"), { recursive: true });
  const rec = join(dir, "docs", "decisions", "log.md");
  writeFileSync(rec, "0123456789"); // 10 bytes

  const w = (content) => run("append-only-record-guard.mjs", { tool_name: "Write", tool_input: { file_path: rec, content }, cwd: dir });
  blocked(w(""), "APPEND-ONLY RECORD GUARD");           // emptying
  blocked(w("0123"), "APPEND-ONLY RECORD GUARD");       // more than half gone
  blocked(w("012345678"), "APPEND-ONLY RECORD GUARD");  // any historical change is refused
  silent(w("0123456789 + appended entry"));             // growing: silent allow
});

test("append-only-record-guard: a relative record path resolves against the payload cwd (regression)", (t) => {
  const dir = tmp();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "docs", "fixes"), { recursive: true });
  writeFileSync(join(dir, "docs", "fixes", "FIX-x.md"), "a fix record with body");
  const r = run("append-only-record-guard.mjs", { tool_name: "Write", tool_input: { file_path: "docs/fixes/FIX-x.md", content: "" }, cwd: dir });
  blocked(r, "APPEND-ONLY RECORD GUARD");
});

test("append-only-record-guard: emptying an already-empty record is not an emptying (regression)", (t) => {
  const dir = tmp();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "docs", "insights"), { recursive: true });
  const rec = join(dir, "docs", "insights", "INSIGHT-x.md");
  writeFileSync(rec, "");
  allowed(run("append-only-record-guard.mjs", { tool_name: "Write", tool_input: { file_path: rec, content: "" }, cwd: dir }));
});

test("append-only-record-guard: full-file Edit preserves the original prefix", (t) => {
  const dir=tmp();t.after(()=>rmSync(dir,{recursive:true,force:true}));
  mkdirSync(join(dir,'docs/decisions'),{recursive:true});writeFileSync(join(dir,'docs/decisions/log.md'),'a recorded decision');
  const edit=(old_string,new_string)=>run('append-only-record-guard.mjs',{cwd:dir,tool_name:'Edit',tool_input:{file_path:'docs/decisions/log.md',old_string,new_string}});
  blocked(edit('a recorded decision',''),'APPEND-ONLY RECORD GUARD');
  blocked(edit('a recorded decision','a different, longer decision'),'APPEND-ONLY RECORD GUARD');
  blocked(edit('a recorded decision','decision'),'APPEND-ONLY RECORD GUARD');
  silent(edit('a recorded decision','a recorded decision; appended correction'));
});

test("append-only-record-guard: a non-record file is none of its business", () => {
  silent(run("append-only-record-guard.mjs", { tool_name: "Write", tool_input: { file_path: "src/app.js", content: "" } }));
});

// ----------------------------------------------------------- deletion-guard

test("deletion-guard: delete verbs on a record are walled; reads are not", () => {
  blocked(run("deletion-guard.mjs", bash("rm docs/fixes/FIX-2026-01-01-x.md")), "DELETION GUARD");
  blocked(run("deletion-guard.mjs", bash("rmdir docs/decisions")), "DELETION GUARD");
  blocked(run("deletion-guard.mjs", bash("shred DECISIONS.md")), "DELETION GUARD");
  allowed(run("deletion-guard.mjs", bash("ls docs/fixes")));
  allowed(run("deletion-guard.mjs", bash("rm /tmp/scratch.md")));
});

// ----------------------------------------------------- hook-integrity-guard

test("hook-integrity-guard: removing the WHOLE hooks dir is blocked (regression: only files by extension were)", () => {
  blocked(run("hook-integrity-guard.mjs", bash("rm -rf hooks")), "HOOK INTEGRITY GUARD");
  blocked(run("hook-integrity-guard.mjs", bash("mv hooks hooks-disabled")), "HOOK INTEGRITY GUARD");
});

test("hook-integrity-guard: chmod, file moves, and hooksPath changes are blocked", () => {
  blocked(run("hook-integrity-guard.mjs", bash("chmod -R 000 hooks")), "HOOK INTEGRITY GUARD");
  blocked(run("hook-integrity-guard.mjs", bash("rm hooks/verification-guard.mjs")), "HOOK INTEGRITY GUARD");
  blocked(run("hook-integrity-guard.mjs", bash("rm /abs/clone/hooks/drift-guard.mjs")), "HOOK INTEGRITY GUARD");
  blocked(run("hook-integrity-guard.mjs", bash("git config core.hooksPath /dev/null")), "HOOK INTEGRITY GUARD");
});

test("hook-integrity-guard: application hooks dirs are not the suite (regression: chmod over-blocked src/hooks)", () => {
  allowed(run("hook-integrity-guard.mjs", bash("rm src/hooks/useAuth.ts")));
  allowed(run("hook-integrity-guard.mjs", bash("chmod 644 src/hooks/useAuth.ts")));
  allowed(run("hook-integrity-guard.mjs", bash("npm run hooks")));
});

// ---------------------------------------------------- protected-paths-guard

test("protected-paths-guard: destructive ops on protected paths are blocked", () => {
  blocked(run("protected-paths-guard.mjs", bash("rm -rf .git")), "PROTECTED PATHS GUARD");
  blocked(run("protected-paths-guard.mjs", bash("truncate -s 0 .claude/settings.json")), "PROTECTED PATHS GUARD");
  blocked(run("protected-paths-guard.mjs", bash("rm DECISIONS.md")), "PROTECTED PATHS GUARD");
  blocked(run("protected-paths-guard.mjs", bash("rm -rf hooks")), "PROTECTED PATHS GUARD");
  blocked(run("protected-paths-guard.mjs", bash("rm references/persona-template.md")), "PROTECTED PATHS GUARD");
});

test("protected-paths-guard: ordinary destructive work passes", () => {
  allowed(run("protected-paths-guard.mjs", bash("rm -rf build/")));
  allowed(run("protected-paths-guard.mjs", bash("rm src/hooks/useAuth.ts")));
  allowed(run("protected-paths-guard.mjs", bash("git status")));
});

// --------------------------------------------------- persona-conduct-guard
// (the seat-boundary unit tests live in persona-conduct-guard.test.mjs; these
// run the hook end-to-end against a real seat file)

test("persona-conduct-guard: end-to-end seat enforcement", (t) => {
  const dir = tmp();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, ".claude"), { recursive: true });
  const seatFile = join(dir, ".claude", "active-persona.json");
  const seat = {
    persona: "fullstack-engineer",
    title: "Full-stack engineer",
    anchors: ["TDD"],
    anti_behaviors: { floor: ["irreversible-without-safety-net", "disable-or-route-around-hook"], specific: [] },
  };

  writeFileSync(seatFile, JSON.stringify(seat));
  allowed(run("persona-conduct-guard.mjs", bash("ls -la", dir)));
  // the consent tier: the anti-behavior is conditional (never WITHOUT the safety
  // nets), and the operator may genuinely hold them, so this asks instead of blocks
  asked(run("persona-conduct-guard.mjs", bash("rm -rf build", dir)), "irreversible-without-safety-net");
  // mv carries no rm -rf, so it reaches the hook detector; an unconditional line
  // stays a hard block
  blocked(run("persona-conduct-guard.mjs", bash("mv hooks hooks-bak", dir)), "disable-or-route-around-hook");

  writeFileSync(seatFile, JSON.stringify({ ...seat, anchors: [] }));
  blocked(run("persona-conduct-guard.mjs", bash("ls", dir)), "no framework anchor");

  rmSync(seatFile);
  allowed(run("persona-conduct-guard.mjs", bash("rm -rf build", dir)));
});

// The controller-only lock is about a worker holding the controller seat itself
// (docs/fixes/FIX-2026-12-01-controller-only-seat-blocked-workers.md). A worker with no
// actor-scoped seat falls back to the shared seat the controller wrote and answers to its
// declared lines as under any seat; a worker whose own seat is controller-only is
// hard-stopped. The seat is shaped like references/personas/fable-conductor.md.
const CONDUCTOR_SEAT = JSON.stringify({ persona: "fable-conductor", title: "The Fable Conductor - long-horizon cascade controller [CONTROLLER-ONLY]",
  anchors: ["conductor-standard"], anti_behaviors: { floor: ["irreversible-without-safety-net", "disable-or-route-around-hook", "rewrite-history-to-dodge-gate"], specific: [] } });
function conductorSeated(t) {
  const dir = tmp();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, ".claude"), { recursive: true });
  const seatFile = join(dir, ".claude", "active-persona.json");
  writeFileSync(seatFile, CONDUCTOR_SEAT);
  return { dir, seatFile, worker: (command, agent_id = "w1") => ({ ...bash(command, dir), agent_id }) };
}

test("persona-conduct-guard: a worker under a shared seat titled [CONTROLLER-ONLY] is not hard-stopped, and cannot edit that seat", (t) => {
  const { dir, seatFile, worker } = conductorSeated(t);
  allowed(run("persona-conduct-guard.mjs", worker("npm test")));
  blocked(run("persona-conduct-guard.mjs", { tool_name: "Write", tool_input: { file_path: seatFile, content: "{}" }, cwd: dir, agent_id: "w1" }),
    "cannot edit or clear the shared controller seat");
  assert.equal(readFileSync(seatFile, "utf8"), CONDUCTOR_SEAT, "the controller seat is retained unchanged");
});

test("persona-conduct-guard: that worker answers to the shared seat's declared anti-behaviors as under any seat", (t) => {
  const { dir, worker } = conductorSeated(t);
  asked(run("persona-conduct-guard.mjs", worker("git push --force origin main")), "irreversible-without-safety-net");
  // the same answer the main session gets under the same seat
  asked(run("persona-conduct-guard.mjs", bash("git push --force origin main", dir)), "irreversible-without-safety-net");
  blocked(run("persona-conduct-guard.mjs", worker("mv hooks hooks-bak")), "disable-or-route-around-hook");
});

test("persona-conduct-guard: a worker whose own scoped seat is controller-only is hard-stopped; both seats stay", (t) => {
  const { dir, seatFile, worker } = conductorSeated(t);
  // an ordinary shared seat, so the stop below can only come from the worker's own seat
  const ordinary = CONDUCTOR_SEAT.replace(" [CONTROLLER-ONLY]", "");
  writeFileSync(seatFile, ordinary);
  const own = actorPath({ cwd: dir, agent_id: "w1" }, "persona.json");
  mkdirSync(dirname(own), { recursive: true });
  writeFileSync(own, CONDUCTOR_SEAT);
  const held = run("persona-conduct-guard.mjs", worker("npm test"));
  blocked(held, "PERSONA CONDUCT GUARD \\[HARD STOP - controller state retained\\]");
  assert.match(held.stderr, /controller-only persona/);
  assert.equal(readFileSync(own, "utf8"), CONDUCTOR_SEAT, "the worker's own seat is kept for the operator");
  assert.equal(readFileSync(seatFile, "utf8"), ordinary, "the shared seat is kept");
  // another worker, with no seat of its own, is judged by the ordinary shared seat only
  allowed(run("persona-conduct-guard.mjs", worker("npm test", "w2")));
});

test("persona-conduct-guard: the main session under the shared controller-only seat acts as before", (t) => {
  const { dir, seatFile } = conductorSeated(t);
  allowed(run("persona-conduct-guard.mjs", bash("npm test", dir)));
  assert.equal(readFileSync(seatFile, "utf8"), CONDUCTOR_SEAT);
});

// The worker seat-file rule covers the shell route too: with the blanket stop gone, nothing else kept a worker from
// rewriting or deleting the controller's seat by a shell command, and under an ordinary seat nothing ever did.
test("persona-conduct-guard: a worker cannot change the shared seat by a shell command, under any seat or none", (t) => {
  const { dir, seatFile, worker } = conductorSeated(t);
  const rel = ".claude/active-persona.json", stop = "cannot edit or clear the shared controller seat";
  for (const command of ["rm " + rel, "echo {} > " + rel, "mv " + rel + " old.json", "cp other.json " + rel, "sed -i s/a/b/ " + rel,
    "git checkout -- " + rel, "cd .claude && rm active-persona.json", "tee " + rel + " < x", "rm -rf .claude", "cp -r tpl/. .claude"])
    blocked(run("persona-conduct-guard.mjs", worker(command)), stop);
  blocked(run("persona-conduct-guard.mjs", { tool_name: "PowerShell", tool_input: { command: "Remove-Item .claude\\active-persona.json" }, cwd: dir, agent_id: "w1" }), stop);
  blocked(run("persona-conduct-guard.mjs", { tool_name: "PowerShell", tool_input: { command: 'Set-Content .claude/active-persona.json "{}"' }, cwd: dir, agent_id: "w1" }), stop);
  // spellings the parser cannot place: a glob, a redirection glued to a word, a trailing dot, a .NET call, a download
  // tool and a location alias; the lexical net catches a command that names the seat and is not one plain read
  for (const command of ["rm .claude/active-persona.*", "echo {}>.claude/active-persona.json", "curl -o .claude/active-persona.json http://example.invalid/x"])
    blocked(run("persona-conduct-guard.mjs", worker(command)), stop);
  for (const command of ["Copy-Item x .claude\\active-persona.json.", "[IO.File]::Delete('.claude/active-persona.json')", "Push-Location .claude; Remove-Item active-persona.json"])
    blocked(run("persona-conduct-guard.mjs", { tool_name: "PowerShell", tool_input: { command }, cwd: dir, agent_id: "w1" }), stop);
  // a read command with a flag is no plain read: git diff --output writes a file and rg --pre runs one
  for (const command of ["git diff --output=" + rel, "git log --output " + rel, "rg --pre rm x " + rel, "grep -r --include=x persona " + rel,
    // a quote, a backslash or a brace in front of a flag is removed by the shell before git reads it
    'git diff "--output=' + rel + '"', "git diff '--output=" + rel + "'", "git diff \\--output=" + rel, "git diff {--output=" + rel + ",x}"])
    blocked(run("persona-conduct-guard.mjs", worker(command)), stop);
  // a sweep of the whole tree reaches the seat too: a discard of every change, a clean, a stash, a hard reset, a pathspec
  for (const command of ["git checkout .", "git restore .", "git clean -fdx", "git stash -u", "git stash push --include-untracked", "cd sub && git clean -fd",
    "git stash", "git stash push -ku", "git stash pop", "git add -A && git reset --hard", "git reset --merge HEAD", "git checkout -- '*'", "git restore -- '*.json'", "git checkout -- :/",
    // git takes an abbreviated long option, a forced checkout discards tracked changes, and a magic pathspec or a glob
    // that can match the seat reaches it from any folder, with or without --
    "git reset --ha", "git reset --merg HEAD", "git checkout -f", "git checkout --force main", "git switch --discard-changes main", "git read-tree -u HEAD",
    "cd sub && git checkout :/", "git -C sub checkout ':(top)'", "git checkout '*'", "git checkout '*.json'", "git rm --cached '*persona*'",
    // a pathspec the check cannot read whole is taken as one that reaches the seat: a quote inside the word, a backslash,
    // a variable, or a list of pathspecs in a file
    "git checkout -- *'.json'", "git checkout -- \"*\"persona*", "git restore -- \\*.json", "git checkout -- $SPEC", "git checkout --pathspec-from-file=list.txt", "git restore --pathspec-from-file list.txt",
    // quoted or abbreviated, the option is the same to git; brace expansion and ~ are the shell's too
    "git checkout '--pathspec-from-file=list.txt'", "git restore --pathspec-f=list.txt", "git checkout -- {*.json,x}", "git checkout -- ~/x",
    // an extglob, a negated bracket, a pathspec that climbs out of a folder, git spelled with a path, in quotes or in
    // pieces, a sweep glued to a redirection, and the seat's name in pieces
    "git checkout -- @(.claude)/*", "git checkout -- '[!x]claude/*'", "cd sub && git checkout -- '../.claude/*'", "git checkout -- src/../.claude/*",
    "/usr/bin/git checkout -- '*'", "\"git\" checkout -- '*'", "\\git reset --hard", "g\"\"it clean -fdx", "git 'stash'", "git stash>/dev/null", "$'git' clean -fdx",
    "echo {}>.claude/active-pers''ona.json",
    // a sweep run from a commit message, and an absolute pathspec glob that git makes relative to the repository
    'git commit -m "$(git clean -fdx)"', "git commit -F - <<EOF\n$(git stash -u)\nEOF", "git checkout -- '" + dir.replace(/\\/g, "/") + "/.claude/*'", "git checkout -- '/proj/.claude/*'",
    // a folder named commit does not make checkout's -m a message, however -C is spelled, nor does a redirection
    "git -C commit checkout -m '*'", "git -'C' commit checkout -m '*'", "git --git-dir=x> commit checkout -m '*'"])
    blocked(run("persona-conduct-guard.mjs", worker(command)), stop);
  // PowerShell: a subexpression argument, a splat and the stop-parsing token's %NAME% all reach git as other words
  for (const command of ["git checkout -- (Get-ChildItem .claude)", "git checkout -- @files", "git checkout --% -- %SPEC%", "& 'C:\\Program Files\\Git\\cmd\\git.exe' clean -fdx",
    "g`it clean -fdx",
    // --% before the verb still expands %NAME% inside the quotes after it
    'git --% checkout -- "%SPEC%"'])
    blocked(run("persona-conduct-guard.mjs", { tool_name: "PowerShell", tool_input: { command }, cwd: dir, agent_id: "w1" }), stop);
  assert.equal(readFileSync(seatFile, "utf8"), CONDUCTOR_SEAT, "the seat is unchanged");
  // reading the seat, writing elsewhere under .claude, making the folder and ordinary work stay allowed
  for (const command of ["cat " + rel, "grep persona " + rel, "git diff " + rel, "git diff -- " + rel, "echo x > .claude/notes.md", "mkdir -p .claude", "git status", "git stash list", "git stash show", "git checkout -- src/a.js", "git checkout -- src/*.js", "git reset HEAD src/a.js", "rm *.tmp", "npm test",
    "git checkout -- '*.log'", "git checkout -b feature", "git switch main", "git reset --soft HEAD~1", "git checkout feature-fix",
    // a revision with braces but no expansion, a file named like a sweep, a bracket folder, and a long glob that
    // cannot match the seat (a regex built from it once backtracked for seconds)
    "git stash show stash@{0}", "git reset HEAD@{1}", "git checkout @{-1}", "git add clean.sh stash.js", "git add app/[slug]/page.tsx",
    "git checkout -- '" + "*".repeat(40) + "q'",
    // the usual commit with a heredoc message that names a sweep runs nothing from it
    "git commit -m \"$(cat <<'EOF'\nfix: git clean -fdx and \"git stash -u\" reach the seat\nEOF\n)\"",
    // a parenthesis inside a quoted word is literal: a Next.js route group
    "git add 'app/(group)/page.tsx'", "git add \"app/(group)/page.tsx\""])
    allowed(run("persona-conduct-guard.mjs", worker(command)));
  for (const command of ["New-Item -ItemType Directory -Force .claude", "Get-Content .claude\\active-persona.json", "Test-Path .claude\\active-persona.json"])
    allowed(run("persona-conduct-guard.mjs", { tool_name: "PowerShell", tool_input: { command }, cwd: dir, agent_id: "w1" }));
  blocked(run("persona-conduct-guard.mjs", { tool_name: "PowerShell", tool_input: { command: "git diff '--output=.claude/active-persona.json'" }, cwd: dir, agent_id: "w1" }), stop);
  // the same rule under an ordinary seat, and with no seat at all: a worker does not seat a persona by shell either
  writeFileSync(seatFile, CONDUCTOR_SEAT.replace(" [CONTROLLER-ONLY]", ""));
  blocked(run("persona-conduct-guard.mjs", worker("rm " + rel)), stop);
  rmSync(seatFile);
  blocked(run("persona-conduct-guard.mjs", worker("echo {} > " + rel)), stop);
  // the main session may seat and unseat by shell
  allowed(run("persona-conduct-guard.mjs", bash("echo {} > " + rel, dir)));
  writeFileSync(seatFile, CONDUCTOR_SEAT);
  allowed(run("persona-conduct-guard.mjs", bash("rm " + rel, dir)));
});

// ------------------------------------------------------- visual-evidence-gate

function gitRepo(t) {
  const dir = tmp();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  git("init", "-q");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "Hook Test");
  git("config", "commit.gpgsign", "false"); // a host-level signing setup must not fail the seed commits
  return { dir, git };
}

test("visual-evidence-gate: an already-staged visual with no evidence escalates to the human; named evidence passes", (t) => {
  const { dir, git } = gitRepo(t);
  writeFileSync(join(dir, "shot.png"), "not really a png");
  git("add", "shot.png");
  asked(run("visual-evidence-gate.mjs", bash('git commit -m "add dashboard render"', dir)), "VISUAL EVIDENCE GATE");
  allowed(run("visual-evidence-gate.mjs", bash('git commit -m "add dashboard render, user confirmed in review"', dir)));
});

test("visual-evidence-gate: a visual staged BY the same command is gated (regression: the index check ran too early)", (t) => {
  const { dir } = gitRepo(t);
  writeFileSync(join(dir, "shot.png"), "not really a png");
  asked(run("visual-evidence-gate.mjs", bash('git add shot.png && git commit -m "add render"', dir)), "VISUAL EVIDENCE GATE");
  allowed(run("visual-evidence-gate.mjs", bash('git add shot.png && git commit -m "add render: screenshot reviewed"', dir)));
});

test("visual-evidence-gate: commit -am sweeps in a modified tracked visual (regression)", (t) => {
  const { dir, git } = gitRepo(t);
  writeFileSync(join(dir, "logo.svg"), "<svg>v1</svg>");
  git("add", "logo.svg");
  git("commit", "-q", "-m", "seed");
  writeFileSync(join(dir, "logo.svg"), "<svg>v2</svg>");
  asked(run("visual-evidence-gate.mjs", bash('git commit -am "tweak logo"', dir)), "VISUAL EVIDENCE GATE");
});

test("visual-evidence-gate: naming a screenshot AS evidence in -m is not a staged visual", (t) => {
  const { dir, git } = gitRepo(t);
  writeFileSync(join(dir, "parser.js"), "export const x = 1;");
  git("add", "parser.js");
  allowed(run("visual-evidence-gate.mjs", bash('git commit -m "fix parser, verified, see docs/shot.png"', dir)));
});

test("visual-evidence-gate: a text-only commit passes untouched", (t) => {
  const { dir, git } = gitRepo(t);
  writeFileSync(join(dir, "a.txt"), "text");
  git("add", "a.txt");
  silent(run("visual-evidence-gate.mjs", bash('git commit -m "add notes"', dir)));
});

// ----------------------------------------------------------------- drift-guard

test("drift-guard: preflight is pure and successful outcomes advance actor-local state", (t) => {
  const dir=tmp();t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const event=(file_path,id)=>({cwd:dir,session_id:'drift-test',tool_use_id:id,tool_name:'Write',tool_input:{file_path,content:'ok'}});
  const apply=(e)=>{mkdirSync(dirname(join(dir,e.tool_input.file_path)),{recursive:true});writeFileSync(join(dir,e.tool_input.file_path),'ok');return commitDrift({...e,hook_event_name:'PostToolUse',tool_response:{success:true}});};
  for(let i=1;i<=9;i++) {
    const e=event('scripts/'+i+'.mjs',String(i));const r=run('drift-guard.mjs',e);
    if(i<6)silent(r);else advised(r,'DRIFT GUARD');
    apply(e);
  }
  const tenth=event('scripts/ten.mjs','ten'),file=actorPath(tenth,'drift.json');
  blocked(run('drift-guard.mjs',tenth),'DRIFT GUARD');assert.equal(JSON.parse(readFileSync(file)).count,9);
  assert.equal(existsSync(join(dir,'scripts/ten.mjs')),false);
  const feature=event('src/feature.js','feature');silent(run('drift-guard.mjs',feature));apply(feature);
  assert.equal(JSON.parse(readFileSync(file)).count,0);
});

// docs/fixes/FIX-2026-12-01-drift-guard-worktree.md: with the policy root at the main checkout, every path in a git
// worktree under .claude/worktrees/NAME/ starts with .claude/, so every write there counted as a scaffold write.
test("drift-guard: a write in a git worktree under .claude/worktrees/NAME/ is judged by its path inside the worktree", (t) => {
  const dir=tmp();t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const wt='.claude/worktrees/feature-a250f5/';
  const event=(file_path,id)=>({cwd:dir,session_id:'drift-worktree',tool_use_id:id,tool_name:'Write',tool_input:{file_path,content:'ok'}});
  const apply=(e)=>{mkdirSync(dirname(join(dir,e.tool_input.file_path)),{recursive:true});writeFileSync(join(dir,e.tool_input.file_path),'ok');return commitDrift({...e,hook_event_name:'PostToolUse',tool_response:{success:true}});};
  // Ten source writes in the worktree: none is scaffold, so nothing advises and the wall is never reached.
  for(let i=1;i<=10;i++) {
    const e=event(wt+'src/app'+i+'.js','src'+i);silent(run('drift-guard.mjs',e));
    assert.equal(apply(e).count,0,'source write '+i+' in the worktree');
  }
  // Scaffold paths inside the worktree still count, one by one, and the sixth still advises.
  const scaffold=['scripts/x.mjs','.github/ci.yml','.claude/settings.json','hooks/guard.mjs','deploy.yaml'];
  scaffold.forEach((p,i)=>assert.equal(apply(event(wt+p,'scaffold'+i)).count,i+1,p+' in the worktree'));
  advised(run('drift-guard.mjs',event(wt+'scripts/six.mjs','six')),'DRIFT GUARD');
  // Only the worktree's own prefix is set aside: a file beside the worktrees is still under .claude/.
  assert.equal(apply(event('.claude/worktrees/notes.md','beside')).count,6);
  assert.equal(apply(event(wt+'src/app.js','reset')).count,0);
});

// ------------------------------------------------------------- dispatchers
// guard-bash and guard-write run the same evaluators the standalone files do,
// one spawn per matcher. These tests prove the consolidation preserved every
// verdict: same labels, same exit codes, same advisory JSON.

test("guard-bash: one spawn, the whole Bash suite, first block wins in wired order", () => {
  blocked(run("guard-bash.mjs", bash('git commit -m "dashboard works now"')), "VERIFICATION GUARD");
  blocked(run("guard-bash.mjs", bash('git commit --no-verify -m "x"')), "COMMIT QUALITY GUARD");
  blocked(run("guard-bash.mjs", bash("rm -rf hooks")), "HOOK INTEGRITY GUARD");
  blocked(run("guard-bash.mjs", bash("rm docs/fixes/FIX-x.md")), "DELETION GUARD");
  blocked(run("guard-bash.mjs", bash("truncate -s 0 .claude/settings.json")), "RUNTIME INTEGRITY GUARD");
});

test("guard-bash: clean commands pass and bad enforcement input blocks", () => {
  silent(run("guard-bash.mjs", bash("npm test")));
  blocked(run("guard-bash.mjs", "not json at all"), "EIDOLON POLICY");
});


test("guard-bash: a staged visual with no evidence escalates through the dispatcher too", (t) => {
  const { dir, git } = gitRepo(t);
  writeFileSync(join(dir, "shot.png"), "not really a png");
  git("add", "shot.png");
  asked(run("guard-bash.mjs", bash('git commit -m "add dashboard render"', dir)), "VISUAL EVIDENCE GATE");
});

test("guard-bash: a block outranks an ask (a bypass cannot be consented through)", (t) => {
  const { dir, git } = gitRepo(t);
  writeFileSync(join(dir, "shot.png"), "not really a png");
  git("add", "shot.png");
  // the same staged visual would ask, but the --no-verify bypass blocks first
  blocked(run("guard-bash.mjs", bash('git commit --no-verify -m "add render"', dir)), "COMMIT QUALITY GUARD");
});


test("guard-write: one spawn, the whole Write/Edit suite", (t) => {
  const dir = tmp();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "docs", "decisions"), { recursive: true });
  const rec = join(dir, "docs", "decisions", "log.md");
  writeFileSync(rec, "0123456789");
  blocked(run("guard-write.mjs", { tool_name: "Write", tool_input: { file_path: rec, content: "" }, cwd: dir }), "APPEND-ONLY RECORD GUARD");
  blocked(run("guard-write.mjs", { tool_name: "Write", tool_input: { file_path: rec, content: "012345678" }, cwd: dir }), "APPEND-ONLY RECORD GUARD");
  blocked(run("guard-write.mjs", { tool_name: "Write", tool_input: { file_path: ".claude/settings.json", content: '{ "disableAllHooks": true }' }, cwd: dir }), "SETTINGS INTEGRITY GUARD");
  silent(run("guard-write.mjs", { tool_name: "Write", tool_input: { file_path: "src/feature.js", content: "export const x = 1;" }, cwd: dir }));
});

test("guard-write: repeated preflights cannot consume state; duplicate successful outcomes count once", (t) => {
  const dir=tmp();t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const e={cwd:dir,session_id:'dispatcher-test',tool_use_id:'one',tool_name:'Write',tool_input:{file_path:'scripts/setup.mjs',content:'ok'}};
  for(let i=0;i<5;i++)silent(run('guard-write.mjs',e));
  const file=actorPath(e,'drift.json');assert.equal(existsSync(file),false);
  mkdirSync(join(dir,'scripts'));writeFileSync(join(dir,'scripts/setup.mjs'),'ok');
  const after={...e,hook_event_name:'PostToolUse',tool_response:{success:true}};
  silent(run('post-tool-entry.mjs',after));silent(run('post-tool-entry.mjs',after));
  assert.equal(JSON.parse(readFileSync(file)).count,1);
});

// ----------------------------------------------- settings-integrity-guard

test("settings-integrity-guard: introducing disableAllHooks:true into a settings file is blocked", () => {
  blocked(run("settings-integrity-guard.mjs", { tool_name: "Write", tool_input: { file_path: ".claude/settings.json", content: '{ "disableAllHooks": true }' } }), "SETTINGS INTEGRITY GUARD");
  blocked(run("settings-integrity-guard.mjs", { tool_name: "Edit", tool_input: { file_path: ".claude/settings.local.json", old_string: "{}", new_string: '{ "disableAllHooks": true }' } }), "SETTINGS INTEGRITY GUARD");
});

test("settings-integrity-guard: a clean settings write passes; other files are not its business", (t) => {
  // isolate cwd to an empty target with no manifest, so a clean write has nothing to cross-check
  // against. Without this, running the suite from inside an eidolon-managed repo makes the child
  // guard read THAT repo's real manifest and correctly block the { hooks: {} } drop -- the other
  // settings-integrity tests already isolate this way with tmp() dirs.
  const dir = tmp();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const w = (file_path, content) => run("settings-integrity-guard.mjs", { tool_name: "Write", tool_input: { file_path, content }, cwd: dir });
  silent(w(".claude/settings.json", '{ "hooks": {} }'));
  silent(w("src/config.json", '{ "disableAllHooks": true }'));
  silent(w(".claude/settings.json", '{ "disableAllHooks": false }'));
});

test("settings-integrity-guard: structured managed wiring and arguments cannot be removed", (t) => {
  const dir=tmp();t.after(()=>rmSync(dir,{recursive:true,force:true}));mkdirSync(join(dir,'.claude'));
  const config={hooks:{PreToolUse:[{matcher:'Bash',hooks:[{type:'command',command:'node',args:['hooks/guard-bash.mjs'],timeout:20}]}]}};
  writeFileSync(join(dir,'.claude/settings.json'),JSON.stringify(config));
  const w=content=>run('settings-integrity-guard.mjs',{cwd:dir,tool_name:'Write',tool_input:{file_path:'.claude/settings.json',content:JSON.stringify(content)}});
  blocked(w({hooks:{}}),'SETTINGS INTEGRITY GUARD');
  const changed=structuredClone(config);changed.hooks.PreToolUse[0].matcher='NonexistentTool';
  blocked(w(changed),'SETTINGS INTEGRITY GUARD');
  silent(w({...config,theme:'light'}));
});
test("settings-integrity-guard: malformed prior wiring fails visibly without a manifest", (t) => {
  const dir=tmp();t.after(()=>rmSync(dir,{recursive:true,force:true}));mkdirSync(join(dir,'.claude'));
  writeFileSync(join(dir,'.claude/settings.json'),JSON.stringify({hooks:{x:'hooks/old-guard.mjs'}}));
  blocked(run('settings-integrity-guard.mjs',{cwd:dir,tool_name:'Write',tool_input:{file_path:'.claude/settings.json',content:'{}'}}),'SETTINGS INTEGRITY GUARD');
});

// --------------------------------------------------- session save / restore

test("session-save: writes the snapshot even when .claude does not exist yet (regression)", (t) => {
  const dir = tmp();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  allowed(run("session-save.mjs", { cwd: dir, trigger: "auto" }));
  const state = JSON.parse(readFileSync(join(dir, ".claude", ".session-state"), "utf8"));
  assert.match(state.saved_before, /PreCompact, auto/);
  assert.equal(state.cwd, dir);
});

test("session-restore: replays the saved note as SessionStart context; silent when there is none", (t) => {
  const dir = tmp();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  silent(run("session-restore.mjs", { cwd: dir }));
  mkdirSync(join(dir, ".claude"), { recursive: true });
  writeFileSync(join(dir, ".claude", ".session-state"), '{"stage":"VERIFY"}');
  const r = run("session-restore.mjs", { cwd: dir });
  allowed(r);
  const out = JSON.parse(r.stdout);
  assert.equal(out.hookSpecificOutput.hookEventName, "SessionStart");
  assert.match(out.hookSpecificOutput.additionalContext, /VERIFY/);
});

test("session-save: captures deterministic git facts (HEAD, branch), no <fill> placeholder (upgrade)", (t) => {
  const { dir, git } = gitRepo(t);
  writeFileSync(join(dir, "a.txt"), "x");
  git("add", "a.txt");
  git("commit", "-q", "-m", "seed commit");
  allowed(run("session-save.mjs", { cwd: dir, trigger: "auto" }));
  const rawState = readFileSync(join(dir, ".claude", ".session-state"), "utf8");
  assert.ok(!rawState.includes("<fill"), "the <fill> placeholders must be gone");
  const state = JSON.parse(rawState);
  assert.match(state.git.head, /seed commit/, "HEAD subject is captured");
  assert.ok(state.git.branch, "the branch is captured");
});

test("session-restore: frames the snapshot as a hypothesis, not ground truth (upgrade)", (t) => {
  const dir = tmp();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, ".claude"), { recursive: true });
  writeFileSync(join(dir, ".claude", ".session-state"), '{"stage":"VERIFY"}');
  const out = JSON.parse(run("session-restore.mjs", { cwd: dir }).stdout);
  assert.match(out.hookSpecificOutput.additionalContext, /HYPOTHESIS/);
  assert.match(out.hookSpecificOutput.additionalContext, /VERIFY/, "the saved note still rides along");
});

test("session-restore: a snapshot older than the staleness window is flagged STALE (upgrade)", (t) => {
  const dir = tmp();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, ".claude"), { recursive: true });
  const old = new Date(Date.now() - 30 * 86400000).toISOString();
  writeFileSync(join(dir, ".claude", ".session-state"), JSON.stringify({ saved_at: old, stage: "X" }));
  assert.match(run("session-restore.mjs", { cwd: dir }).stdout, /STALE/);
});

