#!/usr/bin/env node
import { isDirectRun, resolveCoreBins } from './lib/paths.mjs'
import { spawnBin } from './lib/proc.mjs'

function checkCommand(bin, args = ['--version']) {
  const res = spawnBin(bin, args, { encoding: 'utf8', windowsHide: true, timeout: 10000 })
  if (res.error || res.status !== 0) {
    return { available: false, version: null, detail: res.error?.message || (res.stderr || res.stdout || '').trim().slice(0, 120) || 'not found' }
  }
  const version = (res.stdout || res.stderr || '').trim().split(/\r?\n/)[0] || 'ok'
  return { available: true, version, detail: null }
}

async function checkNodeSqlite() {
  try {
    const mod = await import('node:sqlite')
    return { available: typeof mod.DatabaseSync === 'function', detail: typeof mod.DatabaseSync === 'function' ? 'DatabaseSync available' : 'DatabaseSync missing' }
  } catch (err) {
    return { available: false, detail: err.message }
  }
}

export async function runDoctor() {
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
  const proposerClis = {
    claude: checkCommand('claude', ['--version']).available,
    codex: checkCommand('codex', ['--version']).available,
    dsh: dsh.available,
    envCmd: Boolean(process.env.DSH_DEMO_PROPOSER_CMD?.trim())
  }
  const apiKeyHints = [
    'DEEPSEEK_API_KEY',
    'OPENAI_API_KEY',
    'ANTHROPIC_API_KEY',
    'GEMINI_API_KEY'
  ].filter(name => Boolean(process.env[name]?.trim()))

  const offlineReady = nodeOk && sqlite.available && git.available &&
    core.eval.available && core.reader.available && core.orchestrator.available
  const minimalReady = offlineReady && core.replay.available && dsh.available
  const autonomousReady = minimalReady && (proposerClis.envCmd || proposerClis.claude || proposerClis.codex || proposerClis.dsh)

  return {
    platform: process.platform,
    arch: process.arch,
    node: { version: process.version, ok: nodeOk },
    sqlite,
    git,
    core,
    dsh,
    apiKeyHints,
    proposerClis,
    readiness: {
      offline: offlineReady,
      minimal: minimalReady,
      autonomous: autonomousReady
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
  lines.push(
    `  dsh          : ${report.dsh.available ? report.dsh.version : 'not installed (required for minimal/autonomous only)'}`,
    `  API key envs : ${report.apiKeyHints.length ? report.apiKeyHints.join(', ') : '(none detected; saved DSH --account also works)'}`,
    `  External CLI : ${Object.entries(report.proposerClis).filter(([, ok]) => ok).map(([k]) => k).join(', ') || '(none detected)'}`,
    '',
    `  Ready — offline: ${report.readiness.offline ? 'YES' : 'NO'} | minimal: ${report.readiness.minimal ? 'YES' : 'NO'} | autonomous: ${report.readiness.autonomous ? 'YES' : 'NO'}`
  )
  if (!report.readiness.offline) {
    lines.push('  Run `npm ci` with Node.js >= 22 and ensure Git is installed.')
  }
  return lines.join('\n')
}

if (isDirectRun(import.meta.url)) {
  const jsonMode = process.argv.includes('--json')
  const report = await runDoctor()
  console.log(jsonMode ? JSON.stringify(report, null, 2) : formatDoctorText(report))
  process.exit(report.readiness.offline ? 0 : 1)
}
