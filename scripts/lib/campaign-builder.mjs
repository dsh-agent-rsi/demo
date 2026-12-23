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
  resolveCoreBins
} from './paths.mjs'
import { estimateCostUsd } from './pricing.mjs'
import { spawnBin } from './proc.mjs'
import { computeDbFileCanonicalHash } from './workspace.mjs'

export function spawnJsonTool(bin, args, { input, cwd, env } = {}) {
  const res = spawnBin(bin, args, {
    cwd,
    input,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    env: env ? { ...process.env, ...env } : process.env
  })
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

function addUsageTotals(acc, usage) {
  if (!usage || typeof usage !== 'object') return
  for (const k of ['inputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'outputTokens', 'reasoningTokens']) {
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
  permissionMode = 'read-only',
  expectedDbSha256 = null,
  maxStepsHint = 6,
  maxTotalModelCalls = null,
  budgetState = null,
  env = {}
}) {
  const bins = resolveCoreBins()
  const records = []
  const wsDb = join(workspaceDir, 'data', 'minishop.sqlite')

  for (const task of tasks) {
    if (maxTotalModelCalls !== null && budgetState && budgetState.modelCalls >= maxTotalModelCalls) {
      throw new Error(
        `Budget guard stopped before recording "${task.id}": model calls ${budgetState.modelCalls} >= --max-total-model-calls ${maxTotalModelCalls}.`
      )
    }
    resetWorkspaceClean(workspaceDir)
    const req = {
      action: 'record',
      project,
      task: task.id,
      prompt: task.prompt,
      permissionMode,
      approvalPolicy: 'never',
      ...(account && { account: true })
    }
    const res = spawnJsonTool(bins.replay, ['--json'], {
      cwd: workspaceDir,
      input: JSON.stringify(req),
      env
    })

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

    if (budgetState) {
      budgetState.modelCalls += recordedCalls
      budgetState.arms += 1
      addUsageTotals(budgetState.usage, res.usage)
    }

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
  remainingReplayCallsCap = null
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
      maxProposalsPerRound: tpl.proposer?.maxProposalsPerRound ?? 2,
      timeoutMs: tpl.proposer?.timeoutMs ?? 60000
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
      maxRounds: options.maxRounds ?? tpl.budget?.maxRounds ?? 2,
      maxCandidates: options.maxCandidates ?? tpl.budget?.maxCandidates ?? 2,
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
  const budget = {
    arms: 0,
    modelCalls: 0,
    usage: { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, reasoningTokens: 0 }
  }
  for (const rec of records ?? []) {
    budget.arms += 1
    budget.modelCalls += typeof rec?.modelCalls === 'number' && Number.isFinite(rec.modelCalls)
      ? rec.modelCalls
      : maxStepsHint
    addUsageTotals(budget.usage, rec?.usage)
  }
  return budget
}

export function updateCampaignBudget(campaignPath, options = {}, { remainingReplayCallsCap = null } = {}) {
  const cfg = parseYaml(readFileSync(campaignPath, 'utf8'))
  const existingCap = options.maxReplayCalls ?? cfg.budget?.maxReplayCalls ?? 30
  const effectiveReplayCap = remainingReplayCallsCap !== null
    ? Math.max(0, Math.min(existingCap, remainingReplayCallsCap))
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
  let modelCalls = 0
  const usage = {
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0
  }
  const candRoot = join(archiveDir, 'candidates')
  if (!existsSync(candRoot)) return { arms, modelCalls, usage }

  const statePath = join(archiveDir, 'state.json')
  if (!existsSync(statePath)) return { arms, modelCalls, usage }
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
        addUsageTotals(usage, arm.usage)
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

  return { arms, modelCalls, usage }
}

function readDirSafe(dir) {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

export function computeCombinedBudgetSummary({ recordBudget, archiveDir, model, rateOpts = {} }) {
  const archiveUsage = tallyArchiveUsage(archiveDir)
  const totalArms = (recordBudget?.arms ?? 0) + archiveUsage.arms
  const totalModelCalls = (recordBudget?.modelCalls ?? 0) + archiveUsage.modelCalls
  const usage = {
    inputTokens: (recordBudget?.usage?.inputTokens ?? 0) + archiveUsage.usage.inputTokens,
    cacheReadTokens: (recordBudget?.usage?.cacheReadTokens ?? 0) + archiveUsage.usage.cacheReadTokens,
    cacheWriteTokens: (recordBudget?.usage?.cacheWriteTokens ?? 0) + archiveUsage.usage.cacheWriteTokens,
    outputTokens: (recordBudget?.usage?.outputTokens ?? 0) + archiveUsage.usage.outputTokens,
    reasoningTokens: (recordBudget?.usage?.reasoningTokens ?? 0) + archiveUsage.usage.reasoningTokens
  }
  const cost = estimateCostUsd(usage, model, rateOpts)
  return {
    totalArms,
    totalModelCalls,
    usage,
    estimatedCostUsd: cost.usd,
    costKnown: cost.known,
    rateSource: cost.rateSource
  }
}
