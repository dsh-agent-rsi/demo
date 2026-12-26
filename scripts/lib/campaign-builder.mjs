import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import {
  ANSWERS_PATH,
  BASELINE_SYSTEM_PATH,
  CAMPAIGNS_DIR,
  DATASETS_DIR,
  EVAL_SPEC_PATH,
  PREFLIGHT_CHECK_BIN,
  PROPOSERS_DIR,
  TASKS_PATH,
  resolveCoreBins,
  resolveResearchWorkspaceDir
} from './paths.mjs'
import { estimateCostUsd, hasBillableUsage } from './pricing.mjs'
import { spawnBin, spawnBinAsync } from './proc.mjs'
import { computeDbFileCanonicalHash } from './workspace.mjs'

function parseJsonToolResult(bin, res) {
  if (res.error) {
    throw new Error(`Failed to run ${bin}: ${res.error.message}`)
  }
  const raw = (res.stdout || '').trim()
  let parsed = null
  if (raw) {
    try { parsed = JSON.parse(raw.replace(/^\uFEFF/, '')) } catch { parsed = null }
  }
  if (res.status !== 0) {
    const msg = parsed?.error?.message || (res.stderr || raw).slice(0, 500) || `exit ${res.status}`
    throw new Error(`${bin} failed (exit ${res.status}): ${msg}`)
  }
  if (!parsed) {
    throw new Error(`${bin} returned non-JSON stdout: ${raw.slice(0, 300)}`)
  }
  return parsed
}

export function spawnJsonTool(bin, args, { input, cwd, env } = {}) {
  const res = spawnBin(bin, args, {
    cwd,
    input,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    env: env ? { ...process.env, ...env } : process.env
  })
  return parseJsonToolResult(bin, res)
}

export async function spawnJsonToolAsync(bin, args, { input, cwd, env, timeout } = {}) {
  const res = await spawnBinAsync(bin, args, {
    cwd,
    input,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    ...(timeout !== undefined && { timeout }),
    env: env ? { ...process.env, ...env } : process.env
  })
  return parseJsonToolResult(bin, res)
}

export function loadTemplate(mode) {
  const templatePath = join(CAMPAIGNS_DIR, `${mode}.yaml`)
  return parseYaml(readFileSync(templatePath, 'utf8'))
}

export function loadTasks({ quick = false } = {}) {
  const data = JSON.parse(readFileSync(TASKS_PATH, 'utf8'))
  const all = data.tasks
  let search = all.filter(t => t.split === 'search')
  let validation = all.filter(t => t.split === 'validation')
  let holdout = all.filter(t => t.split === 'holdout')

  if (quick) {
    const quickTpl = loadTemplate('quick')
    const pickByIds = (list, ids) => ids.map(id => list.find(t => t.id === id)).filter(Boolean)
    search = pickByIds(search, quickTpl.taskSelection.search)
    validation = pickByIds(validation, quickTpl.taskSelection.validation)
    holdout = pickByIds(holdout, quickTpl.taskSelection.holdout)
  }

  return {
    seed: data.seed,
    all: [...search, ...validation, ...holdout],
    search,
    validation,
    holdout
  }
}

function resetWorkspaceClean(workspaceDir) {
  execFileSync('git', ['reset', '--hard', 'HEAD'], { cwd: workspaceDir, stdio: 'ignore' })
  execFileSync('git', ['clean', '-fd'], { cwd: workspaceDir, stdio: 'ignore' })
  const wsDb = join(workspaceDir, 'data', 'minishop.sqlite')
  if (existsSync(wsDb)) {
    try { chmodSync(wsDb, 0o444) } catch { /* best-effort */ }
  }
}

export function inspectGitWorkspaceDiff(workspaceDir) {
  const out = execFileSync('git', ['status', '--porcelain', '-uall'], {
    cwd: workspaceDir,
    encoding: 'utf8'
  })
  const changedFiles = []
  const addedFiles = []
  const deletedFiles = []
  for (const rawLine of out.split(/\r?\n/)) {
    const line = rawLine.trimEnd()
    if (!line) continue
    const code = line.slice(0, 2)
    const file = line.slice(3).trim()
    if (!file) continue
    if (code.includes('?')) addedFiles.push(file)
    else if (code.includes('D')) deletedFiles.push(file)
    else changedFiles.push(file)
  }
  const hasChanges = changedFiles.length > 0 || addedFiles.length > 0 || deletedFiles.length > 0
  return {
    hasChanges,
    changedFiles,
    addedFiles,
    deletedFiles,
    stat: hasChanges ? out.trim() : '',
    patch: '',
    patchTruncated: false
  }
}

export const USAGE_TOKEN_FIELDS = Object.freeze([
  'inputTokens',
  'cacheReadTokens',
  'cacheWriteTokens',
  'outputTokens',
  'reasoningTokens'
])

export function createRecordBudget() {
  return {
    arms: 0,
    armsWithUsage: 0,
    armsMissingUsage: 0,
    modelCalls: 0,
    usage: Object.fromEntries(USAGE_TOKEN_FIELDS.map(k => [k, null])),
    usageMissingCounts: Object.fromEntries(USAGE_TOKEN_FIELDS.map(k => [k, 0]))
  }
}

function recordArmUsage(usageTotals, missingCounts, usage) {
  for (const k of USAGE_TOKEN_FIELDS) {
    const v = usage && typeof usage === 'object' ? usage[k] : undefined
    if (typeof v === 'number' && Number.isFinite(v)) {
      usageTotals[k] = (usageTotals[k] ?? 0) + v
    } else if (missingCounts) {
      missingCounts[k] = (missingCounts[k] ?? 0) + 1
    }
  }
}

function addUsageTotals(acc, usage) {
  if (!usage || typeof usage !== 'object') return
  for (const k of USAGE_TOKEN_FIELDS) {
    if (typeof usage[k] === 'number' && Number.isFinite(usage[k])) {
      acc[k] = (acc[k] ?? 0) + usage[k]
    }
  }
}

export function recordTasks({
  tasks,
  project,
  workspaceDir,
  account = false,
  provider = null,
  model = null,
  reasoningEffort = null,
  permissionMode = 'read-only',
  expectedDbSha256 = null,
  maxStepsHint = 6,
  maxTotalModelCalls = null,
  maxCostUsd = null,
  rateModel = null,
  rateOpts = {},
  priorKnownCostUsd = 0,
  budgetState = null,
  env = {}
}) {
  const bins = resolveCoreBins()
  const records = []
  const wsDb = join(workspaceDir, 'data', 'minishop.sqlite')
  const modelForCost = rateModel ?? model ?? (account ? 'deepseek-flash' : null)

  for (const task of tasks) {
    if (maxTotalModelCalls !== null && budgetState && budgetState.modelCalls >= maxTotalModelCalls) {
      throw new Error(
        `Budget guard stopped before recording "${task.id}": model calls ${budgetState.modelCalls} >= --max-total-model-calls ${maxTotalModelCalls}.`
      )
    }
    if (maxCostUsd !== null && budgetState) {
      const hasKnownRecordCost = (budgetState.armsWithUsage ?? 0) > 0
      const recordEst = hasKnownRecordCost ? estimateCostUsd(budgetState.usage, modelForCost, rateOpts) : null
      const recordUsd = recordEst?.known ? recordEst.usd : 0
      const cumulativeKnownUsd = priorKnownCostUsd + recordUsd
      if ((priorKnownCostUsd > 0 || Boolean(recordEst?.known)) && cumulativeKnownUsd >= maxCostUsd) {
        throw new Error(
          `Budget guard stopped before recording "${task.id}": known cumulative cost $${cumulativeKnownUsd.toFixed(4)} >= --max-cost-usd $${maxCostUsd}.`
        )
      }
    }
    resetWorkspaceClean(workspaceDir)
    const baseReq = {
      action: 'record',
      project,
      task: task.id,
      prompt: task.prompt,
      permissionMode,
      approvalPolicy: 'never',
      ...(account && { account: true })
    }
    const hasOverride = Boolean(provider || model || reasoningEffort)
    const req = hasOverride
      ? {
          ...baseReq,
          ...(provider && { provider }),
          ...(model && { model }),
          ...(reasoningEffort && { reasoningEffort })
        }
      : baseReq

    let res
    let modelOverrideApplied = hasOverride ? true : null
    try {
      res = spawnJsonTool(bins.replay, ['--json'], {
        cwd: workspaceDir,
        input: JSON.stringify(req),
        env
      })
    } catch (err) {
      if (hasOverride && /Unsupported option (provider|model|reasoningEffort)/i.test(err.message)) {
        modelOverrideApplied = false
        res = spawnJsonTool(bins.replay, ['--json'], {
          cwd: workspaceDir,
          input: JSON.stringify(baseReq),
          env
        })
      } else {
        throw err
      }
    }

    const workspaceDiff = inspectGitWorkspaceDiff(workspaceDir)
    let dbIntegrityVerified = null
    if (expectedDbSha256 && existsSync(wsDb)) {
      const actualHash = computeDbFileCanonicalHash(wsDb)
      if (actualHash !== expectedDbSha256) {
        throw new Error(
          `Read-only integrity violation during record of "${task.id}": workspace DB hash changed (${expectedDbSha256.slice(0, 12)} -> ${actualHash.slice(0, 12)}).`
        )
      }
      dbIntegrityVerified = true
    }

    const stepEndCount = Array.isArray(res.checkpoints)
      ? res.checkpoints.filter(c => c?.type === 'step/end').length
      : 0
    const recordedCalls = typeof res.modelCalls === 'number' && Number.isFinite(res.modelCalls)
      ? res.modelCalls
      : (stepEndCount > 0 ? stepEndCount : maxStepsHint)
    const hasUsage = hasBillableUsage(res.usage)

    if (budgetState) {
      budgetState.modelCalls += recordedCalls
      budgetState.arms += 1
      if (!budgetState.usageMissingCounts) {
        budgetState.usageMissingCounts = Object.fromEntries(USAGE_TOKEN_FIELDS.map(k => [k, 0]))
      }
      if (!budgetState.usage) {
        budgetState.usage = Object.fromEntries(USAGE_TOKEN_FIELDS.map(k => [k, null]))
      }
      recordArmUsage(budgetState.usage, budgetState.usageMissingCounts, res.usage)
      if (hasUsage) {
        budgetState.armsWithUsage = (budgetState.armsWithUsage ?? 0) + 1
      } else {
        budgetState.armsMissingUsage = (budgetState.armsMissingUsage ?? 0) + 1
      }
    }

    const observedFromReplay = typeof res.model?.model === 'string' && res.model.model.trim()
      ? res.model.model.trim()
      : null
    const inferredModel = modelOverrideApplied === true
      ? (model ?? (account ? 'deepseek-flash' : null))
      : (account ? 'deepseek-flash' : null)
    const observedModel = observedFromReplay ?? inferredModel
    const modelSource = observedFromReplay ? 'observed' : (inferredModel ? 'inferred' : 'unknown')
    records.push({
      taskId: task.id,
      split: task.split,
      sessionId: res.id,
      store: res.store,
      finalText: res.finalText,
      status: res.status,
      workspaceDiff,
      dbIntegrityVerified,
      modelCalls: recordedCalls,
      hasUsage,
      model: observedModel,
      modelSource,
      modelOverrideApplied,
      ...(res.usage && { usage: res.usage })
    })
  }
  return records
}

export function saveSessionsManifest(manifestPath, records) {
  mkdirSync(dirname(manifestPath), { recursive: true })
  const existing = existsSync(manifestPath)
    ? JSON.parse(readFileSync(manifestPath, 'utf8'))
    : { bySessionId: {}, byTaskId: {} }
  for (const r of records) {
    existing.bySessionId[r.sessionId] = r.taskId
    existing.byTaskId[r.taskId] = r.sessionId
  }
  writeFileSync(manifestPath, JSON.stringify(existing, null, 2) + '\n', 'utf8')
  return existing
}

export function buildLiveCampaignConfig({
  mode,
  quick = false,
  searchRecords,
  validationRecords,
  holdoutRecords = null,
  outPath,
  options = {},
  remainingReplayCallsCap = null,
  maxProposalsPerRoundOverride = null,
  maxRoundsOverride = null,
  maxCandidatesOverride = null
}) {
  const tpl = loadTemplate(quick ? 'quick' : mode)
  const baseSystem = readFileSync(BASELINE_SYSTEM_PATH, 'utf8').trim()
  const maxSteps = options.maxSteps ?? tpl.maxSteps ?? 6
  const repeats = options.repeats ?? tpl.repeats ?? 1
  const isAutonomous = mode === 'autonomous'

  const seedVariant = {
    system: baseSystem,
    ...(options.provider && { provider: options.provider }),
    ...(options.model && { model: options.model }),
    ...(options.reasoningEffort && { reasoningEffort: options.reasoningEffort }),
    ...(options.account && { account: true })
  }

  const proposerScript = isAutonomous
    ? join(PROPOSERS_DIR, 'external.mjs')
    : join(PROPOSERS_DIR, 'deterministic.mjs')

  const makeTaskEntry = rec => ({
    id: rec.taskId,
    sessionId: rec.sessionId,
    turn: 1,
    spec: EVAL_SPEC_PATH,
    maxSteps,
    ...(options.account && { account: true })
  })

  // Enable canary only when canary.tasks is a strict subset of Search tasks (Orchestrator invariant).
  const searchIdSet = new Set(searchRecords.map(r => r.taskId))
  let canaryConfig = null
  const tplCanary = tpl.canary ?? (isAutonomous ? loadTemplate('autonomous').canary : loadTemplate('minimal').canary)
  if (tplCanary && Array.isArray(tplCanary.tasks)) {
    const validIds = tplCanary.tasks.filter(id => searchIdSet.has(id))
    if (validIds.length > 0 && validIds.length < searchRecords.length) {
      canaryConfig = {
        ...tplCanary,
        tasks: validIds,
        repeats: Math.min(tplCanary.repeats ?? 1, repeats)
      }
    }
  }

  const baseMaxReplayCalls = options.maxReplayCalls ?? tpl.budget?.maxReplayCalls ?? 30
  const effectiveMaxReplayCalls = remainingReplayCallsCap !== null
    ? Math.max(1, Math.min(baseMaxReplayCalls, remainingReplayCallsCap))
    : baseMaxReplayCalls

  const config = {
    version: 1,
    campaign: quick ? `minishop-${mode}-quick` : tpl.campaign,
    project: quick ? `minishop-${mode}-quick` : tpl.project,
    repeats,
    selectionPolicy: tpl.selectionPolicy ?? 'pareto',
    baselineMode: tpl.baselineMode ?? 'seed',
    seedVariant,
    tasks: searchRecords.map(makeTaskEntry),
    proposer: {
      command: [process.execPath, proposerScript],
      maxProposalsPerRound: maxProposalsPerRoundOverride ?? tpl.proposer?.maxProposalsPerRound ?? 2,
      timeoutMs: tpl.proposer?.timeoutMs ?? 60000,
      ...((isAutonomous && options.workspaceMode || options.stopOnPerfect === false) && {
        config: {
          ...(tpl.proposer?.config ?? {}),
          ...(isAutonomous && options.workspaceMode && {
            workspaceMode: options.workspaceMode,
            ...(options.workspaceMode === 'persistent' && { workspaceDir: resolveResearchWorkspaceDir() })
          }),
          ...(options.stopOnPerfect === false && { stopOnPerfectPassRate: false })
        }
      })
    },
    mutation: {
      ...tpl.mutation,
      extraFrozenFiles: [
        ANSWERS_PATH,
        join(DATASETS_DIR, 'schema.sql'),
        TASKS_PATH,
        join(DATASETS_DIR, 'generate.mjs')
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
    ...(canaryConfig && { canary: canaryConfig }),
    admission: tpl.admission,
    aggregateConfig: tpl.aggregateConfig,
    validation: {
      repeats,
      baselineMode: 'seed',
      tasks: validationRecords.map(makeTaskEntry),
      admission: tpl.admission,
      aggregateConfig: tpl.aggregateConfig
    },
    ...(holdoutRecords && holdoutRecords.length > 0 && {
      holdout: {
        version: 1,
        project: quick ? `minishop-${mode}-quick` : tpl.project,
        repeats,
        tasks: holdoutRecords.map(makeTaskEntry),
        admission: tpl.admission,
        aggregateConfig: tpl.aggregateConfig
      }
    }),
    reports: tpl.reports ?? { enabled: true, formats: ['html', 'md'] },
    budget: {
      maxRounds: maxRoundsOverride ?? options.maxRounds ?? tpl.budget?.maxRounds ?? 2,
      maxCandidates: maxCandidatesOverride ?? options.maxCandidates ?? tpl.budget?.maxCandidates ?? 2,
      maxReplayCalls: effectiveMaxReplayCalls,
      maxConsecutiveErrors: tpl.budget?.maxConsecutiveErrors ?? 2
    }
  }

  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, stringifyYaml(config), 'utf8')
  return config
}

export function buildHoldoutConfig({ project, holdoutRecords, outPath, templateMode = 'minimal', options = {} }) {
  const tpl = loadTemplate(templateMode)
  const maxSteps = options.maxSteps ?? tpl.maxSteps ?? 6
  const repeats = options.repeats ?? tpl.repeats ?? 1
  const holdout = {
    version: 1,
    project,
    repeats,
    tasks: holdoutRecords.map(rec => ({
      id: rec.taskId,
      sessionId: rec.sessionId,
      turn: 1,
      spec: EVAL_SPEC_PATH,
      maxSteps,
      ...(options.account && { account: true })
    })),
    admission: tpl.admission,
    aggregateConfig: tpl.aggregateConfig
  }
  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, stringifyYaml(holdout), 'utf8')
  return holdout
}

export function rehydrateRecordBudget(records, maxStepsHint = 6) {
  const budget = createRecordBudget()
  for (const rec of records ?? []) {
    budget.arms += 1
    budget.modelCalls += typeof rec?.modelCalls === 'number' && Number.isFinite(rec.modelCalls)
      ? rec.modelCalls
      : maxStepsHint
    recordArmUsage(budget.usage, budget.usageMissingCounts, rec?.usage)
    if (hasBillableUsage(rec?.usage)) {
      budget.armsWithUsage += 1
    } else {
      budget.armsMissingUsage += 1
    }
  }
  return budget
}

export function updateCampaignBudget(campaignPath, options = {}, { remainingReplayCallsCap = null, baseMaxReplayCalls = null } = {}) {
  const cfg = parseYaml(readFileSync(campaignPath, 'utf8'))
  const existingCap = options.maxReplayCalls ?? baseMaxReplayCalls ?? cfg.budget?.maxReplayCalls ?? 30
  const effectiveReplayCap = remainingReplayCallsCap !== null
    ? Math.max(1, Math.min(existingCap, remainingReplayCallsCap))
    : existingCap
  cfg.budget = {
    ...(cfg.budget ?? {}),
    ...(options.maxRounds !== undefined && { maxRounds: options.maxRounds }),
    ...(options.maxCandidates !== undefined && { maxCandidates: options.maxCandidates }),
    maxReplayCalls: effectiveReplayCap
  }
  writeFileSync(campaignPath, stringifyYaml(cfg), 'utf8')
  return cfg
}

export function computeCandidateReplayRequirements(cfgOrPath, { repeats = 1, maxSteps = 6 } = {}) {
  const cfg = typeof cfgOrPath === 'string'
    ? parseYaml(readFileSync(cfgOrPath, 'utf8'))
    : cfgOrPath
  const defaultPerReplay = 2 * repeats * maxSteps
  if (!Array.isArray(cfg?.tasks) || cfg.tasks.length === 0) {
    return {
      requiredReplayCalls: 1,
      holdoutReserve: 0,
      requiredModelCalls: defaultPerReplay,
      maxCallsPerReplay: defaultPerReplay,
      canaryReusedInFull: false
    }
  }
  const cfgRepeats = Number.isSafeInteger(cfg.repeats) && cfg.repeats > 0 ? cfg.repeats : repeats
  const taskById = new Map(cfg.tasks.map(t => [t.id, t]))
  const canaryRepeats = Number.isSafeInteger(cfg.canary?.repeats) && cfg.canary.repeats > 0 ? cfg.canary.repeats : 1
  const canaryReusedInFull = Boolean(cfg.canary && canaryRepeats === cfgRepeats)
  const canaryExtraTasks = (cfg.canary && !canaryReusedInFull && Array.isArray(cfg.canary.tasks))
    ? cfg.canary.tasks
    : []
  const valTasks = Array.isArray(cfg.validation?.tasks) ? cfg.validation.tasks : []
  const valRepeats = Number.isSafeInteger(cfg.validation?.repeats) && cfg.validation.repeats > 0 ? cfg.validation.repeats : cfgRepeats
  const holdoutTasks = Array.isArray(cfg.holdout?.tasks) ? cfg.holdout.tasks : []
  const holdoutRepeats = Number.isSafeInteger(cfg.holdout?.repeats) && cfg.holdout.repeats > 0 ? cfg.holdout.repeats : 1

  const taskCalls = (t, reps) => 2 * reps * (Number.isSafeInteger(t?.maxSteps) && t.maxSteps > 0 ? t.maxSteps : maxSteps)
  let maxCallsPerReplay = defaultPerReplay

  const searchCalls = cfg.tasks.reduce((sum, t) => {
    const c = taskCalls(t, cfgRepeats)
    if (c > maxCallsPerReplay) maxCallsPerReplay = c
    return sum + c
  }, 0)
  const canaryExtraCalls = canaryExtraTasks.reduce((sum, id) => {
    const c = taskCalls(taskById.get(id), canaryRepeats)
    if (c > maxCallsPerReplay) maxCallsPerReplay = c
    return sum + c
  }, 0)
  const valCalls = valTasks.reduce((sum, t) => {
    const c = taskCalls(t, valRepeats)
    if (c > maxCallsPerReplay) maxCallsPerReplay = c
    return sum + c
  }, 0)
  const holdoutCalls = holdoutTasks.reduce((sum, t) => {
    const c = taskCalls(t, holdoutRepeats)
    if (c > maxCallsPerReplay) maxCallsPerReplay = c
    return sum + c
  }, 0)

  return {
    requiredReplayCalls: cfg.tasks.length + canaryExtraTasks.length + valTasks.length,
    holdoutReserve: holdoutTasks.length,
    requiredModelCalls: searchCalls + canaryExtraCalls + valCalls + holdoutCalls,
    maxCallsPerReplay,
    canaryReusedInFull
  }
}

export function analyzeSearchRecords({ records, dbPath, env = {} }) {
  const bins = resolveCoreBins()
  const categories = {}
  const sampleFailures = []
  let passed = 0
  for (const rec of records) {
    const runResult = {
      schemaVersion: 1,
      producer: 'dsh-agent-rsi/replay',
      action: 'run',
      id: rec.sessionId,
      parent: rec.sessionId,
      status: rec.status || 'completed',
      toolErrors: 0,
      finalText: rec.finalText ?? '',
      workspaceDiff: rec.workspaceDiff ?? {
        hasChanges: false,
        changedFiles: [],
        addedFiles: [],
        deletedFiles: [],
        stat: '',
        patch: '',
        patchTruncated: false
      },
      usage: rec.usage ?? { outputTokens: null }
    }
    const evalRes = spawnJsonTool(bins.eval, ['--json'], {
      input: JSON.stringify({
        action: 'evaluate',
        result: runResult,
        spec: EVAL_SPEC_PATH
      }),
      env: { ...env, MINISHOP_DB: dbPath }
    })
    if (evalRes.verdict?.status === 'pass') {
      passed += 1
    } else {
      const sqlEv = evalRes.evaluators?.find(e => e.id === 'sql-result')
      const cat = sqlEv?.evidence?.failureCategory || 'value_mismatch'
      categories[cat] = (categories[cat] ?? 0) + 1
      sampleFailures.push({ taskId: rec.taskId, category: cat, explain: sqlEv?.verdict?.explain || evalRes.verdict?.explain })
    }
  }
  return {
    split: 'search',
    passed,
    total: records.length,
    categories,
    failureCategories: Object.keys(categories),
    sampleFailures
  }
}

export function tallyArchiveUsage(archiveDir) {
  let arms = 0
  let armsWithUsage = 0
  let armsMissingUsage = 0
  let modelCalls = 0
  const usage = Object.fromEntries(USAGE_TOKEN_FIELDS.map(k => [k, null]))
  const usageMissingCounts = Object.fromEntries(USAGE_TOKEN_FIELDS.map(k => [k, 0]))
  const candRoot = join(archiveDir, 'candidates')
  if (!existsSync(candRoot)) return { arms, armsWithUsage, armsMissingUsage, modelCalls, usage, usageMissingCounts }

  const statePath = join(archiveDir, 'state.json')
  if (!existsSync(statePath)) return { arms, armsWithUsage, armsMissingUsage, modelCalls, usage, usageMissingCounts }
  const state = JSON.parse(readFileSync(statePath, 'utf8'))

  const collectFromReplay = filePath => {
    if (!existsSync(filePath)) return
    try {
      const data = JSON.parse(readFileSync(filePath, 'utf8'))
      for (const arm of data.arms ?? []) {
        arms += 1
        if (typeof arm.modelCalls === 'number' && Number.isFinite(arm.modelCalls)) {
          modelCalls += arm.modelCalls
        }
        recordArmUsage(usage, usageMissingCounts, arm.usage)
        if (hasBillableUsage(arm.usage)) {
          armsWithUsage += 1
        } else {
          armsMissingUsage += 1
        }
      }
    } catch {
      // Ignore unreadable replay artifact.
    }
  }

  for (const c of state.candidates ?? []) {
    if (c.id === 'seed') continue
    for (const sub of ['tasks', join('canary', 'tasks'), join('validation', 'tasks')]) {
      const stageDir = join(candRoot, c.id, sub)
      if (!existsSync(stageDir)) continue
      for (const tid of readDirSafe(stageDir)) {
        collectFromReplay(join(stageDir, tid, 'replay-compare.json'))
      }
    }
  }

  const holdoutRoot = join(archiveDir, 'holdout')
  if (existsSync(holdoutRoot)) {
    for (const cid of readDirSafe(holdoutRoot)) {
      const hTasks = join(holdoutRoot, cid, 'tasks')
      if (!existsSync(hTasks)) continue
      for (const tid of readDirSafe(hTasks)) {
        collectFromReplay(join(hTasks, tid, 'replay-compare.json'))
      }
    }
  }

  return { arms, armsWithUsage, armsMissingUsage, modelCalls, usage, usageMissingCounts }
}

function readDirSafe(dir) {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

export function tallyProposerUsage(proposerUsagePath, model = null, rateOpts = {}) {
  if (!proposerUsagePath || !existsSync(proposerUsagePath)) {
    return {
      calls: 0,
      meteredCalls: 0,
      unmeteredCalls: 0,
      usage: null,
      estimatedCostUsd: 0,
      knownCostUsd: 0,
      costKnown: true,
      note: 'No external proposer calls.'
    }
  }
  const usage = {
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0
  }
  let calls = 0
  let meteredCalls = 0
  let unmeteredCalls = 0
  let knownUsd = 0
  let anyMeteredTokens = false

  const raw = readFileSync(proposerUsagePath, 'utf8')
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue
    let entry
    try { entry = JSON.parse(line) } catch { continue }
    calls += 1
    if (typeof entry.costUsd === 'number' && Number.isFinite(entry.costUsd) && entry.costUsd >= 0) {
      meteredCalls += 1
      knownUsd += entry.costUsd
    } else if (hasBillableUsage(entry.usage)) {
      const est = estimateCostUsd(entry.usage, model, rateOpts)
      if (est.known) {
        meteredCalls += 1
        knownUsd += est.usd
        anyMeteredTokens = true
        addUsageTotals(usage, entry.usage)
      } else {
        unmeteredCalls += 1
      }
    } else {
      unmeteredCalls += 1
    }
  }

  if (calls === 0) {
    return {
      calls: 0,
      meteredCalls: 0,
      unmeteredCalls: 0,
      usage: null,
      estimatedCostUsd: 0,
      knownCostUsd: 0,
      costKnown: true,
      note: 'No external proposer calls.'
    }
  }
  const roundedKnown = Number(knownUsd.toFixed(6))
  const costKnown = unmeteredCalls === 0
  return {
    calls,
    meteredCalls,
    unmeteredCalls,
    usage: anyMeteredTokens ? usage : null,
    estimatedCostUsd: costKnown ? roundedKnown : null,
    knownCostUsd: meteredCalls > 0 ? roundedKnown : null,
    costKnown,
    note: costKnown
      ? 'All external proposer calls reported usage or cost.'
      : 'External proposer CLI did not report complete token/USD usage.'
  }
}

export function extractObservedModels({ recordList = [], archiveDir = null, requestedModel = null, requestedProvider = null, account = false, executionMode = 'checkpoint_fork' } = {}) {
  const isFreshEpisode = executionMode === 'fresh_episode'
  const recModels = new Set()
  let overrideApplied = null
  for (const r of recordList ?? []) {
    if (r?.model && r?.modelSource !== 'inferred') recModels.add(r.model)
    if (r?.modelOverrideApplied === false) overrideApplied = false
    else if (r?.modelOverrideApplied === true && overrideApplied === null) overrideApplied = true
  }

  const evalModels = new Set()
  const evalVariantModels = new Set()
  if (archiveDir && existsSync(join(archiveDir, 'state.json'))) {
    try {
      const state = JSON.parse(readFileSync(join(archiveDir, 'state.json'), 'utf8'))
      const candRoot = join(archiveDir, 'candidates')
      const scanReplay = filePath => {
        if (!existsSync(filePath)) return
        try {
          const data = JSON.parse(readFileSync(filePath, 'utf8'))
          for (const arm of data.arms ?? []) {
            const obs = typeof arm?.model === 'string' ? arm.model : arm?.model?.model
            if (typeof obs === 'string' && obs.trim()) evalModels.add(obs.trim())
            const req = arm?.variant?.model
            if (typeof req === 'string' && req.trim()) evalVariantModels.add(req.trim())
          }
        } catch { /* ignore */ }
      }
      for (const c of state.candidates ?? []) {
        if (c.id === 'seed') continue
        for (const sub of ['tasks', join('canary', 'tasks'), join('validation', 'tasks')]) {
          const stageDir = join(candRoot, c.id, sub)
          if (!existsSync(stageDir)) continue
          for (const tid of readDirSafe(stageDir)) scanReplay(join(stageDir, tid, 'replay-compare.json'))
        }
      }
      const holdoutRoot = join(archiveDir, 'holdout')
      if (existsSync(holdoutRoot)) {
        for (const cid of readDirSafe(holdoutRoot)) {
          const hTasks = join(holdoutRoot, cid, 'tasks')
          if (!existsSync(hTasks)) continue
          for (const tid of readDirSafe(hTasks)) scanReplay(join(hTasks, tid, 'replay-compare.json'))
        }
      }
    } catch { /* ignore */ }
  }

  const variantFallback = evalVariantModels.size > 0 ? [...evalVariantModels].join(', ') : null
  const fallbackEvalModel = variantFallback ?? requestedModel ?? (account ? 'deepseek-flash' : (requestedProvider ? `${requestedProvider}/default` : null))
  const evaluateObserved = evalModels.size > 0
  const evalModel = evaluateObserved ? [...evalModels].join(', ') : fallbackEvalModel
  const evaluateSource = evaluateObserved ? 'observed' : (evalModel ? 'inferred' : 'unknown')

  if (isFreshEpisode) {
    return {
      record: null,
      evaluate: evalModel,
      recordSource: 'not_applicable',
      evaluateSource,
      recordObserved: false,
      evaluateObserved,
      aligned: null,
      overrideApplied: null
    }
  }

  const fallbackRecordModel = overrideApplied === false
    ? (account ? 'deepseek-flash' : 'default (override unsupported)')
    : (requestedModel ?? (account ? 'deepseek-flash' : (requestedProvider ? `${requestedProvider}/default` : null)))

  const recordObserved = recModels.size > 0
  const recordModel = recordObserved ? [...recModels].join(', ') : fallbackRecordModel
  const recordSource = recordObserved ? 'observed' : (recordModel ? 'inferred' : 'unknown')

  const aligned = (recordObserved && evaluateObserved)
    ? (recModels.size === 1 && evalModels.size === 1 && [...recModels][0] === [...evalModels][0])
    : (overrideApplied === false ? false : null)

  return {
    record: recordModel,
    evaluate: evalModel,
    recordSource,
    evaluateSource,
    recordObserved,
    evaluateObserved,
    aligned,
    recordOverrideApplied: overrideApplied
  }
}

export function computeCombinedBudgetSummary({ recordBudget, archiveDir, proposerUsagePath = null, model, rateOpts = {} }) {
  const archiveUsage = tallyArchiveUsage(archiveDir)
  const recordArms = recordBudget?.arms ?? 0
  const recordWithUsage = recordBudget?.armsWithUsage ?? (hasBillableUsage(recordBudget?.usage) && recordArms > 0 ? recordArms : 0)
  const recordMissingUsage = recordBudget?.armsMissingUsage ?? Math.max(0, recordArms - recordWithUsage)

  const totalArms = recordArms + archiveUsage.arms
  const armsWithUsage = recordWithUsage + archiveUsage.armsWithUsage
  const armsMissingUsage = recordMissingUsage + archiveUsage.armsMissingUsage
  const totalModelCalls = (recordBudget?.modelCalls ?? 0) + archiveUsage.modelCalls

  const recordMissing = {}
  const usageMissingCounts = {}
  const usage = {}
  for (const k of USAGE_TOKEN_FIELDS) {
    if (recordBudget?.usageMissingCounts && typeof recordBudget.usageMissingCounts[k] === 'number') {
      recordMissing[k] = recordBudget.usageMissingCounts[k]
    } else if (recordArms === 0) {
      recordMissing[k] = 0
    } else if (typeof recordBudget?.usage?.[k] === 'number' && Number.isFinite(recordBudget.usage[k])) {
      recordMissing[k] = recordMissingUsage
    } else {
      recordMissing[k] = recordArms
    }
    usageMissingCounts[k] = recordMissing[k] + (archiveUsage.usageMissingCounts?.[k] ?? 0)
    if (totalArms === 0 || usageMissingCounts[k] >= totalArms) {
      usage[k] = null
    } else {
      const recVal = typeof recordBudget?.usage?.[k] === 'number' && Number.isFinite(recordBudget.usage[k]) ? recordBudget.usage[k] : 0
      const archVal = typeof archiveUsage.usage?.[k] === 'number' && Number.isFinite(archiveUsage.usage[k]) ? archiveUsage.usage[k] : 0
      usage[k] = recVal + archVal
    }
  }

  const billableUsageComplete = totalArms === 0 || armsMissingUsage === 0
  const telemetryComplete = totalArms === 0 || (
    armsMissingUsage === 0 &&
    USAGE_TOKEN_FIELDS.every(k => usageMissingCounts[k] === 0)
  )
  const usageComplete = telemetryComplete

  let replayCostKnown = false
  let replayEstimatedUsd = null
  let replayKnownUsd = null
  let rateSource = null
  if (totalArms === 0) {
    replayCostKnown = true
    replayEstimatedUsd = 0
    replayKnownUsd = 0
    rateSource = 'no task executions'
  } else if (armsWithUsage === 0) {
    const probe = estimateCostUsd(null, model, rateOpts)
    replayCostKnown = false
    replayEstimatedUsd = null
    replayKnownUsd = null
    rateSource = probe.reason === 'missing_usage'
      ? `missing token usage (${probe.rateSource})`
      : probe.rateSource
  } else {
    const cost = estimateCostUsd(usage, model, rateOpts)
    rateSource = cost.rateSource
    if (cost.known) {
      replayKnownUsd = cost.usd
      if (armsMissingUsage === 0) {
        replayCostKnown = true
        replayEstimatedUsd = cost.usd
      } else {
        replayCostKnown = false
        replayEstimatedUsd = null
        rateSource = `partial usage (${armsWithUsage}/${totalArms} arms; ${cost.rateSource})`
      }
    }
  }

  const proposer = tallyProposerUsage(proposerUsagePath, model, rateOpts)
  const costKnown = replayCostKnown && (proposer.calls === 0 || proposer.costKnown)
  const hasAnyKnownUsd = typeof replayKnownUsd === 'number' || (proposer.calls > 0 && typeof proposer.knownCostUsd === 'number')
  const knownCostUsd = hasAnyKnownUsd
    ? Number(((replayKnownUsd ?? 0) + (proposer.knownCostUsd ?? 0)).toFixed(6))
    : null
  const estimatedCostUsd = costKnown
    ? Number(((replayEstimatedUsd ?? 0) + (proposer.estimatedCostUsd ?? 0)).toFixed(6))
    : null

  return {
    totalArms,
    armsWithUsage,
    armsMissingUsage,
    billableUsageComplete,
    telemetryComplete,
    usageComplete,
    usageMissingCounts,
    totalModelCalls,
    usage: armsWithUsage > 0 ? usage : null,
    estimatedCostUsd,
    knownCostUsd,
    costKnown,
    rateSource,
    replay: {
      totalArms,
      armsWithUsage,
      armsMissingUsage,
      billableUsageComplete,
      telemetryComplete,
      usageComplete,
      usageMissingCounts,
      modelCalls: totalModelCalls,
      estimatedCostUsd: replayEstimatedUsd,
      knownCostUsd: replayKnownUsd,
      costKnown: replayCostKnown
    },
    proposer,
    budgetEnforcement: {
      hardLimits: ['maxSteps (compare/run)', 'maxRounds', 'maxCandidates', 'maxReplayCalls'],
      estimatedGuards: ['--max-total-model-calls (checked between tasks/candidates)', '--max-cost-usd (estimated soft guard checked between tasks/candidates)']
    }
  }
}
