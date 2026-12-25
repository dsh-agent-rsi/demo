#!/usr/bin/env node
import { existsSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { isDirectRun, resolveCoreBins, resolveTbenchVaultDir } from './lib/paths.mjs'
import { resolveHarborInvocation } from './lib/harbor-replay.mjs'
import { spawnBin } from './lib/proc.mjs'
import { runOracleSelfCheck } from './lib/tbench-runner.mjs'
import { getTbenchPreset, inspectTbenchTasksDir } from './tbench-fetch.mjs'

const API_KEY_ENVS = [
  'DEEPSEEK_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'GEMINI_API_KEY'
]

function checkCommand(bin, args = ['--version']) {
  const res = spawnBin(bin, args, { encoding: 'utf8', windowsHide: true, timeout: 10000 })
  if (res.error || res.status !== 0) {
    return {
      available: false,
      version: null,
      detail: res.error?.message || (res.stderr || res.stdout || '').trim().slice(0, 120) || 'not found'
    }
  }
  const version = (res.stdout || res.stderr || '').trim().split(/\r?\n/)[0] || 'ok'
  return { available: true, version, detail: null }
}

async function checkNodeSqlite() {
  try {
    const mod = await import('node:sqlite')
    const ok = typeof mod.DatabaseSync === 'function'
    return { available: ok, detail: ok ? 'DatabaseSync available' : 'DatabaseSync missing' }
  } catch (err) {
    return { available: false, detail: err.message }
  }
}

const DSH_CREDENTIAL_FILES = Object.freeze([
  '.credentials.yaml',
  '.credentials.yml',
  'credentials.yaml',
  'credentials.yml',
  'credentials.json',
  'auth.json',
  'account.json'
])

const DSH_CONFIG_FILES = Object.freeze([
  'settings.yaml',
  'settings.yml'
])

function detectProviderHints(env = process.env) {
  const envKeys = []
  const dshFiles = []
  const configFiles = []
  const sources = []
  for (const name of API_KEY_ENVS) {
    if (env[name]?.trim()) {
      envKeys.push(name)
      sources.push(`env:${name}`)
    }
  }
  const dshHome = env.DSH_HOME ? resolve(env.DSH_HOME) : join(homedir(), '.dsh')
  // Existence-only check: never read or print credential/config file contents.
  for (const rel of DSH_CREDENTIAL_FILES) {
    if (existsSync(join(dshHome, rel))) {
      dshFiles.push(rel)
      sources.push(`dsh-credentials:${rel}`)
    }
  }
  for (const rel of DSH_CONFIG_FILES) {
    if (existsSync(join(dshHome, rel))) {
      configFiles.push(rel)
      sources.push(`dsh-config:${rel}`)
    }
  }
  return {
    detected: sources.length > 0,
    envKeys,
    dshFiles,
    configFiles,
    sources
  }
}

function maybeVerifyAuth({ verifyAuth, dshAvailable }) {
  if (!verifyAuth) {
    return {
      status: 'not_checked',
      detail: { mode: 'not_checked', cliProbeOk: null, accountVerified: 'not_checked' }
    }
  }
  if (!dshAvailable) {
    return {
      status: 'unsupported',
      detail: { mode: 'cli_probe_only', cliProbeOk: false, accountVerified: 'unsupported' }
    }
  }
  // Non-billing check only: verify `dsh --help` succeeds without sending any model prompt.
  const helpRes = spawnBin('dsh', ['--help'], { encoding: 'utf8', windowsHide: true, timeout: 10000 })
  const ok = !helpRes.error && helpRes.status === 0
  return {
    status: ok ? 'cli_ok_auth_untested' : 'failed',
    detail: {
      mode: 'cli_probe_only',
      cliProbeOk: ok,
      accountVerified: ok ? 'unverified' : 'failed',
      note: 'Non-billing probe tests `dsh --help` only; live account auth is not verified.'
    }
  }
}

function checkTerminalBench({
  presetName = 'smoke',
  tasksDir = null,
  verifyOracle = false,
  oracleTasks = null,
  apiKeyName = null,
  env = process.env,
  apiKeyConfigured = false,
  proposerCmdConfigured = false,
  coreEvalAndOrchOk = false
} = {}) {
  const docker = checkCommand('docker', ['info', '--format', '{{.ServerVersion}}'])
  const harborInv = resolveHarborInvocation(env)
  const harbor = harborInv
    ? {
        available: true,
        source: harborInv.source,
        version: harborInv.version ?? (harborInv.source === 'uvx:harbor' ? 'via uvx' : 'ok'),
        detail: null
      }
    : { available: false, source: null, version: null, detail: 'Install via `uv tool install harbor` or set DSH_TBENCH_HARBOR_BIN' }

  const demoHomeOverride = env.DSH_DEMO_HOME ? resolve(env.DSH_DEMO_HOME) : null
  const candidateDir = tasksDir ? resolve(tasksDir) : join(resolveTbenchVaultDir(demoHomeOverride), 'tasks')
  let datasetStatus
  if (!existsSync(candidateDir)) {
    const { manifest, all } = getTbenchPreset(presetName)
    datasetStatus = {
      fetched: false,
      ready: false,
      preset: presetName,
      tag: manifest.tag,
      expectedCommit: manifest.commit,
      actualCommit: null,
      commitMatches: null,
      tasksDir: candidateDir,
      verifiedCount: 0,
      taskCount: all.length,
      missingTasks: all.map(t => t.id),
      detail: 'Run `npm run tbench:fetch` to download pinned Terminal-Bench v4.1.0 tasks.'
    }
  } else {
    try {
      const inspected = inspectTbenchTasksDir({ tasksDir: candidateDir, presetName, requireExactCommit: false })
      datasetStatus = {
        fetched: true,
        ready: inspected.ready,
        preset: inspected.preset,
        tag: inspected.tag,
        expectedCommit: inspected.expectedCommit,
        actualCommit: inspected.actualCommit,
        commitMatches: inspected.commitMatches,
        tasksDir: inspected.tasksDir,
        verifiedCount: inspected.verifiedCount,
        taskCount: inspected.taskCount,
        missingTasks: inspected.missingTasks,
        detail: inspected.ready ? null : 'Dataset incomplete or commit mismatch; run `npm run tbench:fetch -- --force`.'
      }
    } catch (err) {
      datasetStatus = {
        fetched: false,
        ready: false,
        preset: presetName,
        tasksDir: candidateDir,
        verifiedCount: 0,
        taskCount: 0,
        missingTasks: [],
        detail: err.message
      }
    }
  }

  let oracleCheck = null
  if (verifyOracle) {
    if (!docker.available || !harbor.available || !datasetStatus.ready) {
      oracleCheck = {
        status: 'skipped',
        ok: false,
        reason: 'Oracle self-check requires running Docker daemon, Harbor CLI (or uvx), and fetched Terminal-Bench tasks.'
      }
    } else {
      const { all } = getTbenchPreset(presetName)
      const selectedIds = Array.isArray(oracleTasks) && oracleTasks.length > 0
        ? oracleTasks
        : [all[0].id]
      const selfCheck = runOracleSelfCheck({
        tasksDir: datasetStatus.tasksDir,
        taskIds: selectedIds,
        jobsDir: join(tmpdir(), `dsh-tbench-doctor-oracle-${Date.now()}`),
        envBackend: env.DSH_TBENCH_ENV?.trim() || 'docker',
        env
      })
      oracleCheck = {
        status: selfCheck.ok ? 'passed' : 'failed',
        ...selfCheck
      }
    }
  }

  const effectiveApiKeyName = apiKeyName?.trim() || env.DSH_TBENCH_API_KEY_NAME?.trim() || null
  const customApiKeySet = Boolean(effectiveApiKeyName && env[effectiveApiKeyName]?.trim())
  const runtimeAvailable = coreEvalAndOrchOk && docker.available && harbor.available && datasetStatus.ready
  // Terminal-Bench refuses --account / host ~/.dsh mounting; requires explicit API key env var or proxy.
  const providerConfigured = Boolean(apiKeyConfigured || customApiKeySet || env.DSH_TBENCH_BASE_URL?.trim())

  return {
    docker,
    harbor,
    dataset: datasetStatus,
    oracleCheck,
    customApiKeyName: effectiveApiKeyName,
    modes: {
      'tbench-smoke': {
        runtimeAvailable,
        providerConfigured,
        authenticationVerified: 'not_checked',
        proposerConfigured: true,
        readyToExecute: runtimeAvailable && providerConfigured
      },
      'tbench-autonomous': {
        runtimeAvailable,
        providerConfigured,
        authenticationVerified: 'not_checked',
        proposerConfigured: proposerCmdConfigured,
        readyToExecute: runtimeAvailable && providerConfigured && proposerCmdConfigured
      }
    }
  }
}

export async function runDoctor({
  verifyAuth = false,
  dataset = 'minishop',
  preset = 'smoke',
  tasksDir = null,
  verifyOracle = false,
  oracleTasks = null,
  apiKeyName = null,
  env = process.env
} = {}) {
  const nodeMajor = Number(process.versions.node.split('.')[0])
  const nodeOk = Number.isInteger(nodeMajor) && nodeMajor >= 22
  const sqlite = await checkNodeSqlite()
  const git = checkCommand('git', ['--version'])
  const bins = resolveCoreBins()
  const core = {
    replay: checkCommand(bins.replay, ['--version']),
    eval: checkCommand(bins.eval, ['--version']),
    reader: checkCommand(bins.reader, ['--version']),
    orchestrator: checkCommand(bins.orchestrator, ['--version'])
  }

  const dsh = checkCommand('dsh', ['--version'])
  const detectedExternalClis = {
    claude: checkCommand('claude', ['--version']).available,
    codex: checkCommand('codex', ['--version']).available,
    dsh: dsh.available
  }
  const proposerCmdConfigured = Boolean(env.DSH_DEMO_PROPOSER_CMD?.trim())
  const credentialHints = detectProviderHints(env)
  const providerSources = credentialHints.sources
  const providerConfigured = credentialHints.detected
  const authProbe = maybeVerifyAuth({ verifyAuth, dshAvailable: dsh.available })
  const authenticationVerified = authProbe.status

  const offlineRuntime = nodeOk && sqlite.available && git.available &&
    core.eval.available && core.reader.available && core.orchestrator.available
  const liveRuntime = offlineRuntime && core.replay.available && dsh.available

  const commandAvailability = {
    node: nodeOk,
    sqlite: sqlite.available,
    git: git.available,
    replay: core.replay.available,
    eval: core.eval.available,
    reader: core.reader.available,
    orchestrator: core.orchestrator.available,
    dsh: dsh.available
  }

  const modes = {
    offline: {
      runtimeAvailable: offlineRuntime,
      providerConfigured: true,
      authenticationVerified: 'not_required',
      proposerConfigured: true,
      readyToExecute: offlineRuntime
    },
    quick: {
      runtimeAvailable: liveRuntime,
      providerConfigured,
      authenticationVerified,
      proposerConfigured: true,
      readyToExecute: liveRuntime && providerConfigured
    },
    minimal: {
      runtimeAvailable: liveRuntime,
      providerConfigured,
      authenticationVerified,
      proposerConfigured: true,
      readyToExecute: liveRuntime && providerConfigured
    },
    autonomous: {
      runtimeAvailable: liveRuntime,
      providerConfigured,
      authenticationVerified,
      proposerConfigured: proposerCmdConfigured,
      readyToExecute: liveRuntime && providerConfigured && proposerCmdConfigured
    }
  }

  const includeTbench = dataset === 'terminal-bench' || verifyOracle
  const terminalBench = includeTbench
    ? checkTerminalBench({
        presetName: preset,
        tasksDir,
        verifyOracle,
        oracleTasks,
        apiKeyName,
        env,
        apiKeyConfigured: credentialHints.envKeys.length > 0,
        proposerCmdConfigured,
        coreEvalAndOrchOk: nodeOk && git.available && core.eval.available && core.reader.available && core.orchestrator.available
      })
    : null

  return {
    platform: process.platform,
    arch: process.arch,
    node: { version: process.version, ok: nodeOk },
    sqlite,
    git,
    core,
    dsh,
    commandAvailability,
    credentialHints,
    authCheck: authProbe.detail,
    providerSources,
    apiKeyHints: credentialHints.envKeys,
    proposerCmdConfigured,
    detectedExternalClis,
    proposerClis: {
      ...detectedExternalClis,
      envCmd: proposerCmdConfigured
    },
    modes,
    ...(terminalBench && { terminalBench }),
    readiness: {
      offline: modes.offline.readyToExecute,
      quick: modes.quick.readyToExecute,
      minimal: modes.minimal.readyToExecute,
      autonomous: modes.autonomous.readyToExecute,
      ...(terminalBench && {
        tbenchSmoke: terminalBench.modes['tbench-smoke'].readyToExecute,
        tbenchAutonomous: terminalBench.modes['tbench-autonomous'].readyToExecute
      })
    }
  }
}

export function formatDoctorText(report) {
  const lines = [
    'DSH Agent RSI Demo — Environment Doctor',
    `  Platform     : ${report.platform} (${report.arch})`,
    `  Node.js      : ${report.node.version} [${report.node.ok ? 'OK' : 'NEED >=22'}]`,
    `  node:sqlite  : ${report.sqlite.detail} [${report.sqlite.available ? 'OK' : 'MISSING'}]`,
    `  git          : ${report.git.available ? report.git.version : report.git.detail} [${report.git.available ? 'OK' : 'MISSING'}]`
  ]
  for (const [k, v] of Object.entries(report.core)) {
    lines.push(`  ${('dsh-' + k).padEnd(13)}: ${v.available ? v.version : v.detail} [${v.available ? 'OK' : 'MISSING'}]`)
  }
  const detected = Object.entries(report.detectedExternalClis).filter(([, ok]) => ok).map(([k]) => k).join(', ')
  const authSummary = report.authCheck
    ? `${report.authCheck.accountVerified} (mode=${report.authCheck.mode}${report.authCheck.cliProbeOk !== null ? `, cliProbeOk=${report.authCheck.cliProbeOk}` : ''})`
    : 'not_checked'
  const hints = report.credentialHints
  const hintParts = []
  if (hints?.envKeys?.length) hintParts.push(`env: ${hints.envKeys.join(', ')}`)
  if (hints?.dshFiles?.length) hintParts.push(`cred files: ${hints.dshFiles.join(', ')}`)
  if (hints?.configFiles?.length) hintParts.push(`config files: ${hints.configFiles.join(', ')}`)
  lines.push(
    `  dsh          : ${report.dsh.available ? report.dsh.version : 'not installed (required for quick/minimal/autonomous only)'}`,
    `  Cred hints   : ${hintParts.length ? hintParts.join(' | ') : '(none detected; pass --account if logged into DSH)'}`,
    `  Auth check   : ${authSummary}`,
    `  Proposer env : ${report.proposerCmdConfigured ? 'DSH_DEMO_PROPOSER_CMD set' : 'not set (required for autonomous mode)'}`,
    `  Detected CLI : ${detected || '(none detected)'}`,
    '',
    '  Mode         | Runtime | CredHint | Auth         | Proposer | Ready',
    '  ------------ | ------- | -------- | ------------ | -------- | -----'
  )
  for (const [modeName, m] of Object.entries(report.modes)) {
    const yn = v => (v ? 'YES' : 'NO')
    lines.push(
      `  ${modeName.padEnd(12)} | ${yn(m.runtimeAvailable).padEnd(7)} | ${yn(m.providerConfigured).padEnd(8)} | ${String(m.authenticationVerified).padEnd(12)} | ${yn(m.proposerConfigured).padEnd(8)} | ${yn(m.readyToExecute)}`
    )
  }

  if (report.terminalBench) {
    const tb = report.terminalBench
    lines.push(
      '',
      '  Terminal-Bench v4.1.0 (Fresh Episode / Harbor Docker):',
      `    docker       : ${tb.docker.available ? tb.docker.version : tb.docker.detail} [${tb.docker.available ? 'OK' : 'MISSING'}]`,
      `    harbor       : ${tb.harbor.available ? `${tb.harbor.version} (${tb.harbor.source})` : tb.harbor.detail} [${tb.harbor.available ? 'OK' : 'MISSING'}]`,
      `    dataset      : ${tb.dataset.ready ? `${tb.dataset.tag} (${tb.dataset.verifiedCount}/${tb.dataset.taskCount} verified, preset=${tb.dataset.preset})` : (tb.dataset.detail || 'not fetched')} [${tb.dataset.ready ? 'OK' : 'MISSING'}]`,
      `    auth policy  : API key env var or --base-url proxy only (--account / ~/.dsh mounting blocked)`,
      '',
      '    TB Mode           | Runtime | ApiKey | Auth         | Proposer | Ready',
      '    ----------------- | ------- | ------ | ------------ | -------- | -----'
    )
    for (const [modeName, m] of Object.entries(tb.modes)) {
      const yn = v => (v ? 'YES' : 'NO')
      lines.push(
        `    ${modeName.padEnd(17)} | ${yn(m.runtimeAvailable).padEnd(7)} | ${yn(m.providerConfigured).padEnd(6)} | ${String(m.authenticationVerified).padEnd(12)} | ${yn(m.proposerConfigured).padEnd(8)} | ${yn(m.readyToExecute)}`
      )
    }
    if (tb.oracleCheck) {
      lines.push('', `    Oracle self-check : ${tb.oracleCheck.status}${tb.oracleCheck.reason ? ` (${tb.oracleCheck.reason})` : ''}`)
      for (const t of tb.oracleCheck.tasks ?? []) {
        lines.push(
          `      - ${t.taskId}: ${t.ok ? 'PASS' : 'FAIL'} (nop=${t.nop?.reward ?? 'err'}, oracle=${t.oracle?.reward ?? 'err'})`
        )
      }
    }
  }

  if (!report.modes.offline.readyToExecute) {
    lines.push('', '  Run `npm ci` with Node.js >= 22 and ensure Git is installed.')
  } else {
    lines.push('', '  Note: Doctor checks local existence only and makes no paid API calls; --verify-auth probes `dsh --help` only.')
  }
  return lines.join('\n')
}

if (isDirectRun(import.meta.url)) {
  const args = process.argv.slice(2)
  const jsonMode = args.includes('--json')
  const verifyAuth = args.includes('--verify-auth')
  const verifyOracle = args.includes('--verify-oracle')
  const flagVal = (name) => {
    const idx = args.indexOf(name)
    return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : null
  }
  const dataset = flagVal('--dataset') || (verifyOracle ? 'terminal-bench' : 'minishop')
  const preset = flagVal('--preset') || 'smoke'
  const tasksDir = flagVal('--tasks-dir')
  const oracleTask = flagVal('--task')
  const apiKeyName = flagVal('--api-key-name')
  const report = await runDoctor({
    verifyAuth,
    dataset,
    preset,
    tasksDir,
    verifyOracle,
    oracleTasks: oracleTask ? [oracleTask] : null,
    apiKeyName
  })
  console.log(jsonMode ? JSON.stringify(report, null, 2) : formatDoctorText(report))
  const ok = dataset === 'terminal-bench'
    ? (verifyOracle
        ? Boolean(report.terminalBench?.oracleCheck?.ok)
        : Boolean(report.terminalBench?.modes?.['tbench-smoke']?.runtimeAvailable))
    : Boolean(report.readiness.offline)
  process.exit(ok ? 0 : 1)
}
