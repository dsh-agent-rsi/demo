#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveResearchWorkspaceDir } from '../scripts/lib/paths.mjs'

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const ALLOWED_VARIANT_KEYS = new Set(['system'])
export const PROPOSER_WORKSPACE_MODES = Object.freeze(['ephemeral', 'persistent'])

function loadOptionalSearchAnalysis(payload) {
  const analysisPath = payload?.config?.analysisFile || process.env.DSH_DEMO_ANALYSIS_FILE
  if (typeof analysisPath !== 'string' || !analysisPath.trim() || !existsSync(analysisPath)) {
    return null
  }
  try {
    const parsed = JSON.parse(readFileSync(analysisPath, 'utf8'))
    return {
      split: 'search',
      categories: parsed?.categories ?? {},
      sampleFailures: Array.isArray(parsed?.sampleFailures) ? parsed.sampleFailures.slice(0, 6) : []
    }
  } catch {
    return null
  }
}

function sanitizeSearchTaskSummaries(rawSummaries) {
  if (!rawSummaries || typeof rawSummaries !== 'object' || Array.isArray(rawSummaries)) return null
  const out = {}
  let hasEntries = false
  for (const [candId, list] of Object.entries(rawSummaries)) {
    if (!Array.isArray(list) || list.length === 0) continue
    out[candId] = list.map(item => ({
      taskId: item?.taskId ?? null,
      status: item?.status ?? null,
      passRate: item?.passRate ?? null,
      flaky: item?.flaky ?? null,
      score: item?.score ?? null,
      failedEvaluators: Array.isArray(item?.failedEvaluators) ? item.failedEvaluators : []
    }))
    hasEntries = true
  }
  return hasEntries ? out : null
}

export function buildOptimizerPrompt(payload) {
  const maxProposals = Number.isSafeInteger(payload?.maxProposals) && payload.maxProposals > 0
    ? payload.maxProposals
    : 2
  const analysis = loadOptionalSearchAnalysis(payload)
  const taskSummaries = sanitizeSearchTaskSummaries(payload?.searchTaskSummaries)
  const sanitizedHistory = (Array.isArray(payload?.history) ? payload.history : []).map(h => ({
    id: h?.id,
    status: h?.status,
    stage: h?.stage ?? null,
    hypothesis: h?.hypothesis ?? null,
    reason: h?.reason ?? null,
    metrics: h?.metrics
      ? {
          passRate: h.metrics.passRate ?? null,
          strictPassRate: h.metrics.strictPassRate ?? null,
          score: h.metrics.score ?? null,
          treeSteps: h.metrics.treeSteps ?? null,
          treeOutputTokens: h.metrics.treeOutputTokens ?? null
        }
      : null,
    validation: h?.validation ?? null
  }))

  const parentSystem = payload?.parent?.variant?.system ?? ''
  const maxSystemChars = payload?.config?.maxSystemChars ?? 4500
  const isTbench = payload?.config?.dataset === 'terminal-bench'
  const publicSearchTasksDir = typeof payload?.config?.publicSearchTasksDir === 'string' && payload.config.publicSearchTasksDir.trim()
    ? payload.config.publicSearchTasksDir.trim()
    : null

  const roleLine = isTbench
    ? 'You are an autonomous Harness RSI optimizer improving a terminal software/systems engineering agent system prompt for Terminal-Bench Fresh-Episode tasks.'
    : 'You are an autonomous Harness RSI optimizer improving a SQL analyst system prompt.'
  const boundaryLine = isTbench
    ? 'Do NOT inspect Host Vault benchmarks, solution/solve.sh, tests/, verifiers, Validation tasks, or Holdout tasks. Use only the Search-split summary below' +
      (publicSearchTasksDir ? ` and the read-only Search instruction.md files under ${publicSearchTasksDir}` : '') +
      ' (plus your own notes in your current working directory if persistent).'
    : 'Do NOT inspect dataset files, holdout datasets, or answer keys. Use only the Search-split summary below (and your own notes in your current working directory if persistent).'

  return [
    roleLine,
    boundaryLine,
    '',
    `Round: ${payload?.round ?? 1}`,
    `Max proposals to emit: ${maxProposals}`,
    `Allowed variant fields: ["system"] ONLY (max ${maxSystemChars} chars).`,
    ...(publicSearchTasksDir ? [`Authorized Search-only task instructions dir: ${publicSearchTasksDir}`] : []),
    '',
    'Current parent system prompt:',
    '```markdown',
    parentSystem,
    '```',
    '',
    'Search-only history:',
    JSON.stringify(sanitizedHistory, null, 2),
    ...(taskSummaries ? ['', 'Search-only per-task outcomes:', JSON.stringify(taskSummaries, null, 2)] : []),
    ...(analysis ? ['', 'Search-only failure analysis:', JSON.stringify(analysis, null, 2)] : []),
    '',
    'Respond with ONLY a JSON object matching this exact schema:',
    '{',
    '  "proposals": [',
    '    {',
    '      "name": "cand-r1-short-slug",',
    '      "hypothesis": "One concise sentence explaining what changed and why.",',
    '      "variant": { "system": "<full updated system prompt>" }',
    '    }',
    '  ],',
    '  "stop": false,',
    '  "reason": "Optional summary"',
    '}',
    '',
    'Rules:',
    '- Proposal names must match /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/ and cannot be "baseline" or "seed".',
    '- Do not include any variant field other than "system".',
    '- If no promising improvement remains, return {"proposals": [], "stop": true, "reason": "..."}.'
  ].join('\n')
}

export function extractJsonObject(stdout) {
  const text = String(stdout ?? '').trim()
  if (!text) throw new Error('External optimizer returned empty stdout.')

  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    // Try fenced JSON block extraction.
  }

  const fences = [...text.matchAll(/```(?:json)?\s*\r?\n([\s\S]*?)```/gi)]
  for (let i = fences.length - 1; i >= 0; i--) {
    try {
      return JSON.parse(fences[i][1].trim())
    } catch {
      // Keep scanning.
    }
  }
  throw new Error(`External optimizer did not return valid JSON: ${text.slice(0, 300)}`)
}

export function validateExternalOutput(raw, { maxProposals = 2, maxSystemChars = 4500 } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('External optimizer output must be a JSON object.')
  }
  if (!Array.isArray(raw.proposals)) {
    throw new Error('External optimizer output must contain a "proposals" array.')
  }
  if (raw.proposals.length > maxProposals) {
    throw new Error(`External optimizer returned ${raw.proposals.length} proposals, exceeding limit ${maxProposals}.`)
  }
  if (raw.stop !== undefined && typeof raw.stop !== 'boolean') {
    throw new Error('External optimizer output "stop" must be a boolean.')
  }
  const seen = new Set()
  const proposals = raw.proposals.map((p, idx) => {
    if (!p || typeof p !== 'object' || Array.isArray(p)) {
      throw new Error(`Invalid proposal at index ${idx}: expected object.`)
    }
    const name = p.name
    if (typeof name !== 'string' || !NAME_RE.test(name) || name === 'baseline' || name === 'seed') {
      throw new Error(`Invalid proposal name "${String(name)}" at index ${idx}.`)
    }
    if (seen.has(name)) {
      throw new Error(`Duplicate proposal name "${name}".`)
    }
    seen.add(name)

    if (!p.variant || typeof p.variant !== 'object' || Array.isArray(p.variant)) {
      throw new Error(`Invalid proposal variant for "${name}": expected object.`)
    }
    for (const key of Object.keys(p.variant)) {
      if (!ALLOWED_VARIANT_KEYS.has(key)) {
        throw new Error(`Disallowed variant field "${key}" in proposal "${name}". Only "system" is allowed.`)
      }
    }
    if (typeof p.variant.system !== 'string' || !p.variant.system.trim()) {
      throw new Error(`Proposal "${name}" must provide a non-empty variant.system string.`)
    }
    if (p.variant.system.length > maxSystemChars) {
      throw new Error(`Proposal "${name}" system prompt exceeds maxSystemChars (${p.variant.system.length} > ${maxSystemChars}).`)
    }
    return {
      name,
      hypothesis: typeof p.hypothesis === 'string' && p.hypothesis.trim() ? p.hypothesis.trim() : null,
      variant: { system: p.variant.system }
    }
  })

  return {
    proposals,
    stop: raw.stop ?? false,
    ...(typeof raw.reason === 'string' && raw.reason.trim() ? { reason: raw.reason } : {})
  }
}

function normalizeOptionalUsage(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const fields = ['inputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'outputTokens', 'reasoningTokens']
  const out = {}
  let any = false
  for (const k of fields) {
    if (typeof raw[k] === 'number' && Number.isFinite(raw[k]) && raw[k] >= 0) {
      out[k] = raw[k]
      any = true
    } else {
      out[k] = null
    }
  }
  return any ? out : null
}

function recordProposerUsage(cmd, payload, durationMs, parsed = null, status = 'ok') {
  const usageFile = process.env.DSH_DEMO_PROPOSER_USAGE_FILE
  if (!usageFile || !String(usageFile).trim()) return
  const firstToken = Array.isArray(cmd) ? String(cmd[0] ?? '') : String(cmd ?? '').trim().split(/\s+/)[0]
  const usage = normalizeOptionalUsage(parsed?.usage)
  const costUsd = typeof parsed?.costUsd === 'number' && Number.isFinite(parsed.costUsd) && parsed.costUsd >= 0
    ? parsed.costUsd
    : null
  const hasBillableTokens = Boolean(usage && typeof usage.inputTokens === 'number' && typeof usage.outputTokens === 'number')
  const entry = {
    timestamp: new Date().toISOString(),
    round: payload?.round ?? null,
    command: firstToken ? basename(firstToken.replace(/^['"]|['"]$/g, '')) : 'unknown',
    status,
    durationMs,
    usage,
    costUsd,
    costKnown: costUsd !== null || hasBillableTokens
  }
  try {
    mkdirSync(dirname(usageFile), { recursive: true })
    appendFileSync(usageFile, JSON.stringify(entry) + '\n', 'utf8')
  } catch {
    // Non-fatal: do not break proposer contract if telemetry log cannot be written.
  }
}

export function prepareProposerWorkspace({ mode = 'ephemeral', workspaceDir = null } = {}) {
  if (!PROPOSER_WORKSPACE_MODES.includes(mode)) {
    throw new Error(`Invalid proposer workspaceMode "${String(mode)}": expected one of ${PROPOSER_WORKSPACE_MODES.join(', ')}`)
  }
  if (mode === 'ephemeral') {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-demo-proposer-'))
    return {
      mode: 'ephemeral',
      dir,
      cleanup() {
        try { rmSync(dir, { recursive: true, force: true }) } catch { /* best-effort */ }
      }
    }
  }

  const dir = resolve(workspaceDir || process.env.DSH_DEMO_RESEARCH_WORKSPACE || resolveResearchWorkspaceDir())
  mkdirSync(dir, { recursive: true })
  if (!existsSync(join(dir, '.git'))) {
    const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)))
    const gitFlags = ['-c', 'core.autocrlf=false', '-c', 'core.hooksPath=', '-c', 'commit.gpgSign=false', '-c', 'tag.gpgSign=false']
    const runWsGit = args => spawnSync('git', [...gitFlags, ...args], {
      cwd: dir,
      env: gitEnv,
      encoding: 'utf8',
      windowsHide: true
    })
    const initRes = runWsGit(['init'])
    if (initRes.status === 0) {
      runWsGit(['config', 'user.name', 'dsh-demo-researcher'])
      runWsGit(['config', 'user.email', 'demo-researcher@local'])
      const gitignore = join(dir, '.gitignore')
      if (!existsSync(gitignore)) writeFileSync(gitignore, '.tmp/\n*.tmp\n', 'utf8')
      runWsGit(['add', '-A'])
      const commitRes = runWsGit(['commit', '--allow-empty', '-m', 'chore: initialize persistent demo research workspace'])
      if (commitRes.status !== 0) {
        throw new Error(`Failed to commit initial demo research workspace at ${dir}: ${(commitRes.stderr || '').trim()}`)
      }
    }
  }
  return {
    mode: 'persistent',
    dir,
    cleanup() {}
  }
}

export function runExternalOptimizer(payload, {
  agentCommand = null,
  timeoutMs = 180000,
  workspaceMode = null,
  workspaceDir = null
} = {}) {
  const cmd = agentCommand ?? payload?.config?.agentCommand ?? process.env.DSH_DEMO_PROPOSER_CMD
  if (!cmd || (Array.isArray(cmd) && cmd.length === 0) || (typeof cmd === 'string' && !cmd.trim())) {
    throw new Error(
      'External optimizer command is not configured. Pass --proposer-cmd "<cmd>" or set DSH_DEMO_PROPOSER_CMD (e.g. a CLI agent that reads prompt on stdin and prints JSON).'
    )
  }

  const effectiveMode = workspaceMode ?? payload?.config?.workspaceMode ?? process.env.DSH_DEMO_WORKSPACE_MODE ?? 'ephemeral'
  const effectiveDir = workspaceDir ?? payload?.config?.workspaceDir ?? process.env.DSH_DEMO_RESEARCH_WORKSPACE ?? null
  const prompt = buildOptimizerPrompt(payload)
  const maxProposals = Number.isSafeInteger(payload?.maxProposals) && payload.maxProposals > 0
    ? payload.maxProposals
    : 2
  const maxSystemChars = Number.isSafeInteger(payload?.config?.maxSystemChars) && payload.config.maxSystemChars > 0
    ? payload.config.maxSystemChars
    : 4500

  const sanitizedEnv = { ...process.env }
  delete sanitizedEnv.MINISHOP_DB
  delete sanitizedEnv.MINISHOP_DB_SHA256
  delete sanitizedEnv.DSH_DEMO_HOME
  delete sanitizedEnv.DSH_DEMO_SESSIONS_FILE
  delete sanitizedEnv.DSH_DEMO_ANALYSIS_FILE
  delete sanitizedEnv.DSH_DEMO_PROPOSER_USAGE_FILE
  delete sanitizedEnv.DSH_DEMO_RESEARCH_WORKSPACE
  delete sanitizedEnv.DSH_REPLAY_BIN
  delete sanitizedEnv.DSH_EVAL_BIN
  delete sanitizedEnv.DSH_READER_BIN
  delete sanitizedEnv.NPM_TOKEN
  delete sanitizedEnv.GITHUB_TOKEN
  delete sanitizedEnv.GH_TOKEN
  for (const key of Object.keys(sanitizedEnv)) {
    if (/^DSH_TBENCH_/i.test(key)) delete sanitizedEnv[key]
  }

  const ws = prepareProposerWorkspace({ mode: effectiveMode, workspaceDir: effectiveDir })
  sanitizedEnv.DSH_RSI_WORKSPACE = ws.dir
  sanitizedEnv.DSH_RSI_WORKSPACE_MODE = ws.mode

  const spawnOpts = {
    cwd: ws.dir,
    env: sanitizedEnv,
    input: prompt,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    timeout: timeoutMs,
    windowsHide: true
  }
  const startedAt = Date.now()
  let res
  try {
    res = Array.isArray(cmd)
      ? spawnSync(cmd[0], cmd.slice(1), spawnOpts)
      : spawnSync(cmd, { ...spawnOpts, shell: true })
  } finally {
    ws.cleanup()
  }
  const durationMs = Date.now() - startedAt

  if (res.error) {
    recordProposerUsage(cmd, payload, durationMs, null, 'error')
    if (res.error.code === 'ETIMEDOUT') {
      throw new Error(`External optimizer timed out after ${timeoutMs}ms.`)
    }
    throw new Error(`Failed to execute external optimizer: ${res.error.message}`)
  }
  if (res.status !== 0) {
    recordProposerUsage(cmd, payload, durationMs, null, 'error')
    const detail = (res.stderr || res.stdout || '').trim().slice(0, 400) || `exit status ${res.status}`
    throw new Error(`External optimizer failed (exit ${res.status}): ${detail}`)
  }

  let parsed
  try {
    parsed = extractJsonObject(res.stdout)
  } catch (err) {
    recordProposerUsage(cmd, payload, durationMs, null, 'invalid_json')
    throw err
  }
  recordProposerUsage(cmd, payload, durationMs, parsed, 'ok')
  return validateExternalOutput(parsed, { maxProposals, maxSystemChars })
}

const isMain = (() => {
  if (!process.argv[1]) return false
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)) } catch { return resolve(process.argv[1]) === fileURLToPath(import.meta.url) }
})()
if (isMain) {
  try {
    const raw = readFileSync(0, 'utf8').replace(/^\uFEFF/, '')
    const payload = JSON.parse(raw)
    const out = runExternalOptimizer(payload)
    console.log(JSON.stringify(out))
  } catch (err) {
    console.log(JSON.stringify({
      schemaVersion: 1,
      producer: 'dsh-agent-rsi/demo-external-proposer',
      error: { message: err.message }
    }))
    process.exit(1)
  }
}
