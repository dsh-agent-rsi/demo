#!/usr/bin/env node
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { isDirectRun, resolveCoreBins } from './lib/paths.mjs'
import { spawnBin } from './lib/proc.mjs'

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

function detectProviderSources(env = process.env) {
  const sources = []
  for (const name of API_KEY_ENVS) {
    if (env[name]?.trim()) {
      sources.push(`env:${name}`)
    }
  }
  const dshHome = env.DSH_HOME ? resolve(env.DSH_HOME) : join(homedir(), '.dsh')
  for (const rel of ['settings.yaml', 'settings.yml', 'auth.json', 'credentials.json', 'account.json']) {
    if (existsSync(join(dshHome, rel))) {
      sources.push(`dsh-config:${rel}`)
    }
  }
  return sources
}

function maybeVerifyAuth({ verifyAuth, dshAvailable }) {
  if (!verifyAuth) return 'not_checked'
  if (!dshAvailable) return 'unsupported'
  // Non-billing check only: verify `dsh --help` succeeds without sending any model prompt.
  const helpRes = spawnBin('dsh', ['--help'], { encoding: 'utf8', windowsHide: true, timeout: 10000 })
  if (helpRes.error || helpRes.status !== 0) return 'failed'
  return 'cli_ok_auth_untested'
}

export async function runDoctor({ verifyAuth = false, env = process.env } = {}) {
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
  const providerSources = detectProviderSources(env)
  const providerConfigured = providerSources.length > 0
  const authenticationVerified = maybeVerifyAuth({ verifyAuth, dshAvailable: dsh.available })

  const offlineRuntime = nodeOk && sqlite.available && git.available &&
    core.eval.available && core.reader.available && core.orchestrator.available
  const liveRuntime = offlineRuntime && core.replay.available && dsh.available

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

  return {
    platform: process.platform,
    arch: process.arch,
    node: { version: process.version, ok: nodeOk },
    sqlite,
    git,
    core,
    dsh,
    providerSources,
    apiKeyHints: API_KEY_ENVS.filter(name => Boolean(env[name]?.trim())),
    proposerCmdConfigured,
    detectedExternalClis,
    proposerClis: {
      ...detectedExternalClis,
      envCmd: proposerCmdConfigured
    },
    modes,
    readiness: {
      offline: modes.offline.readyToExecute,
      quick: modes.quick.readyToExecute,
      minimal: modes.minimal.readyToExecute,
      autonomous: modes.autonomous.readyToExecute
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
  lines.push(
    `  dsh          : ${report.dsh.available ? report.dsh.version : 'not installed (required for quick/minimal/autonomous only)'}`,
    `  Provider cfg : ${report.providerSources.length ? report.providerSources.join(', ') : '(none detected; pass --account if logged into DSH)'}`,
    `  Proposer env : ${report.proposerCmdConfigured ? 'DSH_DEMO_PROPOSER_CMD set' : 'not set (required for autonomous mode)'}`,
    `  Detected CLI : ${detected || '(none detected)'}`,
    '',
    '  Mode         | Runtime | Provider | Auth         | Proposer | Ready',
    '  ------------ | ------- | -------- | ------------ | -------- | -----'
  )
  for (const [modeName, m] of Object.entries(report.modes)) {
    const yn = v => (v ? 'YES' : 'NO')
    lines.push(
      `  ${modeName.padEnd(12)} | ${yn(m.runtimeAvailable).padEnd(7)} | ${yn(m.providerConfigured).padEnd(8)} | ${String(m.authenticationVerified).padEnd(12)} | ${yn(m.proposerConfigured).padEnd(8)} | ${yn(m.readyToExecute)}`
    )
  }
  if (!report.modes.offline.readyToExecute) {
    lines.push('', '  Run `npm ci` with Node.js >= 22 and ensure Git is installed.')
  } else {
    lines.push('', '  Note: Doctor does not make paid API calls. Auth stays "not_checked" unless explicitly tested.')
  }
  return lines.join('\n')
}

if (isDirectRun(import.meta.url)) {
  const jsonMode = process.argv.includes('--json')
  const verifyAuth = process.argv.includes('--verify-auth')
  const report = await runDoctor({ verifyAuth })
  console.log(jsonMode ? JSON.stringify(report, null, 2) : formatDoctorText(report))
  process.exit(report.readiness.offline ? 0 : 1)
}
