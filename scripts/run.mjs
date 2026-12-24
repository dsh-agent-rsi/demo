#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { formatDoctorText, runDoctor } from './doctor.mjs'
import { resetDemo } from './reset.mjs'
import {
  analyzeSearchRecords,
  buildHoldoutConfig,
  buildLiveCampaignConfig,
  computeCombinedBudgetSummary,
  extractObservedModels,
  loadTasks,
  loadTemplate,
  recordTasks,
  rehydrateRecordBudget,
  saveSessionsManifest,
  spawnJsonTool,
  updateCampaignBudget
} from './lib/campaign-builder.mjs'
import { buildExperimentOutcome } from './lib/outcome.mjs'
import {
  CAMPAIGNS_DIR,
  DEMO_ROOT,
  LATEST_PATH,
  MOCK_REPLAY_BIN,
  isDirectRun,
  resolveCoreBins,
  resolveRuntimeRoot,
  runDirFor
} from './lib/paths.mjs'
import { buildDryRunPlan, estimateCostUsd, resolveModelRates } from './lib/pricing.mjs'
import { writeDemoReports } from './lib/progress.mjs'
import { chmodTreeWritable, computeDbFileCanonicalHash, ensureDemoRootMarker, prepareEnvironment } from './lib/workspace.mjs'

const HELP = `dsh-demo (dsh-rsi-demo) 0.2.0
Interactive Agent Harness RSI demo on MiniShop SQLite.

Usage:
  dsh-demo <command> [options]

Commands:
  offline      Zero-cost toolchain verification (simulated model over real SQLite DB)
  quick        Minimal 12-execution live RSI experiment (preview by default; pass --live to run)
  minimal      Full MiniShop live RSI experiment using built-in L1 proposer (preview by default; pass --live)
  autonomous   Autonomous L2 live RSI experiment using external CLI proposer (preview by default; pass --live)
  report       Show paths and summary of the most recent experiment run
  doctor       Layered readiness check (runtime, provider, auth, proposer, ready)
  reset        Safely remove known demo artifacts (requires .dsh-demo-root marker)

Options:
  --live                     Explicitly execute paid live commands (quick/minimal/autonomous preview by default)
  --quick                    Use the 12-execution Quick split (supported on offline/minimal/autonomous)
  --dry-run                  Preview stage task counts / reset actions without executing
  --keep-db                  Keep generated SQLite DB during reset
  --verify-auth              Run a non-billing dsh CLI probe during doctor
  --provider <NAME>          Model provider override for live runs
  --model <NAME>             Model override for live runs (e.g. deepseek-flash)
  --reasoning-effort <LVL>   Reasoning effort override for live runs
  --account                  Use saved DSH account (deepseek-flash)
  --permission-mode <MODE>   DSH permission mode for live recording (default: read-only)
  --repeats <N>              Repeats per task (1-20, default: 1)
  --max-steps <N>            Hard max root steps per replay/compare arm
  --max-rounds <N>           Hard max proposer rounds
  --max-candidates <N>       Hard max candidate evaluations
  --max-replay-calls <N>     Hard max orchestrator replay calls
  --max-total-model-calls <N> Soft/checkpoint model-call guard across record + search + val + holdout
  --max-cost-usd <USD>       Soft/checkpoint estimated USD cap (checked between tasks and candidates)
  --input-price-per-1m <USD> Custom input price per 1M tokens for --max-cost-usd / preview
  --output-price-per-1m <USD> Custom output price per 1M tokens for --max-cost-usd / preview
  --proposer-cmd <CMD>       External optimizer CLI command (autonomous mode)
  --workspace-mode <MODE>    Proposer workspace mode: ephemeral (default) | persistent
  --resume                   Resume an existing campaign archive
  --json                     Emit machine-readable JSON output
  --help, -h                 Show this help text`

function parseArgs(argv) {
  const args = [...argv]
  const rawCmd = args.shift() || 'help'
  const cmd = (rawCmd === '--help' || rawCmd === '-h') ? 'help' : rawCmd
  const opts = {
    cmd,
    json: false,
    account: false,
    resume: false,
    live: false,
    quick: cmd === 'quick',
    dryRun: false,
    keepDb: false,
    verifyAuth: false,
    permissionMode: 'read-only'
  }
  const valueFlags = {
    '--provider': 'provider',
    '--model': 'model',
    '--reasoning-effort': 'reasoningEffort',
    '--permission-mode': 'permissionMode',
    '--repeats': 'repeats',
    '--max-steps': 'maxSteps',
    '--max-rounds': 'maxRounds',
    '--max-candidates': 'maxCandidates',
    '--max-replay-calls': 'maxReplayCalls',
    '--max-total-model-calls': 'maxTotalModelCalls',
    '--max-cost-usd': 'maxCostUsd',
    '--input-price-per-1m': 'inputPricePer1M',
    '--output-price-per-1m': 'outputPricePer1M',
    '--proposer-cmd': 'proposerCmd',
    '--workspace-mode': 'workspaceMode'
  }
  const intKeys = new Set(['repeats', 'maxSteps', 'maxRounds', 'maxCandidates', 'maxReplayCalls', 'maxTotalModelCalls'])
  const floatKeys = new Set(['maxCostUsd', 'inputPricePer1M', 'outputPricePer1M'])

  while (args.length) {
    const tok = args.shift()
    if (tok === '--json') opts.json = true
    else if (tok === '--account') opts.account = true
    else if (tok === '--resume') opts.resume = true
    else if (tok === '--live') opts.live = true
    else if (tok === '--quick') opts.quick = true
    else if (tok === '--dry-run') opts.dryRun = true
    else if (tok === '--keep-db') opts.keepDb = true
    else if (tok === '--verify-auth') opts.verifyAuth = true
    else if (tok === '--help' || tok === '-h') opts.cmd = 'help'
    else if (Object.hasOwn(valueFlags, tok)) {
      if (!args.length) throw new Error(`Missing value for ${tok}`)
      const key = valueFlags[tok]
      const raw = args.shift()
      if (intKeys.has(key)) {
        const n = Number(raw)
        if (!Number.isSafeInteger(n) || n < 1) throw new Error(`Invalid positive integer for ${tok}: ${raw}`)
        opts[key] = n
      } else if (floatKeys.has(key)) {
        const n = Number(raw)
        if (!Number.isFinite(n) || n < 0 || (key === 'maxCostUsd' && n === 0)) {
          throw new Error(`Invalid number for ${tok}: ${raw}`)
        }
        opts[key] = n
      } else {
        if (key === 'workspaceMode' && raw !== 'ephemeral' && raw !== 'persistent') {
          throw new Error(`Invalid --workspace-mode "${raw}": expected "ephemeral" or "persistent"`)
        }
        opts[key] = raw
      }
    } else {
      throw new Error(`Unknown option: ${tok}`)
    }
  }
  if (opts.dryRun && opts.live) {
    throw new Error('Cannot combine --dry-run with --live.')
  }
  return opts
}

function logStep(jsonMode, step, total, title) {
  if (!jsonMode) console.log(`\n[${step}/${total}] ${title}`)
}

function logDetail(jsonMode, line) {
  if (!jsonMode) console.log(`  ${line}`)
}

function effectiveModelName(opts) {
  if (opts.model) return opts.model
  if (opts.account) return 'deepseek-flash'
  return null
}

function ensureCostCapValid(opts) {
  if (opts.maxCostUsd === undefined) return
  const model = effectiveModelName(opts)
  const resolved = resolveModelRates(model, {
    customInputPer1M: opts.inputPricePer1M,
    customOutputPer1M: opts.outputPricePer1M
  })
  if (!resolved.known) {
    throw new Error(
      `--max-cost-usd requires known model pricing or explicit --input-price-per-1m and --output-price-per-1m. ` +
      `Current model: ${JSON.stringify(model)}. Pass --model deepseek-flash or --account, or supply custom rates.`
    )
  }
}

function formatDryRunText(plan) {
  const cmdName = plan.quick && plan.mode === 'minimal' ? 'quick' : plan.mode
  const lines = [
    `DSH Agent RSI — Dry Run (${plan.mode.toUpperCase()}${plan.quick ? ' / QUICK' : ''})`,
    `  Optimization level     : ${plan.optimizationLevel}`,
    `  Canary screening       : ${plan.canaryEnabled ? `enabled (${plan.canaryTaskCount} tasks, zero dup replays when repeats=1)` : 'disabled (Search split <= canary size)'}`,
    `  Repeats / maxSteps     : ${plan.repeats} / ${plan.maxSteps}`,
    `  maxCandidates / rounds : ${plan.maxCandidates} / ${plan.maxRounds}`,
    '',
    '  Stage task executions (worst case):',
    `    Search record        : ${plan.stages.recordSearch}`,
    `    Validation record    : ${plan.stages.recordValidation}`,
    `    Search A/B compare   : ${plan.stages.searchCompareMaxArms}`,
    `    Validation A/B       : ${plan.stages.validationCompareMaxArms}`,
    `    Holdout record       : ${plan.stages.recordHoldout}`,
    `    Holdout A/B compare  : ${plan.stages.holdoutCompareMaxArms}`,
    `    TOTAL (min .. max)   : ${plan.minTaskExecutions} .. ${plan.maxTaskExecutions}`,
    `    Model calls ceiling  : <= ${plan.maxModelCallsUpperBound} (incl. ${plan.proposerCallsMax} proposer call(s))`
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
  lines.push('', '  Notes:')
  for (const n of plan.notes) lines.push(`    - ${n}`)
  if (plan.previewOnly) {
    lines.push(
      '',
      '  Preview only (no paid model calls). Pass --live to execute:',
      `    Linux/macOS     : npm run ${cmdName} -- --live --account`,
      `    Windows (PS)    : npm.cmd run ${cmdName} -- --live --account`,
      `    Cross-platform  : node --disable-warning=ExperimentalWarning scripts/run.mjs ${cmdName} --live --account`
    )
  }
  return lines.join('\n')
}

function buildPlanFor(mode, opts) {
  const tpl = loadTemplate(opts.quick ? 'quick' : mode)
  const tasks = loadTasks({ quick: opts.quick })
  const canarySource = tpl.canary ?? (mode === 'autonomous' ? loadTemplate('autonomous').canary : loadTemplate('minimal').canary)
  const canaryTaskCount = !opts.quick && Array.isArray(canarySource?.tasks)
    ? canarySource.tasks.filter(id => tasks.search.some(t => t.id === id)).length
    : 0
  return buildDryRunPlan({
    mode,
    quick: opts.quick,
    searchCount: tasks.search.length,
    validationCount: tasks.validation.length,
    holdoutCount: tasks.holdout.length,
    repeats: opts.repeats ?? tpl.repeats ?? 1,
    maxSteps: opts.maxSteps ?? tpl.maxSteps ?? 6,
    maxCandidates: opts.maxCandidates ?? tpl.budget?.maxCandidates ?? 2,
    maxRounds: opts.maxRounds ?? tpl.budget?.maxRounds ?? 2,
    canaryTaskCount,
    model: mode === 'offline' ? 'deepseek-flash' : effectiveModelName(opts),
    maxTotalModelCalls: opts.maxTotalModelCalls ?? null,
    maxCostUsd: opts.maxCostUsd ?? null,
    customInputPer1M: opts.inputPricePer1M,
    customOutputPer1M: opts.outputPricePer1M
  })
}

function extractFailureCategoriesFromArchive(archiveDir, searchTasks) {
  const categories = {}
  const candDir = join(archiveDir, 'candidates')
  if (!existsSync(candDir)) return categories
  const statePath = join(archiveDir, 'state.json')
  if (!existsSync(statePath)) return categories
  const state = JSON.parse(readFileSync(statePath, 'utf8'))
  const firstCand = state.candidates.find(c => c.id !== 'seed')
  if (!firstCand) return categories
  for (const task of searchTasks) {
    const candidates = [
      join(candDir, firstCand.id, 'tasks', task.id, 'eval-compare.json'),
      join(candDir, firstCand.id, 'canary', 'tasks', task.id, 'eval-compare.json')
    ]
    const hit = candidates.find(existsSync)
    if (!hit) continue
    try {
      const data = JSON.parse(readFileSync(hit, 'utf8'))
      const baseArm = data.arms?.find(a => (a.group ?? a.name) === 'baseline')
      const sqlEv = baseArm?.evaluators?.find(e => e.id === 'sql-result')
      if (sqlEv?.verdict?.status === 'fail') {
        const cat = sqlEv.evidence?.failureCategory || 'value_mismatch'
        categories[cat] = (categories[cat] ?? 0) + 1
      }
    } catch {
      // Ignore unreadable artifact.
    }
  }
  return categories
}

function summarizeRun({
  mode,
  quick,
  simulated,
  seed,
  tasks,
  state,
  holdoutVerification,
  failureCategories,
  archiveDir,
  reportsDir,
  dbIntegrity,
  budgetSummary,
  models = null
}) {
  const holdout = holdoutVerification
    ? {
        status: holdoutVerification.status,
        candidateId: holdoutVerification.candidateId,
        baselineMetrics: holdoutVerification.baselineMetrics ?? null,
        candidateMetrics: holdoutVerification.metrics ?? holdoutVerification.candidateMetrics ?? null,
        reason: holdoutVerification.reason ?? null,
        reportPath: holdoutVerification.reportPath ?? null
      }
    : (state.holdout ?? null)

  const outcome = buildExperimentOutcome(state, holdout)

  const reportFiles = [
    join(reportsDir, 'demo-summary.html'),
    join(reportsDir, 'demo-summary.md'),
    join(archiveDir, 'summary.md')
  ]
  const bestId = state.bestCandidateId
  if (bestId && bestId !== 'seed') {
    for (const rel of ['aggregate.html', 'aggregate.md']) {
      const p = join(archiveDir, 'candidates', bestId, 'reports', rel)
      if (existsSync(p)) reportFiles.push(p)
    }
  }

  return {
    mode,
    quick: Boolean(quick),
    simulated,
    optimizationLevel: mode === 'autonomous'
      ? 'L2 (dynamic prompt generation via external CLI)'
      : 'L1 (preset selection & automated evaluation)',
    seed,
    finishedAt: new Date().toISOString(),
    stopReason: state.stopReason ?? 'completed',
    bestCandidateId: state.bestCandidateId ?? null,
    outcome,
    headline: outcome.headline,
    ...(models && { models }),
    dbIntegrity,
    budgetSummary,
    splits: {
      search: tasks.search.length,
      validation: tasks.validation.length,
      holdout: tasks.holdout.length
    },
    candidates: state.candidates.map(c => ({
      id: c.id,
      status: c.status,
      stage: c.stage ?? 'full',
      hypothesis: c.hypothesis ?? null,
      reason: c.reason ?? null,
      metrics: c.metrics ?? null,
      validation: c.validation ?? null
    })),
    holdout,
    failureCategories,
    archiveDir,
    reportFiles
  }
}

function printSummaryProgress({ jsonMode, state, tasks, failureCategories, holdout, outcome, dbIntegrity, budgetSummary, reportFiles }) {
  if (jsonMode) return
  const seed = state.candidates.find(c => c.id === 'seed')
  const nonSeed = state.candidates.filter(c => c.id !== 'seed')
  const searchCount = tasks.search.length
  const holdoutCount = tasks.holdout.length

  const fmtCount = (m, total) => {
    if (!m || typeof m.passRate !== 'number') return 'N/A'
    if (typeof m.passRuns === 'number' && typeof m.totalRuns === 'number' && m.totalRuns > 0) {
      return `${m.passRuns}/${m.totalRuns}`
    }
    return `${Math.round(m.passRate * total)}/${total}`
  }

  logStep(false, 2, 6, 'Recording baseline')
  logDetail(false, `Search pass rate: ${fmtCount(seed?.metrics, searchCount)}`)

  logStep(false, 3, 6, 'Analyzing failures')
  const cats = Object.entries(failureCategories)
  if (cats.length === 0) {
    logDetail(false, 'No categorized baseline failures recorded.')
  } else {
    for (const [cat, count] of cats.sort((a, b) => b[1] - a[1])) {
      logDetail(false, `Detected ${cat} (${count} task(s))`)
    }
  }

  logStep(false, 4, 6, 'Proposing improvements (L1 presets)')
  if (nonSeed.length === 0) {
    logDetail(false, 'No candidate proposals generated.')
  } else {
    for (const c of nonSeed) {
      logDetail(false, `${c.id}: ${c.hypothesis || 'proposed harness update'}`)
    }
  }

  logStep(false, 5, 6, 'Evaluating candidates (with Canary fast-fail when enabled)')
  for (const c of nonSeed) {
    const valNote = c.validation?.metrics ? ` | Val: ${fmtCount(c.validation.metrics, tasks.validation.length)}` : ''
    logDetail(false, `${c.id}: Search ${fmtCount(c.metrics, searchCount)}${valNote} — ${c.status}`)
  }

  logStep(false, 6, 6, 'Holdout verification & integrity check')
  if (holdout) {
    logDetail(false, `Baseline (Fresh Seed): ${fmtCount(holdout.baselineMetrics, holdoutCount)}`)
    logDetail(false, `Candidate (${holdout.candidateId}): ${fmtCount(holdout.candidateMetrics, holdoutCount)} — ${outcome.holdout}`)
  } else {
    logDetail(false, 'Skipped (no non-seed candidate admitted or stopped by budget guard).')
  }
  logDetail(false, `Verdict: ${outcome.overall} — ${outcome.headline}`)
  logDetail(false, `DB integrity: ${dbIntegrity.verified ? 'verified' : 'FAILED'} (${dbIntegrity.initialSha256.slice(0, 12)})`)
  if (budgetSummary) {
    logDetail(false, `Arms: ${budgetSummary.totalArms} | Model calls: ${budgetSummary.totalModelCalls}`)
  }
  logDetail(false, 'Reports generated:')
  for (const f of reportFiles.slice(0, 3)) {
    logDetail(false, `  - ${f}`)
  }
}

function verifyFinalDbIntegrity(dbPath, initialSha256) {
  const finalSha256 = computeDbFileCanonicalHash(dbPath)
  const verified = finalSha256 === initialSha256
  if (!verified) {
    throw new Error(`MiniShop DB integrity check failed after run (expected ${initialSha256.slice(0, 12)}, got ${finalSha256.slice(0, 12)}).`)
  }
  return { verified, initialSha256, finalSha256 }
}

async function runOffline(opts) {
  if (opts.dryRun) {
    const plan = { ...buildPlanFor('offline', opts), previewOnly: true, liveRequested: false }
    console.log(opts.json ? JSON.stringify(plan, null, 2) : formatDryRunText(plan))
    return
  }

  ensureDemoRootMarker(resolveRuntimeRoot())

  const bins = resolveCoreBins()
  const tasks = loadTasks({ quick: opts.quick })
  const runDir = runDirFor('offline')
  const archiveDir = join(runDir, 'archive')
  const reportsDir = join(runDir, 'reports')
  const analysisPath = join(runDir, 'search-analysis.json')
  if (!opts.resume && existsSync(runDir)) {
    chmodTreeWritable(runDir)
    rmSync(runDir, { recursive: true, force: true })
  }
  mkdirSync(reportsDir, { recursive: true })

  if (!opts.json) {
    console.log(`DSH Agent RSI — Offline Experiment${opts.quick ? ' (QUICK)' : ''} (simulated model, real SQLite DB)`)
  }
  logStep(opts.json, 1, 6, 'Preparing environment')
  const envInfo = prepareEnvironment({ seed: tasks.seed })
  logDetail(opts.json, `SQLite database generated (seed=${envInfo.db.seed}, sha256=${envInfo.db.sha256.slice(0, 12)})`)
  logDetail(opts.json, `Read-only policy verified (${envInfo.readOnly.orderCount} orders readable, DELETE blocked)`)
  logDetail(opts.json, `${tasks.all.length} tasks loaded (${tasks.search.length} search / ${tasks.validation.length} validation / ${tasks.holdout.length} holdout)`)

  const toolEnv = {
    DSH_REPLAY_BIN: MOCK_REPLAY_BIN,
    DSH_EVAL_BIN: bins.eval,
    DSH_READER_BIN: bins.reader,
    MINISHOP_DB: envInfo.db.path,
    MINISHOP_DB_SHA256: envInfo.db.sha256
  }

  let campaignPath = join(CAMPAIGNS_DIR, 'offline.yaml')
  if (opts.quick) {
    campaignPath = join(runDir, 'campaign.yaml')
    const synthRec = t => ({ taskId: t.id, sessionId: `session-minishop-${t.id}` })
    buildLiveCampaignConfig({
      mode: 'offline',
      quick: true,
      searchRecords: tasks.search.map(synthRec),
      validationRecords: tasks.validation.map(synthRec),
      holdoutRecords: tasks.holdout.map(synthRec),
      outPath: campaignPath,
      options: opts
    })
  }

  spawnJsonTool(bins.orchestrator, ['--json'], {
    cwd: DEMO_ROOT,
    input: JSON.stringify({
      action: 'run',
      config: campaignPath,
      archive: archiveDir,
      ...(opts.resume && { resume: true })
    }),
    env: toolEnv
  })

  const state = JSON.parse(readFileSync(join(archiveDir, 'state.json'), 'utf8'))
  if (state.status === 'error') {
    throw new Error(`Orchestrator campaign ended in error (stopReason=${state.stopReason}). Inspect ${join(archiveDir, 'events.jsonl')}.`)
  }
  const dbIntegrity = verifyFinalDbIntegrity(envInfo.db.path, envInfo.db.sha256)
  const failureCategories = extractFailureCategoriesFromArchive(archiveDir, tasks.search)
  writeFileSync(analysisPath, JSON.stringify({
    split: 'search',
    categories: failureCategories,
    failureCategories: Object.keys(failureCategories)
  }, null, 2) + '\n', 'utf8')

  let holdoutVerification = null
  const bestId = state.bestCandidateId
  if (bestId && bestId !== 'seed') {
    const vp = join(archiveDir, 'holdout', bestId, 'verification.json')
    if (existsSync(vp)) {
      holdoutVerification = JSON.parse(readFileSync(vp, 'utf8'))
    }
  }

  const budgetSummary = computeCombinedBudgetSummary({
    recordBudget: { arms: 0, armsWithUsage: 0, armsMissingUsage: 0, modelCalls: 0, usage: {} },
    archiveDir,
    model: null
  })

  const summary = summarizeRun({
    mode: 'offline',
    quick: opts.quick,
    simulated: true,
    seed: tasks.seed,
    tasks,
    state,
    holdoutVerification,
    failureCategories,
    archiveDir,
    reportsDir,
    dbIntegrity,
    budgetSummary,
    models: extractObservedModels({ archiveDir, requestedModel: 'minishop-sim-v1' })
  })
  writeDemoReports(summary, {
    mdPath: join(reportsDir, 'demo-summary.md'),
    htmlPath: join(reportsDir, 'demo-summary.html')
  })
  writeFileSync(LATEST_PATH, JSON.stringify(summary, null, 2) + '\n', 'utf8')

  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2))
  } else {
    printSummaryProgress({
      jsonMode: false,
      state,
      tasks,
      failureCategories,
      holdout: summary.holdout,
      outcome: summary.outcome,
      dbIntegrity,
      budgetSummary,
      reportFiles: summary.reportFiles
    })
  }
}

async function runLive(mode, opts) {
  const effectiveMode = mode === 'quick' ? 'minimal' : mode
  ensureCostCapValid(opts)

  // Safe preview by default: paid live modes only execute when --live is explicitly supplied.
  if (opts.dryRun || !opts.live) {
    const plan = {
      ...buildPlanFor(effectiveMode, opts),
      previewOnly: true,
      liveRequested: false
    }
    console.log(opts.json ? JSON.stringify(plan, null, 2) : formatDryRunText(plan))
    return
  }

  const doctor = await runDoctor()
  const modeStatus = doctor.modes[effectiveMode]
  if (!modeStatus?.runtimeAvailable) {
    const err = `Live mode "${mode}" requires Node.js >= 22, Git, @dsh-agent-rsi CLIs, and DeepSeek Harness (\`dsh\`). Run \`npm run doctor\` for details, or start with \`npm run offline\`.`
    if (opts.json) console.log(JSON.stringify({ error: { message: err } }))
    else console.error(err)
    process.exit(1)
  }
  if (effectiveMode === 'autonomous' && !opts.proposerCmd && !process.env.DSH_DEMO_PROPOSER_CMD) {
    const err = 'Autonomous mode requires an external optimizer command via `--proposer-cmd "<cmd>"` or `DSH_DEMO_PROPOSER_CMD`.'
    if (opts.json) console.log(JSON.stringify({ error: { message: err } }))
    else console.error(err)
    process.exit(1)
  }

  ensureDemoRootMarker(resolveRuntimeRoot())

  const bins = resolveCoreBins()
  const tpl = loadTemplate(opts.quick ? 'quick' : effectiveMode)
  const maxSteps = opts.maxSteps ?? tpl.maxSteps ?? 6
  const repeats = opts.repeats ?? tpl.repeats ?? 1
  const tasks = loadTasks({ quick: opts.quick })
  const runDir = runDirFor(mode)
  const archiveDir = join(runDir, 'archive')
  const reportsDir = join(runDir, 'reports')
  const sessionsPath = join(runDir, 'sessions.json')
  const analysisPath = join(runDir, 'search-analysis.json')
  const proposerUsagePath = join(runDir, 'proposer-usage.jsonl')
  const campaignPath = join(runDir, 'campaign.yaml')
  const holdoutPath = join(runDir, 'holdout.yaml')

  if (!opts.resume && existsSync(runDir)) {
    chmodTreeWritable(runDir)
    rmSync(runDir, { recursive: true, force: true })
  }
  mkdirSync(reportsDir, { recursive: true })

  const project = opts.quick ? `minishop-${effectiveMode}-quick` : `minishop-${effectiveMode}`
  const model = effectiveModelName(opts)
  const rateOpts = { customInputPer1M: opts.inputPricePer1M, customOutputPer1M: opts.outputPricePer1M }
  const recordBudget = {
    arms: 0,
    armsWithUsage: 0,
    armsMissingUsage: 0,
    modelCalls: 0,
    usage: { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, reasoningTokens: 0 }
  }
  let guardTriggered = false
  let guardReason = null

  if (!opts.json) {
    const title = mode === 'quick' ? 'Quick' : mode === 'minimal' ? 'Minimal' : 'Autonomous'
    console.log(`DSH Agent RSI — ${title} Experiment${opts.quick && mode !== 'quick' ? ' (QUICK)' : ''} (live DSH execution)`)
  }
  logStep(opts.json, 1, 6, 'Preparing environment')
  const envInfo = prepareEnvironment({ seed: tasks.seed })
  logDetail(opts.json, `SQLite database generated (seed=${envInfo.db.seed}, read-only verified)`)
  logDetail(opts.json, `Permission mode for record: ${opts.permissionMode} (note: dsh-replay record ignores --max-steps)`)
  logDetail(opts.json, `${tasks.all.length} tasks loaded (${tasks.search.length} search / ${tasks.validation.length} validation / ${tasks.holdout.length} holdout)`)

  const toolEnv = {
    DSH_REPLAY_BIN: bins.replay,
    DSH_EVAL_BIN: bins.eval,
    DSH_READER_BIN: bins.reader,
    MINISHOP_DB: envInfo.db.path,
    MINISHOP_DB_SHA256: envInfo.db.sha256,
    DSH_DEMO_SESSIONS_FILE: sessionsPath,
    DSH_DEMO_ANALYSIS_FILE: analysisPath,
    DSH_DEMO_PROPOSER_USAGE_FILE: proposerUsagePath,
    ...(opts.proposerCmd && { DSH_DEMO_PROPOSER_CMD: opts.proposerCmd })
  }

  const minCallsForRecordAndOneCandidate =
    (tasks.search.length + tasks.validation.length) * (1 + 2 * repeats) * 1
  if (!opts.resume && opts.maxTotalModelCalls !== undefined && opts.maxTotalModelCalls < minCallsForRecordAndOneCandidate) {
    throw new Error(
      `--max-total-model-calls ${opts.maxTotalModelCalls} is too small to record baseline + evaluate 1 candidate (need at least ~${minCallsForRecordAndOneCandidate} calls). Try \`--quick\` or raise the limit.`
    )
  }

  let searchRecords
  let validationRecords
  let holdoutRecords = []
  if (opts.resume && existsSync(join(runDir, 'search-records.json')) && existsSync(join(runDir, 'validation-records.json'))) {
    searchRecords = JSON.parse(readFileSync(join(runDir, 'search-records.json'), 'utf8'))
    validationRecords = JSON.parse(readFileSync(join(runDir, 'validation-records.json'), 'utf8'))
    const restored = rehydrateRecordBudget([...searchRecords, ...validationRecords], maxSteps)
    recordBudget.arms = restored.arms
    recordBudget.armsWithUsage = restored.armsWithUsage
    recordBudget.armsMissingUsage = restored.armsMissingUsage
    recordBudget.modelCalls = restored.modelCalls
    recordBudget.usage = restored.usage
  } else {
    logStep(opts.json, 2, 6, 'Recording baseline (Search + Validation)')
    const recOpts = {
      project,
      workspaceDir: envInfo.workspaceDir,
      account: opts.account,
      provider: opts.provider ?? null,
      model: opts.model ?? null,
      reasoningEffort: opts.reasoningEffort ?? null,
      permissionMode: opts.permissionMode,
      expectedDbSha256: envInfo.db.sha256,
      maxStepsHint: maxSteps,
      maxTotalModelCalls: opts.maxTotalModelCalls ?? null,
      maxCostUsd: opts.maxCostUsd ?? null,
      rateModel: model,
      rateOpts,
      budgetState: recordBudget,
      env: toolEnv
    }
    searchRecords = recordTasks({ tasks: tasks.search, ...recOpts })
    validationRecords = recordTasks({ tasks: tasks.validation, ...recOpts })
    writeFileSync(join(runDir, 'search-records.json'), JSON.stringify(searchRecords, null, 2) + '\n', 'utf8')
    writeFileSync(join(runDir, 'validation-records.json'), JSON.stringify(validationRecords, null, 2) + '\n', 'utf8')
    saveSessionsManifest(sessionsPath, [...searchRecords, ...validationRecords])
  }

  logStep(opts.json, 3, 6, 'Analyzing Search baseline failures')
  const analysis = analyzeSearchRecords({ records: searchRecords, dbPath: envInfo.db.path, env: toolEnv })
  writeFileSync(analysisPath, JSON.stringify(analysis, null, 2) + '\n', 'utf8')
  logDetail(opts.json, `Search baseline: ${analysis.passed}/${analysis.total}`)
  for (const [cat, count] of Object.entries(analysis.categories)) {
    logDetail(opts.json, `Detected ${cat} (${count} task(s))`)
  }

  const computeReplayCap = (usedModelCalls) => {
    if (opts.maxTotalModelCalls === undefined) return null
    const remainingCalls = opts.maxTotalModelCalls - usedModelCalls
    return Math.floor(remainingCalls / (2 * repeats * maxSteps))
  }

  let remainingReplayCallsCap = computeReplayCap(recordBudget.modelCalls)
  if (remainingReplayCallsCap !== null) {
    const minReplayCallsForCandidate = tasks.search.length + tasks.validation.length
    if (remainingReplayCallsCap < minReplayCallsForCandidate) {
      throw new Error(
        `Budget guard stopped before orchestrator search: recorded ${recordBudget.modelCalls} call(s), leaving ${opts.maxTotalModelCalls - recordBudget.modelCalls} call(s) (allows ${remainingReplayCallsCap} replay call(s), need >= ${minReplayCallsForCandidate} for 1 candidate). Raise --max-total-model-calls or use --quick.`
      )
    }
  }

  const targetMaxCandidates = opts.maxCandidates ?? tpl.budget?.maxCandidates ?? 2
  const targetMaxRounds = opts.maxRounds ?? tpl.budget?.maxRounds ?? 2
  const baseMaxReplayCalls = opts.maxReplayCalls ?? tpl.budget?.maxReplayCalls ?? 30
  const isAutonomous = effectiveMode === 'autonomous'
  const hasBudgetGuard = opts.maxTotalModelCalls !== undefined || opts.maxCostUsd !== undefined
  const stepPerCandidate = hasBudgetGuard
  // Never silently raise explicit --max-rounds or double external proposer CLI rounds in autonomous mode.
  const allowOnePerRoundOverride = stepPerCandidate && !isAutonomous && opts.maxRounds === undefined
  const effectiveMaxRounds = allowOnePerRoundOverride
    ? Math.max(targetMaxRounds, targetMaxCandidates)
    : targetMaxRounds

  if (opts.resume && existsSync(campaignPath)) {
    const existingCandidates = existsSync(join(archiveDir, 'state.json'))
      ? (JSON.parse(readFileSync(join(archiveDir, 'state.json'), 'utf8')).budgetUsed?.candidates ?? 0)
      : 0
    updateCampaignBudget(
      campaignPath,
      {
        ...opts,
        maxCandidates: stepPerCandidate ? Math.max(1, existingCandidates) : targetMaxCandidates,
        maxRounds: effectiveMaxRounds
      },
      { remainingReplayCallsCap, baseMaxReplayCalls }
    )
  } else {
    buildLiveCampaignConfig({
      mode: effectiveMode,
      quick: opts.quick,
      searchRecords,
      validationRecords,
      outPath: campaignPath,
      options: opts,
      remainingReplayCallsCap,
      ...(stepPerCandidate && {
        maxCandidatesOverride: 1,
        ...(allowOnePerRoundOverride && {
          maxProposalsPerRoundOverride: 1,
          maxRoundsOverride: effectiveMaxRounds
        })
      })
    })
  }

  logStep(opts.json, 4, 6, 'Proposing & evaluating candidates (Search + Canary + Validation)')
  const { state, guardTriggered: orchGuardTriggered, guardReason: orchGuardReason } = runBudgetedOrchestratorLoop({
    orchestratorBin: bins.orchestrator,
    campaignPath,
    archiveDir,
    proposerUsagePath,
    recordBudget,
    model,
    rateOpts,
    targetMaxCandidates,
    stepPerCandidate,
    initialResume: Boolean(opts.resume && existsSync(join(archiveDir, 'state.json'))),
    maxTotalModelCalls: opts.maxTotalModelCalls ?? null,
    maxCostUsd: opts.maxCostUsd ?? null,
    repeats,
    maxSteps,
    maxReplayCalls: baseMaxReplayCalls,
    toolEnv
  })
  if (orchGuardTriggered) {
    guardTriggered = true
    guardReason = orchGuardReason
  }
  if (state.status === 'error') {
    throw new Error(`Orchestrator campaign ended in error (stopReason=${state.stopReason}). Inspect ${join(archiveDir, 'events.jsonl')}.`)
  }

  let holdoutVerification = null
  const bestId = state.bestCandidateId
  logStep(opts.json, 5, 6, 'Checking candidate admission')
  if (bestId && bestId !== 'seed') {
    logDetail(opts.json, `Best admitted candidate: ${bestId}`)
    const midBudget = computeCombinedBudgetSummary({ recordBudget, archiveDir, proposerUsagePath, model, rateOpts })
    const holdoutCallsNeed = tasks.holdout.length * (1 + 2 * repeats) * maxSteps
    const archiveModelCalls = midBudget.totalModelCalls - recordBudget.modelCalls
    const holdoutRecordCap = opts.maxTotalModelCalls !== undefined
      ? Math.max(0, opts.maxTotalModelCalls - archiveModelCalls)
      : null
    if (!guardTriggered && opts.maxTotalModelCalls !== undefined && midBudget.totalModelCalls + holdoutCallsNeed > opts.maxTotalModelCalls) {
      guardTriggered = true
      guardReason = `Skipping Holdout: ${midBudget.totalModelCalls} + up to ${holdoutCallsNeed} exceeds --max-total-model-calls ${opts.maxTotalModelCalls}.`
    } else if (!guardTriggered && opts.maxCostUsd !== undefined && midBudget.costKnown && midBudget.estimatedCostUsd >= opts.maxCostUsd) {
      guardTriggered = true
      guardReason = `Skipping Holdout: estimated cost $${midBudget.estimatedCostUsd.toFixed(4)} reached --max-cost-usd $${opts.maxCostUsd}.`
    } else if (!guardTriggered && opts.maxCostUsd !== undefined && typeof midBudget.knownCostUsd === 'number' && midBudget.knownCostUsd >= opts.maxCostUsd) {
      guardTriggered = true
      guardReason = `Skipping Holdout: known partial cost $${midBudget.knownCostUsd.toFixed(4)} already reached --max-cost-usd $${opts.maxCostUsd}.`
    }

    logStep(opts.json, 6, 6, 'Holdout verification (Fresh Seed)')
    if (guardTriggered) {
      logDetail(opts.json, guardReason)
    } else {
      const recordOnlyUsd = recordBudget.armsWithUsage > 0
        ? (estimateCostUsd(recordBudget.usage, model, rateOpts).usd ?? 0)
        : 0
      const priorKnownCostUsd = Math.max(0, (midBudget.knownCostUsd ?? 0) - recordOnlyUsd)
      holdoutRecords = recordTasks({
        tasks: tasks.holdout,
        project,
        workspaceDir: envInfo.workspaceDir,
        account: opts.account,
        provider: opts.provider ?? null,
        model: opts.model ?? null,
        reasoningEffort: opts.reasoningEffort ?? null,
        permissionMode: opts.permissionMode,
        expectedDbSha256: envInfo.db.sha256,
        maxStepsHint: maxSteps,
        maxTotalModelCalls: holdoutRecordCap,
        maxCostUsd: opts.maxCostUsd ?? null,
        rateModel: model,
        rateOpts,
        priorKnownCostUsd,
        budgetState: recordBudget,
        env: toolEnv
      })
      saveSessionsManifest(sessionsPath, holdoutRecords)
      buildHoldoutConfig({
        project,
        holdoutRecords,
        outPath: holdoutPath,
        templateMode: opts.quick ? 'quick' : effectiveMode,
        options: opts
      })
      spawnJsonTool(bins.orchestrator, ['--json'], {
        cwd: DEMO_ROOT,
        input: JSON.stringify({
          action: 'verify',
          archive: archiveDir,
          holdout: holdoutPath,
          candidate: bestId
        }),
        env: toolEnv
      })
      const vp = join(archiveDir, 'holdout', bestId, 'verification.json')
      if (existsSync(vp)) {
        holdoutVerification = JSON.parse(readFileSync(vp, 'utf8'))
      }
    }
  } else {
    logDetail(opts.json, 'No non-seed candidate admitted; skipping Holdout recording to save model cost.')
    logStep(opts.json, 6, 6, 'Holdout verification')
    logDetail(opts.json, 'Skipped.')
  }

  const dbIntegrity = verifyFinalDbIntegrity(envInfo.db.path, envInfo.db.sha256)
  const budgetSummary = {
    ...computeCombinedBudgetSummary({ recordBudget, archiveDir, proposerUsagePath, model, rateOpts }),
    guardTriggered,
    guardReason
  }
  const models = extractObservedModels({
    recordList: [...searchRecords, ...validationRecords, ...holdoutRecords],
    archiveDir,
    requestedModel: model,
    requestedProvider: opts.provider ?? null,
    account: opts.account
  })

  const summary = summarizeRun({
    mode,
    quick: opts.quick,
    simulated: false,
    seed: tasks.seed,
    tasks,
    state,
    holdoutVerification,
    failureCategories: analysis.categories,
    archiveDir,
    reportsDir,
    dbIntegrity,
    budgetSummary,
    models
  })
  writeDemoReports(summary, {
    mdPath: join(reportsDir, 'demo-summary.md'),
    htmlPath: join(reportsDir, 'demo-summary.html')
  })
  writeFileSync(LATEST_PATH, JSON.stringify(summary, null, 2) + '\n', 'utf8')

  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2))
  } else {
    logDetail(false, `Verdict: ${summary.outcome.overall} — ${summary.headline}`)
    logDetail(false, `Models: record=${models.record ?? 'unknown'}, evaluate=${models.evaluate ?? 'unknown'} (${models.aligned === true ? 'aligned' : models.aligned === false ? 'MISMATCH' : 'unknown'})`)
    logDetail(false, `DB integrity: verified (${dbIntegrity.initialSha256.slice(0, 12)})`)
    logDetail(false, `Report: ${join(reportsDir, 'demo-summary.html')}`)
  }
}

export function runBudgetedOrchestratorLoop({
  orchestratorBin,
  campaignPath,
  archiveDir,
  proposerUsagePath = null,
  recordBudget,
  model = null,
  rateOpts = {},
  targetMaxCandidates = 1,
  stepPerCandidate = false,
  initialResume = false,
  maxTotalModelCalls = null,
  maxCostUsd = null,
  repeats = 1,
  maxSteps = 6,
  maxReplayCalls = null,
  toolEnv = {}
}) {
  const checkBudget = (phase) => {
    const mid = computeCombinedBudgetSummary({ recordBudget, archiveDir, proposerUsagePath, model, rateOpts })
    if (maxTotalModelCalls !== null && mid.totalModelCalls >= maxTotalModelCalls) {
      return {
        triggered: true,
        reason: `Budget guard stopped ${phase}: model calls ${mid.totalModelCalls} >= --max-total-model-calls ${maxTotalModelCalls}.`,
        mid
      }
    }
    if (maxCostUsd !== null && mid.costKnown && mid.estimatedCostUsd >= maxCostUsd) {
      return {
        triggered: true,
        reason: `Budget guard stopped ${phase}: estimated cost $${mid.estimatedCostUsd.toFixed(4)} >= --max-cost-usd $${maxCostUsd}.`,
        mid
      }
    }
    if (maxCostUsd !== null && typeof mid.knownCostUsd === 'number' && mid.knownCostUsd >= maxCostUsd) {
      return {
        triggered: true,
        reason: `Budget guard stopped ${phase}: known partial cost $${mid.knownCostUsd.toFixed(4)} >= --max-cost-usd $${maxCostUsd}.`,
        mid
      }
    }
    return { triggered: false, reason: null, mid }
  }

  if (!stepPerCandidate) {
    spawnJsonTool(orchestratorBin, ['--json'], {
      cwd: DEMO_ROOT,
      input: JSON.stringify({
        action: 'run',
        config: campaignPath,
        archive: archiveDir,
        ...(initialResume && { resume: true })
      }),
      env: toolEnv
    })
    const state = JSON.parse(readFileSync(join(archiveDir, 'state.json'), 'utf8'))
    return { state, guardTriggered: false, guardReason: null }
  }

  let guardTriggered = false
  let guardReason = null
  let resume = initialResume
  let state = (initialResume && existsSync(join(archiveDir, 'state.json')))
    ? JSON.parse(readFileSync(join(archiveDir, 'state.json'), 'utf8'))
    : null
  const terminalReasons = new Set(['converged', 'no_proposals', 'consecutive_errors', 'eval_tampered', 'harness_tampered'])
  const startCap = (state?.budgetUsed?.candidates ?? 0) + 1

  for (let cap = startCap; cap <= targetMaxCandidates; cap++) {
    const pre = checkBudget(`before candidate ${cap}/${targetMaxCandidates}`)
    if (pre.triggered) {
      guardTriggered = true
      guardReason = pre.reason
      break
    }
    const prevCandidates = state?.budgetUsed?.candidates ?? (existsSync(join(archiveDir, 'state.json'))
      ? (JSON.parse(readFileSync(join(archiveDir, 'state.json'), 'utf8')).budgetUsed?.candidates ?? 0)
      : 0)
    const remainingReplayCap = maxTotalModelCalls !== null
      ? Math.floor((maxTotalModelCalls - pre.mid.totalModelCalls) / (2 * repeats * maxSteps))
      : null
    if (remainingReplayCap !== null && remainingReplayCap < 1) {
      guardTriggered = true
      guardReason = `Budget guard stopped before candidate ${cap}/${targetMaxCandidates}: remaining model call budget cannot cover another replay call.`
      break
    }
    const effectiveReplayCap = remainingReplayCap !== null
      ? (state?.budgetUsed?.replayCalls ?? 0) + remainingReplayCap
      : null
    const updateOpts = {
      maxCandidates: cap,
      ...(maxReplayCalls !== null && { maxReplayCalls })
    }
    const updatedCfg = updateCampaignBudget(campaignPath, updateOpts, {
      remainingReplayCallsCap: effectiveReplayCap,
      baseMaxReplayCalls: maxReplayCalls
    })

    spawnJsonTool(orchestratorBin, ['--json'], {
      cwd: DEMO_ROOT,
      input: JSON.stringify({
        action: 'run',
        config: campaignPath,
        archive: archiveDir,
        ...(resume && { resume: true })
      }),
      env: toolEnv
    })
    resume = true
    state = JSON.parse(readFileSync(join(archiveDir, 'state.json'), 'utf8'))

    const post = checkBudget(`after candidate ${state.budgetUsed?.candidates ?? cap}/${targetMaxCandidates}`)
    if (post.triggered) {
      guardTriggered = true
      guardReason = post.reason
      break
    }
    if (
      state.stopReason === 'budget_exhausted' &&
      effectiveReplayCap !== null &&
      maxReplayCalls !== null &&
      (updatedCfg.budget?.maxReplayCalls ?? maxReplayCalls) < maxReplayCalls
    ) {
      guardTriggered = true
      guardReason = `Budget guard stopped before candidate ${cap + 1}/${targetMaxCandidates}: model-call cap tightened maxReplayCalls to ${updatedCfg.budget.maxReplayCalls} (below base ${maxReplayCalls}).`
      break
    }
    if (terminalReasons.has(state.stopReason)) break
    if ((state.budgetUsed?.candidates ?? 0) <= prevCandidates) break
  }

  if (!state && existsSync(join(archiveDir, 'state.json'))) {
    state = JSON.parse(readFileSync(join(archiveDir, 'state.json'), 'utf8'))
  }
  return { state: state ?? { status: 'completed', stopReason: 'budget_exhausted', candidates: [], bestCandidateId: null }, guardTriggered, guardReason }
}

function runReport(opts) {
  if (!existsSync(LATEST_PATH)) {
    const msg = 'No experiment report found yet. Run `npm run offline` (or `npm run quick -- --live`) first.'
    if (opts.json) console.log(JSON.stringify({ error: { message: msg } }))
    else console.error(msg)
    process.exit(1)
  }
  const summary = JSON.parse(readFileSync(LATEST_PATH, 'utf8'))
  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2))
    return
  }
  console.log(`DSH Agent RSI Demo — Latest Report (${summary.mode.toUpperCase()}${summary.quick ? ' / QUICK' : ''})`)
  console.log(`  Verdict    : ${summary.outcome?.overall ?? 'inconclusive'}`)
  console.log(`  Search     : ${summary.outcome?.search ?? 'inconclusive'}`)
  if (summary.outcome?.validation) console.log(`  Validation : ${summary.outcome.validation}`)
  console.log(`  Holdout    : ${summary.outcome?.holdout ?? (summary.holdout ? summary.holdout.status : 'skipped')}`)
  console.log(`  Headline   : ${summary.headline}`)
  console.log(`  Best       : ${summary.bestCandidateId ?? 'none'}`)
  if (summary.models) {
    console.log(`  Models     : record=${summary.models.record ?? 'unknown'} | eval=${summary.models.evaluate ?? 'unknown'} (${summary.models.aligned === true ? 'aligned' : summary.models.aligned === false ? 'MISMATCH' : 'unknown'})`)
  }
  console.log(`  DB Hash    : ${summary.dbIntegrity?.verified ? 'verified' : 'unknown'}`)
  console.log('  Files      :')
  for (const f of summary.reportFiles ?? []) {
    console.log(`    - ${f}`)
  }
}

if (isDirectRun(import.meta.url)) {
  try {
    const opts = parseArgs(process.argv.slice(2))
    if (opts.cmd === 'help') {
      console.log(HELP)
    } else if (opts.cmd === 'offline') {
      await runOffline(opts)
    } else if (opts.cmd === 'quick' || opts.cmd === 'minimal' || opts.cmd === 'autonomous') {
      await runLive(opts.cmd, opts)
    } else if (opts.cmd === 'report') {
      runReport(opts)
    } else if (opts.cmd === 'doctor') {
      const report = await runDoctor({ verifyAuth: opts.verifyAuth })
      console.log(opts.json ? JSON.stringify(report, null, 2) : formatDoctorText(report))
      process.exit(report.readiness.offline ? 0 : 1)
    } else if (opts.cmd === 'reset') {
      const res = resetDemo({ dryRun: opts.dryRun, keepDb: opts.keepDb })
      if (opts.json) {
        console.log(JSON.stringify(res, null, 2))
      } else if (!res.exists) {
        console.log(`Nothing to reset (${res.rootDir} does not exist).`)
      } else {
        console.log(`${opts.dryRun ? 'Would remove' : 'Removed'} ${res.removed.length} known runtime item(s) under ${res.rootDir}.`)
        if (res.kept.length) console.log(`Kept: ${res.kept.join(', ')}`)
        if (res.skippedUnknown.length) {
          console.log(`Skipped ${res.skippedUnknown.length} unrelated item(s): ${res.skippedUnknown.join(', ')}`)
        }
      }
    } else {
      throw new Error(`Unknown command "${opts.cmd}". Run with --help for usage.`)
    }
  } catch (err) {
    if (process.argv.includes('--json')) {
      console.log(JSON.stringify({ error: { message: err.message } }))
    } else {
      console.error(`Error: ${err.message}`)
    }
    process.exit(1)
  }
}
