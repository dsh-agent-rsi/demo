#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { formatDoctorText, runDoctor } from './doctor.mjs'
import { resetDemo } from './reset.mjs'
import {
  analyzeSearchRecords,
  buildHoldoutConfig,
  buildLiveCampaignConfig,
  loadTasks,
  recordTasks,
  saveSessionsManifest,
  spawnJsonTool,
  updateCampaignBudget
} from './lib/campaign-builder.mjs'
import {
  CAMPAIGNS_DIR,
  DEMO_ROOT,
  LATEST_PATH,
  MOCK_REPLAY_BIN,
  isDirectRun,
  resolveCoreBins,
  runDirFor
} from './lib/paths.mjs'
import { writeDemoReports } from './lib/progress.mjs'
import { chmodTreeWritable, prepareEnvironment } from './lib/workspace.mjs'

const HELP = `dsh-demo (dsh-rsi-demo) 0.1.0
Interactive Agent Harness RSI demo on MiniShop SQLite.

Usage:
  dsh-demo <command> [options]

Commands:
  offline      Zero-cost toolchain verification (simulated model over real SQLite DB)
  minimal      Minimal live RSI experiment using built-in proposer (requires dsh)
  autonomous   Autonomous live RSI experiment using external CLI proposer
  report       Show paths and summary of the most recent experiment run
  doctor       Check Node.js, node:sqlite, git, @dsh-agent-rsi CLIs, and optional dsh
  reset        Safely remove generated .demo/ artifacts

Options:
  --provider <NAME>         Model provider override for live runs
  --model <NAME>            Model override for live runs
  --reasoning-effort <LVL>  Reasoning effort override for live runs
  --account                 Use saved DSH account (deepseek-flash)
  --repeats <N>             Repeats per task (1-20, default: 1)
  --max-steps <N>           Max root steps per replay arm
  --max-rounds <N>          Max proposer rounds
  --max-candidates <N>      Max candidate evaluations
  --proposer-cmd <CMD>      External optimizer CLI command (autonomous mode)
  --resume                  Resume an existing campaign archive
  --json                    Emit machine-readable JSON summary
  --help, -h                Show this help text`

function parseArgs(argv) {
  const args = [...argv]
  const rawCmd = args.shift() || 'help'
  const cmd = (rawCmd === '--help' || rawCmd === '-h') ? 'help' : rawCmd
  const opts = { cmd, json: false, account: false, resume: false }
  const valueFlags = {
    '--provider': 'provider',
    '--model': 'model',
    '--reasoning-effort': 'reasoningEffort',
    '--repeats': 'repeats',
    '--max-steps': 'maxSteps',
    '--max-rounds': 'maxRounds',
    '--max-candidates': 'maxCandidates',
    '--max-replay-calls': 'maxReplayCalls',
    '--proposer-cmd': 'proposerCmd'
  }
  const intKeys = new Set(['repeats', 'maxSteps', 'maxRounds', 'maxCandidates', 'maxReplayCalls'])

  while (args.length) {
    const tok = args.shift()
    if (tok === '--json') opts.json = true
    else if (tok === '--account') opts.account = true
    else if (tok === '--resume') opts.resume = true
    else if (tok === '--help' || tok === '-h') opts.cmd = 'help'
    else if (Object.hasOwn(valueFlags, tok)) {
      if (!args.length) throw new Error(`Missing value for ${tok}`)
      const key = valueFlags[tok]
      const raw = args.shift()
      if (intKeys.has(key)) {
        const n = Number(raw)
        if (!Number.isSafeInteger(n) || n < 1) throw new Error(`Invalid integer for ${tok}: ${raw}`)
        opts[key] = n
      } else {
        opts[key] = raw
      }
    } else {
      throw new Error(`Unknown option: ${tok}`)
    }
  }
  return opts
}

function logStep(jsonMode, step, total, title) {
  if (!jsonMode) console.log(`\n[${step}/${total}] ${title}`)
}

function logDetail(jsonMode, line) {
  if (!jsonMode) console.log(`  ${line}`)
}

function extractFailureCategoriesFromArchive(archiveDir, searchTasks) {
  const categories = {}
  // Collect failures from the first non-seed candidate's baseline arm on Search tasks.
  const candDir = join(archiveDir, 'candidates')
  if (!existsSync(candDir)) return categories
  const statePath = join(archiveDir, 'state.json')
  if (!existsSync(statePath)) return categories
  const state = JSON.parse(readFileSync(statePath, 'utf8'))
  const firstCand = state.candidates.find(c => c.id !== 'seed')
  if (!firstCand) return categories
  for (const task of searchTasks) {
    const p = join(candDir, firstCand.id, 'tasks', task.id, 'eval-compare.json')
    if (!existsSync(p)) continue
    try {
      const data = JSON.parse(readFileSync(p, 'utf8'))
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

function buildHeadline(state, holdout) {
  const bestId = state.bestCandidateId
  if (!bestId || bestId === 'seed') {
    const nonSeed = state.candidates.filter(c => c.id !== 'seed')
    if (nonSeed.length === 0) return 'No candidates were evaluated.'
    return 'No candidate beat the baseline under admission gates (all candidates rejected or inconclusive).'
  }
  const seed = state.candidates.find(c => c.id === 'seed')
  const best = state.candidates.find(c => c.id === bestId)
  const sp = seed?.metrics?.passRate
  const bp = best?.metrics?.passRate
  const delta = (typeof sp === 'number' && typeof bp === 'number')
    ? ` (${(sp * 100).toFixed(1)}% -> ${(bp * 100).toFixed(1)}% on Search)`
    : ''
  if (holdout?.status === 'admitted') {
    return `Admitted "${bestId}"${delta} and verified improvement on Fresh-Seed Holdout.`
  }
  if (holdout) {
    return `Admitted "${bestId}"${delta}; Holdout verification status: ${holdout.status}.`
  }
  return `Admitted "${bestId}"${delta}.`
}

function summarizeRun({ mode, simulated, seed, tasks, state, holdoutVerification, failureCategories, archiveDir, reportsDir }) {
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
    simulated,
    seed,
    finishedAt: new Date().toISOString(),
    stopReason: state.stopReason ?? 'completed',
    bestCandidateId: state.bestCandidateId ?? null,
    headline: buildHeadline(state, holdout),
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

function printSummaryProgress({ jsonMode, state, tasks, failureCategories, holdout, reportFiles }) {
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

  logStep(false, 4, 6, 'Proposing improvements')
  if (nonSeed.length === 0) {
    logDetail(false, 'No candidate proposals generated.')
  } else {
    for (const c of nonSeed) {
      logDetail(false, `${c.id}: ${c.hypothesis || 'proposed harness update'}`)
    }
  }

  logStep(false, 5, 6, 'Evaluating candidates')
  for (const c of nonSeed) {
    const valNote = c.validation?.metrics ? ` | Val: ${fmtCount(c.validation.metrics, tasks.validation.length)}` : ''
    logDetail(false, `${c.id}: Search ${fmtCount(c.metrics, searchCount)}${valNote} — ${c.status}`)
  }

  logStep(false, 6, 6, 'Holdout verification')
  if (holdout) {
    logDetail(false, `Baseline (Fresh Seed): ${fmtCount(holdout.baselineMetrics, holdoutCount)}`)
    logDetail(false, `Candidate (${holdout.candidateId}): ${fmtCount(holdout.candidateMetrics, holdoutCount)} — ${holdout.status}`)
  } else {
    logDetail(false, 'Skipped (no non-seed candidate admitted).')
  }
  logDetail(false, `Reports generated:`)
  for (const f of reportFiles.slice(0, 3)) {
    logDetail(false, `  - ${f}`)
  }
}

async function runOffline(opts) {
  const bins = resolveCoreBins()
  const tasks = loadTasks()
  const runDir = runDirFor('offline')
  const archiveDir = join(runDir, 'archive')
  const reportsDir = join(runDir, 'reports')
  const analysisPath = join(runDir, 'search-analysis.json')
  if (!opts.resume && existsSync(runDir)) {
    chmodTreeWritable(runDir)
    rmSync(runDir, { recursive: true, force: true })
  }
  mkdirSync(reportsDir, { recursive: true })

  if (!opts.json) console.log('DSH Agent RSI — Offline Experiment (simulated model, real SQLite DB)')
  logStep(opts.json, 1, 6, 'Preparing environment')
  const envInfo = prepareEnvironment({ seed: tasks.seed })
  logDetail(opts.json, `SQLite database generated (seed=${envInfo.db.seed}, sha256=${envInfo.db.sha256.slice(0, 12)})`)
  logDetail(opts.json, `Read-only policy verified (${envInfo.readOnly.orderCount} orders readable, DELETE blocked)`)
  logDetail(opts.json, `${tasks.all.length} tasks loaded (${tasks.search.length} search / ${tasks.validation.length} validation / ${tasks.holdout.length} holdout)`)

  const toolEnv = {
    DSH_REPLAY_BIN: MOCK_REPLAY_BIN,
    DSH_EVAL_BIN: bins.eval,
    DSH_READER_BIN: bins.reader,
    MINISHOP_DB: envInfo.db.path
  }

  const campaignPath = join(CAMPAIGNS_DIR, 'offline.yaml')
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

  const summary = summarizeRun({
    mode: 'offline',
    simulated: true,
    seed: tasks.seed,
    tasks,
    state,
    holdoutVerification,
    failureCategories,
    archiveDir,
    reportsDir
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
      reportFiles: summary.reportFiles
    })
  }
}

async function runLive(mode, opts) {
  const doctor = await runDoctor()
  if (!doctor.readiness.minimal) {
    const err = `Live mode "${mode}" requires Node.js >= 22, Git, @dsh-agent-rsi CLIs, and DeepSeek Harness (\`dsh\`). Run \`npm run doctor\` for details, or start with \`npm run offline\`.`
    if (opts.json) console.log(JSON.stringify({ error: { message: err } }))
    else console.error(err)
    process.exit(1)
  }
  if (mode === 'autonomous' && !opts.proposerCmd && !process.env.DSH_DEMO_PROPOSER_CMD) {
    const err = 'Autonomous mode requires an external optimizer command via `--proposer-cmd "<cmd>"` or `DSH_DEMO_PROPOSER_CMD`.'
    if (opts.json) console.log(JSON.stringify({ error: { message: err } }))
    else console.error(err)
    process.exit(1)
  }

  const bins = resolveCoreBins()
  const tasks = loadTasks()
  const runDir = runDirFor(mode)
  const archiveDir = join(runDir, 'archive')
  const reportsDir = join(runDir, 'reports')
  const sessionsPath = join(runDir, 'sessions.json')
  const analysisPath = join(runDir, 'search-analysis.json')
  const campaignPath = join(runDir, 'campaign.yaml')
  const holdoutPath = join(runDir, 'holdout.yaml')
  if (!opts.resume && existsSync(runDir)) {
    chmodTreeWritable(runDir)
    rmSync(runDir, { recursive: true, force: true })
  }
  mkdirSync(reportsDir, { recursive: true })

  const project = `minishop-${mode}`
  if (!opts.json) {
    console.log(`DSH Agent RSI — ${mode === 'minimal' ? 'Minimal' : 'Autonomous'} Experiment (live DSH execution)`)
  }
  logStep(opts.json, 1, 6, 'Preparing environment')
  const envInfo = prepareEnvironment({ seed: tasks.seed })
  logDetail(opts.json, `SQLite database generated (seed=${envInfo.db.seed}, read-only verified)`)
  logDetail(opts.json, `${tasks.all.length} tasks loaded (${tasks.search.length} search / ${tasks.validation.length} validation / ${tasks.holdout.length} holdout)`)

  const toolEnv = {
    DSH_REPLAY_BIN: bins.replay,
    DSH_EVAL_BIN: bins.eval,
    DSH_READER_BIN: bins.reader,
    MINISHOP_DB: envInfo.db.path,
    DSH_DEMO_SESSIONS_FILE: sessionsPath,
    DSH_DEMO_ANALYSIS_FILE: analysisPath,
    ...(opts.proposerCmd && { DSH_DEMO_PROPOSER_CMD: opts.proposerCmd })
  }

  let searchRecords
  let validationRecords
  if (opts.resume && existsSync(join(runDir, 'search-records.json')) && existsSync(join(runDir, 'validation-records.json'))) {
    searchRecords = JSON.parse(readFileSync(join(runDir, 'search-records.json'), 'utf8'))
    validationRecords = JSON.parse(readFileSync(join(runDir, 'validation-records.json'), 'utf8'))
  } else {
    logStep(opts.json, 2, 6, 'Recording baseline (Search + Validation)')
    searchRecords = recordTasks({ tasks: tasks.search, project, workspaceDir: envInfo.workspaceDir, account: opts.account, env: toolEnv })
    validationRecords = recordTasks({ tasks: tasks.validation, project, workspaceDir: envInfo.workspaceDir, account: opts.account, env: toolEnv })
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

  if (opts.resume && existsSync(campaignPath)) {
    updateCampaignBudget(campaignPath, opts)
  } else {
    buildLiveCampaignConfig({
      mode,
      searchRecords,
      validationRecords,
      outPath: campaignPath,
      options: opts
    })
  }

  logStep(opts.json, 4, 6, 'Proposing & evaluating candidates (Search + Validation)')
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
  let holdoutVerification = null
  const bestId = state.bestCandidateId
  logStep(opts.json, 5, 6, 'Checking candidate admission')
  if (bestId && bestId !== 'seed') {
    logDetail(opts.json, `Best admitted candidate: ${bestId}`)
    logStep(opts.json, 6, 6, 'Holdout verification (Fresh Seed)')
    const holdoutRecords = recordTasks({ tasks: tasks.holdout, project, workspaceDir: envInfo.workspaceDir, account: opts.account, env: toolEnv })
    saveSessionsManifest(sessionsPath, holdoutRecords)
    buildHoldoutConfig({ project, holdoutRecords, outPath: holdoutPath, templateMode: mode, options: opts })
    spawnJsonTool(bins.orchestrator, ['--json'], {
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
  } else {
    logDetail(opts.json, 'No non-seed candidate admitted; skipping Holdout recording to save model cost.')
    logStep(opts.json, 6, 6, 'Holdout verification')
    logDetail(opts.json, 'Skipped.')
  }

  const summary = summarizeRun({
    mode,
    simulated: false,
    seed: tasks.seed,
    tasks,
    state,
    holdoutVerification,
    failureCategories: analysis.categories,
    archiveDir,
    reportsDir
  })
  writeDemoReports(summary, {
    mdPath: join(reportsDir, 'demo-summary.md'),
    htmlPath: join(reportsDir, 'demo-summary.html')
  })
  writeFileSync(LATEST_PATH, JSON.stringify(summary, null, 2) + '\n', 'utf8')

  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2))
  } else {
    logDetail(false, `Outcome: ${summary.headline}`)
    logDetail(false, `Report: ${join(reportsDir, 'demo-summary.html')}`)
  }
}

function runReport(opts) {
  if (!existsSync(LATEST_PATH)) {
    const msg = 'No experiment report found yet. Run `npm run offline` (or `npm run minimal`) first.'
    if (opts.json) console.log(JSON.stringify({ error: { message: msg } }))
    else console.error(msg)
    process.exit(1)
  }
  const summary = JSON.parse(readFileSync(LATEST_PATH, 'utf8'))
  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2))
    return
  }
  console.log(`DSH Agent RSI Demo — Latest Report (${summary.mode.toUpperCase()})`)
  console.log(`  Headline : ${summary.headline}`)
  console.log(`  Best     : ${summary.bestCandidateId ?? 'none'}`)
  console.log(`  Holdout  : ${summary.holdout ? summary.holdout.status : 'skipped'}`)
  console.log('  Files    :')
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
    } else if (opts.cmd === 'minimal' || opts.cmd === 'autonomous') {
      await runLive(opts.cmd, opts)
    } else if (opts.cmd === 'report') {
      runReport(opts)
    } else if (opts.cmd === 'doctor') {
      const report = await runDoctor()
      console.log(opts.json ? JSON.stringify(report, null, 2) : formatDoctorText(report))
      process.exit(report.readiness.offline ? 0 : 1)
    } else if (opts.cmd === 'reset') {
      const res = resetDemo()
      console.log(opts.json ? JSON.stringify(res, null, 2) : `Removed ${res.removed.length} runtime item(s) under .demo/.`)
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
