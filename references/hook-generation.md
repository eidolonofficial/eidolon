# Hook generation: a project's own rules

The procedure Claude follows to give a project the safety rules its person asks for, in setup
(references/setup-workflow.md, Stage 6) or at any later request. Eidolon ships no rule by default.
Every mechanism here is a lexical check on one tool call, on its command text or on the text of a file write: defense in depth, never a sandbox.

```yaml
# why: three mechanisms cover what a beginner asks for; each rule goes on the lightest one that can express it
order:           ask, choose, write, fire, report
permission_rule: an entry in .claude/settings.json; the host checks it; shared through the repository
hookify_rule:    a file .claude/hookify.NAME.local.md read by the hookify plugin; local to one machine
native_guard:    a copy of hooks/starter-guard.mjs at .claude/hooks/NAME.mjs, wired in .claude/settings.json; shared; it reads command
                 text and, for a rule marked on: 'content', the text of a file write
isolation:       none of the three is a boundary; the last section says what holds and what setup prints
skill_root:      the folder this skill was loaded from; the hooks/ and scripts/ paths below resolve from it
host_facts:      the permission and hook behavior below was read in the Claude Code documentation for 2.1.333 on 2026-12-01;
                 references/current-platform-contract.md wins where it differs
```

## Ask

```yaml
# why: the person picks rules once, in plain words; a menu built from the project offers only rules it can use
build:       one candidate per signal found by recon (the read-only look at the project, setup Stage 1): a short sentence,
             the mechanism already chosen (next section) and the file it would write
candidates:  a git repository                              -> never force-push
             a publish, deploy or release command          -> ask before it runs
             any repository                                -> ask before a folder tree is deleted
             commit checks (a pre-commit hook, a linter)   -> never skip them, and tell Claude why
             secret files (.env, keys)                     -> keep Claude's file tools out of them
             source code                                   -> warn when debug output is written into a file (a hookify
                                                              file rule where hookify works, else a native guard content rule)
starter_set: the first three that apply
question:    one AskUserQuestion. The numbered candidates, each with what it would write, go in the question text;
             the chips are [Starter set (Recommended)] [All of them] [None]; "other" takes numbers or a rule in the
             person's own words
in_setup:    the same list rides in the Stage 2 plan with the starter set marked; the plan approval is the yes, and
             no separate question is asked
```

- Generate nothing without a yes. "None" and skip write nothing.
- Send a rule in the person's own words through the next section like any other. When no mechanism can express it, say so; do not approximate it.

## Choose the mechanism

```yaml
# why: the lightest mechanism that can express a rule has the fewest ways to fail
permission_rule: "never run" or "ask before running" a command shape that a few fixed patterns cover, or "keep out of" a path
native_guard:    Claude must read the reason for a block or a warn (a hookify warn reaches only the person); or the rule
                 needs an ask or a block on a shape fixed patterns cannot cover (a flag anywhere in the command, many
                 spellings); or it is a command rule or a file-content rule on a machine where hookify does not work
hookify_rule:    hookify works on this machine ("The hookify path"), the rule is a pattern on a command or on file
                 content, a message to the person is enough, and the rule need not reach teammates
```

## A permission rule

```yaml
# why: the host's own permission check needs no hook process, so it holds when a hook fails or is switched off
where:   .claude/settings.json, in permissions.deny (never run) or permissions.ask (the person confirms each time)
form:    Bash(...) and PowerShell(...) match the command text, with * for any text;
         Read(...) and Edit(...) match a path in gitignore syntax
matches: a rule with no * matches one exact command
         a trailing " *" that is the rule's only wildcard also matches the bare command, and the space before it is a
         word boundary: "git push --force *" matches "git push --force" and never "git push --force-with-lease"
         a deny or ask rule applies to each part of a compound command (&&, ;, a pipe)
         deny is read before ask, and ask before allow; an allow rule cannot carve an exception out of a deny
         a Read deny rule also stops Edit and Write on that path; a Write(path) rule matches nothing, so write Edit(path)
         PowerShell rules have the same shape and ignore case; write each Bash rule a second time as PowerShell(...)
limits:  a rule matches the command as written. "git -C . push", "sh -c '...'" and "/bin/rm" pass a rule written
         for "git push", for the inner command and for "rm". A rule never sees file content, and a Read rule does
         not stop a script that opens the file itself
```

Never force-push, keep the file tools out of the secret files, and ask before a publish:

```json
{
  "permissions": {
    "deny": [
      "Bash(git push --force *)", "Bash(git push * --force *)", "Bash(git push * --force)",
      "Bash(git push -f *)", "Bash(git push * -f *)", "Bash(git push * -f)",
      "PowerShell(git push --force *)", "PowerShell(git push * --force *)", "PowerShell(git push * --force)",
      "PowerShell(git push -f *)", "PowerShell(git push * -f *)", "PowerShell(git push * -f)",
      "Read(./.env)", "Read(./.env.*)"
    ],
    "ask": [
      "Bash(npm publish *)", "PowerShell(npm publish *)"
    ]
  }
}
```

- Merge into the lists that exist. Never replace a list, and never remove an entry that was there.
- Show the diff and wait for the yes before the write. In setup the plan approval is that yes.

This repository denies the following in its own `.claude/settings.json`: a force push, a change of `core.hooksPath`,
`filter-branch`, `filter-repo`, and an edit of the local settings file. Until 0.2 the guard pack wrote the same floor
into a project. Since 0.3 it is offered like any other rule, and the person chooses:

```json
"deny": [
  "Bash(git push --force *)", "PowerShell(git push --force *)",
  "Bash(git push * --force *)", "PowerShell(git push * --force *)",
  "Bash(git push -f *)", "PowerShell(git push -f *)",
  "Bash(git push * -f *)", "PowerShell(git push * -f *)",
  "Bash(git config*core.hooksPath*)", "PowerShell(git config*core.hooksPath*)",
  "Bash(git filter-branch *)", "PowerShell(git filter-branch *)",
  "Bash(git filter-repo *)", "PowerShell(git filter-repo *)",
  "Write(**/.claude/settings.local.json)", "Edit(**/.claude/settings.local.json)"
]
```

- The `Write(...)` entry is there for older hosts. On a current host a `Write(path)` rule matches nothing, and its `Edit(...)` twin is the one that acts.
- A prefix rule misses a spelling such as `git -C x push -f` or `git -c core.hooksPath=x commit`. Branch protection on the remote covers a force push that slips past.

## The hookify path

```yaml
# why: a rule file needs no settings change, but the plugin has limits to know before a rule is put on it
works_when: both hold. `claude plugin list` shows hookify as enabled, and `python3 --version` prints a version
            (the plugin calls python3 by that name; an alias that prints nothing does not count)
otherwise:  use the native path. Enabling or installing a plugin is a consent moment: offer it once, wait for a yes
file:       .claude/hookify.NAME.local.md in the project root, one rule per file, written with the Write tool
header:     name; enabled (true or false); event (bash for shell commands, file for Write and Edit);
            action (warn or block); then pattern for a command rule, or conditions for a file rule
body:       the message in plain words: what was matched, and what to do instead
regex:      Python syntax, case ignored, written unquoted
applies:    from the next tool call, with no restart
gitignore:  add .claude/*.local.md to .gitignore; a rule file is local to the machine and is not shared
```

A command rule, complete:

```markdown
---
name: warn-stage-all
enabled: true
event: bash
action: warn
pattern: git\s+add\s+(-A|--all|\.)(\s|$)
---

This stages every changed file. Check git status for files you did not mean to commit.
```

A file-content rule, complete:

```markdown
---
name: warn-debug-output
enabled: true
event: file
action: warn
conditions:
  - field: content
    operator: regex_match
    pattern: \bdebugger\b|console\.log\(
---

This write adds a debugger statement or a console.log call. Take it out before the commit.
```

```yaml
# why: seen by running the hookify 0.1.1 engine on sample events on 2026-12-01; each line limits what a rule can promise
both_shells: a command rule fires on the Bash tool and on the PowerShell tool
file_rules:  a file rule must use a conditions entry with field content; a simple pattern never matches a Write
indent:      write the conditions entry exactly as shown. With operator and pattern indented two spaces or fewer the
             engine drops both, and the rule then fires on every write
hyphens:     three hyphens in a row inside a pattern end the header there: the rule runs on the part before them
warn:        shows the message to the person only; it never reaches Claude
block:       denies the call and gives Claude no reason; only the person sees the message
any_field:   a conditions entry can match any field of the tool input by name (command, content, file_path, url, prompt)
fails_open:  on any error the engine exits 0 and the call runs: malformed input, a file with no header, a broken regex
events:      the plugin registers PreToolUse, PostToolUse, Stop and UserPromptSubmit, and nothing else
```

- Prefer warn. Put a block that Claude must understand on a permission rule or on the native guard.

## The native path

```yaml
# why: the starter guard is the one mechanism that tells Claude why a call was stopped, and it needs only Node
copy:    hooks/starter-guard.mjs from the skill root to .claude/hooks/NAME.mjs in the project, byte for byte;
         one copy holds every native rule of the project
edit:    the RULES array, and the helper a rule's test calls (forcePush and GIT_PUSH for no-force-push). A rule
         has a name, a pattern (a RegExp on the command text, or on file content with on: 'content'; no g flag)
         or a test (a function of that text that returns true on a match; the shipped no-force-push rule is
         one), an action and a message. The first rule that matches answers, so list the blocks first. Delete
         the example rules the person did not choose, and a helper that no rule calls any more
actions: block: the call does not run, and Claude reads the reason (stderr, exit code 2)
         ask:   the person confirms the call
         warn:  the call runs, and the note reaches the person (systemMessage) and Claude (additionalContext)
reads:   the command text of Bash and PowerShell calls, a quoted string or a commit message included, and, for a rule
         marked on: 'content', the content of a Write call and the new_string of an Edit call; every other call passes
wire:    one PreToolUse entry in .claude/settings.json, shown as a diff before the write; its matcher is "Bash|PowerShell",
         and "Bash|PowerShell|Write|Edit" once a rule reads file content, or that rule never sees a write
live:    the host reloads hooks when the settings file changes; restart the session if the rule does not act
missing: a wired entry whose file is gone or crashes does not stop the call; the host shows a hook error
```

A rule that stops a commit with its checks skipped and tells Claude why:

```js
  {name: 'no-skipped-checks', pattern: /\bgit\s+commit\b.*\s--no-verify(?:\s|$)/i, action: 'block',
    message: 'Commit checks are there to be run. Fix what fails, or ask the person. Do not skip them.'},
```

A rule that reads file content: it warns the person and Claude when a write adds a debugger statement.
It is tested on the content of a Write call and on the new_string of an Edit call, never on a command:

```js
  {name: 'warn-debugger', on: 'content', pattern: /\bdebugger\b/, action: 'warn',
    message: 'This write adds a debugger statement. Take it out before the commit.'},
```

The settings entry that wires the copy. With a content rule in the copy, the matcher becomes
"Bash|PowerShell|Write|Edit":

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash|PowerShell",
        "hooks": [
          { "type": "command", "command": "node", "args": ["${CLAUDE_PROJECT_DIR}/.claude/hooks/NAME.mjs"], "timeout": 10 }
        ]
      }
    ]
  }
}
```

- Add the entry beside the PreToolUse entries that exist. Never replace the list.
- Show the diff, wire after the yes (in setup, the plan approval), then fire the copy.

## Verify by firing

```yaml
# why: a rule that was never fired is a guess, and a rule that fires on everything is broken
each_rule: fire one sample event that must match and read the result; then one that must not match and expect nothing
never:     run the real command to test a rule
settings:  after a settings write, parse the file; a settings file that does not parse protects nothing
proof:     a direct fire proves the rule and its engine, not that the host calls it. Report "fired directly", and
           "seen live" only after a real call was stopped or asked about in the session
report:    one line per rule: the rule in plain words, the mechanism, the file, the sample fired, the result quoted
```

The native guard, from the project root. In bash:

```bash
echo '{"tool_name":"Bash","tool_input":{"command":"git commit --no-verify -m x"}}' | node .claude/hooks/NAME.mjs; echo "exit $?"
echo '{"tool_name":"Bash","tool_input":{"command":"git commit -m x"}}' | node .claude/hooks/NAME.mjs; echo "exit $?"
node -e "JSON.parse(require('fs').readFileSync('.claude/settings.json','utf8'));console.log('settings parse')"
```

For a content rule, fire a Write that must match and an Edit that must not:

```bash
echo '{"tool_name":"Write","tool_input":{"file_path":"src/a.js","content":"debugger;"}}' | node .claude/hooks/NAME.mjs; echo "exit $?"
echo '{"tool_name":"Edit","tool_input":{"file_path":"src/a.js","old_string":"x","new_string":"const a = 1;"}}' | node .claude/hooks/NAME.mjs; echo "exit $?"
```

In PowerShell:

```powershell
'{"tool_name":"Bash","tool_input":{"command":"git commit --no-verify -m x"}}' | node .claude/hooks/NAME.mjs; "exit $LASTEXITCODE"
'{"tool_name":"Bash","tool_input":{"command":"git commit -m x"}}' | node .claude/hooks/NAME.mjs; "exit $LASTEXITCODE"
'{"tool_name":"Write","tool_input":{"file_path":"src/a.js","content":"debugger;"}}' | node .claude/hooks/NAME.mjs; "exit $LASTEXITCODE"
```

```yaml
# why: the three actions answer in three different ways; read the one the rule was written for
block:    the reason on stderr ("no-skipped-checks: Commit checks ...") and exit code 2
ask:      JSON on stdout with "permissionDecision":"ask" and the reason; exit code 0
warn:     JSON on stdout with "systemMessage" for the person and "additionalContext" under hookSpecificOutput for Claude; exit code 0
no_match: nothing printed; exit code 0
```

A hookify rule, with the project root as the working directory, because the engine looks for `.claude` there.
The sample event must carry `hook_event_name`. In bash:

```bash
HOOKIFY="$(node -e "const p=require(require('os').homedir()+'/.claude/plugins/installed_plugins.json').plugins;console.log(Object.entries(p).find(([k])=>k.startsWith('hookify@'))[1][0].installPath)")"
echo '{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"git add -A"}}' | CLAUDE_PLUGIN_ROOT="$HOOKIFY" python3 "$HOOKIFY/hooks/pretooluse.py"
echo '{"hook_event_name":"PreToolUse","tool_name":"Write","tool_input":{"file_path":"src/a.js","content":"debugger;"}}' | CLAUDE_PLUGIN_ROOT="$HOOKIFY" python3 "$HOOKIFY/hooks/pretooluse.py"
echo '{"hook_event_name":"PreToolUse","tool_name":"Write","tool_input":{"file_path":"src/a.js","content":"const a = 1;"}}' | CLAUDE_PLUGIN_ROOT="$HOOKIFY" python3 "$HOOKIFY/hooks/pretooluse.py"
```

In PowerShell, in one call. The first line keeps a byte order mark off the pipe:

```powershell
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
$env:CLAUDE_PLUGIN_ROOT = node -e "const p=require(require('os').homedir()+'/.claude/plugins/installed_plugins.json').plugins;console.log(Object.entries(p).find(([k])=>k.startsWith('hookify@'))[1][0].installPath)"
'{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"git add -A"}}' | python3 "$env:CLAUDE_PLUGIN_ROOT/hooks/pretooluse.py"
```

```yaml
# why: the engine always exits 0, so the JSON it prints is the only result to read
warn:  {"systemMessage": "**[warn-stage-all]**\n..."}
block: {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny"}, "systemMessage": "..."}
empty: {} on a sample that must match means the rule did not fire: the wrong working directory, a header the
       parser dropped, or a pattern that does not match. Fix it before the report
error: {"systemMessage": "Hookify error: ..."} means the engine failed open on the sample itself (a byte order mark,
       input that is not JSON); the rule was not tested. Fix the sample and fire again
```

A permission rule cannot be fired from outside the host. Read the entry back from `.claude/settings.json`, show it,
report it as "host-checked", and tell the person that `/permissions` lists it.

## List, change and remove

```yaml
# why: a rule the person cannot find or undo is a rule they will route around
list:    permission rules: permissions.deny and permissions.ask in .claude/settings.json, or /permissions
         hookify rules:    .claude/hookify.*.local.md
         native rules:     the RULES array of each .claude/hooks/*.mjs that a PreToolUse entry names
change:  edit the entry, the rule file or the RULES array; a settings change is shown as a diff first; fire the rule again
disable: hookify only: set enabled: false in the header
remove:  permission rule: delete the entry
         hookify rule:    delete the file
         native guard:    delete the settings entry first, then the file
```

- Change, loosen or remove a rule only when the person asks, never to get a stopped call through.

## Isolation

```yaml
# why: no rule on this page is a boundary, and setup says so. The host facts are in references/current-platform-contract.md,
#      section "Isolation" (read 2026-12-07); these lines are what setup does with them
what_holds: a permission deny rule (it blocks in every permission mode), git as the undo, a worktree for a risky worker,
            and Claude Code's sandbox or a container where the platform has one
sandbox:    macOS, Linux and WSL2 only. It wraps shell commands; the file tools, hooks and MCP servers run outside it
windows:    on native Windows Claude Code runs commands unsandboxed. A boundary there is WSL2 (the sandbox runs inside it)
            or a container; without one, what holds is the deny rules, git and worktrees
retired:    until 0.2 Eidolon shipped a guard pack that judged shell commands from their text. It was never a boundary, and 0.3
            removed it (docs/decisions/2026-12-07-v0.3-small-plugin.md). A project that still runs it:
            docs/migrating-from-the-guard-pack.md
```

- Print the isolation advice in the plan, for the platform that recon found. On native Windows say that the sandbox does not run there.
- Offer the deny rules of "A permission rule" and write the ones the person picks, each as `Bash(...)` and as `PowerShell(...)`.
- Change no sandbox, permission-mode or container setting. Those are the person's switches; name the setting and stop.
- Never describe a hook, a hookify rule or a deny rule as isolation.
