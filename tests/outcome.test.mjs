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
