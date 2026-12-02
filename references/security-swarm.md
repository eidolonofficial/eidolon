# Security swarm (red and blue)

The security review of the build pipeline (references/build-pipeline.md), run from the standard tier
up beside the trust-and-safety and code-review lenses (references/review-swarms.md). Red, the persona
security-red, attacks the change. Blue, the persona security-blue, holds it to a defender's rubric.
Terms are in references/glossary.md.

```yaml
# why: the pair is bound by contract, so a finding cannot close on the word of the agent that fixed it
red:        attacks: it works the attacker checklists below; one lens in all at standard, one lens per
            attack surface the plan names at high_risk
blue:       defends: it judges the change against the defender rubric below, at the level the tier
            picks, and names the fix recipe for each finding
pairing:    every red finding becomes a hardening task, and it closes only when a post-fix verify
            passes on a signal independent of the one that detected it
executor:   red and blue are lenses; the fix loop makes the fix, and the round's separate checker runs
            the detection again, which is the post-fix verify (references/build-pipeline.md, section
            "Executor")
checked_on: 2026-06-08, each standard and tool against its primary source; versions are pinned
            because these standards move
refetch:    at high_risk only: fetch every cited URL again at CLOSE, require an exact match of the
            control identifier, and downgrade a citation whose URL is dead or has moved
```

## Red-team methodology (the attacker checklists)

```yaml
# why: a named coverage map means a skipped category is visible, not silent
wstg:        # OWASP Web Security Testing Guide; at high_risk the plan splits these across the red lenses
  categories: [information-gathering, configuration-and-deployment, identity-management,
               authentication, authorization, session-management, input-validation,
               error-handling, weak-cryptography, business-logic, client-side, api]
  url: https://owasp.org/www-project-web-security-testing-guide/
owasp_top10: # tag every finding against both the 2025 and the 2021 list
  note: in the 2025 list SSRF is folded into Broken Access Control, and Software Supply Chain
        Failures is new at A03
  url: https://owasp.org/Top10/
mitre_attack: # the threat model; map each action to a tactic and a technique (TA and T ids)
  tactics: 14 Enterprise tactics, a shared kill-chain coverage map
  url: https://attack.mitre.org/
api_top10:   # for API-heavy repositories (broken object-level authorization and the rest)
  year: 2023
  url: https://owasp.org/API-Security/
```

## Blue-team methodology (the defender pass or fail rubric)

```yaml
# why: a pass or fail rubric makes the defense checkable instead of a matter of taste
asvs:        # OWASP ASVS v5.0.0, 17 chapters (not the old V1 to V14 layout)
  level: L1 | L2 | L3   # L1 at standard, L2 at high_risk, L3 only when the spec asks for it
  url: https://owasp.org/www-project-application-security-verification-standard/
ssdf:        # NIST SP 800-218; maps the swarm onto a recognized secure-development frame
  groups: [prepare-the-organization, protect-the-software,
           produce-well-secured-software, respond-to-vulnerabilities]
proactive_controls: # OWASP Proactive Controls 2024 and the Cheat Sheet Series
  use: the fix recipe blue names for each finding
```

## Tooling

```yaml
# why: real scanners, not described checks; trivy and checkov each span several categories, so stages collapse onto them
sast:          [semgrep (LGPL-2.1, 30+ languages), bandit (python), gosec (go), eslint-plugin-security (js)]
sast_caution:  brakeman (rails) is dual licensed; check its terms before commercial use
secret_scan:   [gitleaks (MIT, feature-frozen), trufflehog (verifies live credentials)]
sca:           [osv-scanner, trivy, grype, npm audit, pip-audit, cargo-audit]
dast_recon:    [owasp-zap baseline (CI-safe spider and passive scan), nuclei (template-based)]
iac_container: [checkov, "trivy config"]   # tfsec is deprecated in favor of trivy; not used for new work
supply_chain:  [openssf-scorecard, syft (SBOM)]
```

```yaml
# why: a license must not leak into the swarm, and a dynamic scan needs something to hit
isolate:  trufflehog is AGPL-3.0 and brakeman is dual licensed; run both as isolated subprocesses,
          never linked into the swarm
static:   SAST, the secret scan, SCA, IaC and supply chain run against the working tree and always apply
dynamic:  ZAP and nuclei need a running, reachable app; run the dynamic pass only with a deployed
          target, and with none record the dynamic categories as not run in the coverage manifest
```

## The hardening pattern (red and blue each carry all four)

```yaml
# why: each side names the way it could fake its work, and the proof that it did not
red:
  handwaving_looks_like:  synthetic findings; "looks vulnerable"; skipped categories
  evidence_it_hands_over: a reproducible proof of concept, or the exact line and the exploit path, per finding
  fire_drill:             high_risk only: a planted vulnerability must be caught at the right file and line
  blocks_closeout:        no coverage manifest; a finding without evidence; at high_risk, a missed fire drill
blue:
  handwaving_looks_like:  fix-without-fix: passing a fix that hardens the matched string and not the vulnerability
  evidence_it_hands_over: the rubric item, pass or fail, with the line that decides it; for a fix, the
                          post-fix verify passing on a signal independent of the detection
  fire_drill:             high_risk only: a cosmetic fix (the matched variable renamed) must still fail
                          the post-fix verify
  blocks_closeout:        a fix counted without a passing post-fix verify; a failing fix is reopened
```

## The anti-handwave gates

The security pass cannot reach closeout unless these hold. The controller judges the last one from the
manifest and the findings on disk, never from the swarm's own report.

1. **Coverage manifest.** List every WSTG category and every ASVS chapter the pass ran, what each
   found, what it confirmed clean, and what it did not run and why. The absence of a finding is
   never read as clean.
2. **Seeded-defect fire drill, at high_risk only.** Before the real pass, plant a known defect (a SQL
   injection, a hardcoded secret). Red must catch it at the right file and line; a lens that misses
   is not trusted until it can (references/review-swarms.md, section "The lens verdict").
3. **Literal evidence per finding.** A reproducible proof of concept, or the exact line with the OWASP
   or CWE identifier and the exploit path. Never "looks vulnerable".
4. **Independent post-fix verify.** Every fix is checked by running red's detection and the ASVS
   check again, on a signal independent of the one that made the fix. A fix that does not pass is
   reopened.
5. **Closeout check.** The controller does not close or commit unless the manifest exists, every
   finding carries evidence, every fix passed its post-fix verify, and at high_risk the fire drill
   passed; each is read from disk.

## How red and blue close a finding

```
red detects  ->  finding (file and line, OWASP or CWE id, exploit path, severity)
             ->  hardening task, with blue's fix recipe
             ->  the fix
             ->  post-fix verify: red's own detection run again on an independent signal
                   passes  ->  pair closed, counted
                   fails   ->  reopened, not counted   (fix-without-fix is caught here)
```

- Send every finding to the architect's one table (references/architect-synthesis.md, section "The disposition table"); the swarm takes no finding to the person itself.
