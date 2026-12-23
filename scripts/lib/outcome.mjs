export const OUTCOME_VERDICTS = Object.freeze([
  'improved',
  'cost_improved',
  'maintained',
  'regressed',
  'inconclusive'
])

function finiteOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function fmtPct(metrics) {
  const pr = finiteOrNull(metrics?.passRate)
  return pr === null ? 'N/A' : `${(pr * 100).toFixed(1)}%`
}

function pickTokens(metrics) {
  return finiteOrNull(metrics?.treeOutputTokens) ?? finiteOrNull(metrics?.outputTokens)
}

function pickSteps(metrics) {
  return finiteOrNull(metrics?.treeSteps) ?? finiteOrNull(metrics?.steps)
}

/**
 * Classifies a paired baseline-vs-candidate comparison without ever conflating
 * a pass-rate tie ("maintained") or unverified result ("inconclusive") with improvement.
 */
export function classifyComparisonOutcome(baselineMetrics, candidateMetrics, stageStatus = null, { epsilon = 1e-6 } = {}) {
  if (stageStatus === 'error' || stageStatus === 'inconclusive' || stageStatus === 'unverified') {
    return 'inconclusive'
  }
  const basePass = finiteOrNull(baselineMetrics?.passRate)
  const candPass = finiteOrNull(candidateMetrics?.passRate)
  if (basePass === null || candPass === null) {
    return 'inconclusive'
  }
  const regressedCount = finiteOrNull(candidateMetrics?.regressedCount) ?? 0
  const baseStrict = finiteOrNull(baselineMetrics?.strictPassRate)
  const candStrict = finiteOrNull(candidateMetrics?.strictPassRate)
  const strictRegressed = baseStrict !== null && candStrict !== null && candStrict < baseStrict - epsilon
  if (candPass < basePass - epsilon || regressedCount > 0 || strictRegressed) {
    return 'regressed'
  }
  if (stageStatus === 'rejected') {
    if ((finiteOrNull(candidateMetrics?.inconclusiveRate) ?? 0) > 0 || candidateMetrics?.completePairs === false) {
      return 'inconclusive'
    }
    return 'maintained'
  }
  if (candPass > basePass + epsilon) {
    return 'improved'
  }
  // Never award cost_improved when both arms fail (0% pass rate).
  if (candPass <= epsilon) {
    return 'maintained'
  }

  // Pass rate is tied within epsilon: check whether cost strictly improved without worsening either axis.
  const baseTokens = pickTokens(baselineMetrics)
  const candTokens = pickTokens(candidateMetrics)
  const baseSteps = pickSteps(baselineMetrics)
  const candSteps = pickSteps(candidateMetrics)

  const tokenPairs = baseTokens !== null && candTokens !== null && baseTokens > 0
  const stepPairs = baseSteps !== null && candSteps !== null && baseSteps > 0

  const tokenImproved = tokenPairs && candTokens < baseTokens * 0.99
  const stepImproved = stepPairs && candSteps < baseSteps * 0.99
  const tokenWorsened = tokenPairs && candTokens > baseTokens * 1.01
  const stepWorsened = stepPairs && candSteps > baseSteps * 1.01

  if ((tokenImproved || stepImproved) && !tokenWorsened && !stepWorsened) {
    return 'cost_improved'
  }
  return 'maintained'
}

const VERDICT_RANK = Object.freeze({
  improved: 5,
  cost_improved: 4,
  maintained: 3,
  regressed: 2,
  inconclusive: 1
})

export function buildExperimentOutcome(state, holdout = null) {
  const bestId = state?.bestCandidateId
  const candidates = Array.isArray(state?.candidates) ? state.candidates : []
  const seed = candidates.find(c => c.id === 'seed') ?? null

  if (!bestId || bestId === 'seed') {
    const nonSeed = candidates.filter(c => c.id !== 'seed')
    if (nonSeed.length === 0) {
      return {
        search: 'inconclusive',
        validation: null,
        holdout: null,
        overall: 'inconclusive',
        headline: 'No candidates were evaluated.'
      }
    }
    const evaluated = nonSeed.map(c => {
      const reachedValidation = c.stage === 'validation' || Boolean(c.validation)
      const searchStageStatus = reachedValidation ? 'admitted' : (c.status ?? null)
      const searchVerdict = classifyComparisonOutcome(seed?.metrics, c.metrics, searchStageStatus)
      const validationStatus = c.validation?.status ?? (c.stage === 'validation' ? (c.status ?? null) : null)
      const passRate = finiteOrNull(c.metrics?.passRate) ?? -1
      return {
        cand: c,
        reachedValidation,
        searchVerdict,
        validationStatus,
        rank: VERDICT_RANK[searchVerdict] ?? 0,
        passRate
      }
    })
    evaluated.sort((a, b) =>
      b.rank - a.rank ||
      b.passRate - a.passRate ||
      Number(b.reachedValidation) - Number(a.reachedValidation)
    )
    const top = evaluated[0]
    const anyRejected = nonSeed.some(c => c.status === 'rejected')
    const overall = anyRejected ? 'maintained' : 'inconclusive'

    let headline
    if (top.searchVerdict === 'improved' && top.validationStatus === 'rejected') {
      headline = `No candidate admitted: "${top.cand.id}" improved on Search (${fmtPct(seed?.metrics)} -> ${fmtPct(top.cand.metrics)}) but was rejected on Validation; baseline maintained.`
    } else if (top.searchVerdict === 'improved' && top.validationStatus) {
      headline = `No candidate admitted: "${top.cand.id}" improved on Search (${fmtPct(seed?.metrics)} -> ${fmtPct(top.cand.metrics)}) with Validation status "${top.validationStatus}"; baseline ${overall}.`
    } else if (top.searchVerdict === 'cost_improved' && top.validationStatus === 'rejected') {
      headline = `No candidate admitted: "${top.cand.id}" improved cost on Search (${fmtPct(seed?.metrics)} -> ${fmtPct(top.cand.metrics)}) but was rejected on Validation; baseline maintained.`
    } else if (top.searchVerdict === 'maintained' && top.validationStatus === 'rejected') {
      headline = `No candidate admitted: "${top.cand.id}" tied on Search (${fmtPct(seed?.metrics)} -> ${fmtPct(top.cand.metrics)}) and was rejected on Validation; baseline maintained.`
    } else {
      headline = 'No candidate beat or passed admission gates over baseline (all candidates rejected, inconclusive, or errored).'
    }

    return {
      search: top.searchVerdict,
      validation: top.validationStatus,
      holdout: null,
      overall,
      headline
    }
  }

  const best = candidates.find(c => c.id === bestId) ?? null
  const searchVerdict = classifyComparisonOutcome(seed?.metrics, best?.metrics, best?.status ?? null)
  const validationStatus = best?.validation?.status ?? null
  const searchDelta = `${fmtPct(seed?.metrics)} -> ${fmtPct(best?.metrics)}`

  if (!holdout) {
    const overall = searchVerdict
    const suffix = searchVerdict === 'improved'
      ? 'pass rate improved on Search; Holdout was not run.'
      : searchVerdict === 'cost_improved'
        ? 'pass rate tied on Search with lower steps/output tokens; Holdout was not run.'
        : searchVerdict === 'maintained'
          ? 'pass rate tied on Search (no pass-rate improvement); Holdout was not run.'
          : searchVerdict === 'regressed'
            ? 'Search verdict regressed; Holdout was not run.'
            : 'Search evidence was inconclusive; Holdout was not run.'
    return {
      search: searchVerdict,
      validation: validationStatus,
      holdout: null,
      overall,
      headline: `Admitted "${bestId}" (${searchDelta} on Search) — ${suffix}`
    }
  }

  const holdoutVerdict = classifyComparisonOutcome(
    holdout.baselineMetrics,
    holdout.candidateMetrics,
    holdout.status ?? null
  )
  const holdoutDelta = `${fmtPct(holdout.baselineMetrics)} -> ${fmtPct(holdout.candidateMetrics)}`

  let holdoutPhrase
  if (holdoutVerdict === 'improved') {
    holdoutPhrase = `Holdout verdict: improved (${holdoutDelta}).`
  } else if (holdoutVerdict === 'cost_improved') {
    holdoutPhrase = `Holdout verdict: cost_improved (${holdoutDelta}, lower steps/output tokens at equal pass rate).`
  } else if (holdoutVerdict === 'maintained') {
    holdoutPhrase = `Holdout verdict: maintained (${holdoutDelta}, no pass-rate improvement).`
  } else if (holdoutVerdict === 'regressed') {
    holdoutPhrase = `Holdout verdict: regressed (${holdoutDelta}).`
  } else {
    holdoutPhrase = `Holdout verdict: inconclusive (${holdout.status ?? 'unverified'}).`
  }

  return {
    search: searchVerdict,
    validation: validationStatus,
    holdout: holdoutVerdict,
    overall: holdoutVerdict,
    headline: `Admitted "${bestId}" (${searchDelta} on Search); ${holdoutPhrase}`
  }
}
