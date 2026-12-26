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

    const res = await runBudgetedOrchestratorLoop({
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
    const preRes = await runBudgetedOrchestratorLoop({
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
    const resumeRes = await runBudgetedOrchestratorLoop({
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

    // Empty recordList and no archive with account=true must NOT return aligned: true
    const emptyAccount = extractObservedModels({
      recordList: [],
      archiveDir: null,
      account: true
    })
    assert.equal(emptyAccount.record, 'deepseek-flash')
    assert.equal(emptyAccount.evaluate, 'deepseek-flash')
    assert.equal(emptyAccount.recordSource, 'inferred')
    assert.equal(emptyAccount.evaluateSource, 'inferred')
    assert.equal(emptyAccount.recordObserved, false)
    assert.equal(emptyAccount.evaluateObserved, false)
    assert.equal(emptyAccount.aligned, null)

    // Requested arm.variant.model without runtime-observed arm.model must stay inferred, not observed.
    const variantOnlyDir = join(tmp, 'variant-only')
    const voTaskDir = join(variantOnlyDir, 'candidates', 'c1', 'tasks', 't1')
    mkdirSync(voTaskDir, { recursive: true })
    writeFileSync(join(variantOnlyDir, 'state.json'), JSON.stringify({ candidates: [{ id: 'seed' }, { id: 'c1' }] }), 'utf8')
    writeFileSync(join(voTaskDir, 'replay-compare.json'), JSON.stringify({
      arms: [{ variant: { model: 'deepseek-v4-pro' } }]
    }), 'utf8')
    const variantOnly = extractObservedModels({
      recordList: [{ model: 'deepseek-v4-pro', modelSource: 'observed' }],
      archiveDir: variantOnlyDir,
      requestedModel: 'deepseek-v4-pro'
    })
    assert.equal(variantOnly.recordObserved, true)
    assert.equal(variantOnly.evaluateObserved, false)
    assert.equal(variantOnly.evaluateSource, 'inferred')
    assert.equal(variantOnly.evaluate, 'deepseek-v4-pro')
    assert.equal(variantOnly.aligned, null)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('regression: budget loop evaluates both candidates at 108/10, 132/10, and 108/6 and stops safely at low budget', async () => {
  const { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { stringify: stringifyYaml } = await import('yaml')
  const { computeCandidateReplayRequirements, loadTasks } = await import('../scripts/lib/campaign-builder.mjs')
  const { EVAL_SPEC_PATH, MOCK_REPLAY_BIN, resolveCoreBins } = await import('../scripts/lib/paths.mjs')
  const { prepareEnvironment } = await import('../scripts/lib/workspace.mjs')
  const { runBudgetedOrchestratorLoop } = await import('../scripts/run.mjs')

  // Verify canary reuse vs non-reuse calculation
  const reused = computeCandidateReplayRequirements({
    repeats: 1,
    tasks: [{ id: 's1', maxSteps: 6 }, { id: 's2', maxSteps: 6 }, { id: 's3', maxSteps: 6 }],
    canary: { tasks: ['s1'], repeats: 1 },
    validation: { repeats: 1, tasks: [{ id: 'v1', maxSteps: 6 }] }
  }, { repeats: 1, maxSteps: 6 })
  assert.equal(reused.canaryReusedInFull, true)
  assert.equal(reused.requiredReplayCalls, 4)
  assert.equal(reused.requiredModelCalls, 48)

  const separated = computeCandidateReplayRequirements({
    repeats: 2,
    tasks: [{ id: 's1', maxSteps: 6 }, { id: 's2', maxSteps: 6 }],
    canary: { tasks: ['s1'], repeats: 1 },
    validation: { repeats: 2, tasks: [{ id: 'v1', maxSteps: 6 }] }
  }, { repeats: 2, maxSteps: 6 })
  assert.equal(separated.canaryReusedInFull, false)
  assert.equal(separated.requiredReplayCalls, 4)
  assert.equal(separated.requiredModelCalls, 84)

  const tmp = mkdtempSync(join(tmpdir(), 'dsh-demo-budget-matrix-'))
  try {
    const dbPath = join(tmp, 'minishop.sqlite')
    const wsDir = join(tmp, 'ws')
    const tasks = loadTasks({ quick: true })
    const envInfo = prepareEnvironment({ dbPath, workspaceDir: wsDir, seed: tasks.seed, rootDir: tmp })
    const bins = resolveCoreBins()
    const toolEnv = {
      DSH_REPLAY_BIN: MOCK_REPLAY_BIN,
      DSH_EVAL_BIN: bins.eval,
      DSH_READER_BIN: bins.reader,
      MINISHOP_DB: envInfo.db.path,
      MINISHOP_DB_SHA256: envInfo.db.sha256
    }

    const baseCampaign = {
      version: 1,
      campaign: 'budget-matrix',
      project: 'budget-matrix',
      repeats: 1,
      selectionPolicy: 'pareto',
      baselineMode: 'seed',
      seedVariant: { system: readFileSync(join(DEMO_ROOT, 'harness', 'baseline', 'system.md'), 'utf8').trim() },
      tasks: tasks.search.map(t => ({ id: t.id, sessionId: `session-minishop-${t.id}`, turn: 1, spec: EVAL_SPEC_PATH, maxSteps: 6 })),
      validation: {
        repeats: 1,
        baselineMode: 'seed',
        tasks: tasks.validation.map(t => ({ id: t.id, sessionId: `session-minishop-${t.id}`, turn: 1, spec: EVAL_SPEC_PATH, maxSteps: 6 }))
      },
      proposer: {
        command: [process.execPath, join(DEMO_ROOT, 'proposers', 'deterministic.mjs')],
        maxProposalsPerRound: 1,
        timeoutMs: 30000
      },
      reports: { enabled: false, formats: ['md'] }
    }

    const runCase = async (label, maxTotalModelCalls, maxReplayCalls) => {
      const caseDir = join(tmp, label)
      mkdirSync(caseDir, { recursive: true })
      const campaignPath = join(caseDir, 'campaign.yaml')
      const archiveDir = join(caseDir, 'archive')
      writeFileSync(campaignPath, stringifyYaml({
        ...baseCampaign,
        budget: { maxRounds: 2, maxCandidates: 1, maxReplayCalls, maxConsecutiveErrors: 2 }
      }), 'utf8')
      const res = await runBudgetedOrchestratorLoop({
        orchestratorBin: bins.orchestrator,
        campaignPath,
        archiveDir,
        recordBudget: { arms: 3, armsWithUsage: 0, armsMissingUsage: 3, modelCalls: 12, usage: {} },
        model: 'deepseek-flash',
        targetMaxCandidates: 2,
        stepPerCandidate: true,
        maxTotalModelCalls,
        repeats: 1,
        maxSteps: 6,
        maxReplayCalls,
        toolEnv: {
          ...toolEnv,
          DSH_RSI_QUOTA_REGISTRY: join(caseDir, 'quota-registry.json')
        }
      })
      return { res, archiveDir }
    }

    // 3-row matrix from review report (all must evaluate both candidates without false budget guard stop)
    for (const [label, callCap, replayCap] of [
      ['cap-108-10', 108, 10],
      ['cap-132-10', 132, 10],
      ['cap-108-6', 108, 6]
    ]) {
      const { res } = await runCase(label, callCap, replayCap)
      assert.equal(res.guardTriggered, false, `${label}: unexpected guardTriggered (${res.guardReason})`)
      assert.equal(res.state.budgetUsed.candidates, 2, `${label}: expected 2 candidates evaluated`)
      assert.equal(res.state.budgetUsed.replayCalls, 6, `${label}: expected 6 replay calls`)
    }

    // Low budget (60 total calls: 12 recorded + ~21 for cand 1 = 33, leaving 27 < 36 needed for cand 2) must stop safely
    const { res: lowRes } = await runCase('cap-60-10', 60, 10)
    assert.equal(lowRes.guardTriggered, true)
    assert.match(lowRes.guardReason, /before candidate 2\/2/)
    assert.equal(lowRes.state.budgetUsed.candidates, 1)
    assert.equal(existsSync(join(tmp, 'cap-60-10', 'archive', 'state.json')), true)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('regression: 9/9 missing reasoningTokens preserves null and distinguishes billableUsageComplete vs telemetryComplete', async () => {
  const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { computeCombinedBudgetSummary, rehydrateRecordBudget } = await import('../scripts/lib/campaign-builder.mjs')

  const tmp = mkdtempSync(join(tmpdir(), 'dsh-demo-null-reason-'))
  try {
    const recUsage = { inputTokens: 1000, cacheReadTokens: 200, cacheWriteTokens: 0, outputTokens: 300, reasoningTokens: null }
    const recordBudget = rehydrateRecordBudget([
      { modelCalls: 2, usage: recUsage },
      { modelCalls: 2, usage: recUsage },
      { modelCalls: 2, usage: recUsage }
    ], 6)
    const archiveDir = join(tmp, 'archive')
    const taskDir = join(archiveDir, 'candidates', 'c1', 'tasks', 't1')
    mkdirSync(taskDir, { recursive: true })
    writeFileSync(join(archiveDir, 'state.json'), JSON.stringify({ candidates: [{ id: 'seed' }, { id: 'c1' }] }), 'utf8')
    writeFileSync(join(taskDir, 'replay-compare.json'), JSON.stringify({
      arms: Array.from({ length: 6 }, () => ({
        modelCalls: 2,
        usage: { inputTokens: 500, cacheReadTokens: 100, cacheWriteTokens: 0, outputTokens: 150, reasoningTokens: null }
      }))
    }), 'utf8')

    const summary = computeCombinedBudgetSummary({
      recordBudget,
      archiveDir,
      model: 'deepseek-flash'
    })
    assert.equal(summary.totalArms, 9)
    assert.equal(summary.armsWithUsage, 9)
    assert.equal(summary.armsMissingUsage, 0)
    assert.equal(summary.billableUsageComplete, true)
    assert.equal(summary.telemetryComplete, false)
    assert.equal(summary.usageComplete, false)
    assert.equal(summary.usage.reasoningTokens, null)
    assert.equal(summary.usageMissingCounts.reasoningTokens, 9)
    assert.equal(summary.usageMissingCounts.inputTokens, 0)
    assert.equal(summary.usage.inputTokens, 6000)
    assert.equal(summary.costKnown, true)
    assert.equal(summary.replay.telemetryComplete, false)
    assert.equal(summary.replay.billableUsageComplete, true)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})


