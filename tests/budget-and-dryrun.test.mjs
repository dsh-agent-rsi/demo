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
  assert.equal(restored.modelCalls, 10)
  assert.equal(restored.usage.inputTokens, 300)
  assert.equal(restored.usage.outputTokens, 120)
})
