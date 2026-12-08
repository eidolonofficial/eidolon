# Decision records: what is in force

Records in docs/decisions/ are append-only: an old record is never edited, and a newer record says what it replaces. This
index is the one place that says which records still hold. It was written on 2026-12-01 from each
record's own text and from what is in the tree on that day; where it and a record disagree, the
record's text is the source, and the index is corrected by a new line here.

Three states:

- **In force**: the record's rules hold today.
- **In force in part**: some of its rules hold; the line says which newer record replaced the rest.
- **Superseded**: a newer record replaced it, or the mechanism it describes is no longer in the tree.
- **History**: a log of a run or a study; it set no standing rule, or its rules were re-applied elsewhere.

| Record (in docs/decisions/) | State | Notes |
|---|---|---|
| 2026-12-07-v0.3-small-plugin.md | In force | Eidolon 0.3 is a small plugin: the guard pack, its shell parser and the installer flags --guards and --unwire are retired; a project that is still wired is refused at upgrade; autopilot mode, two references and the skill-scout agent leave; the Workflow tool is required; the readme gate and the skip table are retired with the code they checked. Carried out in Waves 0 to 6 of docs/spec/2026-12-02-eidolon-0.3-wave-plan.md; the last sections of the record hold the final review, the checker run and the release preparation |
| 2026-12-02-guard-pack-frozen.md | In force in part | The freeze held until 0.3. Decisions 3 and 5 (the pack keeps working; "planned for 0.3") are replaced by 2026-12-07, which retires the pack; decision 4 holds: isolation comes from permission rules, git and, where the platform has one, the sandbox or a container |
| 2026-12-01-v0.2-hooks-as-examples-and-swarm-executor.md | In force in part | Decisions 1 and 2 (the pack as an opt-in example; --guards and --unwire), the pack lines of "Rules kept on purpose" and the direct-dispatch fallback of decision 5 are replaced by 2026-12-07; the rest holds: setup generates a project's own rules, the build executor, the runnable roster, Hearth as a plugin, the list of rules removed or loosened |
| 2026-10-13-archive-branches-and-v010-re-cut.md | In force in part | Decisions 4 and 5 (hooks wired on every project install, a wave plan as a gate before any swarm) are replaced by 2026-12-01; the rest holds (Claude Code only, the removals, the archive branches) |
| 2026-09-09-reviewed-persona-pipelines.md | Superseded | The persona-pipeline CLI was removed by the 2026-10-13 re-cut and rebuilt on Claude Code primitives |
| 2026-09-09-persona-pipelines-and-review-repairs.md | Superseded | Same as the record above |
| 2026-07-09-feature-triage-study.md | History | A study; its verdicts were re-applied by the 2026-10-13 re-cut |
| 2026-07-03-fable-behavior-pack.md | In force in part | Its premises about one model generation and the hooks it names (not in the tree) are replaced by 2026-12-01; fable-conductor stays a controller-only persona |
| 2026-07-03-controller-lock-fable-conductor.md | In force in part | The controller-only lock holds as persona text and through scripts/emit-agents.mjs, which makes no agent file for a persona tagged [CONTROLLER-ONLY]; the hook that enforced it left with the guard pack (2026-12-07); its model premises are replaced by 2026-12-01 |
| 2026-06-17-codebase-memory-primary-orient.md | In force | An optional template hook (hooks/codebase-memory-orient.mjs), never wired by the installer |
| 2026-06-16-fold-asi-evolve-evolve-mode.md | Superseded | The engine and the evolve mode were removed by the 2026-10-13 re-cut |
| 2026-06-14-agent-security-awareness-training.md | Superseded | The attestation ceremony was removed by the 2026-10-13 re-cut; references/security-policy.md is the policy in force |
| 2026-06-13-uncertainty-research-swarm-ladder.md | In force in part | The ladder holds (references/conductor-standard.md section 9); the model cascade by version is replaced by 2026-12-01 (aliases only) |
| 2026-06-11-hardened-automine.md | In force in part | The memory-sync template (hooks/memory-sync.post-commit.sh) remains, unwired by default |
| 2026-06-11-consent-gated-superagent.md | Superseded | The mechanism it describes is not in the tree on 2026-12-01; the consent moments in force are in SKILL.md and references/conductor-standard.md section 8 |
| 2026-06-10-operating-discipline-expediter-lock.md | In force in part | The operating discipline and the Expediter lock hold as persona text; the hook that enforced the lock left with the guard pack (2026-12-07); the advisor guard is not in the tree; the loop suite's fixed lease was replaced by 2026-12-01, and the loop suite left with autopilot mode in 0.3 (2026-12-07) |
| 2026-06-09-seat-time-anchor.md | In force | No anchor, no seat (scripts/persona-lint.mjs; the hook that also checked it left with the guard pack, 2026-12-07) |
| 2026-06-09-ai-review-receipt.md | Superseded | The review receipt ceremony was removed by the 2026-10-13 re-cut |
| 2026-06-08-v2-step6-catalog-hooks-scaling.md | History | Build log; the catalog is references/antibehavior-catalog.md; the hooks it built left with the guard pack (2026-12-07) |
| 2026-06-08-v2-step5-expert-hiring.md | History | Build log; hiring today: references/persona-template.md, section "Hiring an expert (per-persona generation)"; the find-skills reach and the scout left in 0.3 (2026-12-07) |
| 2026-06-08-v2-step4-ship-and-upload.md | History | Build log; the ship swarm today: references/review-swarms.md |
| 2026-06-08-v2-step3-review-breadth.md | History | Build log |
| 2026-06-08-v2-step2a-engineering-personas.md | History | Build log; the roster today: references/personas/ and agents/ |
| 2026-06-08-v2-slice1.md | History | Build log |
| 2026-06-08-v2-final-pass.md | History | Build log |
| 2026-06-08-v1-canary.md | History | Build log |
| 2026-06-08-cross-session.md | History | Build log; the cross-session verify today: references/cross-session.md |

This index sits outside docs/decisions/ so that it can be edited: to retire guidance, add a record that says what it replaces, then change its line here.
