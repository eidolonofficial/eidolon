# Example personas

These are NOT base-roster members, and scripts/emit-agents.mjs never turns them into
agents: it reads the roster in the folder above and skips this one. They show what
Eidolon generates for a specific codebase, drafted to the same depth as a hand-built
persona by the construction template (references/persona-template.md), anchored to real
named standards, and passing the anti-synthetic rail (scripts/persona-lint.mjs).

The examples come from other projects, and each may name that project's own tools and files. Read
them as patterns, never as files to install: geospatial-viz-engineer names scripts/eyes.mjs, which is
not in this repository.

## Example hired experts

They demonstrate per-persona generation
(references/persona-template.md, section "Hiring an expert (per-persona generation)"): an expert generated at runtime to fit a
codebase need. Two were drafted for a hypothetical codebase. The third is a real hire,
kept as it was written for its project, so its anchors, its capture tool and its
anti-behaviors name that project and are not general rules. Each carries the runnable
header (description, tools, model, effort), as a real hire does.

| Example | Generated for | Anchors |
|---|---|---|
| payments-cardholder-data-engineer | a codebase that stores or moves card data | PCI-DSS v4.0, PCI DSS Req 3, CDE scope-minimization, tokenization, OWASP ASVS |
| clinical-safety-health-data-engineer | a codebase handling PHI / clinical decision support | IEC 62304, ISO 14971, HL7 FHIR R4, HIPAA |
| geospatial-viz-engineer | the fraud-forensic-replay project's WebGL globe and map layers (hired 2026-06-11) | MapLibre GL JS v5 documentation, deck.gl 9.x documentation, that project's playhead doctrine, the compositor-only animation budget |

A real hire is generated per project at PLAN, approved by the person with the plan at high_risk only (at
other tiers the plan names it and adds no stop), and recorded in the coverage manifest (who, against which standard) and the decision log
(which detection signal produced it). A hire that cannot name its framework anchor is
rejected by the rail: no anchor, no seat. In its own project a hire becomes an agent
through the emit step in references/persona-template.md (section "Hiring an expert (per-persona generation)").

## Example primary persona

The house persona of another project, kept as a worked example of the Stage 2.5
interview (references/persona-template.md, section "The primary persona").

| Example | Built for | Anchors |
|---|---|---|
| fraud-forensic-replay-primary | the day-to-day agent of the fraud-forensic-replay project | PEP 8 and typed Python, strict TypeScript and React 19, OWASP ASVS at the API boundary |

A primary persona runs as the main session, so it carries no tools, model or effort. It
carries a `## Problem solving` section instead, which the lint requires of any file
named `*-primary.md`.
