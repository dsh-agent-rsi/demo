import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import {
  CAMPAIGNS_DIR,
  PREFLIGHT_CHECK_BIN,
  PROPOSERS_DIR,
  TBENCH_BASELINE_SYSTEM_PATH,
  TBENCH_EVALUATORS_DIR,
  TBENCH_EVAL_SPEC_PATH,
  TBENCH_MANIFEST_PATH,
  resolveResearchWorkspaceDir
} from './paths.mjs'
import {
  EXECUTION_MODE,
  FRESH_SESSION_PREFIX,
  readHarborVerifierOutput,
  resolveHarborInvocation,
  resolvePrimaryMetric
} from './harbor-replay.mjs'
import { resolveModelRates } from './pricing.mjs'
import { spawnBin } from './proc.mjs'
import { getTbenchPreset } from '../tbench-fetch.mjs'

export function loadTbenchTemplate(mode) {
  const name = mode === 'tbench-autonomous' ? 'tbench-autonomous' : 'tbench-smoke'
  return parseYaml(readFileSync(join(CAMPAIGNS_DIR, `${name}.yaml`), 'utf8'))
}

/**
 * Projects ONLY Search-split instruction.md files into a read-only public directory
 * for external Research Agents. Never copies solution/, tests/, task.toml, or
 * Validation/Holdout tasks.
 */
export function projectSearchInstructions({ tasksDir, searchTasks, outDir }) {
  mkdirSync(outDir, { recursive: true })
  const projected = []
  for (const task of searchTasks) {
    const src = join(tasksDir, task.id, 'instruction.md')
    if (!existsSync(src)) {
      throw new Error(`Missing instruction.md for Search task "${task.id}" at "${src}".`)
    }
    const destDir = join(outDir, task.id)
    mkdirSync(destDir, { recursive: true })
    const dest = join(destDir, 'instruction.md')
    copyFileSync(src, dest)
    projected.push({ id: task.id, instructionPath: dest })
  }
  return projected
}

export function buildTbenchDryRunPlan({ mode, presetName = 'smoke', opts = {} }) {
  const { manifest, preset, search, validation, holdout } = getTbenchPreset(presetName)
  const tpl = loadTbenchTemplate(mode)
  const isAutonomous = mode === 'tbench-autonomous'
  const repeats = opts.repeats ?? tpl.repeats ?? 1
  const maxSteps = opts.maxSteps ?? tpl.maxSteps ?? preset.defaultMaxSteps ?? 30
  const maxRounds = opts.maxRounds ?? tpl.budget?.maxRounds ?? (isAutonomous ? 2 : 1)
  const maxCandidates = opts.maxCandidates ?? tpl.budget?.maxCandidates ?? (isAutonomous ? 2 : 1)
  const agentTimeoutSec = opts.agentTimeoutSec ?? preset.defaultAgentTimeoutSec ?? 900
  const dshVersion = opts.dshVersion || manifest.defaultDshVersion
  const model = opts.model || 'deepseek-flash'

  const searchCompareMaxArms = maxCandidates * search.length * 2 * repeats
  const validationCompareMaxArms = maxCandidates * validation.length * 2 * repeats
  const holdoutCompareMaxArms = holdout.length * 2 * repeats
  const maxTaskExecutions = searchCompareMaxArms + validationCompareMaxArms + holdoutCompareMaxArms
  const minTaskExecutions = search.length * 2 * repeats
  const proposerCallsMax = isAutonomous ? maxRounds : 0
  const firstCandidateMinCalls = (search.length + validation.length) * 2 * repeats * maxSteps
  const maxModelCallsUpperBound = maxTaskExecutions * maxSteps + proposerCallsMax

  const peakRates = resolveModelRates(model, {
    rateTier: 'peak',
    customInputPer1M: opts.inputPricePer1M,
    customOutputPer1M: opts.outputPricePer1M
  })
  const offPeakRates = resolveModelRates(model, {
    rateTier: 'offPeak',
    customInputPer1M: opts.inputPricePer1M,
    customOutputPer1M: opts.outputPricePer1M
  })

  // Conservative Terminal-Bench per-arm heuristic (larger context & multi-step shell traces than MiniShop).
  const estArmCost = (rates) =>
    (80_000 / 1_000_000) * rates.inputMiss +
    (120_000 / 1_000_000) * rates.inputHit +
    (8_000 / 1_000_000) * rates.output

  const estimatedCost = peakRates.known && offPeakRates.known
    ? {
        known: true,
        rateSource: peakRates.source,
        peakUsdRange: [
          Number((minTaskExecutions * estArmCost(peakRates.rates)).toFixed(4)),
          Number((maxTaskExecutions * estArmCost(peakRates.rates)).toFixed(4))
        ],
        offPeakUsdRange: [
          Number((minTaskExecutions * estArmCost(offPeakRates.rates)).toFixed(4)),
          Number((maxTaskExecutions * estArmCost(offPeakRates.rates)).toFixed(4))
        ]
      }
    : {
        known: false,
        rateSource: peakRates.source,
        peakUsdRange: null,
        offPeakUsdRange: null
      }

  return {
    mode,
    dataset: manifest.dataset,
    datasetVersion: manifest.version,
    datasetTag: manifest.tag,
    datasetCommit: manifest.commit,
    preset: presetName,
    executionMode: EXECUTION_MODE,
    environmentBackend: opts.envBackend ? `harbor-${opts.envBackend}` : manifest.environmentBackend,
    optimizationLevel: isAutonomous
      ? 'Dynamic Prompt Synthesis (external CLI; canonical L1)'
      : 'Preset Selection (built-in Terminal-Bench presets; canonical L1 starter)',
    dshVersion,
    model,
    repeats,
    maxSteps,
    agentTimeoutSec,
    maxRounds,
    maxCandidates,
    canaryEnabled: false,
    canaryTaskCount: 0,
    splits: {
      search: search.length,
      validation: validation.length,
      holdout: holdout.length
    },
    stages: {
      recordSearch: 0,
      recordValidation: 0,
      searchCompareMaxArms,
      validationCompareMaxArms,
      recordHoldout: 0,
      holdoutCompareMaxArms
    },
    minTaskExecutions,
    maxTaskExecutions,
    proposerCallsMax,
    firstCandidateMinCalls,
    maxModelCallsUpperBound,
    estimatedCost,
    guards: {
      maxTotalModelCalls: opts.maxTotalModelCalls ?? null,
      maxCostUsd: opts.maxCostUsd ?? null
    },
    notes: [
      `Execution mode: ${EXECUTION_MODE} (fresh isolated Harbor containers per arm; no Checkpoint Replay record stage).`,
      `Pinned dataset: terminal-bench@${manifest.tag} (commit ${manifest.commit.slice(0, 12)}), DSH CLI ${dshVersion}.`,
      `Credentials: API key env var only (or --base-url trusted local inference proxy); --account / ~/.dsh mounting is blocked.`,
      `Statistical note: ${presetName} has ${holdout.length} Holdout task(s) — suitable for P0 end-to-end validation, not formal significance claims.`,
      manifest.contaminationDisclosure
    ]
  }
}

export function formatTbenchDryRunText(plan) {
  const scriptName = plan.mode === 'tbench-autonomous' ? 'tbench:autonomous' : 'tbench:smoke'
  const lines = [
    `DSH Agent RSI — Terminal-Bench Dry Run (${plan.mode.toUpperCase()} / preset=${plan.preset})`,
    `  Dataset                : ${plan.dataset}@${plan.datasetTag} (${plan.datasetCommit.slice(0, 12)})`,
    `  Execution mode         : ${plan.executionMode} (${plan.environmentBackend})`,
    `  Optimization level     : ${plan.optimizationLevel}`,
    `  Model / DSH version    : ${plan.model} / @deepseek-ai/dsh@${plan.dshVersion}`,
    `  Splits (S / V / H)     : ${plan.splits.search} / ${plan.splits.validation} / ${plan.splits.holdout}`,
    `  Repeats / maxSteps     : ${plan.repeats} / ${plan.maxSteps} (agentTimeoutSec=${plan.agentTimeoutSec}s)`,
    `  maxCandidates / rounds : ${plan.maxCandidates} / ${plan.maxRounds}`,
    '',
    '  Stage task executions (Fresh Episode — 0 record arms):',
    `    Search A/B compare   : ${plan.stages.searchCompareMaxArms}`,
    `    Validation A/B       : ${plan.stages.validationCompareMaxArms}`,
    `    Holdout A/B compare  : ${plan.stages.holdoutCompareMaxArms}`,
    `    TOTAL (min .. max)   : ${plan.minTaskExecutions} .. ${plan.maxTaskExecutions}`,
    `    Model calls ceiling  : <= ${plan.maxModelCallsUpperBound} (incl. ${plan.proposerCallsMax} proposer call(s), min 1st-cand reserve: ${plan.firstCandidateMinCalls})`
  ]
  if (plan.estimatedCost.known) {
    lines.push(
      `  Est. cost (off-peak)   : $${plan.estimatedCost.offPeakUsdRange[0].toFixed(4)} – $${plan.estimatedCost.offPeakUsdRange[1].toFixed(4)}`,
      `  Est. cost (peak)       : $${plan.estimatedCost.peakUsdRange[0].toFixed(4)} – $${plan.estimatedCost.peakUsdRange[1].toFixed(4)}`,
      `  Rate source            : ${plan.estimatedCost.rateSource}`
    )
  } else {
    lines.push(`  Est. cost              : unknown (${plan.estimatedCost.rateSource})`)
  }
  if (plan.guards.maxTotalModelCalls || plan.guards.maxCostUsd) {
    lines.push(
      `  Active guards          : maxTotalModelCalls=${plan.guards.maxTotalModelCalls ?? 'unset'}, maxCostUsd=${plan.guards.maxCostUsd ?? 'unset'}`
    )
  }
  if (plan.guards.maxTotalModelCalls !== null && plan.guards.maxTotalModelCalls < plan.firstCandidateMinCalls) {
    lines.push(
      `  WARNING                : --max-total-model-calls ${plan.guards.maxTotalModelCalls} is below the 1st-candidate reserve (${plan.firstCandidateMinCalls}) and will stop before completing Search + Validation.`
    )
  }
  lines.push('', '  Notes:')
  for (const note of plan.notes) lines.push(`    - ${note}`)
  if (plan.previewOnly) {
    const presetFlag = plan.preset !== 'smoke' ? ` --preset ${plan.preset}` : ''
    const fetchDoctorFlag = plan.preset !== 'smoke' ? ` -- --preset ${plan.preset}` : ''
    const runCmd = plan.mode === 'tbench-autonomous'
      ? `tbench:autonomous -- --live${presetFlag}`
      : (plan.preset === 'quick' ? 'tbench:quick -- --live' : `${scriptName} -- --live${presetFlag}`)
    const costHint = Math.max(
      plan.mode === 'tbench-autonomous' ? 2 : 1,
      Math.ceil((plan.estimatedCost?.peakUsdRange?.[1] ?? 1) * 2.5)
    ).toFixed(2)
    lines.push(
      '',
      '  Preview only (no paid model calls). Verify with oracle first, then pass --live + budget cap:',
      `    1. npm run tbench:fetch${fetchDoctorFlag}`,
      `    2. npm run tbench:doctor -- --verify-oracle${presetFlag}`,
      `    3. DEEPSEEK_API_KEY=... npm run ${runCmd} --model deepseek-flash --max-steps ${plan.maxSteps} --max-total-model-calls ${plan.maxModelCallsUpperBound} --max-cost-usd ${costHint}`
    )
  }
  return lines.join('\n')
}

export function buildTbenchCampaignConfig({
  mode,
  presetName = 'smoke',
  outPath,
  publicSearchTasksDir = null,
  options = {},
  remainingReplayCallsCap = null,
  maxProposalsPerRoundOverride = null,
  maxRoundsOverride = null,
  maxCandidatesOverride = null
}) {
  const { preset, search, validation, holdout } = getTbenchPreset(presetName)
  const tpl = loadTbenchTemplate(mode)
  const isAutonomous = mode === 'tbench-autonomous'
  const baseSystem = readFileSync(TBENCH_BASELINE_SYSTEM_PATH, 'utf8').trim()
  const maxSteps = options.maxSteps ?? tpl.maxSteps ?? preset.defaultMaxSteps ?? 30
  const repeats = options.repeats ?? tpl.repeats ?? 1

  const seedVariant = {
    system: baseSystem,
    ...(options.provider && { provider: options.provider }),
    ...(options.model && { model: options.model }),
    ...(options.reasoningEffort && { reasoningEffort: options.reasoningEffort })
  }

  const proposerScript = isAutonomous
    ? join(PROPOSERS_DIR, 'external.mjs')
    : join(PROPOSERS_DIR, 'deterministic.mjs')

  const makeTaskEntry = task => ({
    id: task.id,
    sessionId: `${FRESH_SESSION_PREFIX}${task.id}`,
    turn: 1,
    spec: TBENCH_EVAL_SPEC_PATH,
    maxSteps
  })

  const targetCands = options.maxCandidates ?? tpl.budget?.maxCandidates ?? (isAutonomous ? 2 : 1)
  const minPresetReplayCalls = (search.length + validation.length) * targetCands + holdout.length
  const baseMaxReplayCalls = options.maxReplayCalls ?? Math.max(tpl.budget?.maxReplayCalls ?? 10, minPresetReplayCalls)
  const effectiveMaxReplayCalls = remainingReplayCallsCap !== null
    ? Math.max(1, Math.min(baseMaxReplayCalls, remainingReplayCallsCap))
    : baseMaxReplayCalls

  const config = {
    version: 1,
    campaign: `${tpl.campaign}-${presetName}`,
    project: `${tpl.project}-${presetName}`,
    repeats,
    selectionPolicy: tpl.selectionPolicy ?? 'pareto',
    baselineMode: tpl.baselineMode ?? 'seed',
    seedVariant,
    tasks: search.map(makeTaskEntry),
    proposer: {
      command: [process.execPath, proposerScript],
      maxProposalsPerRound: maxProposalsPerRoundOverride ?? tpl.proposer?.maxProposalsPerRound ?? 1,
      timeoutMs: tpl.proposer?.timeoutMs ?? 60000,
      config: {
        ...(tpl.proposer?.config ?? {}),
        dataset: 'terminal-bench',
        ...(publicSearchTasksDir && { publicSearchTasksDir }),
        ...(isAutonomous && options.workspaceMode && {
          workspaceMode: options.workspaceMode,
          ...(options.workspaceMode === 'persistent' && { workspaceDir: resolveResearchWorkspaceDir() })
        }),
        ...(options.stopOnPerfect === false && { stopOnPerfectPassRate: false })
      }
    },
    mutation: {
      ...tpl.mutation,
      extraFrozenFiles: [
        TBENCH_MANIFEST_PATH,
        TBENCH_EVAL_SPEC_PATH,
        join(TBENCH_EVALUATORS_DIR, 'tbench-reward.mjs')
      ]
    },
    preflight: {
      failFast: true,
      checks: [
        {
          name: 'system-prompt-guard',
          command: [process.execPath, PREFLIGHT_CHECK_BIN],
          format: 'json',
          timeoutMs: 15000
        }
      ]
    },
    admission: tpl.admission,
    aggregateConfig: tpl.aggregateConfig,
    validation: {
      repeats,
      baselineMode: 'seed',
      tasks: validation.map(makeTaskEntry),
      admission: tpl.admission,
      aggregateConfig: tpl.aggregateConfig
    },
    reports: tpl.reports ?? { enabled: true, formats: ['html', 'md'] },
    budget: {
      maxRounds: maxRoundsOverride ?? options.maxRounds ?? tpl.budget?.maxRounds ?? 1,
      maxCandidates: maxCandidatesOverride ?? options.maxCandidates ?? tpl.budget?.maxCandidates ?? 1,
      maxReplayCalls: effectiveMaxReplayCalls,
      maxConsecutiveErrors: tpl.budget?.maxConsecutiveErrors ?? 2
    }
  }

  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, stringifyYaml(config), 'utf8')
  return config
}

export function buildTbenchHoldoutConfig({
  project,
  presetName = 'smoke',
  outPath,
  templateMode = 'tbench-smoke',
  options = {}
}) {
  const { preset, holdout } = getTbenchPreset(presetName)
  const tpl = loadTbenchTemplate(templateMode)
  const maxSteps = options.maxSteps ?? tpl.maxSteps ?? preset.defaultMaxSteps ?? 30
  const repeats = options.repeats ?? tpl.repeats ?? 1

  const holdoutCfg = {
    version: 1,
    project,
    repeats,
    tasks: holdout.map(task => ({
      id: task.id,
      sessionId: `${FRESH_SESSION_PREFIX}${task.id}`,
      turn: 1,
      spec: TBENCH_EVAL_SPEC_PATH,
      maxSteps
    })),
    admission: tpl.admission,
    aggregateConfig: tpl.aggregateConfig
  }
  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, stringifyYaml(holdoutCfg), 'utf8')
  return holdoutCfg
}

function findSingleTrialDir(jobDir) {
  if (!existsSync(jobDir)) return null
  for (const entry of readdirSync(jobDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const candidate = join(jobDir, entry.name)
    if (existsSync(join(candidate, 'result.json'))) return candidate
  }
  return null
}

/**
 * Runs zero-API-cost Harbor `nop` (expected reward 0) and `oracle` (expected reward >= 1)
 * verification checks against local Terminal-Bench tasks via Docker.
 */
export function runOracleSelfCheck({
  tasksDir,
  taskIds,
  jobsDir,
  envBackend = 'docker',
  env = process.env
}) {
  const harborInv = resolveHarborInvocation(env)
  if (!harborInv) {
    throw new Error('Harbor CLI not found. Install via `uv tool install harbor` or set DSH_TBENCH_HARBOR_BIN.')
  }
  mkdirSync(jobsDir, { recursive: true })

  const results = []
  let allPassed = true

  for (const taskId of taskIds) {
    const taskPath = join(tasksDir, taskId)
    if (!existsSync(taskPath)) {
      allPassed = false
      results.push({ taskId, ok: false, error: `Task directory not found: ${taskPath}` })
      continue
    }

    const perAgent = {}
    for (const agentName of ['nop', 'oracle']) {
      const jobName = `selfcheck-${agentName}-${taskId}`
      const jobDir = join(jobsDir, jobName)
      const started = Date.now()
      const res = spawnBin(
        harborInv.bin,
        [
          ...harborInv.prefixArgs,
          'run',
          '--path', taskPath,
          '--env', envBackend,
          '--agent', agentName,
          '--jobs-dir', jobsDir,
          '--job-name', jobName,
          '--n-samples', '1',
          '--n-concurrent', '1',
          '-y',
          '-q'
        ],
        { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 1_800_000, windowsHide: true, env }
      )
      const durationMs = Date.now() - started
      const trialDir = findSingleTrialDir(jobDir)
      let resultJson = null
      if (trialDir && existsSync(join(trialDir, 'result.json'))) {
        try { resultJson = JSON.parse(readFileSync(join(trialDir, 'result.json'), 'utf8')) } catch { resultJson = null }
      }
      const verifier = readHarborVerifierOutput(trialDir, resultJson)
      const metric = verifier && !verifier.parseError ? resolvePrimaryMetric(verifier.rewards) : { ok: false, value: null, error: verifier?.parseError }
      const noException = resultJson?.exception_info == null
      const rewardValid = resultJson?.reward_valid === true
      const expectedOk = agentName === 'nop'
        ? (metric.ok && metric.value === 0)
        : (metric.ok && metric.value >= 1)
      const ok = !res.error && res.status === 0 && noException && rewardValid && expectedOk

      perAgent[agentName] = {
        ok,
        exitCode: res.status ?? null,
        durationMs,
        rewardValid,
        rewardSource: verifier?.source ?? null,
        reward: metric.ok ? metric.value : null,
        rewards: verifier?.rewards ?? null,
        taskChecksum: resultJson?.task_checksum ?? null,
        verifierEnvironmentMode: resultJson?.verifier_environment_mode ?? null,
        ctrf: verifier?.ctrfSummary ?? null,
        exceptionType: resultJson?.exception_info?.exception_type ?? null,
        error: ok ? null : (resultJson?.exception_info?.exception_message || metric.error || (res.stderr || res.stdout || '').trim().slice(0, 300))
      }
    }

    const taskOk = Boolean(perAgent.nop?.ok && perAgent.oracle?.ok)
    if (!taskOk) allPassed = false
    results.push({ taskId, ok: taskOk, nop: perAgent.nop, oracle: perAgent.oracle })
  }

  return {
    ok: allPassed,
    envBackend,
    harborSource: harborInv.source,
    tasks: results
  }
}
