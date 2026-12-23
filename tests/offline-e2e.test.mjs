import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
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

    // Verify offline --quick completes cleanly with 2/1/1 split and honest verdict.
    const quickSummary = JSON.parse(runNode('scripts/run.mjs', ['offline', '--quick', '--json']))
    assert.equal(quickSummary.quick, true)
    assert.deepEqual(quickSummary.splits, { search: 2, validation: 1, holdout: 1 })
    assert.equal(quickSummary.dbIntegrity.verified, true)
    assert.equal(quickSummary.outcome.search, 'improved')
    assert.equal(quickSummary.outcome.validation, 'rejected')
    assert.equal(quickSummary.outcome.overall, 'maintained')
  } finally {
    rmSync(linkDir, { recursive: true, force: true })
    // Remove test sibling marker so reset cleanly removes the empty .demo root too.
    rmSync(join(RUNTIME_ROOT, 'runs', 'minimal'), { recursive: true, force: true })
    runNode('scripts/reset.mjs', ['--json'])
    assert.equal(existsSync(RUNTIME_ROOT), false)
  }
})
