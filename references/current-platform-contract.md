# Current platform contract

Claude Code only. This file is the freshness boundary for host behavior: it wins over dated
model, skill loading, hook and orchestration claims elsewhere in Eidolon when they conflict
with the running host or the first-party documentation. Terms of art (conductor, worker, wave
plan, brief) are defined in references/glossary.md.

## Versions

```yaml
# why: a documented behavior can be missing from the build that runs the session
verified:     2026-12-01, against the documentation for Claude Code 2.1.333 at https://code.claude.com/docs/en
refreshed:    2026-12-07, the sections "Isolation" (the sandboxing, permissions, permission-modes and sub-agents pages) and
              "Unattended runs" (the scheduled-tasks, routines and goal pages, read through a fetch agent)
tag:          a bracket such as [2.1.295] after a claim is the first version that has it; the claim does not hold on an older build
untagged:     an untagged claim is current documentation and is not verified on an older build
two_builds:   one machine can hold two builds: the desktop app carries its own, and an older claude can sit on PATH
which_runs:   claude --version reports the PATH build; a desktop session runs the desktop build and names it in AI_AGENT (observed, not documented)
```

- Find the version of the build that runs the session before relying on a tagged claim.

## Models and agent files

```yaml
# why: the roster in agents/ is generated into this shape, and the host ignores a wrong field without a message
location:        .claude/agents/NAME.md in a project, ~/.claude/agents/ for a person, agents/ in a plugin
required:        name and description; a file with no description is skipped; an unknown field is ignored silently
fields:          name, description, tools, disallowedTools, model, effort, maxTurns, permissionMode, skills, mcpServers, hooks,
                 memory [2.1.33], background, isolation, color, initialPrompt, omitClaudeMd [2.1.271],
                 autoCompactWindow [2.1.296], experimental.cacheTtl [2.1.248]
name:            at most 256 characters, no colon, no leading hyphen; it need not match the file name; hooks receive it as agent_type
tools:           a comma string or a YAML list; when omitted the agent inherits every tool
disallowedTools: the same format; an entry removes the whole tool, even an entry scoped like Bash(git push *)
tool_scope:      whether a scoped entry such as WebFetch(domain:HOST) in tools limits the agent is not documented (read
                 2026-12-02); scope a tool with a permission rule in settings, which the documentation says applies to the main
                 conversation and to subagents, or with a PreToolUse hook in the agent's frontmatter
model:           sonnet | opus | haiku | fable | inherit, or a full model id; inherit and an omitted key both mean the parent's model
model_order:     the model on the Agent call (alias only), then the file, then CLAUDE_CODE_SUBAGENT_MODEL, then the parent;
                 CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1 [2.1.257] ignores the call and the file
effort:          low | medium | high | xhigh | max, as far as the model has the level (xhigh falls back to high on a model without it);
                 it overrides the session level but not CLAUDE_CODE_EFFORT_LEVEL; CLAUDE_CODE_SUBAGENT_EFFORT sets a default [2.1.315]
maxTurns:        an integer
permissionMode:  default | acceptEdits | auto | dontAsk | bypassPermissions | plan | manual (manual is an alias for default)
isolation:       worktree is the only value
background:      true always runs the agent in the background
skills:          the named skills are injected in full at start; the first 32 names are used
plugin_agents:   permissionMode, mcpServers, hooks and initialPrompt are ignored in an agent that a plugin ships
reload:          agent files are watched and an edit applies within seconds with no restart, except under an --add-dir directory
                 or with --disable-slash-commands
```

- Write only the fields above into an agent file.

## Hooks

```yaml
# why: a generated rule depends on which reader a hook's output reaches
events_used:     PreToolUse (a generated guard), SessionStart and PreCompact (the template hooks), out of the 34 the host has
not_used:        no hook that Eidolon ships or generates runs on PostToolUse, SubagentStart or SubagentStop since 0.3. One fact is
                 kept, because it cost a loop to learn: on SubagentStop a block reason and an additionalContext both keep the
                 worker running and reach the worker, never the parent (docs/decisions/2026-12-01-v0.2-hooks-as-examples-and-swarm-executor.md)
newer_events:    a settings file that names PreSkillShellCommand [2.1.332] opens a startup dialog on an older build
exit_codes:      0 applies the JSON on stdout; 2 blocks where the event can block; any other code is a non-blocking error and the action proceeds
fail_open:       a hook that is missing, crashes or times out lets the action go ahead
on_failure:      the key onFailure set to block turns that failure into a block: command and http hooks [2.1.295],
                 mcp_tool hooks [2.1.328]; it has no effect on SubagentStop, Stop or background hooks
person_or_model: systemMessage reaches the person and not the model (a hookify rule's message travels in it); the model reads additionalContext
continue_false:  continue set to false stops Claude; it does not block a PreToolUse call
live_edits:      a hook edit in a settings file applies to the running session; restart if it does not show after a few seconds
powershell_pipe: observed on 2026-12-01, not documented: in Windows PowerShell 5.1 a string piped to a native program carries a
                 UTF-8 byte order mark, so a sample event can fail to parse (the hookify engine then fails open); set
                 [Console]::InputEncoding to UTF-8 without a byte order mark first ([System.Text.UTF8Encoding]::new($false))
```

```yaml
# why: each event answers in its own way, and an answer sent to the wrong reader is lost
PreToolUse:
  decide:        hookSpecificOutput.permissionDecision is allow | deny | ask | defer; deny beats defer, defer beats ask, ask beats allow;
                 a top-level decision and reason are deprecated for this event
  deny:          reaches the model only as permissionDecisionReason, or as stderr with exit code 2
  ask:           prompts the person, labelled [settings], [plugin:NAME] or [skill]; its reason is shown to the person
  context:       additionalContext reaches the model
SessionStart:
  decide:        it cannot block; plain stdout and additionalContext become context
PreCompact:
  decide:        decision block with a reason, or exit code 2, blocks; plain stdout becomes compaction instructions
```

- A guard that must block exits 2 with the reason on stderr, or returns permissionDecision deny with a reason; never rely on another exit code.
- Do not assume a hook runs because settings name it; a missing file fails open unless onFailure is block on a build that honors it.
- Put what the model must read in permissionDecisionReason, additionalContext or stderr with exit code 2; systemMessage is for the person.
- Name only the events in events_used in a generated settings entry.

## Subagents at run time

```yaml
# why: a wave plan leans on nesting, background runs and worktree isolation, and each has a limit
nesting:         a subagent can spawn subagents, 3 layers below the main conversation by default [2.1.219];
                 CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH [2.1.217] sets the count and 1 turns nesting off; at the limit the Agent tool is withheld
concurrency:     20 subagents at once (CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS) [2.1.217]
background:      a subagent that Claude spawns from the main conversation starts in the background: in the terminal [2.1.232];
                 in -p, the SDK, the desktop app and VS Code [2.1.302]
wait:            CLAUDE_CODE_FORK_SUBAGENT=0 or CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1 makes Claude wait for it
background_run:  a smaller built-in tool set; its permission prompts surface in the main session; its result arrives as a
                 completion notice in a later turn
worktree:        isolation set to worktree in the agent file or on the Agent call; the copy branches from the default branch, not from
                 the parent's HEAD; Bash git commands that redirect into the main checkout are blocked, and PowerShell gets only
                 the working-directory check
message:         SendMessage with to set to the agent id (a name needs agent teams) resumes a finished or TaskStop-stopped subagent
                 in the background; a message to a running agent is not documented
stop:            Claude calls TaskStop; the person presses x in /tasks; a subagent the person stopped does not resume by itself
                 and refuses a message
removed_tools:   AskUserQuestion, EnterPlanMode, ScheduleWakeup and Workflow are removed from every subagent
```

- Have a worker return a question for the person to the controller; a worker cannot ask, and only the main session starts a Workflow.

## Worktree sessions

```yaml
# why: a hook can run against the main checkout while the work happens in a worktree
desktop_session: a desktop worktree session reads settings, hooks, skills, agents, commands and .mcp.json from the main checkout;
                 hook commands run there and ${CLAUDE_PROJECT_DIR} points at it; CLAUDE.md and .claude/rules/ load from the
                 worktree; the hook input cwd gives the worktree path
cli_session:     a CLI session started inside a worktree reads .claude/settings.json from the worktree; the value of
                 ${CLAUDE_PROJECT_DIR} there is not documented
enter_worktree:  after EnterWorktree, ${CLAUDE_PROJECT_DIR} stays at the root the session started in and the hook input cwd
                 follows into the worktree
read_through:    skills, agents and commands are read from the main checkout when the worktree has no .claude/skills of its own
                 (skills [2.1.277]); a worktree with its own copy loads only that copy
approvals:       a "don't ask again" approval is saved to the main checkout's .claude/settings.local.json [2.1.211];
                 on Windows the file stays with the worktree
```

- Do not treat ${CLAUDE_PROJECT_DIR} as the tree being edited; in a desktop worktree session it is the main checkout and the event's cwd is the worktree.

## Workflow scripts

```yaml
# why: workflows/eidolon-pipeline.js is the build executor, and these are the limits it runs inside
what:            a JavaScript script that orchestrates subagents, run by the Workflow tool [2.1.154]
where:           .claude/workflows/ in a project, ~/.claude/workflows/ for a person, workflows/ in a plugin; the project copy wins a name clash
start:           /NAME for a saved script; /PLUGIN:NAME for a plugin's, with NAME from the script's meta;
                 the Workflow tool takes script, name, scriptPath and args
keyword:         the word workflow or ultracode in a typed prompt also starts one, but not in -p, a scheduled prompt or a webhook
from_a_skill:    whether a skill or a command can start a run is not documented; Eidolon has the main session call the Workflow tool
                 with scriptPath
shape:           the first statement is export const meta = { name, description } as a plain literal; the body is plain JavaScript
                 with top-level await; agent(), parallel(), pipeline(), phase(), log() and a global args are provided;
                 agent() returns null when stopped or on an unrecoverable error; a schema option forces JSON output
limits:          16 agents at once by default, and CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS sets 1 to 256 [2.1.269];
                 4,096 items per parallel() or pipeline() call; 1,000 agents per run; no import(), no filesystem, no shell and no
                 question to the person mid-run; Date.now(), Math.random() and new Date() with no argument throw
edit:            /reload-skills [2.1.152] reads the workflow directories again; the bundled /workflow-authoring skill [2.1.248] documents the API
caller_tree:     every agent that workflows/eidolon-pipeline.js starts runs in the caller's tree; it isolates none in a worktree
```

- What a build does with the tool, and where the tool is missing: references/build-pipeline.md, section "Executor".

## Headless runs

```yaml
# why: an unattended run has nobody to answer a prompt, so every ask is settled before it starts or it becomes a denial
default_mode:    a -p run with no mode set starts in Manual [2.1.302]; a call that needs approval is denied unless a rule,
                 a hook or --permission-prompt-tool approves it
no_prompts:      --permission-prompts none [2.1.259] denies whatever would prompt and tells Claude that nobody can approve; the run
                 continues; permissions.denyInsteadOfPrompting in settings does the same
tool_flags:      --allowedTools skips the prompt for the tools it lists; --tools limits which tools exist; --disallowedTools removes
                 a tool or denies a scoped rule; --permission-mode takes acceptEdits, auto, bypassPermissions, manual, dontAsk or plan
settings_flags:  --setting-sources takes user, project and local; --settings takes a file path or inline JSON
hook_ask:        a hook ask with nobody present is a denial, and Claude reads permissionDecisionReason in the tool result; defer
                 works only in -p; a PermissionRequest hook can still approve
user_skills:     whether --setting-sources project leaves out the skills in ~/.claude/skills is not documented for the CLI
bare:            --bare skips hooks, skills, plugins, MCP and CLAUDE.md, and hooks passed with --settings do not run in it;
                 without --bare a -p run runs project hooks even in an untrusted folder
workflow:        a -p run starts a Workflow only with an allow rule, Workflow or Workflow(NAME)
workflow_seen:   observed on 2.1.335, 2026-12-08: Workflow(NAME) starts a script saved under that name and refuses a call by
                 scriptPath ("Review dynamic workflow before running"); the bare Workflow rule starts the scriptPath call. A
                 project install has no saved name for workflows/eidolon-pipeline.js, the plugin has eidolon:eidolon-pipeline
claude_dir_seen: observed on 2.1.335, 2026-12-08: a Write under .claude/ in the project is refused in -p as "a sensitive file"
                 under Write, Edit, Edit(.claude/waves/**) and Edit(/.claude/waves/**), and with --permission-mode acceptEdits;
                 a Write elsewhere in the project runs. The wave plan, the findings table and the packet live in .claude/waves/
```

- List the tools an unattended run needs with --allowedTools before it starts; a hook ask met by nobody is a denial.
- Under -p on 2.1.335 a standard or high_risk build in a project install reaches the executor only with the bare
  Workflow rule (workflow_seen), and cannot write its wave files where references/build-pipeline.md puts them
  (claude_dir_seen).

## Plugins

```yaml
# why: the plugin is the first install route, and its names and paths follow the host's rules
manifest:        .claude-plugin/plugin.json, optional; only name is required; validate warns about an unknown top-level key,
                 and the host drops it
marketplace:     .claude-plugin/marketplace.json; name, owner and plugins are required, and each plugin entry needs name and source
folders:         at the plugin root and never inside .claude-plugin/: skills/, commands/, agents/, workflows/, hooks/hooks.json,
                 .mcp.json, output-styles/ and bin/ among others; a CLAUDE.md at the plugin root is not loaded
manifest_paths:  commands, agents, outputStyles and workflows replace the default folder; skills adds to skills/; hooks and
                 mcpServers merge with the default file; agents takes .md files, not a folder
names:           a skill is /PLUGIN:SKILL (the bare name works only when no other command has it), an agent is PLUGIN:AGENT
                 and is invoked as @agent-PLUGIN:AGENT, a workflow is /PLUGIN:NAME
install:         claude plugin marketplace add OWNER/REPO (with --scope user, project or local), then
                 claude plugin install PLUGIN@MARKETPLACE; in one step, claude plugin install PLUGIN --marketplace OWNER/REPO [2.1.292];
                 inside a session, /plugin marketplace add PATH
sources:         the shell command and the session command take the same sources: a local directory (or its marketplace.json),
                 OWNER/REPO or a git URL; #REF after OWNER/REPO or a git URL pins a branch or tag. A commit is pinned only as the
                 ref of a source object, such as an extraKnownMarketplaces entry [2.1.324]; inside marketplace.json a github, url
                 or git-subdir plugin source takes ref and sha (the full 40-character commit, which wins), and an npm source a
                 version (read 2026-12-02)
project_scope:   enabledPlugins in .claude/settings.json, keyed PLUGIN@MARKETPLACE with true or false, turns a plugin on for
                 everyone who opens the project and does not install it; claude plugin install PLUGIN@MARKETPLACE --scope project
                 writes it; a person opts out with false in .claude/settings.local.json
validate:        claude plugin validate PATH (with --strict) checks a plugin or marketplace manifest, or the skills, agents and
                 commands in a folder; exit 1 on a failure, 2 on an unexpected error; --json [2.1.259]
one_session:     claude --plugin-dir PATH (a folder or a .zip, repeatable) loads a plugin for one session and overrides an
                 installed plugin of the same name; /reload-plugins picks up its edits
own_plugin:      Eidolon's own plugin ships no hooks/hooks.json and no hooks key in its manifest: the host loads both for
                 everyone who installs a plugin, so either would wire hooks with no opt-in; Eidolon wires none
```

## Skills

```yaml
# why: with two copies under one skill name, a session can run the older Eidolon and give no sign of it
same_name:       with one name at user level and project level the user-level copy wins; enterprise wins over both
reload:          ~/.claude/skills and .claude/skills are watched and an edit applies in the running session; /reload-skills [2.1.152]
                 scans again; a plugin's agents/, hooks/ and .mcp.json need /reload-plugins
invoke:          Claude can call any skill through the Skill tool unless the skill sets disable-model-invocation to true
cross_plugin:    whether a skill's instructions may call another plugin's command or skill is not documented
```

- Keep one copy of eidolon per machine, or keep every copy at the same version.
- List ~/.claude/skills, .claude/skills and the installed plugins before trusting which SKILL.md a session reads.
- Do not ask for a restart after a skill edit; check that the running session sees the change.

## Settings

```yaml
# why: these keys are the person's choice, and a project-scope value reaches everyone who opens the project
effortLevel:     low | medium | high | xhigh; a settings file does not accept max
max:             a valid level that settings do not persist: --effort max holds for one session, CLAUDE_CODE_EFFORT_LEVEL=max
                 for as long as the variable is set
maxEffortLevel:  a cap [2.1.267]: low | medium | high | xhigh | max, where max means no cap; when several scopes set it, the lowest applies
user_scope:      newer models ignore a top-level effortLevel in user settings and start at their own default; /effort saves
                 per-model values under modelSettings [2.1.251], which wins over the top-level key in the same file
project_scope:   in project, local and managed settings effortLevel applies to every model; project settings outrank user settings
precedence:      CLAUDE_CODE_EFFORT_LEVEL, then /effort in the session, then --effort, then settings, then the model's default
installer:       scripts/install.mjs never writes effortLevel, maxEffortLevel or env.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH
```

## Isolation

```yaml
# why: Eidolon ships no guard and judges no command; this is what the host gives, and where it does not reach. Read on the
#      sandboxing, permissions, permission-modes and sub-agents pages on 2026-12-07
deny_rules:      a permissions.deny rule blocks in every permission mode, bypassPermissions included; allow rules have no effect
                 in bypassPermissions; a subagent runs under the same permission rules as the main conversation
rule_reach:      a Bash rule matches the command text Claude writes, so it covers the usual spelling and is not a boundary
                 around the program; PowerShell rules have the same shape and are separate rules; Edit rules apply to every
                 built-in tool that edits files; a Write(path), Glob(path) or Grep(path) rule matches nothing
sandbox:         wraps the shell commands Claude runs and the processes they start. Writes: the working directory, a per-user temp
                 directory and directories the person added. Network: a proxy whose allowed domains start empty. Off by default;
                 /sandbox or sandbox.enabled set to true turns it on
platforms:       the sandbox runs on macOS, Linux and WSL2. On native Windows Claude Code runs commands unsandboxed; to use the
                 sandbox on a Windows machine, run Claude Code inside a WSL2 distribution. sandbox.failIfUnavailable set to true
                 makes Claude Code exit at startup where the sandbox cannot run
outside_sandbox: the built-in file and web tools (Read, Edit, Write, WebFetch, WebSearch follow permission rules instead), command
                 hooks, local MCP servers, LSP servers, mods, a command the person types at the ! prompt, excluded commands, and
                 a retry that Claude asks to run unsandboxed
retry:           sandbox.allowUnsandboxedCommands set to false turns the unsandboxed retry off; an ask rule for
                 Bash(dangerouslyDisableSandbox:true) prompts for it, in bypassPermissions too
one_boundary:    to put every tool and process behind one boundary, run the Claude Code process itself in a container or a
                 virtual machine
```

- Say plainly that the sandbox does not run on native Windows, and that WSL2 or a container is the way to a boundary there.
- Write every command rule twice, as Bash(...) and as PowerShell(...), and a file rule as Edit(path) or Read(path).
- Never call a hook or a deny rule isolation; they are checks on what Claude writes.

## Unattended runs

```yaml
# why: until 0.2 Eidolon had a mode that set these up; since 0.3 it names the host's own means and stops there
loop:      /loop, a bundled skill, runs a prompt on an interval, or self-paced, while the session is open; the smallest
           interval is one minute, a recurring task expires 30 days after it starts, and a session holds at most 50
goal:      /goal sets a completion condition for the session; a model checks it after each turn, and Claude starts
           another turn until it is met
schedule:  /schedule creates a cloud scheduled task (called a routine before). It runs on Anthropic's infrastructure on a
           fresh clone with no local files, needs a claude.ai subscription login, and is in research preview
versions:  the pages give no minimum version for any of the three as a whole
```

- When a person wants something to keep running, name these three and what each needs. Write none of them for the person.

## Install routes

```yaml
# why: every route installs the same skill, and none wires a hook
plugin:          Hearth, the distribution of Eidolon, ships it as a Claude Code plugin, the first route; the roster agents are then
                 available as eidolon:NAME with no copy
other_routes:    Hearth also ships a zip and an npm package
installer:       node scripts/install.mjs --project PATH previews (--dry-run asks for the preview by name), then installs the skill
                 with no hooks, no deny rules and no settings file; --home PATH installs only the skill, at user level;
                 applying needs --yes --expect-plan DIGEST, and a person runs it
wired_project:   the hook entries that the guard pack wrote carry onFailure set to block from 0.1.1 on (in 0.2 the pack was
                 wired only with --guards), so a project that still runs that pack would block its own tool calls once the
                 skill under it is replaced. The installer refuses such a project, and such a folder under --home, inside
                 planInstall and so through Hearth too, until a person takes the wiring out with the 0.2.0 installer
                 (docs/migrating-from-the-guard-pack.md)
```

- Show the installer preview and leave --yes to the person.
- When the installer refuses a wired project, give the person the refusal as it is printed; never take that wiring out yourself.

## Freshness rule

- Treat a host behavior that this file does not state as a hypothesis, and every claim here as one once the host documentation is newer than the version above.
- Before changing a model name, a skill location, a hook schema, restart behavior or an agent primitive, check the running host or the first-party documentation, then update this file and any test that pins it.
- Let repository state and executed evidence outrank a remembered assumption.
