import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import test from 'node:test'
import { DEMO_ROOT } from '../scripts/lib/paths.mjs'
import { estimateCostUsd } from '../scripts/lib/pricing.mjs'

function runCli(args) {
  return execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/run.mjs', ...args], {
    cwd: DEMO_ROOT,
    encoding: 'utf8'
  })
}

test('dry-run reports exact task execution counts for quick (12), minimal (54), and autonomous', () => {
  const quickPlan = JSON.parse(runCli(['quick', '--dry-run', '--account', '--json']))
  assert.equal(quickPlan.maxTaskExecutions, 12)
  assert.equal(quickPlan.canaryEnabled, false)
  assert.equal(quickPlan.estimatedCost.known, true)

  const minPlan = JSON.parse(runCli(['minimal', '--dry-run', '--model', 'deepseek-flash', '--json']))
  assert.equal(minPlan.maxTaskExecutions, 54)
  assert.equal(minPlan.canaryEnabled, true)
  assert.equal(minPlan.canaryTaskCount, 2)
  assert.ok(minPlan.maxModelCallsUpperBound > 0)
  assert.ok(minPlan.estimatedCost.offPeakUsdRange[0] < minPlan.estimatedCost.peakUsdRange[0])

  const autoPlan = JSON.parse(runCli(['autonomous', '--dry-run', '--model', 'unknown-custom-model', '--json']))
  assert.equal(autoPlan.maxTaskExecutions, 126)
  assert.equal(autoPlan.proposerCallsMax, 3)
  assert.equal(autoPlan.estimatedCost.known, false)
})

test('estimateCostUsd calculates deepseek-flash peak/off-peak rates accurately and fails fast on unknown --max-cost-usd', () => {
  const usage = { inputTokens: 1_000_000, cacheReadTokens: 1_000_000, cacheWriteTokens: 0, outputTokens: 1_000_000, reasoningTokens: 0 }
  const peak = estimateCostUsd(usage, 'deepseek-flash', { rateTier: 'peak' })
  const offPeak = estimateCostUsd(usage, 'deepseek-flash', { rateTier: 'offPeak' })
  assert.equal(peak.known, true)
  assert.equal(peak.usd, 1.506)
  assert.equal(offPeak.usd, 0.753)

  const res = spawnSync(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', 'scripts/run.mjs', 'minimal', '--dry-run', '--model', 'mystery-llm', '--max-cost-usd', '1.00', '--json'],
    { cwd: DEMO_ROOT, encoding: 'utf8' }
  )
  assert.notEqual(res.status, 0)
  const errPayload = JSON.parse(res.stdout)
  assert.match(errPayload.error.message, /requires known model pricing/i)

  const offlinePlan = JSON.parse(runCli(['offline', '--dry-run', '--json']))
  assert.equal(offlinePlan.maxModelCallsUpperBound, 0)
  assert.deepEqual(offlinePlan.estimatedCost.peakUsdRange, [0, 0])

  const repeatPlan = JSON.parse(runCli(['minimal', '--dry-run', '--repeats', '2', '--json']))
  assert.equal(repeatPlan.canaryReusedInFull, false)
  assert.equal(repeatPlan.stages.canaryExtraMaxArms, 8)
})

test('rehydrateRecordBudget restores arms, modelCalls, and usage totals for --resume', async () => {
  const { rehydrateRecordBudget } = await import('../scripts/lib/campaign-builder.mjs')
  const restored = rehydrateRecordBudget([
    { modelCalls: 4, usage: { inputTokens: 100, outputTokens: 50 } },
    { usage: { inputTokens: 200, outputTokens: 70 } }
  ], 6)
  assert.equal(restored.arms, 2)
  assert.equal(restored.armsWithUsage, 2)
  assert.equal(restored.armsMissingUsage, 0)
  assert.equal(restored.modelCalls, 10)
  assert.equal(restored.usage.inputTokens, 300)
  assert.equal(restored.usage.outputTokens, 120)
})

test('paid modes default to safe preview without --live and reject --dry-run --live conflict', () => {
  for (const mode of ['quick', 'minimal', 'autonomous']) {
    const plan = JSON.parse(runCli([mode, '--json']))
    assert.equal(plan.previewOnly, true)
    assert.equal(plan.liveRequested, false)
    assert.ok(Array.isArray(plan.budgetEnforcement?.hardLimits))
    assert.ok(Array.isArray(plan.budgetEnforcement?.estimatedGuards))
  }
  const text = runCli(['quick'])
  assert.match(text, /Preview only/i)
  assert.match(text, /npm\.cmd run quick -- --live/)

  const conflict = spawnSync(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', 'scripts/run.mjs', 'quick', '--dry-run', '--live', '--json'],
    { cwd: DEMO_ROOT, encoding: 'utf8' }
  )
  assert.notEqual(conflict.status, 0)
  assert.match(JSON.parse(conflict.stdout).error.message, /Cannot combine --dry-run with --live/)
})

test('missing token usage never fabricates $0 with costKnown:true, and proposer calls are tracked separately', async () => {
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { computeCombinedBudgetSummary, tallyProposerUsage } = await import('../scripts/lib/campaign-builder.mjs')

  // Direct estimateCostUsd on empty usage returns known: false
  const emptyEst = estimateCostUsd({}, 'deepseek-flash')
  assert.equal(emptyEst.known, false)
  assert.equal(emptyEst.usd, null)
  assert.equal(emptyEst.reason, 'missing_usage')

  // Regression for the reported { totalArms: 1, totalModelCalls: 1 } missing-usage bug
  const missingSummary = computeCombinedBudgetSummary({
    recordBudget: { arms: 1, armsWithUsage: 0, armsMissingUsage: 1, modelCalls: 1, usage: {} },
    archiveDir: join(tmpdir(), 'nonexistent-dsh-archive-xyz'),
    model: 'deepseek-flash'
  })
  assert.equal(missingSummary.totalArms, 1)
  assert.equal(missingSummary.totalModelCalls, 1)
  assert.equal(missingSummary.armsWithUsage, 0)
  assert.equal(missingSummary.armsMissingUsage, 1)
  assert.equal(missingSummary.costKnown, false)
  assert.equal(missingSummary.estimatedCostUsd, null)
  assert.equal(missingSummary.knownCostUsd, null)

  // Separate proposer telemetry: 1 metered + 1 unmetered => partial knownCostUsd, costKnown: false
  const tmp = mkdtempSync(join(tmpdir(), 'dsh-demo-prop-usage-'))
  try {
    const usageFile = join(tmp, 'proposer-usage.jsonl')
    writeFileSync(usageFile, [
      JSON.stringify({ timestamp: '2026-12-23T00:00:00Z', round: 1, command: 'cli', status: 'ok', durationMs: 50, costUsd: 0.012, costKnown: true }),
      JSON.stringify({ timestamp: '2026-12-23T00:00:01Z', round: 2, command: 'cli', status: 'ok', durationMs: 50, usage: null, costUsd: null, costKnown: false })
    ].join('\n') + '\n', 'utf8')
    const p = tallyProposerUsage(usageFile, 'deepseek-flash')
    assert.equal(p.calls, 2)
    assert.equal(p.meteredCalls, 1)
    assert.equal(p.unmeteredCalls, 1)
    assert.equal(p.costKnown, false)
    assert.equal(p.estimatedCostUsd, null)
    assert.equal(p.knownCostUsd, 0.012)

    const combined = computeCombinedBudgetSummary({
      recordBudget: { arms: 1, armsWithUsage: 1, armsMissingUsage: 0, modelCalls: 2, usage: { inputTokens: 100_000, outputTokens: 10_000, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 } },
      archiveDir: join(tmp, 'no-archive'),
      proposerUsagePath: usageFile,
      model: 'deepseek-flash'
    })
    assert.equal(combined.replay.costKnown, true)
    assert.equal(combined.proposer.costKnown, false)
    assert.equal(combined.costKnown, false)
    assert.equal(combined.estimatedCostUsd, null)
    assert.ok(combined.knownCostUsd > 0.012)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('runBudgetedOrchestratorLoop stops before candidate 2 when --max-cost-usd is reached after candidate 1', async () => {
  const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { stringify: stringifyYaml } = await import('yaml')
  const { runBudgetedOrchestratorLoop } = await import('../scripts/run.mjs')

  const tmp = mkdtempSync(join(tmpdir(), 'dsh-demo-step-budget-'))
  try {
    const archiveDir = join(tmp, 'archive')
    const campaignPath = join(tmp, 'campaign.yaml')
    const fakeOrch = join(tmp, 'fake-orch.mjs')
    mkdirSync(archiveDir, { recursive: true })
    writeFileSync(campaignPath, stringifyYaml({
      version: 1,
      campaign: 'test',
      budget: { maxRounds: 2, maxCandidates: 1, maxReplayCalls: 20 }
    }), 'utf8')

    // Fake orchestrator records 1 candidate per invocation with realistic usage (~$0.042 per candidate).
    writeFileSync(fakeOrch, `
      import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
      import { join } from 'node:path'
      import { parse } from ${JSON.stringify(new URL('../node_modules/yaml/dist/index.js', import.meta.url).href)}
      const req = JSON.parse(readFileSync(0, 'utf8'))
      const cfg = parse(readFileSync(req.config, 'utf8'))
      const statePath = join(req.archive, 'state.json')
      const state = existsSync(statePath)
        ? JSON.parse(readFileSync(statePath, 'utf8'))
        : { status: 'completed', stopReason: 'completed', budgetUsed: { candidates: 0, replayCalls: 0 }, candidates: [{ id: 'seed', status: 'seed' }], bestCandidateId: 'seed' }
      const next = state.budgetUsed.candidates + 1
      const cid = 'cand-' + next
      state.budgetUsed.candidates = next
      state.budgetUsed.replayCalls += 1
      state.candidates.push({ id: cid, status: 'admitted' })
      state.bestCandidateId = cid
      const taskDir = join(req.archive, 'candidates', cid, 'tasks', 't1')
      mkdirSync(taskDir, { recursive: true })
      writeFileSync(join(taskDir, 'replay-compare.json'), JSON.stringify({
        arms: [{ modelCalls: 2, usage: { inputTokens: 100000, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 10000, reasoningTokens: 0 } }]
      }))
      writeFileSync(statePath, JSON.stringify(state))
      console.log(JSON.stringify({ ok: true, cap: cfg.budget.maxCandidates }))
    `, 'utf8')

    const res = runBudgetedOrchestratorLoop({
      orchestratorBin: fakeOrch,
      campaignPath,
      archiveDir,
      recordBudget: { arms: 0, armsWithUsage: 0, armsMissingUsage: 0, modelCalls: 0, usage: {} },
      model: 'deepseek-flash',
      targetMaxCandidates: 3,
      stepPerCandidate: true,
      maxCostUsd: 0.03
    })
    assert.equal(res.guardTriggered, true)
    assert.match(res.guardReason, /after candidate 1\/3/)
    assert.equal(res.state.budgetUsed.candidates, 1)

    // (a) Stops before candidate 1 when recordBudget already meets maxCostUsd (targetMaxCandidates === 1)
    const preArchive = join(tmp, 'archive-pre')
    mkdirSync(preArchive, { recursive: true })
    const preRes = runBudgetedOrchestratorLoop({
      orchestratorBin: fakeOrch,
      campaignPath,
      archiveDir: preArchive,
      recordBudget: { arms: 1, armsWithUsage: 1, armsMissingUsage: 0, modelCalls: 2, usage: { inputTokens: 100000, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 10000, reasoningTokens: 0 } },
      model: 'deepseek-flash',
      targetMaxCandidates: 1,
      stepPerCandidate: true,
      maxCostUsd: 0.01
    })
    assert.equal(preRes.guardTriggered, true)
    assert.match(preRes.guardReason, /before candidate 1\/1/)
    assert.equal(preRes.state.candidates.length, 0)

    // (b) Resumes from existing budgetUsed.candidates === 1 and invokes cap === 2 (not cap === 1)
    const resumeArchive = join(tmp, 'archive-resume')
    const capsLog = join(tmp, 'caps.jsonl')
    const loggingOrch = join(tmp, 'logging-orch.mjs')
    mkdirSync(resumeArchive, { recursive: true })
    writeFileSync(join(resumeArchive, 'state.json'), JSON.stringify({
      status: 'completed',
      stopReason: 'budget_exhausted',
      budgetUsed: { candidates: 1, replayCalls: 2 },
      candidates: [{ id: 'seed', status: 'seed' }, { id: 'cand-1', status: 'admitted' }],
      bestCandidateId: 'cand-1'
    }), 'utf8')
    writeFileSync(loggingOrch, `
      import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
      import { join } from 'node:path'
      import { parse } from ${JSON.stringify(new URL('../node_modules/yaml/dist/index.js', import.meta.url).href)}
      const req = JSON.parse(readFileSync(0, 'utf8'))
      const cfg = parse(readFileSync(req.config, 'utf8'))
      appendFileSync(${JSON.stringify(capsLog)}, JSON.stringify({ cap: cfg.budget.maxCandidates, replayCap: cfg.budget.maxReplayCalls }) + '\\n')
      const statePath = join(req.archive, 'state.json')
      const state = JSON.parse(readFileSync(statePath, 'utf8'))
      state.budgetUsed.candidates += 1
      state.budgetUsed.replayCalls += 1
      state.candidates.push({ id: 'cand-' + state.budgetUsed.candidates, status: 'admitted' })
      state.stopReason = 'completed'
      writeFileSync(statePath, JSON.stringify(state))
      console.log(JSON.stringify({ ok: true }))
    `, 'utf8')
    const resumeRes = runBudgetedOrchestratorLoop({
      orchestratorBin: loggingOrch,
      campaignPath,
      archiveDir: resumeArchive,
      recordBudget: { arms: 0, armsWithUsage: 0, armsMissingUsage: 0, modelCalls: 0, usage: {} },
      model: 'deepseek-flash',
      targetMaxCandidates: 2,
      stepPerCandidate: true,
      initialResume: true,
      maxTotalModelCalls: 100
    })
    assert.equal(resumeRes.guardTriggered, false)
    assert.equal(resumeRes.state.budgetUsed.candidates, 2)
    const caps = readFileSync(capsLog, 'utf8').trim().split('\n').map(l => JSON.parse(l))
    assert.deepEqual(caps.map(c => c.cap), [2])

    // (c) updateCampaignBudget uses baseMaxReplayCalls (no downward ratchet) and clamps to >= 1
    const { updateCampaignBudget } = await import('../scripts/lib/campaign-builder.mjs')
    const ratchetPath = join(tmp, 'ratchet.yaml')
    writeFileSync(ratchetPath, stringifyYaml({
      version: 1,
      campaign: 'ratchet',
      budget: { maxRounds: 2, maxCandidates: 1, maxReplayCalls: 13 }
    }), 'utf8')
    const widened = updateCampaignBudget(ratchetPath, { maxCandidates: 2 }, { remainingReplayCallsCap: 18, baseMaxReplayCalls: 30 })
    assert.equal(widened.budget.maxReplayCalls, 18)
    assert.equal(widened.budget.maxCandidates, 2)
    const clamped = updateCampaignBudget(ratchetPath, {}, { remainingReplayCallsCap: 0, baseMaxReplayCalls: 30 })
    assert.equal(clamped.budget.maxReplayCalls, 1)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('extractObservedModels reports record and evaluate models and detects mismatches', async () => {
  const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { extractObservedModels } = await import('../scripts/lib/campaign-builder.mjs')

  const tmp = mkdtempSync(join(tmpdir(), 'dsh-demo-models-'))
  try {
    const taskDir = join(tmp, 'candidates', 'c1', 'tasks', 't1')
    mkdirSync(taskDir, { recursive: true })
    writeFileSync(join(tmp, 'state.json'), JSON.stringify({ candidates: [{ id: 'seed' }, { id: 'c1' }] }), 'utf8')
    writeFileSync(join(taskDir, 'replay-compare.json'), JSON.stringify({
      arms: [{ model: { model: 'deepseek-v4-pro' } }]
    }), 'utf8')

    const mismatch = extractObservedModels({
      recordList: [{ model: 'deepseek-flash', modelOverrideApplied: false }],
      archiveDir: tmp,
      requestedModel: 'deepseek-v4-pro'
    })
    assert.equal(mismatch.record, 'deepseek-flash')
    assert.equal(mismatch.evaluate, 'deepseek-v4-pro')
    assert.equal(mismatch.aligned, false)
    assert.equal(mismatch.recordOverrideApplied, false)

    const aligned = extractObservedModels({
      recordList: [{ model: 'deepseek-v4-pro', modelOverrideApplied: true }],
      archiveDir: tmp,
      requestedModel: 'deepseek-v4-pro'
    })
    assert.equal(aligned.aligned, true)

    const fallbackUnknown = extractObservedModels({
      recordList: [{ model: null, modelOverrideApplied: false }],
      archiveDir: tmp,
      requestedModel: 'deepseek-v4-pro',
      account: false
    })
    assert.equal(fallbackUnknown.record, 'default (override unsupported)')
    assert.equal(fallbackUnknown.evaluate, 'deepseek-v4-pro')
    assert.equal(fallbackUnknown.aligned, false)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

