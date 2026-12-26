#!/usr/bin/env node
import { closeSync, cpSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { formatDoctorText, runDoctor } from './doctor.mjs'
import { resetDemo } from './reset.mjs'
import {
  analyzeSearchRecords,
  buildHoldoutConfig,
  buildLiveCampaignConfig,
  computeCandidateReplayRequirements,
  computeCombinedBudgetSummary,
  createRecordBudget,
  extractObservedModels,
  loadTasks,
  loadTemplate,
  recordTasks,
  rehydrateRecordBudget,
  saveSessionsManifest,
  spawnJsonTool,
  spawnJsonToolAsync,
  updateCampaignBudget
} from './lib/campaign-builder.mjs'
import { buildExperimentOutcome } from './lib/outcome.mjs'
import {
  CAMPAIGNS_DIR,
  DEMO_ROOT,
  HARBOR_REPLAY_BIN,
  LATEST_PATH,
  MOCK_REPLAY_BIN,
  generateRunId,
  isDirectRun,
  modeLatestRunPath,
  resolveCoreBins,
  resolveLatestRunDir,
  resolveRuntimeRoot,
  resolveTbenchVaultDir,
  runDirFor,
  validateDataset,
  validateMode,
  validateOfflineScenario,
  validateRunId
} from './lib/paths.mjs'
import { EXECUTION_MODE } from './lib/harbor-replay.mjs'
import { buildDryRunPlan, estimateCostUsd, resolveModelRates } from './lib/pricing.mjs'
import { writeDemoReports } from './lib/progress.mjs'
import {
  buildTbenchCampaignConfig,
  buildTbenchDryRunPlan,
  buildTbenchHoldoutConfig,
  formatTbenchDryRunText,
  loadTbenchTemplate,
  projectSearchInstructions
} from './lib/tbench-runner.mjs'
import { chmodTreeWritable, computeDbFileCanonicalHash, ensureDemoRootMarker, prepareEnvironment } from './lib/workspace.mjs'
import { fetchTbenchDataset, getTbenchPreset, inspectTbenchTasksDir } from './tbench-fetch.mjs'

const PKG_VERSION = JSON.parse(readFileSync(join(DEMO_ROOT, 'package.json'), 'utf8')).version

const HELP = `dsh-demo (dsh-rsi-demo) ${PKG_VERSION}
Interactive Agent Harness RSI demo on MiniShop SQLite and Terminal-Bench v4.1.0.

Usage:
  dsh-demo <command> [options]

Commands:
  offline           Zero-cost MiniShop toolchain verification (simulated model over real SQLite DB)
  quick             Minimal 12-execution live MiniShop RSI experiment (preview by default; pass --live)
  minimal           Full MiniShop live RSI experiment using built-in Preset Selection proposer (preview by default; pass --live)
  autonomous        Autonomous live MiniShop RSI experiment using external CLI Dynamic Prompt Synthesis proposer (preview by default; pass --live)
  tbench-fetch      Download pinned Terminal-Bench v4.1.0 tasks via sparse-checkout into Host Vault
  tbench-smoke      Terminal-Bench v4.1.0 P0 smoke experiment (Fresh Episode via Harbor Docker; preview by default; pass --live)
  tbench-quick      Terminal-Bench v4.1.0 P1 quick experiment (6/3/3 stratified split; alias for tbench-smoke --preset quick)
  tbench-autonomous Terminal-Bench v4.1.0 autonomous Dynamic Prompt Synthesis experiment (Fresh Episode via Harbor Docker; preview by default; pass --live)
  report            Show paths and summary of the most recent experiment run
  export            Copy a run archive and portable relative-link reports to a persistent directory
  doctor            Layered readiness check (pass --dataset terminal-bench [--verify-oracle] for TB v4.1.0)
  reset             Safely remove known demo artifacts (requires .dsh-demo-root marker)

Options:
  --live                     Explicitly execute paid live commands (preview by default)
  --quick                    Use the 12-execution Quick split (supported on offline/minimal/autonomous)
  --scenario <NAME>          Offline demo scenario: improved (default) | overfit | maintained | regression
  --dataset <NAME>           Dataset selector: minishop (default) | terminal-bench
  --preset <NAME>            Terminal-Bench split preset: smoke (default, 2/1/1) | quick (6/3/3)
  --tasks-dir <DIR>          Existing local Terminal-Bench tasks checkout (overrides Host Vault)
  --dsh-version <VER>        Pin @deepseek-ai/dsh version inside Harbor containers (default: manifest pin)
  --skip-install             Pass skip_install=true to Harbor agent (use pre-baked images)
  --agent-timeout-sec <SEC>  Override per-task agent timeout in seconds for Terminal-Bench (default: 900)
  --base-url <URL>           Custom inference endpoint / trusted local proxy URL for Terminal-Bench
  --api-key-name <ENV>       Custom API key environment variable name passed to Harbor
  --env <BACKEND>            Harbor environment backend (default: docker)
  --harbor-bin <PATH>        Explicit Harbor CLI executable path
  --verify-oracle            Run zero-API-cost Harbor nop + oracle self-check during doctor
  --dry-run                  Preview stage task counts / reset actions without executing
  --keep-db                  Keep generated SQLite DB during reset
  --verify-auth              Run a non-billing dsh CLI probe during doctor
  --provider <NAME>          Model provider override for live runs
  --model <NAME>             Model override for live runs (e.g. deepseek-flash)
  --reasoning-effort <LVL>   Reasoning effort override for live runs
  --account                  Use saved DSH account (MiniShop only; blocked on Terminal-Bench)
  --permission-mode <MODE>   DSH permission mode for live MiniShop recording (default: read-only)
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
  --no-early-stop            Disable perfect-score early stop in built-in proposer (for efficiency experiments)
  --run-id <ID>              Explicit run identifier (defaults to timestamp + random hex)
  --mode <MODE>              Mode filter for export
  --out <DIR>                Destination directory for export
  --force                    Allow export into non-empty directory / force re-fetch
  --resume                   Resume an existing campaign archive
  --json                     Emit machine-readable JSON output
  --help, -h                 Show this help text`

function parseArgs(argv) {
  const args = [...argv]
  const rawCmd = args.shift() || 'help'
  const cmd = (rawCmd === '--help' || rawCmd === '-h') ? 'help' : rawCmd
  const opts = {
    cmd,
    dataset: (cmd === 'tbench-smoke' || cmd === 'tbench-quick' || cmd === 'tbench-autonomous' || cmd === 'tbench-fetch') ? 'terminal-bench' : 'minishop',
    preset: cmd === 'tbench-quick' ? 'quick' : 'smoke',
    json: false,
    account: false,
    resume: false,
    live: false,
    quick: cmd === 'quick',
    dryRun: false,
    keepDb: false,
    verifyAuth: false,
    verifyOracle: false,
    skipInstall: false,
    stopOnPerfect: true,
    force: false,
    scenario: null,
    permissionMode: 'read-only'
  }
  const valueFlags = {
    '--dataset': 'dataset',
    '--preset': 'preset',
    '--scenario': 'scenario',
    '--tasks-dir': 'tasksDir',
    '--dsh-version': 'dshVersion',
    '--agent-timeout-sec': 'agentTimeoutSec',
    '--base-url': 'baseUrl',
    '--api-key-name': 'apiKeyName',
    '--env': 'envBackend',
    '--harbor-bin': 'harborBin',
    '--task': 'oracleTask',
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
    '--workspace-mode': 'workspaceMode',
    '--run-id': 'runId',
    '--mode': 'mode',
    '--out': 'out'
  }
  const intKeys = new Set(['repeats', 'maxSteps', 'maxRounds', 'maxCandidates', 'maxReplayCalls', 'maxTotalModelCalls', 'agentTimeoutSec'])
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
    else if (tok === '--verify-oracle') opts.verifyOracle = true
    else if (tok === '--skip-install') opts.skipInstall = true
    else if (tok === '--no-early-stop') opts.stopOnPerfect = false
    else if (tok === '--force') opts.force = true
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
        if (key === 'dataset') validateDataset(raw)
        if (key === 'scenario') validateOfflineScenario(raw)
        if (key === 'workspaceMode' && raw !== 'ephemeral' && raw !== 'persistent') {
          throw new Error(`Invalid --workspace-mode "${raw}": expected "ephemeral" or "persistent"`)
        }
        if (key === 'runId') {
          validateRunId(raw)
        }
        if (key === 'mode') {
          validateMode(raw)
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
  if (opts.scenario && opts.cmd !== 'offline') {
    throw new Error('--scenario is only supported with the offline command.')
  }
  if (opts.scenario && opts.quick) {
    throw new Error('--scenario requires the full 12-task offline split (omit --quick).')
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

function extractFailureCategoriesFromArchive(archiveDir, searchTasks, evaluatorId = 'sql-result') {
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
      const ev = baseArm?.evaluators?.find(e => e.id === evaluatorId)
      if (ev?.verdict?.status === 'fail' || ev?.verdict?.status === 'error') {
        const cat = ev.evidence?.failureCategory || (evaluatorId === 'sql-result' ? 'value_mismatch' : 'task_failed')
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
  runId = null,
  runDir = null,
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
  models = null,
  extraMeta = null
}) {
  const resolveHoldoutPath = p => (typeof p === 'string' && p.trim())
    ? (isAbsolute(p) ? p : resolve(archiveDir, p.replaceAll('\\', '/')))
    : null

  const holdout = holdoutVerification
    ? {
        status: holdoutVerification.status,
        candidateId: holdoutVerification.candidateId,
        baselineMetrics: holdoutVerification.baselineMetrics ?? null,
        candidateMetrics: holdoutVerification.metrics ?? holdoutVerification.candidateMetrics ?? null,
        reason: holdoutVerification.reason ?? null,
        reportPath: resolveHoldoutPath(holdoutVerification.reportPath)
      }
    : (state.holdout ? { ...state.holdout, reportPath: resolveHoldoutPath(state.holdout.reportPath) } : null)

  const outcome = buildExperimentOutcome(state, holdout, { budgetSummary })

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
  const relativeReportFiles = reportFiles.map(p => relative(reportsDir, p).replaceAll('\\', '/'))

  const isAutonomous = mode === 'autonomous' || mode === 'tbench-autonomous'
  return {
    mode,
    runId,
    quick: Boolean(quick),
    simulated,
    ...(extraMeta && extraMeta),
    optimizationLevel: isAutonomous
      ? 'Dynamic Prompt Synthesis (external CLI; canonical L1)'
      : 'Preset Selection (automated evaluation; canonical L1 starter)',
    seed,
    finishedAt: new Date().toISOString(),
    stopReason: state.stopReason ?? 'completed',
    ...(state.budgetExhaustedDimension !== undefined && { budgetExhaustedDimension: state.budgetExhaustedDimension }),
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
      ...(c.pairedBaselineMetrics !== undefined && { pairedBaselineMetrics: c.pairedBaselineMetrics }),
      ...(c.pairedDelta !== undefined && { pairedDelta: c.pairedDelta }),
      validation: c.validation ?? null
    })),
    holdout,
    failureCategories,
    runDir,
    reportsDir,
    archiveDir,
    reportFiles,
    relativeReportFiles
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

  logStep(false, 4, 6, 'Proposing improvements (Preset Selection; canonical L1 starter)')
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
    logDetail(false, `Skipped (${outcome.holdoutSkipReason ?? 'not_run'}): ${outcome.holdoutSkipMessage ?? 'Holdout verification was not run.'}`)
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

function allocateRunDir(mode, opts) {
  if (opts.resume) {
    if (opts.runId) {
      const runId = validateRunId(opts.runId)
      return { runId, runDir: runDirFor(mode, runId) }
    }
    const existing = resolveLatestRunDir(mode)
    if (existing) return existing
  }
  let runId = opts.runId ? validateRunId(opts.runId) : generateRunId()
  if (!opts.runId) {
    while (existsSync(runDirFor(mode, runId))) {
      runId = generateRunId()
    }
  }
  return { runId, runDir: runDirFor(mode, runId) }
}

function writeLatestRunPointer(mode, runId, runDir) {
  const pointerPath = modeLatestRunPath(mode)
  mkdirSync(resolve(pointerPath, '..'), { recursive: true })
  writeFileSync(
    pointerPath,
    JSON.stringify({ mode, runId, runDir, updatedAt: new Date().toISOString() }, null, 2) + '\n',
    'utf8'
  )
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
  const { runId, runDir } = allocateRunDir('offline', opts)
  const archiveDir = join(runDir, 'archive')
  const reportsDir = join(runDir, 'reports')
  const analysisPath = join(runDir, 'search-analysis.json')
  if (!opts.resume && existsSync(runDir)) {
    chmodTreeWritable(runDir)
    rmSync(runDir, { recursive: true, force: true })
  }
  mkdirSync(reportsDir, { recursive: true })
  writeLatestRunPointer('offline', runId, runDir)

  const scenario = opts.scenario || 'improved'
  if (!opts.json) {
    const scenarioTag = scenario !== 'improved' ? ` [scenario=${scenario}]` : ''
    console.log(`DSH Agent RSI — Offline Experiment${opts.quick ? ' (QUICK)' : ''}${scenarioTag} (simulated model, real SQLite DB)`)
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
    MINISHOP_DB_SHA256: envInfo.db.sha256,
    DSH_DEMO_OFFLINE_SCENARIO: scenario,
    ...(!process.env.DSH_RSI_QUOTA_REGISTRY && { DSH_RSI_QUOTA_REGISTRY: join(runDir, 'quota-registry.json') }),
    ...(!opts.stopOnPerfect && { DSH_DEMO_STOP_ON_PERFECT: '0' })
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
    recordBudget: createRecordBudget(),
    archiveDir,
    model: null
  })

  const summary = summarizeRun({
    mode: 'offline',
    runId,
    runDir,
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
    models: extractObservedModels({ archiveDir, requestedModel: 'minishop-sim-v1' }),
    extraMeta: { scenario }
  })
  writeDemoReports(summary, {
    mdPath: join(reportsDir, 'demo-summary.md'),
    htmlPath: join(reportsDir, 'demo-summary.html')
  })
  writeFileSync(join(runDir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8')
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

  const minCallsForRecordAndOneCandidate =
    (tasks.search.length + tasks.validation.length) * (1 + 2 * repeats) * 1
  if (!opts.resume && opts.maxTotalModelCalls !== undefined && opts.maxTotalModelCalls < minCallsForRecordAndOneCandidate) {
    throw new Error(
      `--max-total-model-calls ${opts.maxTotalModelCalls} is too small to record baseline + evaluate 1 candidate (need at least ~${minCallsForRecordAndOneCandidate} calls). Try \`--quick\` or raise the limit.`
    )
  }

  const { runId, runDir } = allocateRunDir(mode, opts)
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
  writeLatestRunPointer(mode, runId, runDir)

  const project = opts.quick ? `minishop-${effectiveMode}-quick` : `minishop-${effectiveMode}`
  const model = effectiveModelName(opts)
  const rateOpts = { customInputPer1M: opts.inputPricePer1M, customOutputPer1M: opts.outputPricePer1M }
  const recordBudget = createRecordBudget()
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
    ...(opts.proposerCmd && { DSH_DEMO_PROPOSER_CMD: opts.proposerCmd }),
    ...(!opts.stopOnPerfect && { DSH_DEMO_STOP_ON_PERFECT: '0' })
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
    recordBudget.usageMissingCounts = restored.usageMissingCounts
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

  const canarySource = tpl.canary ?? (effectiveMode === 'autonomous' ? loadTemplate('autonomous').canary : loadTemplate('minimal').canary)
  const searchIdSet = new Set(tasks.search.map(t => t.id))
  const validCanaryIds = Array.isArray(canarySource?.tasks)
    ? canarySource.tasks.filter(id => searchIdSet.has(id))
    : []
  const previewCanary = validCanaryIds.length > 0 && validCanaryIds.length < tasks.search.length
    ? { tasks: validCanaryIds, repeats: Math.min(canarySource.repeats ?? 1, repeats) }
    : null
  const candidateReqs = computeCandidateReplayRequirements({
    repeats,
    tasks: tasks.search.map(t => ({ id: t.id, maxSteps })),
    ...(previewCanary && { canary: previewCanary }),
    validation: { repeats, tasks: tasks.validation.map(t => ({ id: t.id, maxSteps })) }
  }, { repeats, maxSteps })

  const computeReplayCap = (usedModelCalls) => {
    if (opts.maxTotalModelCalls === undefined) return null
    const remainingCalls = opts.maxTotalModelCalls - usedModelCalls
    if (remainingCalls < candidateReqs.requiredModelCalls) return 0
    return candidateReqs.requiredReplayCalls + candidateReqs.holdoutReserve +
      Math.floor((remainingCalls - candidateReqs.requiredModelCalls) / candidateReqs.maxCallsPerReplay)
  }

  let remainingReplayCallsCap = computeReplayCap(recordBudget.modelCalls)
  if (remainingReplayCallsCap !== null) {
    const remainingCalls = opts.maxTotalModelCalls - recordBudget.modelCalls
    if (remainingReplayCallsCap < candidateReqs.requiredReplayCalls) {
      throw new Error(
        `Budget guard stopped before orchestrator search: recorded ${recordBudget.modelCalls} call(s), leaving ${remainingCalls} call(s) (need >= ${candidateReqs.requiredModelCalls} calls for ${candidateReqs.requiredReplayCalls} replay call(s) for 1 candidate). Raise --max-total-model-calls or use --quick.`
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
  const { state, guardTriggered: orchGuardTriggered, guardReason: orchGuardReason } = await runBudgetedOrchestratorLoop({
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
    const anyAdmitted = (state.candidates ?? []).some(c => c.id !== 'seed' && c.status === 'admitted')
    logDetail(
      opts.json,
      anyAdmitted
        ? 'Seed retained over admitted candidate(s); skipping Holdout recording.'
        : 'No non-seed candidate admitted; skipping Holdout recording to save model cost.'
    )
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
    runId,
    runDir,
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
  writeFileSync(join(runDir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8')
  writeFileSync(LATEST_PATH, JSON.stringify(summary, null, 2) + '\n', 'utf8')

  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2))
  } else {
    const fmtM = (n, src) => n ? (src === 'inferred' ? `${n} (inferred)` : n) : 'unknown'
    logDetail(false, `Verdict: ${summary.outcome.overall} — ${summary.headline}`)
    logDetail(false, `Models: record=${fmtM(models.record, models.recordSource)}, evaluate=${fmtM(models.evaluate, models.evaluateSource)} (${models.aligned === true ? 'aligned' : models.aligned === false ? 'MISMATCH' : 'unknown'})`)
    logDetail(false, `DB integrity: verified (${dbIntegrity.initialSha256.slice(0, 12)})`)
    logDetail(false, `Report: ${join(reportsDir, 'demo-summary.html')}`)
  }
}

function createProgressTailer(filePath, { quiet = false } = {}) {
  let offset = 0
  if (!quiet && filePath) {
    try {
      if (existsSync(filePath)) offset = statSync(filePath).size
    } catch {
      offset = 0
    }
  }
  const flush = (flushPartial = false) => {
    if (quiet || !filePath || !existsSync(filePath)) return
    let fd = null
    try {
      const size = statSync(filePath).size
      if (size < offset) offset = 0
      if (size <= offset) return
      fd = openSync(filePath, 'r')
      const chunk = Buffer.allocUnsafe(size - offset)
      const bytesRead = readSync(fd, chunk, 0, chunk.length, offset)
      if (bytesRead > 0) {
        const sub = chunk.subarray(0, bytesRead)
        const emitLen = flushPartial ? bytesRead : sub.lastIndexOf(0x0a) + 1
        if (emitLen > 0) {
          offset += emitLen
          process.stderr.write(sub.subarray(0, emitLen))
        }
      }
    } catch {
      // Progress tailing is best-effort and must never abort the campaign.
    } finally {
      if (fd !== null) {
        try { closeSync(fd) } catch { /* ignore */ }
      }
    }
  }
  return {
    flush,
    async run(fn) {
      if (quiet || !filePath) return await fn()
      const timer = setInterval(() => flush(false), 100)
      timer.unref?.()
      try {
        return await fn()
      } finally {
        clearInterval(timer)
        flush(true)
      }
    }
  }
}

export async function runBudgetedOrchestratorLoop({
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
  replayTimeoutMs = null,
  progressTailer = null,
  toolEnv = {}
}) {
  const invokeOrch = (inputPayload) => {
    const exec = () => spawnJsonToolAsync(orchestratorBin, ['--json'], {
      cwd: DEMO_ROOT,
      input: JSON.stringify(inputPayload),
      env: toolEnv
    })
    return progressTailer ? progressTailer.run(exec) : exec()
  }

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
    await invokeOrch({
      action: 'run',
      config: campaignPath,
      archive: archiveDir,
      ...(initialResume && { resume: true }),
      ...(replayTimeoutMs !== null && { replayTimeoutMs })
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
  const req = existsSync(campaignPath)
    ? computeCandidateReplayRequirements(campaignPath, { repeats, maxSteps })
    : computeCandidateReplayRequirements(null, { repeats, maxSteps })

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
    const remainingCalls = maxTotalModelCalls !== null
      ? maxTotalModelCalls - pre.mid.totalModelCalls
      : null
    if (remainingCalls !== null && remainingCalls < req.requiredModelCalls) {
      guardTriggered = true
      guardReason = `Budget guard stopped before candidate ${cap}/${targetMaxCandidates}: remaining model calls (${remainingCalls}) below worst-case requirement (${req.requiredModelCalls} calls for ${req.requiredReplayCalls} replay call(s)).`
      break
    }
    const remainingReplayCap = remainingCalls !== null
      ? req.requiredReplayCalls + req.holdoutReserve + Math.floor((remainingCalls - req.requiredModelCalls) / req.maxCallsPerReplay)
      : null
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

    await invokeOrch({
      action: 'run',
      config: campaignPath,
      archive: archiveDir,
      ...(resume && { resume: true }),
      ...(replayTimeoutMs !== null && { replayTimeoutMs })
    })
    resume = true
    state = JSON.parse(readFileSync(join(archiveDir, 'state.json'), 'utf8'))

    const post = checkBudget(`after candidate ${state.budgetUsed?.candidates ?? cap}/${targetMaxCandidates}`)
    if (post.triggered) {
      guardTriggered = true
      guardReason = post.reason
      break
    }
    const stoppedByReplayCap =
      state.stopReason === 'budget_exhausted' && (
        state.budgetExhaustedDimension === 'maxReplayCalls' ||
        (
          !state.budgetExhaustedDimension &&
          (state.budgetUsed?.candidates ?? 0) < cap &&
          (state.budgetUsed?.replayCalls ?? 0) + req.requiredReplayCalls + req.holdoutReserve > (updatedCfg.budget?.maxReplayCalls ?? maxReplayCalls ?? Infinity)
        )
      )
    if (stoppedByReplayCap) {
      if (effectiveReplayCap !== null && maxReplayCalls !== null && (updatedCfg.budget?.maxReplayCalls ?? maxReplayCalls) < maxReplayCalls) {
        guardTriggered = true
        guardReason = `Budget guard stopped before candidate ${cap + 1}/${targetMaxCandidates}: model-call cap tightened maxReplayCalls to ${updatedCfg.budget.maxReplayCalls} (below base ${maxReplayCalls}).`
      }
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

async function runTerminalBench(mode, opts) {
  if (opts.account) {
    throw new Error(
      'Terminal-Bench refuses --account mode to avoid mounting host ~/.dsh credentials into containers. ' +
      'Provide an API key env var (e.g. DEEPSEEK_API_KEY) or a trusted --base-url inference proxy.'
    )
  }
  ensureCostCapValid({ ...opts, model: opts.model || 'deepseek-flash' })

  const presetName = opts.preset || 'smoke'
  if (opts.dryRun || !opts.live) {
    const plan = {
      ...buildTbenchDryRunPlan({ mode, presetName, opts }),
      previewOnly: true,
      liveRequested: false
    }
    console.log(opts.json ? JSON.stringify(plan, null, 2) : formatTbenchDryRunText(plan))
    return
  }

  const isAutonomous = mode === 'tbench-autonomous'
  if (isAutonomous && !opts.proposerCmd && !process.env.DSH_DEMO_PROPOSER_CMD) {
    throw new Error('tbench-autonomous mode requires an external optimizer command via `--proposer-cmd "<cmd>"` or `DSH_DEMO_PROPOSER_CMD`.')
  }

  const effectiveTasksDir = opts.tasksDir
    ? resolve(opts.tasksDir)
    : join(resolveTbenchVaultDir(), 'tasks')
  const inspected = inspectTbenchTasksDir({ tasksDir: effectiveTasksDir, presetName, requireExactCommit: true })
  if (!inspected.ready) {
    const fetchHint = presetName !== 'smoke' ? `npm run tbench:fetch -- --preset ${presetName}` : 'npm run tbench:fetch'
    throw new Error(
      `Terminal-Bench tasks for preset "${presetName}" are not ready at "${effectiveTasksDir}". Run \`${fetchHint}\` first.`
    )
  }

  const customHarborBin = opts.harborBin || process.env.DSH_TBENCH_HARBOR_BIN
  if (!customHarborBin) {
    const doctor = await runDoctor({
      dataset: 'terminal-bench',
      preset: presetName,
      tasksDir: inspected.tasksDir,
      apiKeyName: opts.apiKeyName ?? process.env.DSH_TBENCH_API_KEY_NAME ?? null
    })
    const tbMode = doctor.terminalBench?.modes?.[mode]
    if (!tbMode?.runtimeAvailable) {
      throw new Error(
        `Terminal-Bench "${mode}" requires Docker, Harbor CLI (or uvx), and fetched v4.1.0 tasks. Run \`npm run tbench:doctor\` for details.`
      )
    }
    if (!tbMode?.providerConfigured && !opts.baseUrl) {
      throw new Error(
        `Terminal-Bench "${mode}" requires an API key env var (e.g. DEEPSEEK_API_KEY) or --base-url trusted proxy.`
      )
    }
  }

  ensureDemoRootMarker(resolveRuntimeRoot())
  const bins = resolveCoreBins()
  const { manifest, preset, search, validation, holdout } = getTbenchPreset(presetName)
  const tpl = loadTbenchTemplate(mode)
  const repeats = opts.repeats ?? tpl.repeats ?? 1
  const maxSteps = opts.maxSteps ?? tpl.maxSteps ?? preset.defaultMaxSteps ?? 30
  const agentTimeoutSec = opts.agentTimeoutSec ?? preset.defaultAgentTimeoutSec ?? 900
  const maxVerifierSec = Math.max(...[...search, ...validation, ...holdout].map(t => t.verifierTimeoutSec ?? 600))
  // Orchestrator runs both baseline and candidate arms per replay compare call;
  // keep +660s per arm strictly above harbor-replay's +600s child procTimeoutMs buffer.
  const replayTimeoutMs = Math.max(1_800_000, (agentTimeoutSec + maxVerifierSec + 660) * 2 * repeats * 1000)

  const { runId, runDir } = allocateRunDir(mode, opts)
  const archiveDir = join(runDir, 'archive')
  const reportsDir = join(runDir, 'reports')
  const publicSearchTasksDir = join(runDir, 'public-search-tasks')
  const proposerUsagePath = join(runDir, 'proposer-usage.jsonl')
  const campaignPath = join(runDir, 'campaign.yaml')
  const holdoutPath = join(runDir, 'holdout.yaml')

  if (!opts.resume && existsSync(runDir)) {
    chmodTreeWritable(runDir)
    rmSync(runDir, { recursive: true, force: true })
  }
  mkdirSync(reportsDir, { recursive: true })
  writeLatestRunPointer(mode, runId, runDir)

  if (!opts.json) {
    console.log(`DSH Agent RSI — Terminal-Bench ${manifest.tag} (${mode.toUpperCase()}, executionMode=${EXECUTION_MODE})`)
  }
  logStep(opts.json, 1, 4, 'Projecting Search-only instructions (Vault/Verifier/Holdout isolated)')
  projectSearchInstructions({ tasksDir: inspected.tasksDir, searchTasks: search, outDir: publicSearchTasksDir })
  logDetail(opts.json, `Dataset: ${manifest.dataset}@${manifest.tag} (${manifest.commit.slice(0, 12)}), preset=${presetName}`)
  logDetail(opts.json, `Splits: ${search.length} search / ${validation.length} validation / ${holdout.length} holdout (0 record arms)`)

  const model = opts.model || 'deepseek-flash'
  const rateOpts = { customInputPer1M: opts.inputPricePer1M, customOutputPer1M: opts.outputPricePer1M }
  const dshVersion = opts.dshVersion || manifest.defaultDshVersion
  const envBackend = opts.envBackend || 'docker'

  const progressFile = join(runDir, 'tbench-progress.log')
  const quietProgress = process.env.DSH_TBENCH_QUIET === '1' || process.env.DSH_TBENCH_QUIET === 'true'
  const progressTailer = createProgressTailer(progressFile, { quiet: quietProgress })

  const toolEnv = {
    DSH_REPLAY_BIN: process.env.DSH_TBENCH_REPLAY_BIN || HARBOR_REPLAY_BIN,
    DSH_EVAL_BIN: bins.eval,
    DSH_READER_BIN: bins.reader,
    DSH_TBENCH_TASKS_DIR: inspected.tasksDir,
    DSH_TBENCH_MODEL: model,
    DSH_TBENCH_DSH_VERSION: dshVersion,
    DSH_TBENCH_AGENT_TIMEOUT_SEC: String(agentTimeoutSec),
    DSH_TBENCH_ENV: envBackend,
    DSH_TBENCH_PROGRESS_FILE: progressFile,
    ...(opts.provider && { DSH_TBENCH_PROVIDER: opts.provider }),
    ...(opts.reasoningEffort && { DSH_TBENCH_REASONING_EFFORT: opts.reasoningEffort }),
    ...(opts.skipInstall && { DSH_TBENCH_SKIP_INSTALL: '1' }),
    ...(opts.baseUrl && { DSH_TBENCH_BASE_URL: opts.baseUrl }),
    ...(opts.apiKeyName && { DSH_TBENCH_API_KEY_NAME: opts.apiKeyName }),
    ...(customHarborBin && { DSH_TBENCH_HARBOR_BIN: customHarborBin }),
    DSH_DEMO_PROPOSER_USAGE_FILE: proposerUsagePath,
    ...(opts.proposerCmd && { DSH_DEMO_PROPOSER_CMD: opts.proposerCmd }),
    ...(!opts.stopOnPerfect && { DSH_DEMO_STOP_ON_PERFECT: '0' })
  }

  const targetMaxCandidates = opts.maxCandidates ?? tpl.budget?.maxCandidates ?? (isAutonomous ? 2 : 1)
  const targetMaxRounds = opts.maxRounds ?? tpl.budget?.maxRounds ?? (isAutonomous ? 2 : 1)
  const minPresetReplayCalls = (search.length + validation.length) * targetMaxCandidates + holdout.length
  const baseMaxReplayCalls = opts.maxReplayCalls ?? Math.max(tpl.budget?.maxReplayCalls ?? 10, minPresetReplayCalls)
  const hasBudgetGuard = opts.maxTotalModelCalls !== undefined || opts.maxCostUsd !== undefined
  const stepPerCandidate = hasBudgetGuard
  const allowOnePerRoundOverride = stepPerCandidate && !isAutonomous && opts.maxRounds === undefined
  const effectiveMaxRounds = allowOnePerRoundOverride ? Math.max(targetMaxRounds, targetMaxCandidates) : targetMaxRounds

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
      { remainingReplayCallsCap: null, baseMaxReplayCalls }
    )
  } else {
    buildTbenchCampaignConfig({
      mode,
      presetName,
      outPath: campaignPath,
      publicSearchTasksDir,
      options: { ...opts, model },
      ...(stepPerCandidate && {
        maxCandidatesOverride: 1,
        ...(allowOnePerRoundOverride && {
          maxProposalsPerRoundOverride: 1,
          maxRoundsOverride: effectiveMaxRounds
        })
      })
    })
  }

  logStep(opts.json, 2, 4, 'Evaluating candidates via Harbor Fresh-Episode Docker (Search + Validation)')
  const recordBudget = createRecordBudget()
  const { state, guardTriggered: orchGuardTriggered, guardReason: orchGuardReason } = await runBudgetedOrchestratorLoop({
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
    replayTimeoutMs,
    progressTailer,
    toolEnv
  })
  let guardTriggered = orchGuardTriggered
  let guardReason = orchGuardReason

  if (state.status === 'error') {
    throw new Error(`Orchestrator Terminal-Bench campaign ended in error (stopReason=${state.stopReason}). Inspect ${join(archiveDir, 'events.jsonl')}.`)
  }

  let holdoutVerification = null
  const bestId = state.bestCandidateId
  logStep(opts.json, 3, 4, 'Checking candidate admission & Holdout verification (Fresh Episode)')
  if (bestId && bestId !== 'seed') {
    const midBudget = computeCombinedBudgetSummary({ recordBudget, archiveDir, proposerUsagePath, model, rateOpts })
    const holdoutCallsNeed = holdout.length * 2 * repeats * maxSteps
    if (!guardTriggered && opts.maxTotalModelCalls !== undefined && midBudget.totalModelCalls + holdoutCallsNeed > opts.maxTotalModelCalls) {
      guardTriggered = true
      guardReason = `Skipping Holdout: ${midBudget.totalModelCalls} + up to ${holdoutCallsNeed} exceeds --max-total-model-calls ${opts.maxTotalModelCalls}.`
    } else if (!guardTriggered && opts.maxCostUsd !== undefined && ((midBudget.costKnown && midBudget.estimatedCostUsd >= opts.maxCostUsd) || (typeof midBudget.knownCostUsd === 'number' && midBudget.knownCostUsd >= opts.maxCostUsd))) {
      guardTriggered = true
      guardReason = `Skipping Holdout: spend already reached --max-cost-usd $${opts.maxCostUsd}.`
    }

    if (guardTriggered) {
      logDetail(opts.json, guardReason)
    } else {
      buildTbenchHoldoutConfig({
        project: `${tpl.project}-${presetName}`,
        presetName,
        outPath: holdoutPath,
        templateMode: mode,
        options: { ...opts, model }
      })
      await progressTailer.run(() => spawnJsonToolAsync(bins.orchestrator, ['--json'], {
        cwd: DEMO_ROOT,
        input: JSON.stringify({
          action: 'verify',
          archive: archiveDir,
          holdout: holdoutPath,
          candidate: bestId,
          replayTimeoutMs
        }),
        env: toolEnv
      }))
      const vp = join(archiveDir, 'holdout', bestId, 'verification.json')
      if (existsSync(vp)) {
        holdoutVerification = JSON.parse(readFileSync(vp, 'utf8'))
      }
    }
  } else {
    logDetail(opts.json, 'No non-seed candidate selected; skipping Holdout verification.')
  }

  logStep(opts.json, 4, 4, 'Writing reports & provenance summary')
  const failureCategories = extractFailureCategoriesFromArchive(archiveDir, search, 'tbench-reward')
  const budgetSummary = {
    ...computeCombinedBudgetSummary({ recordBudget, archiveDir, proposerUsagePath, model, rateOpts }),
    guardTriggered,
    guardReason
  }
  const models = extractObservedModels({
    recordList: [],
    archiveDir,
    requestedModel: model,
    requestedProvider: opts.provider ?? null,
    account: false,
    executionMode: EXECUTION_MODE
  })

  const summary = summarizeRun({
    mode,
    runId,
    runDir,
    quick: false,
    simulated: false,
    seed: null,
    tasks: { search, validation, holdout, all: [...search, ...validation, ...holdout] },
    state,
    holdoutVerification,
    failureCategories,
    archiveDir,
    reportsDir,
    dbIntegrity: null,
    budgetSummary,
    models,
    extraMeta: {
      dataset: manifest.dataset,
      datasetVersion: manifest.version,
      datasetTag: manifest.tag,
      datasetCommit: manifest.commit,
      preset: presetName,
      executionMode: EXECUTION_MODE,
      environmentBackend: envBackend === 'docker' ? 'harbor-docker' : `harbor-${envBackend}`,
      dshVersion,
      effectiveLimits: { maxSteps, agentTimeoutSec, repeats },
      contaminationDisclosure: manifest.contaminationDisclosure
    }
  })

  writeDemoReports(summary, {
    mdPath: join(reportsDir, 'demo-summary.md'),
    htmlPath: join(reportsDir, 'demo-summary.html')
  })
  writeFileSync(join(runDir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8')
  writeFileSync(LATEST_PATH, JSON.stringify(summary, null, 2) + '\n', 'utf8')

  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2))
  } else {
    logDetail(false, `Verdict: ${summary.outcome.overall} — ${summary.headline}`)
    logDetail(false, `Execution: ${summary.executionMode} (${summary.environmentBackend}) | Dataset: ${summary.dataset}@${summary.datasetTag}`)
    logDetail(false, `Report: ${join(reportsDir, 'demo-summary.html')}`)
  }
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
  const fmtM = (n, src) => n ? (src === 'inferred' ? `${n} (inferred)` : n) : 'unknown'
  console.log(`DSH Agent RSI Demo — Latest Report (${summary.mode.toUpperCase()}${summary.quick ? ' / QUICK' : ''})`)
  if (summary.runId) console.log(`  Run ID     : ${summary.runId}`)
  if (summary.scenario) console.log(`  Scenario   : ${summary.scenario}`)
  if (summary.dataset) console.log(`  Dataset    : ${summary.dataset}${summary.datasetTag ? `@${summary.datasetTag}` : ''} (${summary.executionMode ?? 'checkpoint_fork'})`)
  console.log(`  Verdict    : ${summary.outcome?.overall ?? 'inconclusive'}`)
  console.log(`  Search     : ${summary.outcome?.search ?? 'inconclusive'}`)
  if (summary.outcome?.validation) console.log(`  Validation : ${summary.outcome.validation}`)
  console.log(`  Holdout    : ${summary.outcome?.holdout ?? (summary.holdout ? summary.holdout.status : 'skipped')}`)
  console.log(`  Headline   : ${summary.headline}`)
  console.log(`  Best       : ${summary.bestCandidateId ?? 'none'}`)
  if (summary.models) {
    if (summary.models.recordSource === 'not_applicable') {
      console.log(`  Models     : eval=${fmtM(summary.models.evaluate, summary.models.evaluateSource)} (fresh_episode)`)
    } else {
      console.log(`  Models     : record=${fmtM(summary.models.record, summary.models.recordSource)} | eval=${fmtM(summary.models.evaluate, summary.models.evaluateSource)} (${summary.models.aligned === true ? 'aligned' : summary.models.aligned === false ? 'MISMATCH' : 'unknown'})`)
    }
  }
  if (summary.dataset !== 'terminal-bench') {
    console.log(`  DB Hash    : ${summary.dbIntegrity?.verified ? 'verified' : 'unknown'}`)
  }
  console.log('  Files      :')
  for (const f of summary.reportFiles ?? []) {
    console.log(`    - ${f}`)
  }
}

const EXPORT_METADATA_FILES = [
  'campaign.yaml',
  'holdout.yaml',
  'search-analysis.json',
  'search-records.json',
  'validation-records.json',
  'sessions.json',
  'proposer-usage.jsonl',
  'tbench-progress.log'
]

function runExport(opts) {
  if (!opts.out) {
    throw new Error('export requires --out <DIR>.')
  }
  const outDir = resolve(opts.out)
  if (existsSync(outDir) && readdirSync(outDir).length > 0 && !opts.force) {
    throw new Error(`Refusing to export into non-empty directory "${outDir}". Pass --force to overwrite.`)
  }

  let sourceRunDir = null
  let sourceSummary = null
  if (opts.runId) {
    if (!opts.mode) {
      throw new Error('export with --run-id also requires --mode <offline|quick|minimal|autonomous|tbench-smoke|tbench-autonomous>.')
    }
    sourceRunDir = runDirFor(opts.mode, validateRunId(opts.runId))
    if (!existsSync(sourceRunDir)) {
      throw new Error(`Run directory not found: ${sourceRunDir}`)
    }
    const perRunSummary = join(sourceRunDir, 'summary.json')
    if (existsSync(perRunSummary)) {
      sourceSummary = JSON.parse(readFileSync(perRunSummary, 'utf8'))
    }
  } else if (opts.mode) {
    const resolved = resolveLatestRunDir(opts.mode)
    if (!resolved) {
      throw new Error(`No runs found for mode "${opts.mode}".`)
    }
    sourceRunDir = resolved.runDir
    const perRunSummary = join(sourceRunDir, 'summary.json')
    if (existsSync(perRunSummary)) {
      sourceSummary = JSON.parse(readFileSync(perRunSummary, 'utf8'))
    }
  } else {
    if (!existsSync(LATEST_PATH)) {
      throw new Error('No experiment report found to export. Run `npm run offline` (or pass --mode / --run-id) first.')
    }
    sourceSummary = JSON.parse(readFileSync(LATEST_PATH, 'utf8'))
    sourceRunDir = sourceSummary.runDir || (sourceSummary.archiveDir ? resolve(sourceSummary.archiveDir, '..') : null)
  }

  if (!sourceRunDir || !existsSync(sourceRunDir)) {
    throw new Error(`Source run directory not found: ${String(sourceRunDir)}`)
  }

  const srcReports = join(sourceRunDir, 'reports')
  const srcArchive = join(sourceRunDir, 'archive')
  const absSource = resolve(sourceRunDir)
  const relOutFromSrc = relative(absSource, outDir)
  const relSrcFromOut = relative(outDir, absSource)
  const overlaps = (p) => p === '' || (!p.startsWith('..') && !isAbsolute(p))
  if (overlaps(relOutFromSrc) || overlaps(relSrcFromOut)) {
    throw new Error(`Refusing to export: --out "${outDir}" overlaps source run directory "${absSource}".`)
  }
  if (!existsSync(join(srcArchive, 'state.json')) && sourceSummary === null) {
    throw new Error(`Refusing to export empty/incomplete run directory "${absSource}" (missing archive/state.json and summary.json).`)
  }
  mkdirSync(outDir, { recursive: true })

  const copied = []
  if (existsSync(srcReports)) {
    cpSync(srcReports, join(outDir, 'reports'), { recursive: true, force: true })
    copied.push('reports')
  }
  if (existsSync(srcArchive)) {
    const archiveWt = join(srcArchive, 'wt')
    cpSync(srcArchive, join(outDir, 'archive'), {
      recursive: true,
      force: true,
      filter: src => src !== archiveWt && !src.startsWith(`${archiveWt}/`) && !src.startsWith(`${archiveWt}\\`)
    })
    copied.push('archive')
  }
  for (const fileName of EXPORT_METADATA_FILES) {
    const src = join(sourceRunDir, fileName)
    if (existsSync(src)) {
      cpSync(src, join(outDir, fileName), { force: true })
      copied.push(fileName)
    }
  }

  const portableReportFiles = []
  if (sourceSummary?.reportFiles?.length) {
    for (const f of sourceSummary.reportFiles) {
      const relFromRun = relative(sourceRunDir, f).replaceAll('\\', '/')
      if (relFromRun && !relFromRun.startsWith('..')) {
        portableReportFiles.push(relFromRun)
      }
    }
  } else {
    for (const rel of ['reports/demo-summary.html', 'reports/demo-summary.md', 'archive/summary.md']) {
      if (existsSync(join(outDir, rel))) portableReportFiles.push(rel)
    }
  }

  let portableHoldout = sourceSummary?.holdout ?? null
  if (portableHoldout?.reportPath) {
    const absHoldout = isAbsolute(portableHoldout.reportPath)
      ? portableHoldout.reportPath
      : resolve(srcArchive, portableHoldout.reportPath.replaceAll('\\', '/'))
    const relHoldout = relative(sourceRunDir, absHoldout).replaceAll('\\', '/')
    if (relHoldout && !relHoldout.startsWith('..') && !isAbsolute(relHoldout)) {
      portableHoldout = { ...portableHoldout, reportPath: relHoldout }
    }
  }

  const portableSummary = {
    ...(sourceSummary ?? {}),
    ...(portableHoldout && { holdout: portableHoldout }),
    runDir: '.',
    reportsDir: 'reports',
    archiveDir: 'archive',
    reportFiles: portableReportFiles,
    relativeReportFiles: portableReportFiles.map(p => p.startsWith('reports/') ? p.slice('reports/'.length) : `../${p}`),
    exportedAt: new Date().toISOString()
  }
  writeFileSync(join(outDir, 'summary.json'), JSON.stringify(portableSummary, null, 2) + '\n', 'utf8')
  copied.push('summary.json')

  const result = {
    outDir,
    runId: sourceSummary?.runId ?? opts.runId ?? null,
    mode: sourceSummary?.mode ?? opts.mode ?? null,
    copied,
    reportFiles: portableReportFiles
  }
  if (opts.json) {
    console.log(JSON.stringify(result, null, 2))
  } else {
    console.log(`Exported run${result.runId ? ` ${result.runId}` : ''} to ${outDir}`)
    console.log(`  Items: ${copied.join(', ')}`)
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
      if (opts.dataset === 'terminal-bench') {
        await runTerminalBench(opts.cmd === 'autonomous' ? 'tbench-autonomous' : 'tbench-smoke', opts)
      } else {
        await runLive(opts.cmd, opts)
      }
    } else if (opts.cmd === 'tbench-smoke' || opts.cmd === 'tbench-quick' || opts.cmd === 'tbench-autonomous') {
      await runTerminalBench(opts.cmd === 'tbench-autonomous' ? 'tbench-autonomous' : 'tbench-smoke', opts)
    } else if (opts.cmd === 'tbench-fetch') {
      const res = fetchTbenchDataset({
        presetName: opts.preset || 'smoke',
        tasksDir: opts.tasksDir ?? null,
        force: opts.force
      })
      console.log(opts.json ? JSON.stringify(res, null, 2) : `Fetched Terminal-Bench ${res.tag} (${res.verifiedCount}/${res.taskCount} tasks) into ${res.tasksDir}`)
    } else if (opts.cmd === 'report') {
      runReport(opts)
    } else if (opts.cmd === 'export') {
      runExport(opts)
    } else if (opts.cmd === 'doctor') {
      const report = await runDoctor({
        verifyAuth: opts.verifyAuth,
        dataset: opts.verifyOracle ? 'terminal-bench' : opts.dataset,
        preset: opts.preset,
        tasksDir: opts.tasksDir ?? null,
        apiKeyName: opts.apiKeyName ?? process.env.DSH_TBENCH_API_KEY_NAME ?? null,
        verifyOracle: opts.verifyOracle,
        oracleTasks: opts.oracleTask ? [opts.oracleTask] : null
      })
      console.log(opts.json ? JSON.stringify(report, null, 2) : formatDoctorText(report))
      const ok = (opts.dataset === 'terminal-bench' || opts.verifyOracle)
        ? (opts.verifyOracle
            ? Boolean(report.terminalBench?.oracleCheck?.ok)
            : Boolean(report.terminalBench?.modes?.['tbench-smoke']?.runtimeAvailable))
        : Boolean(report.readiness.offline)
      process.exit(ok ? 0 : 1)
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
