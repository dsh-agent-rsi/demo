import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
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
import { spawnBin } from './proc.mjs'

function spawnJsonTool(bin, args, { input, cwd, env } = {}) {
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

export function loadTasks() {
  const data = JSON.parse(readFileSync(TASKS_PATH, 'utf8'))
  return {
    seed: data.seed,
    all: data.tasks,
    search: data.tasks.filter(t => t.split === 'search'),
    validation: data.tasks.filter(t => t.split === 'validation'),
    holdout: data.tasks.filter(t => t.split === 'holdout')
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

export function recordTasks({ tasks, project, workspaceDir, account = false, env = {} }) {
  const bins = resolveCoreBins()
  const records = []
  for (const task of tasks) {
    resetWorkspaceClean(workspaceDir)
    const req = {
      action: 'record',
      project,
      task: task.id,
      prompt: task.prompt,
      approvalPolicy: 'never',
      ...(account && { account: true })
    }
    const res = spawnJsonTool(bins.replay, ['--json'], {
      cwd: workspaceDir,
      input: JSON.stringify(req),
      env
    })
    records.push({
      taskId: task.id,
      split: task.split,
      sessionId: res.id,
      store: res.store,
      finalText: res.finalText,
      status: res.status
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
  searchRecords,
  validationRecords,
  holdoutRecords = null,
  outPath,
  options = {}
}) {
  const templatePath = join(CAMPAIGNS_DIR, `${mode}.yaml`)
  const tpl = parseYaml(readFileSync(templatePath, 'utf8'))
  const baseSystem = readFileSync(BASELINE_SYSTEM_PATH, 'utf8').trim()
  const maxSteps = options.maxSteps ?? tpl.maxSteps ?? 6
  const repeats = options.repeats ?? tpl.repeats ?? 1

  const seedVariant = {
    system: baseSystem,
    ...(options.provider && { provider: options.provider }),
    ...(options.model && { model: options.model }),
    ...(options.reasoningEffort && { reasoningEffort: options.reasoningEffort }),
    ...(options.account && { account: true })
  }

  const proposerScript = mode === 'autonomous'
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

  const config = {
    version: 1,
    campaign: tpl.campaign,
    project: tpl.project,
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
        project: tpl.project,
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
      maxReplayCalls: options.maxReplayCalls ?? tpl.budget?.maxReplayCalls ?? 30,
      maxConsecutiveErrors: tpl.budget?.maxConsecutiveErrors ?? 2
    }
  }

  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, stringifyYaml(config), 'utf8')
  return config
}

export function buildHoldoutConfig({ project, holdoutRecords, outPath, templateMode = 'minimal', options = {} }) {
  const tpl = parseYaml(readFileSync(join(CAMPAIGNS_DIR, `${templateMode}.yaml`), 'utf8'))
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

export function updateCampaignBudget(campaignPath, options = {}) {
  const cfg = parseYaml(readFileSync(campaignPath, 'utf8'))
  cfg.budget = {
    ...(cfg.budget ?? {}),
    ...(options.maxRounds !== undefined && { maxRounds: options.maxRounds }),
    ...(options.maxCandidates !== undefined && { maxCandidates: options.maxCandidates }),
    ...(options.maxReplayCalls !== undefined && { maxReplayCalls: options.maxReplayCalls })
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
      usage: { outputTokens: null }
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

export { spawnJsonTool }
