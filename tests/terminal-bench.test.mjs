import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { evaluateTbenchArm } from '../evaluators/terminal-bench/tbench-reward.mjs'
import { apply as applyCordisPlugin } from '../integrations/harbor/dsh_rsi_cordis_plugin.mjs'
import { buildOptimizerPrompt } from '../proposers/external.mjs'
import { extractObservedModels } from '../scripts/lib/campaign-builder.mjs'
import {
  EXECUTION_MODE,
  classifyHarborTrial,
  handleCompare,
  handleInspect,
  parseDshEventsJsonl,
  parseTaskAgentTimeoutSec,
  projectDiagnosticEvents,
  readHarborVerifierOutput,
  resolvePrimaryMetric
} from '../scripts/lib/harbor-replay.mjs'
import { DEMO_ROOT, ensureDemoRootMarker } from '../scripts/lib/paths.mjs'
import { renderSummaryHtml, renderSummaryMarkdown } from '../scripts/lib/progress.mjs'
import { buildTbenchDryRunPlan, formatTbenchDryRunText, projectSearchInstructions } from '../scripts/lib/tbench-runner.mjs'
import { resetDemo } from '../scripts/reset.mjs'
import { getTbenchPreset, inspectTbenchTasksDir } from '../scripts/tbench-fetch.mjs'
import { runDoctor } from '../scripts/doctor.mjs'

function createFakeTaskTree(rootDir, taskIds) {
  const tasksDir = join(rootDir, 'tasks')
  for (const id of taskIds) {
    const dir = join(tasksDir, id)
    mkdirSync(join(dir, 'environment'), { recursive: true })
    mkdirSync(join(dir, 'tests'), { recursive: true })
    mkdirSync(join(dir, 'solution'), { recursive: true })
    writeFileSync(join(dir, 'instruction.md'), `# Task ${id}\nSolve ${id} cleanly.\n`, 'utf8')
    writeFileSync(join(dir, 'task.toml'), `schema_version = "1.1"\n[task]\nname = "terminal-bench/${id}"\n`, 'utf8')
    writeFileSync(join(dir, 'environment', 'Dockerfile'), 'FROM alpine:3.20\n', 'utf8')
    writeFileSync(join(dir, 'tests', 'test.sh'), '#!/bin/bash\necho 1 > /logs/verifier/reward.txt\n', 'utf8')
    writeFileSync(join(dir, 'solution', 'solve.sh'), '#!/bin/bash\n# SECRET_SOLUTION_MARKER\n', 'utf8')
  }
  return tasksDir
}

test('Terminal-Bench manifest pins v4.1.0 commit and P0 smoke split (2/1/1)', () => {
  const { manifest, all, search, validation, holdout } = getTbenchPreset('smoke')
  assert.equal(manifest.dataset, 'terminal-bench')
  assert.equal(manifest.tag, 'v4.1.0')
  assert.equal(manifest.commit, '4070d6cef56a7d20cb5dc98d5e10ada88a6b9440')
  assert.equal(manifest.executionMode, 'fresh_episode')
  assert.equal(all.length, 4)
  assert.deepEqual(search.map(t => t.id), ['bun-sourcemap-leak', 'session-window-debug'])
  assert.deepEqual(validation.map(t => t.id), ['risk-scorer-replay'])
  assert.deepEqual(holdout.map(t => t.id), ['mvcc-lsm-compaction'])
  for (const t of all) {
    assert.equal(t.cpus, 2)
    assert.equal(t.memoryMb, 4096)
    assert.equal(t.verifierEnvironmentMode, 'separate')
    assert.equal(t.multiService, false)
  }
})

test('parseDshEventsJsonl preserves 5-field usage with null for unreported fields and counts steps/tools', () => {
  const events = [
    'non-json banner line',
    JSON.stringify({ type: 'session', sessionId: 'dsh-sess-42' }),
    JSON.stringify({ type: 'status', phase: 'step_start' }),
    JSON.stringify({ type: 'thinking', text: 'hidden chain of thought' }),
    JSON.stringify({ type: 'tool_call', callId: 'c1', tool: 'bash', input: { command: 'ls' } }),
    JSON.stringify({ type: 'tool_result', callId: 'c1', status: 'error', error: 'exit 1' }),
    JSON.stringify({
      type: 'status',
      phase: 'step_end',
      usage: { inputTokens: 1200, cacheReadTokens: 300, outputTokens: 250 }
    }),
    JSON.stringify({ type: 'status', phase: 'step_start' }),
    JSON.stringify({ type: 'tool_call', callId: 'c2', tool: 'bash', input: { command: 'echo ok' } }),
    JSON.stringify({ type: 'tool_result', callId: 'c2', status: 'ok', result: 'ok' }),
    JSON.stringify({
      type: 'status',
      phase: 'step_end',
      usage: { inputTokens: 800, cacheReadTokens: 500, cacheWriteTokens: 100, outputTokens: 150 }
    }),
    JSON.stringify({ type: 'final', text: 'Completed task.', reason: { kind: 'completed' } })
  ].join('\n')

  const parsed = parseDshEventsJsonl(events)
  assert.equal(parsed.dshSessionId, 'dsh-sess-42')
  assert.equal(parsed.steps, 2)
  assert.equal(parsed.modelCalls, 2)
  assert.equal(parsed.toolCalls, 2)
  assert.equal(parsed.toolErrors, 1)
  assert.equal(parsed.finalText, 'Completed task.')
  assert.deepEqual(parsed.usage, {
    inputTokens: 2000,
    cacheReadTokens: 800,
    cacheWriteTokens: 100,
    outputTokens: 400,
    reasoningTokens: null
  })

  // Diagnostic projection strips hidden thinking streams and redacts secrets.
  const redacted = projectDiagnosticEvents(
    [
      ...parsed.events,
      { step: 2, event: { type: 'tool_result', callId: 'c3', status: 'error', error: 'Authorization: Bearer sk-secret-123456789012345' } }
    ],
    { detail: 'diagnostic', failedOnly: true, extraSecrets: ['sk-secret-123456789012345'] }
  )
  assert.equal(redacted.some(e => e.type === 'thinking'), false)
  assert.equal(redacted.length, 2)
  assert.equal(JSON.stringify(redacted).includes('sk-secret-123456789012345'), false)
  assert.match(JSON.stringify(redacted), /\[REDACTED\]/)
})

test('readHarborVerifierOutput enforces reward.json priority over reward.txt and handles multi-metric dicts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-tb-ver-'))
  try {
    const vDir = join(dir, 'verifier')
    mkdirSync(vDir, { recursive: true })
    writeFileSync(join(vDir, 'reward.txt'), '0\n', 'utf8')
    writeFileSync(join(vDir, 'reward.json'), JSON.stringify({ reward: 1.0, latency_score: 0.92 }), 'utf8')
    writeFileSync(join(vDir, 'ctrf.json'), JSON.stringify({
      results: {
        tool: { name: 'rewardkit' },
        summary: { tests: 3, passed: 3, failed: 0, skipped: 0 },
        tests: [{ name: 't1', status: 'passed' }]
      }
    }), 'utf8')

    const out = readHarborVerifierOutput(dir)
    assert.equal(out.source, 'reward.json')
    assert.equal(out.parseError, null)
    assert.deepEqual(out.rewards, { reward: 1.0, latency_score: 0.92 })
    assert.equal(out.ctrfSummary.passed, 3)
    assert.deepEqual(resolvePrimaryMetric(out.rewards), { ok: true, key: 'reward', value: 1.0, error: null })

    // Ambiguous multi-metric dict without "reward" key fails closed unless primary_metric is configured.
    const multiNoReward = { accuracy: 1.0, speed: 0.5 }
    assert.equal(resolvePrimaryMetric(multiNoReward).ok, false)
    assert.deepEqual(resolvePrimaryMetric(multiNoReward, 'accuracy'), { ok: true, key: 'accuracy', value: 1.0, error: null })

    // Fallback to reward.txt when reward.json is absent.
    rmSync(join(vDir, 'reward.json'))
    const txtOut = readHarborVerifierOutput(dir)
    assert.equal(txtOut.source, 'reward.txt')
    assert.deepEqual(txtOut.rewards, { reward: 0 })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('classifyHarborTrial separates task_failed, verifier_error, environment_error, agent_setup_error, api_error, timeout, and step_limit', () => {
  const validPass = classifyHarborTrial({
    resultJson: { reward_valid: true, exception_info: null },
    verifierOutput: { source: 'reward.json', rewards: { reward: 1.0 }, parseError: null }
  })
  assert.equal(validPass.failureCategory, 'none')
  assert.equal(validPass.evalStatus, 'pass')

  const taskFail = classifyHarborTrial({
    resultJson: { reward_valid: true, exception_info: null },
    verifierOutput: { source: 'reward.json', rewards: { reward: 0.0 }, parseError: null }
  })
  assert.equal(taskFail.failureCategory, 'task_failed')
  assert.equal(taskFail.evalStatus, 'fail')

  const apiErr = classifyHarborTrial({
    resultJson: {
      reward_valid: false,
      exception_info: { exception_type: 'ApiRateLimitError', exception_message: '429 Too Many Requests' }
    },
    verifierOutput: { source: null, rewards: null, parseError: null }
  })
  assert.equal(apiErr.failureCategory, 'api_error')
  assert.equal(apiErr.evalStatus, 'error')

  const setupErr = classifyHarborTrial({
    resultJson: {
      reward_valid: true,
      environment_setup: { started_at: 't0', finished_at: 't1' },
      agent_setup: { started_at: 't1', finished_at: 't2' },
      agent_execution: null,
      exception_info: { exception_type: 'NonZeroAgentExitCodeError', exception_message: 'npm CA error' }
    },
    verifierOutput: { source: null, rewards: null, parseError: null }
  })
  assert.equal(setupErr.failureCategory, 'agent_setup_error')
  assert.equal(setupErr.evalStatus, 'error')

  const envErr = classifyHarborTrial({
    resultJson: {
      reward_valid: false,
      environment_setup: { started_at: 't0', finished_at: null },
      agent_setup: null,
      agent_execution: null,
      exception_info: { exception_type: 'EnvironmentStartError', exception_message: 'docker build failed' }
    },
    verifierOutput: { source: null, rewards: null, parseError: null }
  })
  assert.equal(envErr.failureCategory, 'environment_error')
  assert.equal(envErr.evalStatus, 'error')

  const verifierErr = classifyHarborTrial({
    resultJson: { reward_valid: false, exception_info: null },
    verifierOutput: { source: 'reward.json', rewards: null, parseError: 'reward.json is empty' }
  })
  assert.equal(verifierErr.failureCategory, 'verifier_error')
  assert.equal(verifierErr.evalStatus, 'error')

  const timeoutNoReward = classifyHarborTrial({
    resultJson: {
      reward_valid: false,
      exception_info: { exception_type: 'AgentTimeoutError', exception_message: 'Timed out after 900s' }
    },
    verifierOutput: { source: null, rewards: null, parseError: null }
  })
  assert.equal(timeoutNoReward.failureCategory, 'timeout')
  assert.equal(timeoutNoReward.evalStatus, 'error')

  const stepCapFail = classifyHarborTrial({
    resultJson: { reward_valid: true, exception_info: null },
    verifierOutput: { source: 'reward.json', rewards: { reward: 0 }, parseError: null },
    runtimeSummary: { rootLimited: true, treeLimited: false, limitScope: 'root' }
  })
  assert.equal(stepCapFail.failureCategory, 'step_limit')
  assert.equal(stepCapFail.armStatus, 'step_limit')
  assert.equal(stepCapFail.evalStatus, 'fail')

  // Real Harbor step-limit behavior: dsh exits 1 (reason.kind='blocked'), Harbor emits NonZeroAgentExitCodeError.
  const stepCapExitFail = classifyHarborTrial({
    resultJson: {
      reward_valid: true,
      agent_execution: { started_at: 't1', finished_at: 't2' },
      exception_info: { exception_type: 'NonZeroAgentExitCodeError', exception_message: 'exit 1' }
    },
    verifierOutput: { source: 'reward.json', rewards: { reward: 0 }, parseError: null },
    runtimeSummary: { rootLimited: true, treeLimited: false, limitScope: 'root' },
    dshMetrics: { terminalReasonKind: 'blocked' }
  })
  assert.equal(stepCapExitFail.failureCategory, 'step_limit')
  assert.equal(stepCapExitFail.armStatus, 'step_limit')
  assert.equal(stepCapExitFail.evalStatus, 'fail')
  assert.equal(stepCapExitFail.primaryScore, 0)

  const stepCapExitPass = classifyHarborTrial({
    resultJson: {
      reward_valid: true,
      agent_execution: { started_at: 't1', finished_at: 't2' },
      exception_info: { exception_type: 'NonZeroAgentExitCodeError', exception_message: 'exit 1' }
    },
    verifierOutput: { source: 'reward.json', rewards: { reward: 1 }, parseError: null },
    runtimeSummary: { rootLimited: true, treeLimited: false, limitScope: 'root' },
    dshMetrics: { terminalReasonKind: 'blocked' }
  })
  assert.equal(stepCapExitPass.failureCategory, 'none')
  assert.equal(stepCapExitPass.armStatus, 'step_limit')
  assert.equal(stepCapExitPass.evalStatus, 'pass')
  assert.equal(stepCapExitPass.primaryScore, 1)

  // Non-step-limited crash with NonZeroAgentExitCodeError must remain evalStatus='error'.
  const realCrash = classifyHarborTrial({
    resultJson: {
      reward_valid: true,
      agent_execution: { started_at: 't1', finished_at: 't2' },
      exception_info: { exception_type: 'NonZeroAgentExitCodeError', exception_message: 'segfault' }
    },
    verifierOutput: { source: 'reward.json', rewards: { reward: 0 }, parseError: null },
    runtimeSummary: { rootLimited: false, treeLimited: false, limitScope: null },
    dshMetrics: { terminalReasonKind: 'error' }
  })
  assert.equal(realCrash.failureCategory, 'environment_error')
  assert.equal(realCrash.armStatus, 'error')
  assert.equal(realCrash.evalStatus, 'error')
})

test('projectSearchInstructions isolates Search instructions from solution/, tests/, Validation, and Holdout', () => {
  const work = mkdtempSync(join(tmpdir(), 'dsh-tb-iso-'))
  try {
    const { all, search } = getTbenchPreset('smoke')
    const tasksDir = createFakeTaskTree(work, all.map(t => t.id))
    const pubDir = join(work, 'public-search-tasks')
    const projected = projectSearchInstructions({ tasksDir, searchTasks: search, outDir: pubDir })
    assert.equal(projected.length, 2)
    assert.equal(existsSync(join(pubDir, 'bun-sourcemap-leak', 'instruction.md')), true)
    assert.equal(existsSync(join(pubDir, 'session-window-debug', 'instruction.md')), true)
    assert.equal(existsSync(join(pubDir, 'bun-sourcemap-leak', 'solution')), false)
    assert.equal(existsSync(join(pubDir, 'bun-sourcemap-leak', 'tests')), false)
    assert.equal(existsSync(join(pubDir, 'risk-scorer-replay')), false)
    assert.equal(existsSync(join(pubDir, 'mvcc-lsm-compaction')), false)

    const inspected = inspectTbenchTasksDir({ tasksDir, presetName: 'smoke', requireExactCommit: false })
    assert.equal(inspected.ready, true)
    assert.equal(inspected.verifiedCount, 4)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
})

test('tbench-smoke defaults to safe dry-run preview and refuses --account mode', () => {
  const plan = buildTbenchDryRunPlan({ mode: 'tbench-smoke', presetName: 'smoke', opts: { model: 'deepseek-flash' } })
  assert.equal(plan.executionMode, EXECUTION_MODE)
  assert.equal(plan.stages.recordSearch, 0)
  assert.equal(plan.stages.recordValidation, 0)
  assert.equal(plan.stages.recordHoldout, 0)
  assert.equal(plan.splits.search, 2)
  assert.equal(plan.splits.validation, 1)
  assert.equal(plan.splits.holdout, 1)

  const dryOut = execFileSync(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', 'scripts/run.mjs', 'tbench-smoke', '--json'],
    { cwd: DEMO_ROOT, encoding: 'utf8' }
  )
  const dryJson = JSON.parse(dryOut)
  assert.equal(dryJson.previewOnly, true)
  assert.equal(dryJson.liveRequested, false)
  assert.equal(dryJson.executionMode, 'fresh_episode')

  let accountRejected = false
  try {
    execFileSync(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', 'scripts/run.mjs', 'tbench-smoke', '--account', '--json'],
      { cwd: DEMO_ROOT, encoding: 'utf8' }
    )
  } catch (err) {
    accountRejected = /refuses --account/i.test(String(err.stdout || err.stderr || err.message))
  }
  assert.equal(accountRejected, true)
})

test('tbench doctor checks API key policy without accepting host ~/.dsh credentials', async () => {
  const emptyHome = mkdtempSync(join(tmpdir(), 'dsh-tb-doc-'))
  try {
    writeFileSync(join(emptyHome, '.credentials.yaml'), 'apiKey: host-account-secret\n', 'utf8')
    const rep = await runDoctor({
      dataset: 'terminal-bench',
      preset: 'smoke',
      env: { DSH_HOME: emptyHome }
    })
    assert.ok(rep.terminalBench)
    assert.equal(rep.terminalBench.modes['tbench-smoke'].providerConfigured, false)

    const repWithKey = await runDoctor({
      dataset: 'terminal-bench',
      preset: 'smoke',
      env: { DSH_HOME: emptyHome, DEEPSEEK_API_KEY: 'sk-test-key-never-called' }
    })
    assert.equal(repWithKey.terminalBench.modes['tbench-smoke'].providerConfigured, true)
    assert.equal(JSON.stringify(repWithKey).includes('sk-test-key-never-called'), false)
  } finally {
    rmSync(emptyHome, { recursive: true, force: true })
  }
})

test('end-to-end Terminal-Bench Fresh-Episode campaign runs via stub Harbor CLI through real orchestrator, eval, and reader', () => {
  const tmpHome = mkdtempSync(join(tmpdir(), 'dsh-tb-e2e-home-'))
  const tmpRepo = mkdtempSync(join(tmpdir(), 'dsh-tb-e2e-tasks-'))
  try {
    const { all } = getTbenchPreset('smoke')
    const tasksDir = createFakeTaskTree(tmpRepo, all.map(t => t.id))

    // Stub Harbor CLI simulating baseline failure and improved candidate pass via system_prompt_file.
    const stubBin = join(tmpRepo, 'stub-harbor.mjs')
    writeFileSync(stubBin, `#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'

const args = process.argv.slice(2)
if (args.includes('--version')) {
  console.log('0.31.0-stub')
  process.exit(0)
}
const getFlag = (name) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : null
}
const taskPath = getFlag('--path')
const jobsDir = getFlag('--jobs-dir')
const jobName = getFlag('--job-name')
const taskName = basename(taskPath)
const akValues = []
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--ak' && i + 1 < args.length) akValues.push(args[i + 1])
}
const sysAk = akValues.find(v => v.startsWith('system_prompt_file='))
const sysText = sysAk ? readFileSync(sysAk.slice('system_prompt_file='.length), 'utf8') : ''
const improved = /Workflow \\(Reproduce/i.test(sysText)

const trialDir = join(jobsDir, jobName, taskName + '__stub1')
mkdirSync(join(trialDir, 'agent'), { recursive: true })
mkdirSync(join(trialDir, 'verifier'), { recursive: true })

const reward = improved ? 1.0 : (taskName === 'bun-sourcemap-leak' ? 1.0 : 0.0)
writeFileSync(join(trialDir, 'verifier', 'reward.json'), JSON.stringify({ reward }), 'utf8')
writeFileSync(join(trialDir, 'verifier', 'reward.txt'), '0\\n', 'utf8')
writeFileSync(join(trialDir, 'verifier', 'ctrf.json'), JSON.stringify({
  results: { tool: { name: 'rewardkit' }, summary: { tests: 2, passed: reward >= 1 ? 2 : 1, failed: reward >= 1 ? 0 : 1, skipped: 0 }, tests: [] }
}), 'utf8')
writeFileSync(join(trialDir, 'agent', 'dsh-events.jsonl'), [
  JSON.stringify({ type: 'session', sessionId: 'dsh-stub-' + taskName }),
  JSON.stringify({ type: 'status', phase: 'step_start' }),
  JSON.stringify({ type: 'thinking', text: 'internal thought must be stripped' }),
  JSON.stringify({ type: 'tool_call', callId: 'c1', tool: 'bash', input: { command: 'pytest' } }),
  JSON.stringify({ type: 'tool_result', callId: 'c1', status: reward >= 1 ? 'ok' : 'error', ...(reward >= 1 ? { result: 'passed' } : { error: 'failed test' }) }),
  JSON.stringify({ type: 'status', phase: 'step_end', usage: { inputTokens: 1000, cacheReadTokens: 200, outputTokens: 300 } }),
  JSON.stringify({ type: 'final', text: improved ? 'Fixed and verified.' : 'Attempted fix.', reason: { kind: 'completed' } })
].join('\\n') + '\\n', 'utf8')
writeFileSync(join(trialDir, 'agent', 'dsh-rsi-runtime.json'), JSON.stringify({
  systemInjected: true, rootSteps: 1, treeSteps: 1, rootLimited: false, treeLimited: false, limitScope: null
}), 'utf8')
writeFileSync(join(trialDir, 'result.json'), JSON.stringify({
  task_name: 'terminal-bench/' + taskName,
  task_checksum: 'sha256-stub-' + taskName,
  verifier_environment_mode: 'separate',
  agent_info: { name: 'deepseek-harness', version: '0.3.0-rc.4', model_info: { provider: 'deepseek', name: 'deepseek-flash' } },
  verifier_result: { rewards: { reward } },
  exception_info: null,
  reward_valid: true
}), 'utf8')
`, 'utf8')
    chmodSync(stubBin, 0o755)

    const res = spawnSync(
      process.execPath,
      [
        '--disable-warning=ExperimentalWarning',
        'scripts/run.mjs',
        'tbench-smoke',
        '--live',
        '--tasks-dir', tasksDir,
        '--harbor-bin', stubBin,
        '--model', 'deepseek-flash',
        '--run-id', 'stub-e2e',
        '--json'
      ],
      {
        cwd: DEMO_ROOT,
        encoding: 'utf8',
        env: {
          ...process.env,
          DSH_DEMO_HOME: tmpHome,
          DSH_RSI_QUOTA_REGISTRY: join(tmpHome, 'quota-registry-e2e.json'),
          DEEPSEEK_API_KEY: 'sk-stub-not-sent-anywhere'
        }
      }
    )
    assert.equal(res.status, 0, `expected exit 0, got ${res.status}: ${res.stderr}`)
    const out = res.stdout
    const stderrText = res.stderr || ''
    assert.equal((stderrText.match(/\[tbench\] start /g) ?? []).length, 8, `expected 8 start lines on stderr, got:\n${stderrText}`)
    assert.equal((stderrText.match(/\[tbench\] done {2}/g) ?? []).length, 8, `expected 8 done lines on stderr, got:\n${stderrText}`)

    const quietRes = spawnSync(
      process.execPath,
      [
        '--disable-warning=ExperimentalWarning',
        'scripts/run.mjs',
        'tbench-smoke',
        '--live',
        '--tasks-dir', tasksDir,
        '--harbor-bin', stubBin,
        '--model', 'deepseek-flash',
        '--run-id', 'stub-e2e-quiet',
        '--json'
      ],
      {
        cwd: DEMO_ROOT,
        encoding: 'utf8',
        env: {
          ...process.env,
          DSH_DEMO_HOME: tmpHome,
          DSH_RSI_QUOTA_REGISTRY: join(tmpHome, 'quota-registry-quiet.json'),
          DSH_TBENCH_QUIET: '1',
          DEEPSEEK_API_KEY: 'sk-stub-not-sent-anywhere'
        }
      }
    )
    assert.equal(quietRes.status, 0, `expected quiet run exit 0, got ${quietRes.status}: ${quietRes.stderr}`)
    assert.equal((quietRes.stderr || '').includes('[tbench]'), false, `expected no [tbench] lines with DSH_TBENCH_QUIET=1, got:\n${quietRes.stderr}`)

    const summary = JSON.parse(out)
    assert.equal(summary.dataset, 'terminal-bench')
    assert.equal(summary.datasetTag, 'v4.1.0')
    assert.equal(summary.executionMode, 'fresh_episode')
    assert.equal(summary.environmentBackend, 'harbor-docker')
    assert.equal(summary.bestCandidateId, 'candidate-a-repro-first')
    assert.equal(summary.outcome.search, 'improved')
    assert.equal(summary.outcome.validation, 'admitted')
    assert.equal(summary.outcome.holdout, 'improved')
    assert.equal(summary.outcome.overall, 'improved')
    assert.equal(summary.budgetSummary.costKnown, true)
    assert.equal(summary.budgetSummary.billableUsageComplete, true)
    assert.equal(summary.budgetSummary.usage.reasoningTokens, null)
    assert.equal(existsSync(join(summary.reportsDir, 'demo-summary.html')), true)
    const md = readFileSync(join(summary.reportsDir, 'demo-summary.md'), 'utf8')
    assert.match(md, /fresh_episode/)
    assert.match(md, /Terminal-Bench `v4\.1\.0`/)
    assert.match(md, /Benchmark disclosure/)
    assert.match(md, /## Holdout Verification \(Fresh Episode\)/)
    assert.match(md, /Baseline \(Fresh Episode\)/)
    const html = readFileSync(join(summary.reportsDir, 'demo-summary.html'), 'utf8')
    assert.match(html, /Holdout Verification \(Fresh Episode\)/)

    // Verify public-search-tasks isolation inside runDir.
    assert.equal(existsSync(join(summary.runDir, 'public-search-tasks', 'bun-sourcemap-leak', 'instruction.md')), true)
    assert.equal(existsSync(join(summary.runDir, 'public-search-tasks', 'mvcc-lsm-compaction')), false)

    // Verify `inspect` works on a stored arm and strips thinking stream.
    const replayCmpPath = join(summary.archiveDir, 'candidates', 'candidate-a-repro-first', 'tasks', 'session-window-debug', 'replay-compare.json')
    const replayCmp = JSON.parse(readFileSync(replayCmpPath, 'utf8'))
    assert.equal(replayCmp.executionMode, 'fresh_episode')
    assert.equal(replayCmp.arms[0].validity, 'fresh_episode')
    const inspected = handleInspect({
      id: replayCmp.arms[0].id,
      store: replayCmp.arms[0].store,
      detail: 'diagnostic',
      failedOnly: true
    })
    assert.equal(inspected.executionMode, 'fresh_episode')
    assert.equal(inspected.events.some(e => e.type === 'thinking'), false)
    assert.equal(inspected.events.some(e => e.type === 'tool_result'), true)

    // Verify evaluateTbenchArm fails closed on missing artifact.
    const badEval = evaluateTbenchArm({ result: { cwd: join(tmpRepo, 'nonexistent') } })
    assert.equal(badEval.status, 'error')
    assert.equal(badEval.evidence.failureCategory, 'verifier_error')
  } finally {
    rmSync(tmpHome, { recursive: true, force: true })
    rmSync(tmpRepo, { recursive: true, force: true })
  }
})

test('external proposer strips DSH_TBENCH_* and DSH_DEMO_HOME env vars and uses Terminal-Bench prompt boundaries', () => {
  const prompt = buildOptimizerPrompt({
    round: 1,
    maxProposals: 1,
    parent: { variant: { system: 'Base terminal prompt.' } },
    history: [],
    config: {
      dataset: 'terminal-bench',
      publicSearchTasksDir: '/tmp/public-search-tasks'
    }
  })
  assert.match(prompt, /Terminal-Bench Fresh-Episode/)
  assert.match(prompt, /\/tmp\/public-search-tasks/)
  assert.doesNotMatch(prompt, /SQL analyst/)

  const tmp = mkdtempSync(join(tmpdir(), 'dsh-tb-ext-env-'))
  try {
    const scriptDir = join(tmp, 'dir with space')
    mkdirSync(scriptDir, { recursive: true })
    const dumpScript = join(scriptDir, 'dump-env.mjs')
    writeFileSync(dumpScript, `
      const leaked = Object.keys(process.env).filter(k => k.startsWith('DSH_TBENCH_') || k === 'DSH_DEMO_HOME' || k === 'DSH_REPLAY_BIN')
      if (leaked.length > 0) {
        console.error('LEAKED:' + leaked.join(','))
        process.exit(2)
      }
      console.log(JSON.stringify({
        proposals: [{ name: 'cand-safe', hypothesis: 'test', variant: { system: 'Safe prompt.' } }],
        stop: false
      }))
    `, 'utf8')
    const res = execFileSync(
      process.execPath,
      [join(DEMO_ROOT, 'proposers', 'external.mjs'), '--json'],
      {
        cwd: DEMO_ROOT,
        encoding: 'utf8',
        input: JSON.stringify({
          round: 1,
          maxProposals: 1,
          parent: { variant: { system: 'Base.' } },
          history: [],
          config: { dataset: 'terminal-bench', publicSearchTasksDir: join(tmp, 'pub') }
        }),
        env: {
          ...process.env,
          DSH_DEMO_HOME: join(tmp, 'secret-vault-root'),
          DSH_TBENCH_TASKS_DIR: join(tmp, 'secret-vault-root', 'vault'),
          DSH_TBENCH_HARBOR_BIN: '/fake/harbor',
          DSH_REPLAY_BIN: '/fake/replay',
          DSH_DEMO_PROPOSER_CMD: `"${process.execPath}" "${dumpScript}"`
        }
      }
    )
    const parsed = JSON.parse(res)
    assert.equal(parsed.proposals.length, 1)
    assert.equal(parsed.proposals[0].name, 'cand-safe')
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('harbor-replay rejects path traversal, validates timeouts, preserves unobserved model/null deltas, and redacts finalText', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'dsh-tb-hard-'))
  try {
    const tasksDir = createFakeTaskTree(tmp, ['bun-sourcemap-leak'])
    // Add [agent] timeout_sec = 450 and [verifier] timeout_sec = 900 to task.toml
    writeFileSync(
      join(tasksDir, 'bun-sourcemap-leak', 'task.toml'),
      'schema_version = "1.1"\n[verifier]\ntimeout_sec = 900\n[agent]\ntimeout_sec = 450\n',
      'utf8'
    )
    assert.equal(parseTaskAgentTimeoutSec(join(tasksDir, 'bun-sourcemap-leak')), 450)

    // Path traversal rejected in handleCompare and handleInspect
    assert.throws(
      () => handleCompare({ id: 'fresh:tb41:../../etc/passwd', variants: [{ name: 'baseline' }] }, { DSH_TBENCH_TASKS_DIR: tasksDir }),
      /escapes containment|invalid/i
    )
    assert.throws(
      () => handleInspect({ id: '../../etc/passwd', store: join(tmp, 'store') }),
      /escapes containment|invalid/i
    )

    // Invalid negative DSH_TBENCH_AGENT_TIMEOUT_SEC rejected
    const stubBin = join(tmp, 'stub-harbor-min.mjs')
    writeFileSync(stubBin, `#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
const args = process.argv.slice(2)
if (args.includes('--version')) { console.log('0.31.0-stub'); process.exit(0) }
const getFlag = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null }
const taskName = basename(getFlag('--path'))
const trialDir = join(getFlag('--jobs-dir'), getFlag('--job-name'), taskName + '__min')
mkdirSync(join(trialDir, 'agent'), { recursive: true })
mkdirSync(join(trialDir, 'verifier'), { recursive: true })
writeFileSync(join(trialDir, 'verifier', 'reward.json'), JSON.stringify({ reward: 0 }), 'utf8')
writeFileSync(join(trialDir, 'agent', 'dsh-events.jsonl'), [
  JSON.stringify({ type: 'session', sessionId: 's1' }),
  JSON.stringify({ type: 'final', text: 'Leaked Authorization: Bearer sk-secret-abcdef1234567890', reason: { kind: 'completed' } })
].join('\\n') + '\\n', 'utf8')
// Intentionally omit agent_info.model_info.name and omit step usage to test null preservation.
writeFileSync(join(trialDir, 'result.json'), JSON.stringify({
  task_name: 'terminal-bench/' + taskName,
  verifier_result: { rewards: { reward: 0 } },
  exception_info: null,
  reward_valid: true
}), 'utf8')
`, 'utf8')
    chmodSync(stubBin, 0o755)

    assert.throws(
      () => handleCompare(
        { id: 'fresh:tb41:bun-sourcemap-leak', out: join(tmp, 'out-bad'), variants: [{ name: 'baseline' }] },
        { ...process.env, DSH_TBENCH_TASKS_DIR: tasksDir, DSH_TBENCH_HARBOR_BIN: stubBin, DSH_TBENCH_AGENT_TIMEOUT_SEC: '-5' }
      ),
      /invalid DSH_TBENCH_AGENT_TIMEOUT_SEC/i
    )

    const cmp = handleCompare(
      {
        id: 'fresh:tb41:bun-sourcemap-leak',
        out: join(tmp, 'out-ok'),
        store: join(tmp, 'store'),
        variants: [{ name: 'baseline' }, { name: 'cand', system: 'Test.' }]
      },
      {
        ...process.env,
        DSH_DEMO_HOME: join(tmp, 'demo-home'),
        DSH_TBENCH_TASKS_DIR: tasksDir,
        DSH_TBENCH_HARBOR_BIN: stubBin,
        DSH_TBENCH_QUIET: '1',
        DEEPSEEK_API_KEY: 'sk-secret-abcdef1234567890'
      }
    )
    assert.equal(cmp.arms[0].model, null)
    assert.equal(cmp.arms[0].provenance.modelSource, 'inferred')
    assert.equal(cmp.arms[0].usage.outputTokens, null)
    assert.equal(cmp.comparison.deltas[0].outputTokensDelta, null)
    assert.equal(cmp.arms[0].finalText.includes('sk-secret-abcdef1234567890'), false)
    assert.match(cmp.arms[0].finalText, /\[REDACTED\]/)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('dsh_rsi_cordis_plugin fails closed on missing systemPromptFile, flips systemInjected on inject, and releases step slots on throw/reject', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'dsh-tb-cordis-'))
  try {
    const summaryPath = join(tmp, 'runtime.json')
    const sysPath = join(tmp, 'system.md')
    writeFileSync(sysPath, 'Custom system instruction.', 'utf8')

    // Missing systemPromptFile throws fail-closed
    assert.throws(
      () => applyCordisPlugin({ inject: () => {}, on: () => {} }, { systemPromptFile: join(tmp, 'nope.md') }),
      /systemPromptFile not found/
    )

    let injectCb = null
    let preStepHandler = null
    const sections = []
    const fakeCtx = {
      inject: (_deps, cb) => { injectCb = cb },
      on: (event, handler) => { if (event === 'agent/pre-step') preStepHandler = handler },
      get: () => null
    }
    applyCordisPlugin(fakeCtx, {
      systemPromptFile: sysPath,
      maxSteps: 1,
      maxTreeSteps: 2,
      runtimeSummaryPath: summaryPath
    })
    assert.equal(JSON.parse(readFileSync(summaryPath, 'utf8')).systemInjected, false)

    injectCb({ systemPrompt: { section: (s) => sections.push(s) } })
    assert.equal(sections.length, 1)
    assert.equal(JSON.parse(readFileSync(summaryPath, 'utf8')).systemInjected, true)

    // Throwing next() must release the slot
    await assert.rejects(
      () => preStepHandler({ agent: { id: 'root' } }, async () => { throw new Error('boom') }),
      /boom/
    )
    assert.equal(JSON.parse(readFileSync(summaryPath, 'utf8')).rootSteps, 0)

    // Non-enter decision must release the slot
    const nonEnter = await preStepHandler({ agent: { id: 'root' } }, async () => ({ kind: 'skip' }))
    assert.equal(nonEnter.kind, 'skip')
    assert.equal(JSON.parse(readFileSync(summaryPath, 'utf8')).rootSteps, 0)

    // Real enter consumes the 1 allowed step; next call is rejected with rootLimited=true
    const entered = await preStepHandler({ agent: { id: 'root' } }, async () => ({ kind: 'enter' }))
    assert.equal(entered.kind, 'enter')
    const rejected = await preStepHandler({ agent: { id: 'root' } }, async () => ({ kind: 'enter' }))
    assert.equal(rejected.kind, 'reject')
    const finalState = JSON.parse(readFileSync(summaryPath, 'utf8'))
    assert.equal(finalState.rootSteps, 1)
    assert.equal(finalState.rootLimited, true)
    assert.equal(finalState.limitScope, 'root')
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('tbench doctor honors --api-key-name and exits non-zero when Terminal-Bench tasks/runtime are not ready', async () => {
  const emptyDir = mkdtempSync(join(tmpdir(), 'dsh-tb-doc2-'))
  try {
    const rep = await runDoctor({
      dataset: 'terminal-bench',
      preset: 'smoke',
      tasksDir: join(emptyDir, 'missing-tasks'),
      apiKeyName: 'CUSTOM_PROXY_KEY',
      env: { CUSTOM_PROXY_KEY: 'proxy-secret-never-printed' }
    })
    assert.equal(rep.terminalBench.modes['tbench-smoke'].providerConfigured, true)
    assert.equal(rep.terminalBench.modes['tbench-smoke'].runtimeAvailable, false)
    assert.equal(JSON.stringify(rep).includes('proxy-secret-never-printed'), false)

    let exitCode = 0
    try {
      execFileSync(
        process.execPath,
        [
          '--disable-warning=ExperimentalWarning',
          'scripts/run.mjs',
          'doctor',
          '--dataset', 'terminal-bench',
          '--tasks-dir', join(emptyDir, 'missing-tasks'),
          '--json'
        ],
        { cwd: DEMO_ROOT, encoding: 'utf8' }
      )
    } catch (err) {
      exitCode = err.status
    }
    assert.notEqual(exitCode, 0)
  } finally {
    rmSync(emptyDir, { recursive: true, force: true })
  }
})

test('Fresh-Episode models omit record stage, reports render cleanly, dry-run warns on low reserve, harbor-replay passes runtime_cache_dir, and reset removes cache/', () => {
  // 1) extractObservedModels for fresh_episode
  const models = extractObservedModels({
    recordList: [],
    archiveDir: null,
    requestedModel: 'deepseek-flash',
    executionMode: 'fresh_episode'
  })
  assert.equal(models.record, null)
  assert.equal(models.recordSource, 'not_applicable')
  assert.equal(models.evaluate, 'deepseek-flash')
  assert.equal(models.evaluateSource, 'inferred')
  assert.equal(models.aligned, null)

  const fakeSummary = {
    mode: 'tbench-smoke',
    dataset: 'terminal-bench',
    datasetTag: 'v4.1.0',
    datasetCommit: '4070d6cef56a7d20cb5dc98d5e10ada88a6b9440',
    executionMode: 'fresh_episode',
    environmentBackend: 'harbor-docker',
    finishedAt: '2026-12-26T00:00:00.000Z',
    stopReason: 'completed',
    headline: 'Test summary',
    splits: { search: 2, validation: 1, holdout: 1 },
    outcome: { search: 'maintained', validation: null, holdout: null, overall: 'maintained' },
    candidates: [],
    models
  }
  const md = renderSummaryMarkdown(fakeSummary)
  const html = renderSummaryHtml(fakeSummary)
  assert.match(md, /evaluate=`deepseek-flash \(inferred\)` \(fresh_episode\)/)
  assert.doesNotMatch(md, /record=/)
  assert.match(html, /Eval: <code>deepseek-flash \(inferred\)<\/code> \(fresh_episode\)/)
  assert.doesNotMatch(html, /Record:/)

  // 2) Dry-run reserve & warning
  const plan30 = buildTbenchDryRunPlan({ mode: 'tbench-smoke', presetName: 'smoke', opts: { model: 'deepseek-flash', maxSteps: 30, maxTotalModelCalls: 120 } })
  assert.equal(plan30.firstCandidateMinCalls, 180)
  const text30 = formatTbenchDryRunText({ ...plan30, previewOnly: true })
  assert.match(text30, /WARNING.*120.*180/)
  assert.match(text30, /--max-steps 30 --max-total-model-calls 240 --max-cost-usd 1\.00/)

  const plan12 = buildTbenchDryRunPlan({ mode: 'tbench-smoke', presetName: 'smoke', opts: { model: 'deepseek-flash', maxSteps: 12, maxTotalModelCalls: 120 } })
  assert.equal(plan12.firstCandidateMinCalls, 72)
  assert.doesNotMatch(formatTbenchDryRunText(plan12), /WARNING/)

  // 3) harbor-replay passes runtime_cache_dir unless DSH_TBENCH_DISABLE_CACHE=1 + resets cache/
  const tmp = mkdtempSync(join(tmpdir(), 'dsh-tb-cache-'))
  const prevHome = process.env.DSH_DEMO_HOME
  process.env.DSH_DEMO_HOME = tmp
  try {
    ensureDemoRootMarker(tmp)
    const tasksDir = createFakeTaskTree(tmp, ['bun-sourcemap-leak'])
    const argsLog = join(tmp, 'args.json')
    const stubBin = join(tmp, 'stub-harbor-cache.mjs')
    writeFileSync(stubBin, `#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
const args = process.argv.slice(2)
if (args.includes('--version')) { console.log('0.31.0'); process.exit(0) }
writeFileSync(${JSON.stringify(argsLog)}, JSON.stringify(args), 'utf8')
const getFlag = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null }
const taskName = basename(getFlag('--path'))
const trialDir = join(getFlag('--jobs-dir'), getFlag('--job-name'), taskName + '__c1')
mkdirSync(join(trialDir, 'agent'), { recursive: true })
mkdirSync(join(trialDir, 'verifier'), { recursive: true })
writeFileSync(join(trialDir, 'verifier', 'reward.json'), JSON.stringify({ reward: 1 }), 'utf8')
writeFileSync(join(trialDir, 'agent', 'dsh-events.jsonl'), JSON.stringify({ type: 'final', text: 'ok', reason: { kind: 'completed' } }) + '\\n', 'utf8')
writeFileSync(join(trialDir, 'result.json'), JSON.stringify({ task_name: 'terminal-bench/' + taskName, reward_valid: true, verifier_result: { rewards: { reward: 1 } } }), 'utf8')
`, 'utf8')
    chmodSync(stubBin, 0o755)

    const cmpOn = handleCompare(
      { id: 'fresh:tb41:bun-sourcemap-leak', out: join(tmp, 'out1'), store: join(tmp, 'store'), variants: [{ name: 'baseline' }] },
      { ...process.env, DSH_DEMO_HOME: tmp, DSH_TBENCH_TASKS_DIR: tasksDir, DSH_TBENCH_HARBOR_BIN: stubBin, DSH_TBENCH_QUIET: '1' }
    )
    const argsOn = JSON.parse(readFileSync(argsLog, 'utf8'))
    assert.ok(argsOn.some(a => a.startsWith('runtime_cache_dir=') && a.includes(join('cache', 'dsh-runtime'))))
    assert.equal(cmpOn.arms[0].provenance.runtimeCacheEnabled, true)
    assert.equal(cmpOn.arms[0].provenance.harborVersion, '0.31.0')

    const cmpOff = handleCompare(
      { id: 'fresh:tb41:bun-sourcemap-leak', out: join(tmp, 'out2'), store: join(tmp, 'store'), variants: [{ name: 'baseline' }] },
      { ...process.env, DSH_DEMO_HOME: tmp, DSH_TBENCH_TASKS_DIR: tasksDir, DSH_TBENCH_HARBOR_BIN: stubBin, DSH_TBENCH_DISABLE_CACHE: '1', DSH_TBENCH_QUIET: '1' }
    )
    const argsOff = JSON.parse(readFileSync(argsLog, 'utf8'))
    assert.equal(argsOff.some(a => a.startsWith('runtime_cache_dir=')), false)
    assert.equal(cmpOff.arms[0].provenance.runtimeCacheEnabled, false)

    // Verify resetDemo cleans cache/ safely.
    const cacheDir = join(tmp, 'cache')
    assert.equal(existsSync(cacheDir), true)
    const res = resetDemo({ rootDir: tmp })
    assert.ok(res.removed.some(p => p.endsWith(join('cache')) || p.endsWith('/cache') || p.endsWith('\\cache')))
    assert.equal(existsSync(cacheDir), false)

    // Verify regular file occupying cache/dsh-runtime degrades gracefully instead of throwing EEXIST.
    mkdirSync(cacheDir, { recursive: true })
    writeFileSync(join(cacheDir, 'dsh-runtime'), 'blocker-file', 'utf8')
    const progressLog = join(tmp, 'blocked-cache-progress.log')
    const cmpBlocked = handleCompare(
      { id: 'fresh:tb41:bun-sourcemap-leak', out: join(tmp, 'out3'), store: join(tmp, 'store'), variants: [{ name: 'baseline' }] },
      { ...process.env, DSH_DEMO_HOME: tmp, DSH_TBENCH_TASKS_DIR: tasksDir, DSH_TBENCH_HARBOR_BIN: stubBin, DSH_TBENCH_PROGRESS_FILE: progressLog }
    )
    const argsBlocked = JSON.parse(readFileSync(argsLog, 'utf8'))
    assert.equal(argsBlocked.some(a => a.startsWith('runtime_cache_dir=')), false)
    assert.equal(cmpBlocked.arms[0].provenance.runtimeCacheEnabled, false)
    assert.match(readFileSync(progressLog, 'utf8'), /\[tbench\] warn {2}disabling DSH runtime cache/)
  } finally {
    if (prevHome === undefined) delete process.env.DSH_DEMO_HOME
    else process.env.DSH_DEMO_HOME = prevHome
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('spawnBinAsync resolves ETIMEDOUT promptly even when a grandchild inherits stdio pipes', async () => {
  const { spawnBinAsync } = await import('../scripts/lib/proc.mjs')
  const script = `
    import { spawn } from 'node:child_process'
    spawn(process.execPath, ['-e', 'setTimeout(() => {}, 3000)'], { stdio: 'inherit' })
    setTimeout(() => {}, 3000)
  `
  const started = Date.now()
  const res = await spawnBinAsync(process.execPath, ['--input-type=module', '-e', script], { timeout: 200 })
  const elapsed = Date.now() - started
  assert.equal(res.error?.code, 'ETIMEDOUT')
  assert.ok(elapsed < 2500, `expected prompt timeout resolution, took ${elapsed}ms`)
})

test('Terminal-Bench quick preset has 6/3/3 single-service split, scales maxReplayCalls, and dry-run previews cleanly', async () => {
  const { getTbenchPreset } = await import('../scripts/tbench-fetch.mjs')
  const { buildTbenchCampaignConfig, formatTbenchDryRunText } = await import('../scripts/lib/tbench-runner.mjs')
  const smoke = getTbenchPreset('smoke')
  const quick = getTbenchPreset('quick')
  assert.equal(quick.all.length, 12)
  assert.equal(quick.search.length, 6)
  assert.equal(quick.validation.length, 3)
  assert.equal(quick.holdout.length, 3)
  for (const t of quick.all) {
    assert.equal(t.multiService, false)
    assert.equal(t.verifierEnvironmentMode, 'separate')
  }
  for (const st of smoke.all) {
    const match = quick.all.find(t => t.id === st.id)
    assert.ok(match, `smoke task ${st.id} must be preserved in quick preset`)
    assert.equal(match.split, st.split)
  }

  const plan = buildTbenchDryRunPlan({ mode: 'tbench-smoke', presetName: 'quick', opts: { model: 'deepseek-flash' } })
  assert.equal(plan.maxTaskExecutions, 24)
  assert.equal(plan.firstCandidateMinCalls, 540)
  assert.equal(plan.maxModelCallsUpperBound, 720)
  const text = formatTbenchDryRunText({ ...plan, previewOnly: true })
  assert.match(text, /npm run tbench:fetch -- --preset quick/)
  assert.match(text, /npm run tbench:quick -- --live/)

  const tmp = mkdtempSync(join(tmpdir(), 'dsh-tb-quick-cfg-'))
  try {
    const cfg = buildTbenchCampaignConfig({
      mode: 'tbench-smoke',
      presetName: 'quick',
      outPath: join(tmp, 'campaign.yaml'),
      options: { model: 'deepseek-flash' }
    })
    assert.ok(cfg.budget.maxReplayCalls >= 12, `expected scaled maxReplayCalls >= 12, got ${cfg.budget.maxReplayCalls}`)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }

  const res = spawnSync(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', 'scripts/run.mjs', 'tbench-smoke', '--preset', 'quick', '--dry-run', '--model', 'deepseek-flash', '--json'],
    { cwd: DEMO_ROOT, encoding: 'utf8' }
  )
  assert.equal(res.status, 0, res.stderr)
  const cliPlan = JSON.parse(res.stdout)
  assert.equal(cliPlan.preset, 'quick')
  assert.equal(cliPlan.splits.search, 6)
  assert.equal(cliPlan.splits.validation, 3)
  assert.equal(cliPlan.splits.holdout, 3)

  // Verify `tbench-quick` works directly as a CLI alias (for dsh-demo / PowerShell)
  const aliasRes = spawnSync(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', 'scripts/run.mjs', 'tbench-quick', '--dry-run', '--model', 'deepseek-flash', '--json'],
    { cwd: DEMO_ROOT, encoding: 'utf8' }
  )
  assert.equal(aliasRes.status, 0, aliasRes.stderr)
  const aliasPlan = JSON.parse(aliasRes.stdout)
  assert.equal(aliasPlan.preset, 'quick')
  assert.equal(aliasPlan.maxTaskExecutions, 24)
})

test('packaged real-cloud reference example p0-smoke-30s is valid, portable, and contains no secrets or host paths', async () => {
  const { readdirSync } = await import('node:fs')
  const exDir = join(DEMO_ROOT, 'examples', 'tbench-smoke-p0-30s')
  const summaryPath = join(exDir, 'summary.json')
  const htmlPath = join(exDir, 'reports', 'demo-summary.html')
  const progressPath = join(exDir, 'tbench-progress.log')
  const aggHtmlPath = join(exDir, 'archive', 'candidates', 'candidate-a-repro-first', 'reports', 'aggregate.html')
  for (const p of [summaryPath, htmlPath, progressPath, aggHtmlPath]) {
    assert.equal(existsSync(p), true, `missing reference artifact: ${p}`)
  }
  assert.equal(existsSync(join(exDir, 'archive', 'wt')), false)
  assert.equal(existsSync(join(exDir, 'public-search-tasks')), false)

  const summary = JSON.parse(readFileSync(summaryPath, 'utf8'))
  assert.equal(summary.runId, 'p0-smoke-30s')
  assert.equal(summary.executionMode, 'fresh_episode')
  assert.equal(summary.outcome.overall, 'maintained')
  assert.equal(summary.budgetSummary.totalArms, 4)
  assert.equal(summary.budgetSummary.billableUsageComplete, true)
  assert.equal(summary.budgetSummary.telemetryComplete, false)
  assert.equal(summary.models.evaluate, 'deepseek-flash')
  assert.equal(summary.models.recordSource, 'not_applicable')

  const progress = readFileSync(progressPath, 'utf8')
  assert.equal((progress.match(/\[tbench\] start /g) ?? []).length, 4)
  assert.equal((progress.match(/\[tbench\] done {2}/g) ?? []).length, 4)

  const walk = (dir) => {
    const out = []
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) out.push(...walk(full))
      else if (entry.isFile()) out.push(full)
    }
    return out
  }
  for (const f of walk(exDir)) {
    const content = readFileSync(f, 'utf8')
    assert.equal(content.includes('/home/antigravity'), false, `host path leaked in ${f}`)
    assert.equal(content.includes('/opt/nvm/'), false, `VM node path leaked in ${f}`)
    assert.equal(
      /\bsk-[A-Za-z0-9_-]{12,}|DSH_HARBOR_API_KEY|CkwK|BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY/.test(content),
      false,
      `secret marker found in ${f}`,
    )
    if (!f.endsWith('/README.md') && !f.endsWith('\\README.md')) {
      assert.equal(/DEEPSEEK_API_KEY/.test(content), false, `API key env var marker found in ${f}`)
    }
  }
})


