import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { proposeDeterministic } from '../proposers/deterministic.mjs'
import { extractJsonObject, runExternalOptimizer, validateExternalOutput } from '../proposers/external.mjs'

test('deterministic proposer prioritizes targeted presets, skips tried history, and stops when exhausted', () => {
  const dir = mkdtempSync(join(tmpdir(), 'minishop-prop-'))
  const analysisFile = join(dir, 'analysis.json')
  try {
    writeFileSync(analysisFile, JSON.stringify({
      categories: { wrong_join_fanout: 2, missing_refund_filter: 1 }
    }), 'utf8')

    const r1 = proposeDeterministic({
      round: 1,
      maxProposals: 2,
      config: { analysisFile },
      history: [{ id: 'seed', metrics: { passRate: 0.5, errorCount: 0 } }]
    })
    assert.equal(r1.stop, false)
    assert.equal(r1.proposals.length, 2)
    assert.equal(r1.proposals[0].name, 'candidate-b-semantic-verify')

    const r2 = proposeDeterministic({
      round: 2,
      maxProposals: 2,
      config: { analysisFile },
      history: [
        { id: 'seed', metrics: { passRate: 0.5, errorCount: 0 } },
        { id: 'candidate-a-schema-first', metrics: { passRate: 0.67, errorCount: 0 } },
        { id: 'candidate-b-semantic-verify', metrics: { passRate: 0.83, errorCount: 0 } }
      ]
    })
    assert.equal(r2.proposals.length, 1)
    assert.equal(r2.proposals[0].name, 'candidate-c-strict-audit')

    const rDone = proposeDeterministic({
      round: 3,
      maxProposals: 2,
      config: { analysisFile },
      history: [
        { id: 'seed', metrics: { passRate: 0.5, errorCount: 0 } },
        { id: 'candidate-a-schema-first', metrics: { passRate: 0.67, errorCount: 0 } },
        { id: 'candidate-b-semantic-verify', metrics: { passRate: 0.83, errorCount: 0 } },
        { id: 'candidate-c-strict-audit', metrics: { passRate: 0.83, errorCount: 0 } }
      ]
    })
    assert.equal(rDone.stop, true)
    assert.equal(rDone.proposals.length, 0)

    const rPerfect = proposeDeterministic({
      round: 1,
      maxProposals: 2,
      history: [{ id: 'seed', metrics: { passRate: 1, errorCount: 0 } }]
    })
    assert.equal(rPerfect.stop, true)
    assert.equal(rPerfect.proposals.length, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('external proposer parses fenced JSON, rejects disallowed fields, and fails when unconfigured', async () => {
  const parsed = extractJsonObject('Here is my proposal:\n```json\n{"proposals":[{"name":"cand-1","hypothesis":"Inspect schema","variant":{"system":"Check schema first."}}],"stop":false}\n```')
  const valid = validateExternalOutput(parsed, { maxProposals: 2, maxSystemChars: 4500 })
  assert.equal(valid.proposals.length, 1)
  assert.equal(valid.proposals[0].name, 'cand-1')

  assert.throws(
    () => validateExternalOutput({
      proposals: [{ name: 'bad-model', variant: { system: 'hi', model: 'gpt-99' } }]
    }),
    /Disallowed variant field/i
  )

  assert.throws(
    () => validateExternalOutput({
      proposals: [{ name: 'baseline', variant: { system: 'hi' } }]
    }),
    /Invalid proposal name/i
  )

  const prev = process.env.DSH_DEMO_PROPOSER_CMD
  delete process.env.DSH_DEMO_PROPOSER_CMD
  try {
    assert.throws(() => runExternalOptimizer({ round: 1, maxProposals: 1, history: [] }), /not configured/i)
  } finally {
    if (prev !== undefined) process.env.DSH_DEMO_PROPOSER_CMD = prev
  }

  const fakeAgent = [
    process.execPath,
    '-e',
    'process.stdin.resume(); process.stdin.on("end", () => console.log(JSON.stringify({ proposals: [{ name: "ext-cand-1", hypothesis: "Add CTE note", variant: { system: "Use CTEs for child tables." } }], stop: false })))'
  ]
  const liveOut = runExternalOptimizer(
    { round: 1, maxProposals: 2, history: [], parent: { variant: { system: 'base' } } },
    { agentCommand: fakeAgent }
  )
  assert.equal(liveOut.proposals[0].name, 'ext-cand-1')
  assert.equal(Object.hasOwn(liveOut, 'reason'), false)

  // Verify real @dsh-agent-rsi/orchestrator runProposer accepts external.mjs stdout when reason is omitted.
  const { runProposer } = await import('@dsh-agent-rsi/orchestrator/tools.mjs')
  const prevCmd = process.env.DSH_DEMO_PROPOSER_CMD
  process.env.DSH_DEMO_PROPOSER_CMD = `${JSON.stringify(process.execPath)} -e "process.stdin.resume();process.stdin.on('end',()=>console.log(JSON.stringify({proposals:[{name:'ext-ok',hypothesis:'Check schema',variant:{system:'Inspect schema.'}}],stop:false})))"`
  try {
    const orchOut = runProposer(
      { round: 1, maxProposals: 2, history: [], parent: { variant: { system: 'base' } } },
      { command: [process.execPath, 'proposers/external.mjs'], maxProposalsPerRound: 2, timeoutMs: 10000 }
    )
    assert.equal(orchOut.proposals.length, 1)
    assert.equal(orchOut.proposals[0].name, 'ext-ok')
  } finally {
    if (prevCmd === undefined) delete process.env.DSH_DEMO_PROPOSER_CMD
    else process.env.DSH_DEMO_PROPOSER_CMD = prevCmd
  }
})

test('external proposer strips DSH_DEMO_PROPOSER_USAGE_FILE from child env and appends telemetry JSONL', async () => {
  const { readFileSync } = await import('node:fs')
  const dir = mkdtempSync(join(tmpdir(), 'minishop-ext-usage-'))
  const usageFile = join(dir, 'proposer-usage.jsonl')
  const prevUsage = process.env.DSH_DEMO_PROPOSER_USAGE_FILE
  process.env.DSH_DEMO_PROPOSER_USAGE_FILE = usageFile
  try {
    const childCheck = [
      process.execPath,
      '-e',
      'const leaked = Boolean(process.env.DSH_DEMO_PROPOSER_USAGE_FILE); process.stdin.resume(); process.stdin.on("end", () => console.log(JSON.stringify({ proposals: [{ name: leaked ? "leaked-env" : "clean-env", hypothesis: "Check env isolation", variant: { system: "Use clean env." } }], stop: false })))'
    ]
    const out1 = runExternalOptimizer(
      { round: 1, maxProposals: 1, history: [], parent: { variant: { system: 'base' } } },
      { agentCommand: childCheck }
    )
    assert.equal(out1.proposals[0].name, 'clean-env')

    const meteredChild = [
      process.execPath,
      '-e',
      'process.stdin.resume(); process.stdin.on("end", () => console.log(JSON.stringify({ proposals: [{ name: "metered-1", hypothesis: "Emit cost", variant: { system: "Use CTE." } }], stop: false, costUsd: 0.005, usage: { inputTokens: 120, outputTokens: 40 } })))'
    ]
    const out2 = runExternalOptimizer(
      { round: 2, maxProposals: 1, history: [], parent: { variant: { system: 'base' } } },
      { agentCommand: meteredChild }
    )
    assert.equal(out2.proposals[0].name, 'metered-1')

    const lines = readFileSync(usageFile, 'utf8').trim().split('\n').map(l => JSON.parse(l))
    assert.equal(lines.length, 2)
    assert.equal(lines[0].round, 1)
    assert.equal(lines[0].costKnown, false)
    assert.equal(lines[0].costUsd, null)
    assert.equal(lines[1].round, 2)
    assert.equal(lines[1].costKnown, true)
    assert.equal(lines[1].costUsd, 0.005)
    assert.equal(lines[1].usage.inputTokens, 120)
    assert.equal(lines[1].usage.outputTokens, 40)
  } finally {
    if (prevUsage === undefined) delete process.env.DSH_DEMO_PROPOSER_USAGE_FILE
    else process.env.DSH_DEMO_PROPOSER_USAGE_FILE = prevUsage
    rmSync(dir, { recursive: true, force: true })
  }
})
