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

    // Validation-rejected candidate with 100% Search pass rate must NOT trigger early stop.
    const rValRejected = proposeDeterministic({
      round: 2,
      maxProposals: 1,
      history: [
        { id: 'seed', status: 'seed', metrics: { passRate: 0.5, errorCount: 0 } },
        {
          id: 'candidate-a-schema-first',
          status: 'rejected',
          stage: 'validation',
          metrics: { passRate: 1, errorCount: 0 },
          validation: { status: 'rejected', metrics: { passRate: 0 } }
        }
      ]
    })
    assert.equal(rValRejected.stop, false)
    assert.equal(rValRejected.proposals.length, 1)
    assert.equal(rValRejected.proposals[0].name, 'candidate-b-semantic-verify')

    // Validation-admitted candidate with 100% Search pass rate DOES trigger early stop by default.
    const rValAdmitted = proposeDeterministic({
      round: 2,
      maxProposals: 1,
      history: [
        { id: 'seed', status: 'seed', metrics: { passRate: 0.5, errorCount: 0 } },
        {
          id: 'candidate-a-schema-first',
          status: 'admitted',
          stage: 'validation',
          metrics: { passRate: 1, errorCount: 0 },
          validation: { status: 'admitted', metrics: { passRate: 1 } }
        }
      ]
    })
    assert.equal(rValAdmitted.stop, true)
    assert.equal(rValAdmitted.proposals.length, 0)

    // stopOnPerfectPassRate: false disables perfect-score early stop (for efficiency experiments).
    const rEfficiency = proposeDeterministic({
      round: 2,
      maxProposals: 1,
      config: { stopOnPerfectPassRate: false },
      history: [
        { id: 'seed', status: 'seed', metrics: { passRate: 0.5, errorCount: 0 } },
        {
          id: 'candidate-a-schema-first',
          status: 'admitted',
          stage: 'validation',
          metrics: { passRate: 1, errorCount: 0 },
          validation: { status: 'admitted', metrics: { passRate: 1 } }
        }
      ]
    })
    assert.equal(rEfficiency.stop, false)
    assert.equal(rEfficiency.proposals.length, 1)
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

test('external proposer supports ephemeral stateless vs persistent Git research workspace across rounds and renders searchTaskSummaries', async () => {
  const { existsSync, readFileSync } = await import('node:fs')
  const { buildOptimizerPrompt } = await import('../proposers/external.mjs')
  const root = mkdtempSync(join(tmpdir(), 'minishop-ws-modes-'))
  try {
    const promptText = buildOptimizerPrompt({
      round: 2,
      maxProposals: 1,
      parent: { variant: { system: 'base prompt' } },
      history: [{ id: 'seed', status: 'seed', metrics: { passRate: 0.5 } }],
      searchTaskSummaries: {
        seed: [
          { taskId: 'search-fanout-01', status: 'fail', passRate: 0, score: 0, failedEvaluators: ['sql-result'], taskArtifactDir: '/secret/host/path' }
        ]
      }
    })
    assert.match(promptText, /Search-only per-task outcomes:/)
    assert.match(promptText, /search-fanout-01/)
    assert.equal(promptText.includes('/secret/host/path'), false, 'taskArtifactDir host path should be stripped')

    // Agent script that increments a counter file in its cwd and checks env scrubbing
    const agentScript = join(root, 'memory-agent.mjs')
    writeFileSync(agentScript, [
      'import { existsSync, readFileSync, writeFileSync } from "node:fs";',
      'process.stdin.resume();',
      'process.stdin.on("end", () => {',
      '  if (process.env.MINISHOP_DB || process.env.NPM_TOKEN) throw new Error("env leaked");',
      '  const prev = existsSync("memory.json") ? JSON.parse(readFileSync("memory.json", "utf8")).visits : 0;',
      '  const visits = prev + 1;',
      '  writeFileSync("memory.json", JSON.stringify({ visits }));',
      '  console.log(JSON.stringify({',
      '    proposals: [{ name: `cand-visit-${visits}`, hypothesis: `visit ${visits}`, variant: { system: `Prompt visit ${visits}` } }],',
      '    stop: false',
      '  }));',
      '});'
    ].join('\n'), 'utf8')

    const prevDb = process.env.MINISHOP_DB
    process.env.MINISHOP_DB = '/tmp/should-be-scrubbed.sqlite'
    try {
      // 1. Ephemeral mode: Round 1 and Round 2 each start in a fresh clean directory (visits stays 1)
      const eph1 = runExternalOptimizer(
        { round: 1, maxProposals: 1, history: [], config: { workspaceMode: 'ephemeral' } },
        { agentCommand: [process.execPath, agentScript] }
      )
      const eph2 = runExternalOptimizer(
        { round: 2, maxProposals: 1, history: [], config: { workspaceMode: 'ephemeral' } },
        { agentCommand: [process.execPath, agentScript] }
      )
      assert.equal(eph1.proposals[0].name, 'cand-visit-1')
      assert.equal(eph2.proposals[0].name, 'cand-visit-1', 'ephemeral workspace must not retain state across rounds')

      // 2. Persistent mode: initializes Git workspace and retains memory.json across Round 1 and Round 2 (visits 1 -> 2)
      const persistentWs = join(root, 'research-workspace')
      const per1 = runExternalOptimizer(
        { round: 1, maxProposals: 1, history: [], config: { workspaceMode: 'persistent', workspaceDir: persistentWs } },
        { agentCommand: [process.execPath, agentScript] }
      )
      const per2 = runExternalOptimizer(
        { round: 2, maxProposals: 1, history: [], config: { workspaceMode: 'persistent', workspaceDir: persistentWs } },
        { agentCommand: [process.execPath, agentScript] }
      )
      assert.equal(per1.proposals[0].name, 'cand-visit-1')
      assert.equal(per2.proposals[0].name, 'cand-visit-2', 'persistent workspace must retain state across rounds')
      assert.ok(existsSync(join(persistentWs, '.git')), 'persistent workspace must initialize .git repository')
      assert.equal(JSON.parse(readFileSync(join(persistentWs, 'memory.json'), 'utf8')).visits, 2)
    } finally {
      if (prevDb === undefined) delete process.env.MINISHOP_DB
      else process.env.MINISHOP_DB = prevDb
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
