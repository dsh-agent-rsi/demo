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
