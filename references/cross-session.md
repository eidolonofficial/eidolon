# Cross-session verify (the higher isolation tier)

The cold-context verify of the build pipeline (references/build-pipeline.md) is a fresh agent that is
given only the diff, the spec and a rubric. By default it runs inside the session. At high_risk the
plan may run it in a separate session, which shares none of the build's context because it is
another process. Terms are in references/glossary.md.

## When to use it

```yaml
# why: a separate session is slower and costs more, so the plan chooses it only where a wrong PASS is costly
tier:     high_risk only, named in the wave plan the person approves; it adds no stop of its own
count:    the separate session is one run in the plan's agent count
fallback: where a separate session is unavailable, the in-session verifier reads the same packet; the
          property that matters, verifying from files on disk only, holds in both
```

## The verify packet

```yaml
# why: a cold session verifies from one self-contained packet and nothing else, which is what makes a
#      read in another process possible
assemble:  node scripts/verify-packet.mjs --base <ref> --spec <path> [--rubric <path>] --out <dir>
           (the script sits under the skill root; run it from the project)
packet:
  diff.patch:    the change under review: git diff from the base, plus every untracked file git does not
                 ignore, as an added file, because workers neither stage nor commit
  spec.md:       the approved spec, with its acceptance criteria
  rubric.md:     the verify rubric; the script's default covers security, function, encoding and
                 spec conformance, and --rubric replaces it
  manifest.json: the base commit, the file list and a content hash, so the packet can be rebuilt and
                 a change to it shows
verdict:
  result:        PASS or red, each red with its file and line and the rubric item it fails
  where:         verdict.md in the packet folder. The verifier writes no file: the controller saves
                 there what an in-session verifier returns, and what the separate session printed
contract:        the verifier reads only the packet and gives back only the verdict: no conversation,
                 no inheritance, no shared context
```

- Assemble with `scripts/verify-packet.mjs`: its diff includes new files that are not ignored, without touching the index. Run it with `--check DIR` before you trust a packet later; its `file_hashes` name any file that changed.
- Use the pre-run commit hash as the base, and a folder under .claude/waves/ as the output (references/build-pipeline.md, section "The load-bearing rules").

## How it runs

```
PLAN names this run cross-session
  -> the controller assembles the packet
  -> a fresh session starts with only the packet path, as a headless run
     (references/current-platform-contract.md, section "Headless runs")
  -> the cold session re-derives PASS or red from the packet and returns the verdict as its closing message
  -> the controller saves the verdict as verdict.md in the packet folder and reads it; a red spends a
     fix round: two at most, and a third red re-plans
```

- List the tools the headless run needs before it starts; with nobody present, an ask is a denial.
- When a packet may have been altered, assemble it again into a second folder and compare content_hash in the two manifest.json files.
