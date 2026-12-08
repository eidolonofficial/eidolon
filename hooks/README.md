# Eidolon template hooks

Nothing in this folder is wired by an install. Since 0.3 Eidolon ships no guard pack, and its installer writes no
hook entry and no settings file. What is here is one starting point for a project's own rule, the session and memory
hooks that setup can wire into a project when their tool is present, and two helpers that the scripts import.

```yaml
# why: a reader should see in one look what each file is for, who wires it, and what none of them is
posture: every hook here is advisory, or a lexical check on one tool call. That is defense in depth and never a sandbox.
         Isolation comes from permission deny rules, git, and Claude Code's sandbox or a container where the platform
         has one (references/hook-generation.md)
wiring:  setup wires a template hook only after its plan is approved, and only when the hook's tool is present
         (references/setup-workflow.md). The installer wires none
plugin:  Eidolon's plugin ships no hooks/hooks.json and no hooks key, so installing the plugin runs none of these
retired: the guard pack of 0.1 and 0.2 (the shell parser, the guards built on it, the policy manifest, the installer
         flags --guards and --unwire) is gone. Its last version is the tag v0.2.0, with its README and its list of known
         gaps. A project that still runs it: docs/migrating-from-the-guard-pack.md
record:  docs/decisions/2026-12-07-v0.3-small-plugin.md
```

## The files

| File | Event | What it does |
|---|---|---|
| starter-guard.mjs | PreToolUse (Bash, PowerShell; also Write and Edit when a rule reads file content), once a copy is wired | A standalone starting point for a project's own rules: Node built-ins only, no imports. Nothing wires the file as shipped; a copy of it becomes a project's own guard (references/hook-generation.md, "The native path"). It tests a call against a `RULES` array (name; a pattern, which is a RegExp, or a test, which is a function of the text; action; message; and optionally `on: 'content'`), top to bottom, and the first rule that matches answers. A rule reads the command text of a Bash or PowerShell call, or, with `on: 'content'`, the new text of a file edit (the `content` of a Write, the `new_string` of an Edit, each `new_string` of a MultiEdit); a content rule needs the matcher `Bash\|PowerShell\|Write\|Edit`. `block` writes the reason to stderr and exits 2. `ask` returns `permissionDecision` "ask" with the reason. `warn` lets the call run and writes the note twice, as `systemMessage` for the person and as `additionalContext` for Claude. An action it does not know blocks, so a typo cannot turn a block into silence. Malformed input, another tool or no matching rule exits 0 with nothing written. |
| session-save.mjs | PreCompact | Saves a run-state note (HEAD, branch, recent commits, tree summary) to `.claude/.session-state` before context is trimmed. |
| session-restore.mjs | SessionStart | Restores that note as context, framed as a hypothesis and flagged when stale. |
| seat-surface.mjs | SessionStart | Surfaces the seated persona, its anchors and the anti-behaviors it declares, on every session source. Nothing enforces them; they are rules the session holds itself to. |
| codebase-memory-orient.mjs | SessionStart | Primary structural orientation from the codebase-memory-mcp index, when `.claude/codebase-memory.json` configures it. |
| graphify-orient.mjs | SessionStart | Fallback: surfaces the Graphify report only when the primary produced nothing this session. |
| mempalace-orient.mjs | SessionStart | Seeded prose-memory recall; silent when the store is absent or slow. |
| memory-sync.post-commit.sh | git post-commit | Graph update, optional codebase-memory reindex and prose capture after each commit, with a sentinel and an atomic lock against a double fire. Install it at the effective hooks path found by `scripts/inspect-git-hooks.mjs` (references/git-hooks-path.md). |
| trusted-exe.mjs | none (imported) | Finds every program a hook or a script starts, such as git or tar, on PATH and never in the project folder. The session and orient hooks import it, and so do `scripts/install.mjs`, `scripts/live-e2e.mjs`, `scripts/verify-packet.mjs` and `scripts/inspect-git-hooks.mjs`. |
| confined-path.mjs | none (imported) | Resolves a path inside a root and refuses a path, a link or another spelling that leaves it. `scripts/install.mjs` confines every path it writes with it. |

The session, seat and orient hooks are advisory and fail open: a hook that is missing, slow or failing never blocks a
session start. `starter-guard.mjs` is a template of another kind: it can block, and only a copy that a person approved
is ever wired.

## How a hook answers

The contract for a rule you write, as `starter-guard.mjs` implements it. `references/current-platform-contract.md`,
section "Hooks", has the host's side of it.

```yaml
# why: a guard author and a reader should agree on what each exit means
input:   Claude Code hook JSON on stdin
block:   the reason on stderr, exit 2; Claude reads the reason
ask:     hookSpecificOutput.permissionDecision "ask" with the reason, exit 0; the person approves or declines
advise:  systemMessage for the person and hookSpecificOutput.additionalContext for Claude, exit 0
missing: a hook file that is missing, or that crashes with another exit code, does not block the call, unless its
         settings entry carries "onFailure": "block" on Claude Code 2.1.295 or newer
```

## Known limits

```yaml
# why: a guard that claims more than it does is worse than none
lexical:    starter-guard.mjs matches the command text and the new file text and nothing more. It does not parse a shell,
            follow a script, or see what a program does after it starts. A spelling that its patterns do not list passes
live:       the tests start each hook as a child process with the hook JSON on stdin. On 2026-12-07 four were also seen
            under Claude Code 2.1.335 (headless, -p), copied from the released 0.3.0 skill into a fresh project: the guard
            wired as references/hook-generation.md says, the session hooks under the events in the table above, with
            trusted-exe.mjs beside session-save.mjs. starter-guard.mjs: block stopped a forced push and Claude read the
            reason; warn let git add -A and a Write of debugger; run, and the note reached the person and Claude; ask
            became a denial with the reason to Claude, since -p has nobody to ask. session-save.mjs wrote
            .claude/.session-state at /compact; session-restore.mjs gave it back after the compaction and at a fresh
            start, and said nothing with no file; seat-surface.mjs showed the seat at each start, the one after the
            compaction included
not_live:   an ask in an interactive session, a PreCompact of an automatic compaction, and the three orient hooks
seat:       seat-surface.mjs only shows the seat. A persona's declared anti-behaviors are checked by the review lenses and
            the cold verifier, at closeout and not call by call
sandbox:    none of this is an operating-system sandbox. Claude Code's sandbox runs on macOS, Linux and WSL2 and not on
            native Windows (references/hook-generation.md)
```

## Tests

```
node --test "hooks/*.test.mjs"
```

`starter-guard.test.mjs`, `template-hooks.test.mjs` (session-save, session-restore, seat-surface, the orient hooks, and two
checks on this repository: it wires none of its own hooks, and no retired pack file is back), `codebase-memory-orient.test.mjs`,
`trusted-exe.test.mjs` and `path-alias.test.mjs` (confined-path). No test here is skipped on any system; the gate quotes the
skipped count of every run.

The append-only records are the fix log (`docs/fixes/`), the insight log (`docs/insights/`) and the decision
log (`docs/decisions/`). They never retire, cap or auto-archive; removing one is an explicit human decision, never
a command. Since 0.3 no hook enforces that: it is a rule in `CLAUDE.md`, and git shows any change to a record.
