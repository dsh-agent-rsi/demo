// Dated reference rates (USD per 1M tokens) as of 2026-12-23.
// Sources: https://api-docs.deepseek.com/quick_start/pricing/
export const RATES_AS_OF = '2026-12-23'

export const MODEL_RATES_USD_PER_1M = Object.freeze({
  'deepseek-flash': Object.freeze({
    peak: Object.freeze({ inputMiss: 0.30, inputHit: 0.006, output: 1.20 }),
    offPeak: Object.freeze({ inputMiss: 0.15, inputHit: 0.003, output: 0.60 }),
    source: 'https://api-docs.deepseek.com/quick_start/pricing/ (DeepSeek-V4.1-Flash-1214)'
  }),
  'deepseek-v4-pro': Object.freeze({
    peak: Object.freeze({ inputMiss: 1.32, inputHit: 0.044, output: 3.96 }),
    offPeak: Object.freeze({ inputMiss: 0.66, inputHit: 0.022, output: 1.98 }),
    source: 'https://api-docs.deepseek.com/quick_start/pricing/ (DeepSeek-V4-Pro)'
  })
})

export function resolveModelRates(model, { rateTier = 'peak', customInputPer1M, customOutputPer1M } = {}) {
  const hasCustomIn = typeof customInputPer1M === 'number' && Number.isFinite(customInputPer1M) && customInputPer1M >= 0
  const hasCustomOut = typeof customOutputPer1M === 'number' && Number.isFinite(customOutputPer1M) && customOutputPer1M >= 0
  if (hasCustomIn && hasCustomOut) {
    return {
      known: true,
      model: model || 'custom',
      rateTier: 'custom',
      rates: { inputMiss: customInputPer1M, inputHit: customInputPer1M, output: customOutputPer1M },
      source: 'user-supplied --input-price-per-1m / --output-price-per-1m'
    }
  }
  const key = typeof model === 'string' ? model.trim().toLowerCase() : ''
  const entry = MODEL_RATES_USD_PER_1M[key]
  if (!entry) {
    return {
      known: false,
      model: model || null,
      rateTier,
      rates: null,
      source: 'unknown model pricing (pass --input-price-per-1m and --output-price-per-1m)'
    }
  }
  const tier = rateTier === 'offPeak' ? 'offPeak' : 'peak'
  return {
    known: true,
    model: key,
    rateTier: tier,
    rates: entry[tier],
    source: `${entry.source} [${tier}, ${RATES_AS_OF}]`
  }
}

export function hasBillableUsage(usage) {
  return Boolean(
    usage &&
    typeof usage === 'object' &&
    typeof usage.inputTokens === 'number' && Number.isFinite(usage.inputTokens) &&
    typeof usage.outputTokens === 'number' && Number.isFinite(usage.outputTokens)
  )
}

export function estimateCostUsd(usage, model, opts = {}) {
  const resolved = resolveModelRates(model, opts)
  if (!resolved.known) {
    return { known: false, usd: null, reason: 'unknown_pricing', rateSource: resolved.source }
  }
  if (!hasBillableUsage(usage)) {
    return { known: false, usd: null, reason: 'missing_usage', rateSource: resolved.source }
  }
  const inputMiss = usage.inputTokens
  const inputHit = typeof usage.cacheReadTokens === 'number' && Number.isFinite(usage.cacheReadTokens) ? usage.cacheReadTokens : 0
  const inputWrite = typeof usage.cacheWriteTokens === 'number' && Number.isFinite(usage.cacheWriteTokens) ? usage.cacheWriteTokens : 0
  const output = usage.outputTokens
  const reasoning = typeof usage.reasoningTokens === 'number' && Number.isFinite(usage.reasoningTokens) ? usage.reasoningTokens : 0

  // Note: reasoningTokens are kept strictly separate from outputTokens and billed at output rate.
  const totalOut = output + reasoning
  const totalMiss = inputMiss + inputWrite
  const usd =
    (totalMiss / 1_000_000) * resolved.rates.inputMiss +
    (inputHit / 1_000_000) * resolved.rates.inputHit +
    (totalOut / 1_000_000) * resolved.rates.output

  return {
    known: true,
    usd: Number(usd.toFixed(6)),
    reason: null,
    rateSource: resolved.source
  }
}

/**
 * Computes exact stage-by-stage worst-case task executions (arms), model-call
 * upper bounds, and transparent cost ranges without inventing unknown pricing.
 */
export function buildDryRunPlan({
  mode,
  quick = false,
  searchCount,
  validationCount,
  holdoutCount,
  repeats = 1,
  maxSteps = 6,
  maxCandidates = 2,
  maxRounds = 2,
  canaryTaskCount = 0,
  model = null,
  maxTotalModelCalls = null,
  maxCostUsd = null,
  customInputPer1M,
  customOutputPer1M
}) {
  const effectiveCanary = canaryTaskCount > 0 && canaryTaskCount < searchCount ? canaryTaskCount : 0
  const canaryRepeats = effectiveCanary > 0 ? 1 : 0
  const canaryReusedInFull = effectiveCanary > 0 && canaryRepeats === repeats
  const canaryExtraMax = effectiveCanary > 0 && !canaryReusedInFull
    ? maxCandidates * effectiveCanary * 2 * canaryRepeats
    : 0
  const isOffline = mode === 'offline'
  const recordSearch = isOffline ? 0 : searchCount
  const recordVal = isOffline ? 0 : validationCount
  const searchABMax = maxCandidates * searchCount * 2 * repeats
  const searchABMinWithCanary = effectiveCanary > 0
    ? effectiveCanary * 2 * canaryRepeats
    : searchCount * 2 * repeats
  const valABMax = maxCandidates * validationCount * 2 * repeats
  const recordHoldout = isOffline ? 0 : holdoutCount
  const holdoutABMax = holdoutCount * 2 * repeats

  const maxArms = recordSearch + recordVal + canaryExtraMax + searchABMax + valABMax + recordHoldout + holdoutABMax
  const minArms = recordSearch + recordVal + searchABMinWithCanary
  const proposerCallsMax = mode === 'autonomous' ? maxRounds : 0
  const maxModelCallsUpperBound = isOffline ? 0 : maxArms * maxSteps + proposerCallsMax

  // Typical MiniShop estimate per arm (4K miss / 25K hit / 2.5K output+reasoning) to
  // high-thinking estimate (8K miss / 50K hit / 6K output+reasoning).
  const offPeakRate = resolveModelRates(model, { rateTier: 'offPeak', customInputPer1M, customOutputPer1M })
  const peakRate = resolveModelRates(model, { rateTier: 'peak', customInputPer1M, customOutputPer1M })

  let estimatedCost = {
    known: false,
    rateSource: peakRate.source,
    offPeakUsdRange: null,
    peakUsdRange: null
  }
  if (isOffline) {
    estimatedCost = {
      known: true,
      rateSource: 'simulated offline mode (no paid API calls)',
      offPeakUsdRange: [0, 0],
      peakUsdRange: [0, 0]
    }
  } else if (peakRate.known && offPeakRate.known) {
    const lowUsage = { inputTokens: 4000 * maxArms, cacheReadTokens: 25000 * maxArms, outputTokens: 2500 * maxArms, reasoningTokens: 0 }
    const highUsage = { inputTokens: 8000 * maxArms, cacheReadTokens: 50000 * maxArms, outputTokens: 6000 * maxArms, reasoningTokens: 0 }
    estimatedCost = {
      known: true,
      rateSource: peakRate.source,
      offPeakUsdRange: [
        estimateCostUsd(lowUsage, model, { rateTier: 'offPeak', customInputPer1M, customOutputPer1M }).usd,
        estimateCostUsd(highUsage, model, { rateTier: 'offPeak', customInputPer1M, customOutputPer1M }).usd
      ],
      peakUsdRange: [
        estimateCostUsd(lowUsage, model, { rateTier: 'peak', customInputPer1M, customOutputPer1M }).usd,
        estimateCostUsd(highUsage, model, { rateTier: 'peak', customInputPer1M, customOutputPer1M }).usd
      ]
    }
  }

  return {
    mode,
    quick,
    optimizationLevel: mode === 'autonomous'
      ? 'Dynamic Prompt Synthesis (external CLI; canonical L1)'
      : 'Preset Selection (automated evaluation; canonical L1 starter)',
    canaryEnabled: effectiveCanary > 0,
    canaryTaskCount: effectiveCanary,
    canaryReusedInFull,
    repeats,
    maxSteps,
    maxCandidates,
    maxRounds,
    stages: {
      recordSearch,
      recordValidation: recordVal,
      canaryExtraMaxArms: canaryExtraMax,
      searchCompareMaxArms: searchABMax,
      validationCompareMaxArms: valABMax,
      recordHoldout,
      holdoutCompareMaxArms: holdoutABMax
    },
    minTaskExecutions: minArms,
    maxTaskExecutions: maxArms,
    proposerCallsMax,
    maxModelCallsUpperBound,
    guards: {
      maxTotalModelCalls,
      maxCostUsd
    },
    budgetEnforcement: {
      hardLimits: [
        'dsh-replay --max-steps (enforced on compare/run branches)',
        'dsh-orchestrator budget.maxRounds / maxCandidates / maxReplayCalls'
      ],
      estimatedGuards: [
        '--max-total-model-calls (checked before each record task, before/after each candidate, and before Holdout; cannot stop an in-flight call)',
        '--max-cost-usd (estimated from observed token usage and reference/custom rates; stops subsequent tasks/candidates once reached; fails closed to costKnown=false when usage is missing or external proposer is unmetered)'
      ]
    },
    estimatedCost,
    notes: [
      'dsh-replay record does not accept --max-steps; --max-steps is enforced on compare/run branches only.',
      'maxModelCallsUpperBound is an estimate that assumes maxSteps for record arms as well, because dsh-replay record is not capped by --max-steps.',
      'Hard execution limits (maxSteps / maxRounds / maxCandidates / maxReplayCalls) are enforced strictly; USD cost guards are estimated/soft checkpoints checked between tasks and candidates.',
      'External proposer calls in autonomous mode are tracked separately from replay/DSH token usage.',
      'Holdout sessions are recorded lazily only when a non-seed candidate is admitted and budget remains.',
      ...(effectiveCanary > 0 ? [`Canary screening stops failing/regressing candidates after ${effectiveCanary} Search task(s)${canaryReusedInFull ? ' with zero duplicate replays on promotion (repeats === 1)' : ' (separate canary runs because repeats > 1)'}.`] : [])
    ]
  }
}
