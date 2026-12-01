export const meta = {
  name: 'eidolon-pipeline',
  description: 'Eidolon build executor: parallel build chains, one full gate, review lenses, then a fix loop of at most two rounds',
  phases: [
    { title: 'Build', detail: 'chains run in parallel, the steps of one chain run in order' },
    { title: 'Gate', detail: 'one agent runs the full gate and reports pass or fail' },
    { title: 'Review', detail: 'one agent per lens, all in parallel' },
    { title: 'Fix', detail: 'at most two rounds: fix, run the gate again, check the fixes' },
  ],
}

// Start it with the Workflow tool, by path:
//   Workflow({ scriptPath: '<skill root>/workflows/eidolon-pipeline.js', args: { ... } })
// args: {
//   buildChains: [[{ key, prompt, model?, effort?, agentType? }]],  chains in parallel, steps in order
//   gatePrompt, reviewContext,
//   lenses: [{ key, focus, model?, effort?, agentType? }],
//   fixFence?, maxFixRounds? (default 2, never more than 2)
// }
// Any other top-level key is refused.
// Every agent this script starts runs in the caller's tree, because the gate, the lenses and the
// fixer must see what the build agents wrote. So chains must have disjoint write roots, and items
// whose write roots overlap share one chain, in order.
// Every prompt must stand alone: a worker sees none of the controller's conversation.
// Returns { build, finalGate, reviews, mustFixCount, fixRounds, unresolved, status }, where
// status is GREEN or RED-SURFACE-TO-CONTROLLER. A lens that returned no report is logged and
// is absent from reviews, so compare reviews with the lenses that were passed.
// The return value is a claim. The controller checks it by state (the tree, the gate output)
// before it trusts the status.

const MAX_FIX_ROUNDS = 2
const KNOWN_KEYS = ['buildChains', 'gatePrompt', 'reviewContext', 'lenses', 'fixFence', 'maxFixRounds']
// A lens about security gets effort high unless the lens sets its own.
const SECURITY_LENS = /secur|trust|safety|auth|crypto|inject|secret|\bpii\b/i

// args may arrive as an object or as a JSON string.
let cfg = args
if (typeof cfg === 'string') {
  try { cfg = JSON.parse(cfg) } catch (e) { cfg = undefined }
}
const isText = (v) => typeof v === 'string' && v.trim() !== ''
const isRecord = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const problems = []
if (!isRecord(cfg)) {
  problems.push('args is not an object')
} else {
  if (!Array.isArray(cfg.buildChains)) problems.push('buildChains is missing or not an array')
  else cfg.buildChains.forEach((chain, i) => {
    if (!Array.isArray(chain)) problems.push(`buildChains[${i}] is not an array of steps`)
    else chain.forEach((step, j) => {
      if (!isRecord(step) || !isText(step.key) || !isText(step.prompt)) problems.push(`buildChains[${i}][${j}] needs key and prompt as text`)
    })
  })
  if (!isText(cfg.gatePrompt)) problems.push('gatePrompt is missing or not text')
  if (!isText(cfg.reviewContext)) problems.push('reviewContext is missing or not text')
  if (!Array.isArray(cfg.lenses)) problems.push('lenses is missing or not an array')
  else cfg.lenses.forEach((lens, i) => {
    if (!isRecord(lens) || !isText(lens.key) || !isText(lens.focus)) problems.push(`lenses[${i}] needs key and focus as text`)
  })
  if (cfg.fixFence != null && typeof cfg.fixFence !== 'string') problems.push('fixFence is not text')
  if (cfg.maxFixRounds != null && !(Number.isInteger(cfg.maxFixRounds) && cfg.maxFixRounds >= 0)) problems.push('maxFixRounds is not a whole number of 0 or more')
  for (const key of Object.keys(cfg)) if (!KNOWN_KEYS.includes(key)) problems.push(`unknown key ${JSON.stringify(key)}`)
}
if (problems.length > 0) {
  const received = isRecord(cfg) ? 'an object with keys ' + JSON.stringify(Object.keys(cfg))
    : typeof args === 'string' ? 'a string that is not a JSON object'
    : Array.isArray(args) ? 'an array'
    : args === null ? 'null' : typeof args
  throw new Error(
    'eidolon-pipeline: bad args. Required: buildChains (an array of chains, each chain an array of { key, prompt }), '
    + 'gatePrompt (text), reviewContext (text), lenses (an array of { key, focus }). '
    + 'Optional: fixFence (text), maxFixRounds (a whole number, default 2, never more than 2). No other key is accepted. '
    + `Problems: ${problems.join('; ')}. Received: ${received}.`
  )
}
const maxFix = cfg.maxFixRounds == null ? MAX_FIX_ROUNDS : Math.min(cfg.maxFixRounds, MAX_FIX_ROUNDS)
if (cfg.maxFixRounds > MAX_FIX_ROUNDS) log(`maxFixRounds ${cfg.maxFixRounds} is capped at ${MAX_FIX_ROUNDS}`)

// model, effort and agentType reach agent() only when the caller gave them; an agent with none
// inherits the session's. The gate, the fixer and the checker always inherit.
const tuning = (item, effort) => {
  const out = {}
  if (item.model) out.model = item.model
  if (item.effort || effort) out.effort = item.effort || effort
  if (item.agentType) out.agentType = item.agentType
  return out
}

const BUILD_REPORT = {
  type: 'object',
  required: ['files_changed', 'tests_written', 'red_then_green', 'gate_tail', 'deviations'],
  properties: {
    files_changed: { type: 'array', items: { type: 'string' } },
    tests_written: { type: 'array', items: { type: 'string' } },
    red_then_green: { type: 'boolean' },
    gate_tail: { type: 'string' },
    deviations: { type: 'string' },
  },
}
const GATE_REPORT = {
  type: 'object',
  required: ['pass', 'summary', 'failing', 'output_tail'],
  properties: {
    pass: { type: 'boolean' },
    summary: { type: 'string' },
    failing: { type: 'array', items: { type: 'string' } },
    output_tail: { type: 'string' },
  },
}
const REVIEW_REPORT = {
  type: 'object',
  required: ['verdict', 'findings'],
  properties: {
    verdict: { type: 'string' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        required: ['severity', 'title', 'file', 'detail', 'evidence'],
        properties: {
          severity: { type: 'string', enum: ['must-fix', 'should-fix', 'note'] },
          title: { type: 'string' },
          file: { type: 'string' },
          detail: { type: 'string' },
          evidence: { type: 'string' },
        },
      },
    },
  },
}
const FIX_REPORT = {
  type: 'object',
  required: ['addressed', 'files_changed', 'notes'],
  properties: {
    addressed: { type: 'array', items: { type: 'string' } },
    files_changed: { type: 'array', items: { type: 'string' } },
    notes: { type: 'string' },
  },
}

// Build: every chain at once, the steps of one chain in order.
phase('Build')
log(`Build: ${cfg.buildChains.length} chain(s), ${cfg.buildChains.flat().length} agent(s)`)
const reports = cfg.buildChains.map(() => [])
await parallel(cfg.buildChains.map((chain, i) => async () => {
  for (const step of chain) {
    const report = await agent(step.prompt, { label: `build:${step.key}`, phase: 'Build', schema: BUILD_REPORT, ...tuning(step) })
    reports[i].push(report)
    if (!report) break // the next step builds on this one, so the chain stops here
  }
}))
// A step has no report when its agent was skipped, died, threw, or never started.
const build = cfg.buildChains.map((chain, i) => {
  const steps = chain.map((step, j) => ({ key: step.key, report: reports[i][j] || null }))
  const stop = steps.find((s) => !s.report)
  if (stop) log(`Build chain ${i + 1} stopped at ${stop.key}. Steps with no report: ${steps.filter((s) => !s.report).map((s) => s.key).join(', ')}`)
  return { failed: !!stop, stoppedAt: stop ? stop.key : null, steps }
})

// Gate: a gate with no report counts as not passing.
phase('Gate')
let gate = await agent(cfg.gatePrompt, { label: 'gate:full', phase: 'Gate', schema: GATE_REPORT })
if (!gate) log('gate:full returned no report; the gate counts as not passing')
const passed = (g) => !!g && g.pass === true

// Review: one agent per lens. A lens with no report is dropped and named, never dropped quietly.
phase('Review')
const reviewed = await parallel(cfg.lenses.map((lens) => () =>
  agent(`${cfg.reviewContext}\n\nLENS: ${lens.focus}`, {
    label: `review:${lens.key}`, phase: 'Review', schema: REVIEW_REPORT,
    ...tuning(lens, SECURITY_LENS.test(`${lens.key} ${lens.focus}`) ? 'high' : undefined),
  })))
const reviews = []
reviewed.forEach((review, i) => {
  const lens = cfg.lenses[i].key
  if (review) reviews.push({ lens, verdict: review.verdict, findings: review.findings || [] })
  else log(`review:${lens} returned no report and is dropped; this lens did not review the change`)
})

// Fix: at most maxFix rounds. Each round fixes, runs the gate again, and has a separate agent
// check the fixes. What is still red after the last round goes back to the controller.
phase('Fix')
const mustFix = reviews.flatMap((r) => r.findings.filter((f) => f.severity === 'must-fix').map((f) => ({ ...f, lens: r.lens })))
const fixRounds = []
const gateItem = () => {
  const when = fixRounds.length > 0 ? `after fix round ${fixRounds.length}` : 'after build'
  return gate
    ? { severity: 'must-fix', title: `full gate red ${when}`, file: '(gate)', detail: `${gate.summary}\nfailing: ${(gate.failing || []).join(', ') || 'none named'}\n${gate.output_tail}`, evidence: 'gate agent report', lens: 'gate' }
    : { severity: 'must-fix', title: `gate agent returned no report ${when}`, file: '(gate)', detail: 'The gate state is unknown. Run the gate again before trusting this result.', evidence: 'no report from the gate agent', lens: 'gate' }
}
let open = mustFix
// A round starts for an open review finding or a gate that reported red. A gate with no report
// gives a fixer nothing to act on, so it goes to the controller instead.
while (fixRounds.length < maxFix && (open.length > 0 || (gate && !passed(gate)))) {
  const round = fixRounds.length + 1
  const items = gate && !passed(gate) ? [...open, gateItem()] : open
  log(`Fix round ${round}: ${items.length} must-fix item(s)`)
  const fix = await agent(
    `${cfg.fixFence ? cfg.fixFence + '\n\n' : ''}TASK: resolve every must-fix item in the JSON below, in the change under review. Touch only the files the items name, plus their test files; for a gate item, the files its failing checks point at. For each item, state how you resolved it, with file and line. When you are done, run the checks that cover every file you touched and quote the tail of their output in notes.\n\nItems:\n${JSON.stringify(items, null, 2)}`,
    { label: `fix:round-${round}`, phase: 'Fix', schema: FIX_REPORT }
  )
  if (!fix) log(`fix:round-${round} returned no report; the gate and the checker still run`)
  gate = await agent(cfg.gatePrompt, { label: `gate:after-fix-${round}`, phase: 'Fix', schema: GATE_REPORT })
  if (!gate) log(`gate:after-fix-${round} returned no report; the gate counts as not passing`)
  // The gate run decides the gate. The checker decides the review findings, and when it returns
  // no report they all stay open.
  let stillOpen = []
  if (open.length > 0) {
    const check = await agent(
      `${cfg.reviewContext}\n\nLENS: verification of fixes. For each finding in the JSON below, read the current code, run a cheap check where one exists, and decide whether it is resolved. Return only the findings that are still unresolved, in the same shape. Return an empty findings list when all are resolved.\n\nFindings:\n${JSON.stringify(open, null, 2)}`,
      { label: `verify:round-${round}`, phase: 'Fix', schema: REVIEW_REPORT }
    )
    if (!check) log(`verify:round-${round} returned no report; its ${open.length} finding(s) stay open`)
    stillOpen = check ? (check.findings || []).map((f) => ({ ...f, lens: f.lens || 'verify' })) : open
  }
  fixRounds.push({ round, fix, gatePass: passed(gate), stillOpen })
  open = stillOpen
}

// Unresolved is read from the final state: failed build chains, open findings, a gate not passing.
const unresolved = [
  ...build.filter((c) => c.failed).map((c) => ({
    severity: 'must-fix', title: `build chain stopped at step ${c.stoppedAt} with no report`, file: '(build)',
    detail: `Steps with no report: ${c.steps.filter((s) => !s.report).map((s) => s.key).join(', ')}`,
    evidence: 'no report from the build agent', lens: 'build',
  })),
  ...open,
  ...(passed(gate) ? [] : [gateItem()]),
]
if (unresolved.length > 0) log(`RED: ${unresolved.length} item(s) unresolved after ${fixRounds.length} fix round(s); back to the controller`)

return {
  build,
  finalGate: gate,
  reviews,
  mustFixCount: mustFix.length,
  fixRounds,
  unresolved,
  status: passed(gate) && unresolved.length === 0 ? 'GREEN' : 'RED-SURFACE-TO-CONTROLLER',
}
