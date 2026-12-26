import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { AGENT_WORKSPACE_DIR, DEMO_ROOT, RUNTIME_ROOT } from '../scripts/lib/paths.mjs'
import { ensureDemoRootMarker } from '../scripts/lib/workspace.mjs'

function runNode(scriptRel, args = []) {
  return execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', scriptRel, ...args], {
    cwd: DEMO_ROOT,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024
  })
}

test('offline end-to-end flow verifies doctor, orchestrator, holdout, reports, workspace isolation, and reset', () => {
  const linkDir = mkdtempSync(join(tmpdir(), 'dsh-demo-link-'))
  try {
    const helpOut = runNode('scripts/run.mjs', ['--help'])
    assert.match(helpOut, /dsh-demo/)

    const linkPath = join(linkDir, 'dsh-demo-bin.mjs')
    try {
      symlinkSync(join(DEMO_ROOT, 'scripts', 'run.mjs'), linkPath)
      const symHelp = execFileSync(process.execPath, [linkPath, '--help'], { encoding: 'utf8' })
      assert.match(symHelp, /dsh-demo/)
    } catch {
      // Symlinks may require elevated privileges on some Windows setups.
    }

    const doctorText = runNode('scripts/run.mjs', ['doctor'])
    assert.match(doctorText, /Environment Doctor/)
    const doctor = JSON.parse(runNode('scripts/doctor.mjs', ['--json']))
    assert.equal(doctor.readiness.offline, true)
    assert.equal(doctor.node.ok, true)
    assert.equal(doctor.sqlite.available, true)

    // Ensure a sibling live run directory survives running offline mode.
    ensureDemoRootMarker(RUNTIME_ROOT)
    const siblingDir = join(RUNTIME_ROOT, 'runs', 'minimal')
    const siblingMarker = join(siblingDir, 'keep.txt')
    mkdirSync(siblingDir, { recursive: true })
    writeFileSync(siblingMarker, 'preserve-me', 'utf8')

    const summary = JSON.parse(runNode('scripts/run.mjs', ['offline', '--json']))
    assert.equal(existsSync(siblingMarker), true)
    assert.equal(summary.mode, 'offline')
    assert.equal(summary.simulated, true)
    assert.equal(summary.bestCandidateId, 'candidate-b-semantic-verify')
    assert.equal(summary.holdout.status, 'admitted')
    assert.equal(summary.outcome.overall, 'improved')
    assert.equal(summary.outcome.holdout, 'improved')
    assert.equal(summary.dbIntegrity.verified, true)
    assert.ok(summary.models && typeof summary.models === 'object')
    assert.equal(summary.models.record, 'minishop-sim-v1')
    assert.ok(summary.budgetSummary.totalArms > 0)

    // Confirm Canary ran and archived results.
    assert.equal(existsSync(join(summary.archiveDir, 'candidates', 'candidate-b-semantic-verify', 'canary', 'eval-aggregate.json')), true)

    // Confirm Search progression (3/6 -> 4/6 -> 5/6) and Holdout (1/3 -> 2/3).
    const seed = summary.candidates.find(c => c.id === 'seed')
    const candA = summary.candidates.find(c => c.id === 'candidate-a-schema-first')
    const candB = summary.candidates.find(c => c.id === 'candidate-b-semantic-verify')
    assert.equal(Math.round(seed.metrics.passRate * 6), 3)
    assert.equal(Math.round(candA.metrics.passRate * 6), 4)
    assert.equal(Math.round(candB.metrics.passRate * 6), 5)
    assert.equal(Math.round(summary.holdout.baselineMetrics.passRate * 3), 1)
    assert.equal(Math.round(summary.holdout.candidateMetrics.passRate * 3), 2)

    // Confirm compound failure classification surfaced both root causes.
    assert.equal(summary.failureCategories.missing_refund_filter, 2)
    assert.equal(summary.failureCategories.wrong_join_fanout, 1)

    // Confirm grader and answer files are strictly isolated from agent workspace.
    assert.equal(existsSync(join(AGENT_WORKSPACE_DIR, 'answers.json')), false)
    assert.equal(existsSync(join(AGENT_WORKSPACE_DIR, 'tasks.json')), false)
    assert.equal(existsSync(join(AGENT_WORKSPACE_DIR, 'evaluators')), false)
    assert.equal(existsSync(join(AGENT_WORKSPACE_DIR, 'tools', 'readonly-sql.mjs')), true)
    assert.equal(existsSync(join(AGENT_WORKSPACE_DIR, 'data', 'minishop.sqlite')), true)

    // Confirm archive and report artifacts exist and HTML includes CSP isolation.
    assert.equal(existsSync(join(summary.archiveDir, 'state.json')), true)
    assert.equal(existsSync(join(summary.archiveDir, 'events.jsonl')), true)
    assert.equal(existsSync(join(summary.archiveDir, 'summary.md')), true)
    const htmlPath = summary.reportFiles.find(p => p.endsWith('demo-summary.html'))
    assert.ok(htmlPath && existsSync(htmlPath))
    const html = readFileSync(htmlPath, 'utf8')
    assert.match(html, /Content-Security-Policy/)
    assert.match(html, /candidate-b-semantic-verify/)
    assert.match(html, /DB hash verified/)

    const reportOut = JSON.parse(runNode('scripts/run.mjs', ['report', '--json']))
    assert.equal(reportOut.bestCandidateId, 'candidate-b-semantic-verify')

    // Verify offline --quick completes cleanly with 2/1/1 split and honest verdict without overwriting the first run.
    const quickSummary = JSON.parse(runNode('scripts/run.mjs', ['offline', '--quick', '--json']))
    assert.equal(quickSummary.quick, true)
    assert.ok(summary.runId && quickSummary.runId)
    assert.notEqual(summary.runId, quickSummary.runId)
    assert.notEqual(summary.runDir, quickSummary.runDir)
    assert.equal(existsSync(summary.archiveDir), true, 'prior run archive must survive subsequent rerun of same mode')
    assert.deepEqual(quickSummary.splits, { search: 2, validation: 1, holdout: 1 })
    assert.equal(quickSummary.dbIntegrity.verified, true)
    assert.equal(quickSummary.outcome.search, 'improved')
    assert.equal(quickSummary.outcome.validation, 'rejected')
    assert.equal(quickSummary.outcome.overall, 'maintained')

    // Export the first full offline run, reset .demo completely, and verify all relative links resolve.
    const exportDir = join(linkDir, 'exported-run')
    const exported = JSON.parse(runNode('scripts/run.mjs', ['export', '--mode', 'offline', '--run-id', summary.runId, '--out', exportDir, '--json']))
    assert.equal(exported.runId, summary.runId)
    assert.ok(existsSync(join(exportDir, 'reports', 'demo-summary.html')))
    assert.ok(existsSync(join(exportDir, 'reports', 'demo-summary.md')))
    assert.ok(existsSync(join(exportDir, 'archive', 'summary.md')))
    assert.equal(existsSync(join(exportDir, 'archive', 'wt')), false, 'transient wt/ should be excluded from export')

    const expSummary = JSON.parse(readFileSync(join(exportDir, 'summary.json'), 'utf8'))
    assert.equal(expSummary.archiveDir, 'archive')
    assert.equal(expSummary.runDir, '.')
    assert.equal(JSON.stringify(expSummary).includes(RUNTIME_ROOT), false, 'exported summary.json must not contain deleted RUNTIME_ROOT paths (including holdout.reportPath)')
    assert.equal(expSummary.reportFiles.every(p => !p.includes(RUNTIME_ROOT) && existsSync(join(exportDir, p))), true)
    if (expSummary.holdout?.reportPath) {
      assert.equal(existsSync(join(exportDir, expSummary.holdout.reportPath)), true)
    }

    // Export boundary checks: reject --mode traversal, non-empty --out without --force, allow --force, reject overlap.
    const runNodeRaw = (scriptRel, args) => spawnSync(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', scriptRel, ...args],
      { cwd: DEMO_ROOT, encoding: 'utf8' }
    )
    const badMode = runNodeRaw('scripts/run.mjs', ['export', '--mode', '../../etc', '--run-id', 'x', '--out', join(linkDir, 'bad-mode'), '--json'])
    assert.notEqual(badMode.status, 0)
    assert.match(JSON.parse(badMode.stdout).error.message, /Invalid --mode/i)
    const nonEmpty = runNodeRaw('scripts/run.mjs', ['export', '--mode', 'offline', '--run-id', summary.runId, '--out', exportDir, '--json'])
    assert.notEqual(nonEmpty.status, 0)
    assert.match(JSON.parse(nonEmpty.stdout).error.message, /non-empty/i)
    const overlap = runNodeRaw('scripts/run.mjs', ['export', '--mode', 'offline', '--run-id', summary.runId, '--out', summary.runDir, '--force', '--json'])
    assert.notEqual(overlap.status, 0)
    assert.match(JSON.parse(overlap.stdout).error.message, /overlaps/i)
    const forcedExport = JSON.parse(runNode('scripts/run.mjs', ['export', '--mode', 'offline', '--run-id', summary.runId, '--out', exportDir, '--force', '--json']))
    assert.equal(forcedExport.runId, summary.runId)

    rmSync(join(RUNTIME_ROOT, 'runs', 'minimal'), { recursive: true, force: true })
    runNode('scripts/reset.mjs', ['--json'])
    assert.equal(existsSync(RUNTIME_ROOT), false)

    const expMd = readFileSync(join(exportDir, 'reports', 'demo-summary.md'), 'utf8')
    const expHtml = readFileSync(join(exportDir, 'reports', 'demo-summary.html'), 'utf8')
    assert.equal(expMd.includes(RUNTIME_ROOT), false, 'exported markdown must not embed runtime absolute paths')
    assert.equal(expHtml.includes(RUNTIME_ROOT), false, 'exported html must not embed runtime absolute paths')

    const mdLinks = [...expMd.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)].map(m => m[1])
    assert.ok(mdLinks.length >= 3)
    for (const rel of mdLinks) {
      assert.equal(existsSync(join(exportDir, 'reports', rel)), true, `missing relative markdown link target: ${rel}`)
    }
    const htmlLinks = [...expHtml.matchAll(/href="([^"]+)"/g)].map(m => m[1])
    assert.ok(htmlLinks.length >= 3)
    for (const rel of htmlLinks) {
      assert.equal(existsSync(join(exportDir, 'reports', rel)), true, `missing relative html link target: ${rel}`)
    }
  } finally {
    rmSync(linkDir, { recursive: true, force: true })
    // Remove test sibling marker if still present so reset cleanly removes the empty .demo root too.
    if (existsSync(RUNTIME_ROOT)) {
      rmSync(join(RUNTIME_ROOT, 'runs', 'minimal'), { recursive: true, force: true })
      runNode('scripts/reset.mjs', ['--json'])
      assert.equal(existsSync(RUNTIME_ROOT), false)
    }
  }
})

test('offline --scenario supports overfit, maintained, and regression gates and rejects invalid flags', () => {
  const tmpHome = mkdtempSync(join(tmpdir(), 'dsh-demo-scenarios-'))
  try {
    const runOfflineScenario = (scenario) => {
      const res = spawnSync(
        process.execPath,
        ['--disable-warning=ExperimentalWarning', 'scripts/run.mjs', 'offline', '--scenario', scenario, '--run-id', `sc-${scenario}`, '--json'],
        {
          cwd: DEMO_ROOT,
          encoding: 'utf8',
          maxBuffer: 16 * 1024 * 1024,
          env: { ...process.env, DSH_DEMO_HOME: tmpHome }
        }
      )
      assert.equal(res.status, 0, `${scenario} failed: ${res.stderr || res.stdout}`)
      return JSON.parse(res.stdout)
    }

    const overfit = runOfflineScenario('overfit')
    assert.equal(overfit.scenario, 'overfit')
    assert.equal(overfit.outcome.search, 'improved')
    assert.equal(overfit.outcome.validation, 'rejected')
    assert.equal(overfit.outcome.holdout, null)
    assert.equal(overfit.outcome.overall, 'maintained')
    assert.equal(overfit.bestCandidateId, 'seed')
    assert.match(readFileSync(join(overfit.reportsDir, 'demo-summary.md'), 'utf8'), /\*\*Scenario\*\*: `overfit`/)
    assert.match(readFileSync(join(overfit.reportsDir, 'demo-summary.html'), 'utf8'), /Scenario: <code>overfit<\/code>/)

    const maintained = runOfflineScenario('maintained')
    assert.equal(maintained.scenario, 'maintained')
    assert.equal(maintained.outcome.overall, 'maintained')
    assert.equal(maintained.outcome.selectionReason, 'seed_preferred_over_admitted')
    assert.equal(maintained.outcome.holdoutSkipReason, 'seed_preferred')
    assert.ok(maintained.outcome.validationPassedCandidates.length >= 1)
    assert.equal(maintained.bestCandidateId, 'seed')

    const regression = runOfflineScenario('regression')
    assert.equal(regression.scenario, 'regression')
    assert.equal(regression.outcome.search, 'regressed')
    assert.equal(regression.outcome.validation, null)
    assert.equal(regression.outcome.overall, 'maintained')
    assert.equal(regression.bestCandidateId, 'seed')
    assert.ok(regression.candidates.some(c => c.status === 'rejected' && (c.metrics?.regressedCount ?? 0) >= 1))

    // Reject invalid scenario name
    const badName = spawnSync(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', 'scripts/run.mjs', 'offline', '--scenario', 'bogus', '--json'],
      { cwd: DEMO_ROOT, encoding: 'utf8', env: { ...process.env, DSH_DEMO_HOME: tmpHome } }
    )
    assert.notEqual(badName.status, 0)
    assert.match(badName.stdout + badName.stderr, /Invalid --scenario/)

    // Reject --scenario on non-offline command
    const badCmd = spawnSync(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', 'scripts/run.mjs', 'quick', '--scenario', 'overfit', '--dry-run', '--json'],
      { cwd: DEMO_ROOT, encoding: 'utf8', env: { ...process.env, DSH_DEMO_HOME: tmpHome } }
    )
    assert.notEqual(badCmd.status, 0)
    assert.match(badCmd.stdout + badCmd.stderr, /only supported with the offline command/)

    // Reject --scenario combined with --quick (quick drops regression/maintained discriminator tasks)
    const badQuick = spawnSync(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', 'scripts/run.mjs', 'offline', '--quick', '--scenario', 'regression', '--json'],
      { cwd: DEMO_ROOT, encoding: 'utf8', env: { ...process.env, DSH_DEMO_HOME: tmpHome } }
    )
    assert.notEqual(badQuick.status, 0)
    assert.match(badQuick.stdout + badQuick.stderr, /requires the full 12-task offline split/)
  } finally {
    rmSync(tmpHome, { recursive: true, force: true })
  }
})

