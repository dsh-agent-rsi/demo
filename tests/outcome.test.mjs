import assert from 'node:assert/strict'
import test from 'node:test'
import { buildExperimentOutcome, classifyComparisonOutcome } from '../scripts/lib/outcome.mjs'

test('classifyComparisonOutcome distinguishes all five outcome verdicts accurately', () => {
  assert.equal(classifyComparisonOutcome({ passRate: 0.3333 }, { passRate: 0.6667 }, 'admitted'), 'improved')
  assert.equal(classifyComparisonOutcome({ passRate: 0.6667 }, { passRate: 0.6667 }, 'admitted'), 'maintained')
  assert.equal(
    classifyComparisonOutcome(
      { passRate: 0.6667, treeOutputTokens: 1000, treeSteps: 5 },
      { passRate: 0.6667, treeOutputTokens: 800, treeSteps: 4 },
      'admitted'
    ),
    'cost_improved'
  )
  assert.equal(
    classifyComparisonOutcome(
      { passRate: 0.6667, treeOutputTokens: 1000, treeSteps: 5 },
      { passRate: 0.6667, treeOutputTokens: 800, treeSteps: 6 },
      'admitted'
    ),
    'maintained'
  )
  assert.equal(classifyComparisonOutcome({ passRate: 0.6667 }, { passRate: 0.3333 }, 'rejected'), 'regressed')
  assert.equal(classifyComparisonOutcome({ passRate: 0.6667 }, { passRate: 0.6667, regressedCount: 1 }, 'admitted'), 'regressed')
  assert.equal(classifyComparisonOutcome({ passRate: 0.6667 }, { passRate: null }, 'admitted'), 'inconclusive')
  assert.equal(classifyComparisonOutcome({ passRate: 0.6667 }, { passRate: 1.0 }, 'unverified'), 'inconclusive')
  assert.equal(
    classifyComparisonOutcome(
      { passRate: 0, treeOutputTokens: 1000, treeSteps: 6 },
      { passRate: 0, treeOutputTokens: 400, treeSteps: 2 },
      'rejected'
    ),
    'maintained'
  )
  assert.equal(
    classifyComparisonOutcome(
      { passRate: 0, treeOutputTokens: 1000, treeSteps: 6 },
      { passRate: 0, treeOutputTokens: 400, treeSteps: 2 },
      'admitted'
    ),
    'maintained'
  )
  assert.equal(
    classifyComparisonOutcome(
      { passRate: 1.0, strictPassRate: 1.0 },
      { passRate: 1.0, strictPassRate: 0.5 },
      'rejected'
    ),
    'regressed'
  )
})

test('buildExperimentOutcome never reports a 66.7% -> 66.7% tie as verified improvement', () => {
  const state = {
    bestCandidateId: 'tie',
    candidates: [
      { id: 'seed', status: 'seed', metrics: { passRate: 2 / 3 } },
      { id: 'tie', status: 'admitted', metrics: { passRate: 2 / 3 } }
    ]
  }
  const holdout = {
    status: 'admitted',
    candidateId: 'tie',
    baselineMetrics: { passRate: 2 / 3 },
    candidateMetrics: { passRate: 2 / 3 }
  }
  const outcome = buildExperimentOutcome(state, holdout)
  assert.equal(outcome.search, 'maintained')
  assert.equal(outcome.holdout, 'maintained')
  assert.equal(outcome.overall, 'maintained')
  assert.doesNotMatch(outcome.headline, /verified improvement/i)
  assert.match(outcome.headline, /maintained/i)
})

test('buildExperimentOutcome reports search improved and validation rejected instead of search regressed', () => {
  const state = {
    bestCandidateId: 'seed',
    candidates: [
      { id: 'seed', status: 'seed', metrics: { passRate: 0 } },
      {
        id: 'candidate-a-schema-first',
        status: 'rejected',
        stage: 'validation',
        metrics: { passRate: 0.5 },
        validation: { status: 'rejected', metrics: { passRate: 0 } }
      }
    ]
  }
  const outcome = buildExperimentOutcome(state, null)
  assert.equal(outcome.search, 'improved')
  assert.equal(outcome.validation, 'rejected')
  assert.equal(outcome.holdout, null)
  assert.equal(outcome.overall, 'maintained')
  assert.match(outcome.headline, /improved on Search/i)
  assert.match(outcome.headline, /rejected on Validation/i)

  // Candidate that genuinely regressed on Search (never reached Validation) still reports search: regressed.
  const regressedState = {
    bestCandidateId: 'seed',
    candidates: [
      { id: 'seed', status: 'seed', metrics: { passRate: 0.5 } },
      { id: 'bad-cand', status: 'rejected', stage: 'search', metrics: { passRate: 0 } }
    ]
  }
  const regressedOutcome = buildExperimentOutcome(regressedState, null)
  assert.equal(regressedOutcome.search, 'regressed')
  assert.equal(regressedOutcome.validation, null)
  assert.equal(regressedOutcome.overall, 'maintained')
})

test('regression: admitted candidate beaten by seed on tie-break reports validation passed, seed_preferred, and accurate skip reason', async () => {
  const { renderSummaryHtml, renderSummaryMarkdown } = await import('../scripts/lib/progress.mjs')
  const state = {
    bestCandidateId: 'seed',
    stopReason: 'completed',
    candidates: [
      { id: 'seed', status: 'seed', metrics: { passRate: 1, treeSteps: 3, treeOutputTokens: 200 } },
      {
        id: 'candidate-a-schema-first',
        status: 'admitted',
        stage: 'validation',
        metrics: { passRate: 1, treeSteps: 5, treeOutputTokens: 420 },
        pairedBaselineMetrics: { passRate: 1, treeSteps: 3, treeOutputTokens: 200 },
        pairedDelta: { passRate: 0, treeSteps: 2, treeOutputTokens: 220 },
        validation: { status: 'admitted', metrics: { passRate: 1 } }
      }
    ]
  }
  const outcome = buildExperimentOutcome(state, null, { budgetSummary: { guardTriggered: false } })
  assert.equal(outcome.overall, 'maintained')
  assert.equal(outcome.search, 'maintained')
  assert.equal(outcome.validation, 'admitted')
  assert.equal(outcome.selectionReason, 'seed_preferred_over_admitted')
  assert.equal(outcome.holdoutSkipReason, 'seed_preferred')
  assert.deepEqual(outcome.admittedCandidates, ['candidate-a-schema-first'])
  assert.deepEqual(outcome.validationPassedCandidates, ['candidate-a-schema-first'])
  assert.match(outcome.headline, /Seed retained/i)
  assert.match(outcome.headline, /fewer steps \(3 vs 5\)/i)
  assert.match(outcome.holdoutSkipMessage, /Seed outperformed admitted candidate/i)

  const summary = {
    mode: 'quick',
    runId: '20261224-120000-abcd',
    quick: true,
    simulated: false,
    seed: 'seed-1',
    finishedAt: '2026-12-24T12:00:00Z',
    stopReason: 'completed',
    bestCandidateId: 'seed',
    outcome,
    headline: outcome.headline,
    splits: { search: 2, validation: 1, holdout: 1 },
    candidates: state.candidates,
    holdout: null,
    dbIntegrity: { verified: true, initialSha256: 'abcdef1234567890' },
    budgetSummary: {
      totalArms: 9,
      armsWithUsage: 9,
      armsMissingUsage: 0,
      billableUsageComplete: true,
      telemetryComplete: false,
      usageMissingCounts: { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, reasoningTokens: 9 },
      totalModelCalls: 18,
      costKnown: true,
      estimatedCostUsd: 0.01,
      rateSource: 'test',
      guardTriggered: false
    },
    models: {
      record: 'deepseek-flash',
      evaluate: 'deepseek-flash',
      recordSource: 'inferred',
      evaluateSource: 'inferred',
      aligned: null
    },
    reportFiles: ['/tmp/run/reports/demo-summary.html', '/tmp/run/archive/summary.md']
  }
  const md = renderSummaryMarkdown(summary, { baseDir: '/tmp/run/reports' })
  assert.match(md, /Validation passed.*candidate-a-schema-first/)
  assert.match(md, /Final selected.*seed.*seed_preferred_over_admitted/)
  assert.match(md, /Skipped \(`seed_preferred`\)/)
  assert.doesNotMatch(md, /no non-seed candidate admitted/i)
  assert.match(md, /Paired Δ/)
  assert.match(md, /reasoningTokens=9\/9/)
  assert.match(md, /deepseek-flash \(inferred\)/)
  assert.match(md, /\[\.\.\/archive\/summary\.md\]\(\.\.\/archive\/summary\.md\)/)

  const html = renderSummaryHtml(summary, { baseDir: '/tmp/run/reports' })
  assert.match(html, /seed_preferred/)
  assert.match(html, /href="\.\.\/archive\/summary\.md"/)
  assert.match(html, /deepseek-flash \(inferred\)/)

  // Verify HTML special characters in dynamic fields are escaped.
  const xssHtml = renderSummaryHtml({
    ...summary,
    headline: '<script>alert(1)</script> " onload="bad()"',
    candidates: [{ ...state.candidates[1], hypothesis: '<img src=x onerror="evil()">' }]
  }, { baseDir: '/tmp/run/reports' })
  assert.equal(xssHtml.includes('<script>alert(1)</script>'), false)
  assert.equal(xssHtml.includes('" onload="bad()"'), false)
  assert.match(xssHtml, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  assert.match(xssHtml, /&quot; onload=&quot;bad\(\)&quot;/)
  assert.equal(xssHtml.includes('<img src=x'), false)
})

