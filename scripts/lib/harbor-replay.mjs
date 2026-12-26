#!/usr/bin/env node
import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import {
  HARBOR_INTEGRATION_DIR,
  TBENCH_MANIFEST_PATH,
  ensureDemoRootMarker,
  isDirectRun,
  resolveRuntimeRoot,
  resolveTbenchCacheDir,
  resolveTbenchVaultDir
} from './paths.mjs'
import { spawnBin } from './proc.mjs'

export const HARBOR_REPLAY_VERSION = '0.1.0-harbor-fresh-episode'
export const EXECUTION_MODE = 'fresh_episode'
export const ENVIRONMENT_BACKEND = 'harbor-docker'
export const FRESH_SESSION_PREFIX = 'fresh:tb41:'
export const DEFAULT_PASS_THRESHOLD = 1.0
const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const DEFAULT_TBENCH_TASK_AGENT_TIMEOUT_SEC = 28800

export const FAILURE_CATEGORIES = Object.freeze([
  'none',
  'task_failed',
  'verifier_error',
  'environment_error',
  'agent_setup_error',
  'api_error',
  'timeout',
  'step_limit'
])

const API_EXCEPTION_TYPES = new Set([
  'AgentAuthenticationError',
  'ApiConnectionClosedError',
  'ApiInternalServerError',
  'ApiRateLimitError',
  'ApiUsageLimitError',
  'ContextWindowExceededError',
  'NetworkConnectionError',
  'UnsupportedModelParametersError'
])

const VERIFIER_EXCEPTION_TYPES = new Set([
  'VerifierError',
  'VerifierTimeoutError',
  'VerifierOutputParseError',
  'RewardFileNotFoundError',
  'RewardFileEmptyError',
  'AddTestsDirError',
  'DownloadVerifierDirError'
])

const TIMEOUT_EXCEPTION_TYPES = new Set([
  'AgentTimeoutError',
  'TimeoutError',
  'asyncio.TimeoutError'
])

const NOT_RESTORED = Object.freeze([
  'fresh_container_episode',
  'no_checkpoint_fork',
  'env_vars',
  'external_side_effects'
])

const SECRET_PATTERNS = [
  /Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\bsk-[A-Za-z0-9_-]{12,}\b/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g
]

function loadManifest() {
  return JSON.parse(readFileSync(TBENCH_MANIFEST_PATH, 'utf8'))
}

function findManifestTask(manifest, taskId) {
  for (const preset of Object.values(manifest.presets ?? {})) {
    const match = (preset.tasks ?? []).find(t => t.id === taskId)
    if (match) return { task: match, preset }
  }
  return { task: null, preset: null }
}

export function resolveContainedChild(baseDir, id, suffix = '', label = 'id') {
  if (typeof id !== 'string' || !SAFE_ID_RE.test(id) || id === '.' || id === '..') {
    throw new Error(`harbor-replay: invalid ${label} "${String(id)}"`)
  }
  const absBase = resolve(baseDir)
  const target = resolve(absBase, `${id}${suffix}`)
  const rel = relative(absBase, target)
  if (!rel || rel.startsWith('..') || isAbsolute(rel) || rel.includes('../') || rel.includes('..\\')) {
    throw new Error(`harbor-replay: ${label} "${id}" escapes "${absBase}"`)
  }
  return target
}

export function parseTaskAgentTimeoutSec(taskDir) {
  const tomlPath = join(taskDir, 'task.toml')
  if (!existsSync(tomlPath)) return DEFAULT_TBENCH_TASK_AGENT_TIMEOUT_SEC
  try {
    const raw = readFileSync(tomlPath, 'utf8')
    let inAgentSection = false
    for (const rawLine of raw.split(/\r?\n/)) {
      const line = rawLine.replace(/#.*$/, '').trim()
      if (!line) continue
      const sectionMatch = line.match(/^\[([^\]]+)\]$/)
      if (sectionMatch) {
        inAgentSection = sectionMatch[1].trim() === 'agent'
        continue
      }
      if (inAgentSection) {
        const kv = line.match(/^timeout_sec\s*=\s*([0-9]+(?:\.[0-9]+)?)$/)
        if (kv) {
          const parsed = Number(kv[1])
          if (Number.isFinite(parsed) && parsed > 0) return parsed
        }
      }
    }
  } catch {
    // Fall back to Terminal-Bench v4.1 default 8h timeout if task.toml is unreadable.
  }
  return DEFAULT_TBENCH_TASK_AGENT_TIMEOUT_SEC
}

export function resolveTaskIdFromSessionId(sessionId) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) {
    throw new Error('harbor-replay: missing task/session id')
  }
  const id = sessionId.startsWith(FRESH_SESSION_PREFIX)
    ? sessionId.slice(FRESH_SESSION_PREFIX.length).trim()
    : sessionId.trim()
  if (!SAFE_ID_RE.test(id) || id === '.' || id === '..') {
    throw new Error(`harbor-replay: invalid task id "${id}"`)
  }
  return id
}

const SEMVER_RE = /\b\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?\b/
const harborVersionCache = new Map()

function extractSemverLine(text) {
  const trimmed = String(text ?? '').trim()
  if (!trimmed) return null
  const match = trimmed.match(SEMVER_RE)
  if (match) return match[0]
  return trimmed.split(/\r?\n/)[0] || null
}

function probeHarborVersion(bin, prefixArgs, timeoutMs = 20000) {
  const cacheKey = `${bin}::${prefixArgs.join(' ')}`
  if (harborVersionCache.has(cacheKey)) return harborVersionCache.get(cacheKey)
  const res = spawnBin(bin, [...prefixArgs, '--version'], { encoding: 'utf8', timeout: timeoutMs, windowsHide: true })
  const version = (!res.error && res.status === 0)
    ? extractSemverLine(res.stdout || res.stderr || '')
    : null
  harborVersionCache.set(cacheKey, version)
  return version
}

export function resolveHarborInvocation(env = process.env) {
  const explicit = env.DSH_TBENCH_HARBOR_BIN?.trim()
  if (explicit) {
    return {
      bin: explicit,
      prefixArgs: [],
      source: 'env:DSH_TBENCH_HARBOR_BIN',
      version: probeHarborVersion(explicit, [], 10000)
    }
  }
  const direct = spawnBin('harbor', ['--version'], { encoding: 'utf8', timeout: 10000, windowsHide: true })
  if (!direct.error && direct.status === 0) {
    return {
      bin: 'harbor',
      prefixArgs: [],
      source: 'path:harbor',
      version: extractSemverLine(direct.stdout || direct.stderr || '')
    }
  }
  const uvx = spawnBin('uvx', ['--version'], { encoding: 'utf8', timeout: 10000, windowsHide: true })
  if (!uvx.error && uvx.status === 0) {
    const prefixArgs = ['--from', 'harbor', 'harbor']
    return {
      bin: 'uvx',
      prefixArgs,
      source: 'uvx:harbor',
      version: probeHarborVersion('uvx', prefixArgs, 20000)
    }
  }
  return null
}

export function probeDockerServerVersion() {
  const res = spawnBin('docker', ['info', '--format', '{{.ServerVersion}}'], {
    encoding: 'utf8',
    timeout: 8000,
    windowsHide: true
  })
  if (res.error || res.status !== 0) return null
  return (res.stdout || '').trim() || null
}

function firstFiniteNumber(obj, keys) {
  if (!obj || typeof obj !== 'object') return null
  for (const key of keys) {
    const val = obj[key]
    if (typeof val === 'number' && Number.isFinite(val)) return val
  }
  return null
}

function extractUsageObject(ev) {
  if (ev && typeof ev.usage === 'object' && ev.usage !== null) return ev.usage
  for (const key of ['message', 'result', 'step', 'response', 'data']) {
    const nested = ev?.[key]
    if (nested && typeof nested === 'object' && nested.usage && typeof nested.usage === 'object') {
      return nested.usage
    }
  }
  return null
}

/**
 * Parses raw DSH JSONL event stream (`agent/dsh-events.jsonl`) into strictly
 * separated 5-field token telemetry (preserving `null` for unreported fields)
 * and step/tool/text summaries.
 */
export function parseDshEventsJsonl(jsonlText) {
  const usage = {
    inputTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    outputTokens: null,
    reasoningTokens: null
  }
  const addMetric = (field, val) => {
    if (typeof val === 'number' && Number.isFinite(val)) {
      usage[field] = (usage[field] ?? 0) + val
    }
  }

  let steps = 0
  let modelCalls = 0
  let toolCalls = 0
  let toolErrors = 0
  let dshSessionId = null
  let finalText = ''
  let lastTextChunk = ''
  let terminalReasonKind = null
  const errorEvents = []
  const events = []
  let currentStep = 0

  for (const rawLine of String(jsonlText ?? '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || !line.startsWith('{')) continue
    let ev
    try {
      ev = JSON.parse(line)
    } catch {
      continue
    }
    if (!ev || typeof ev !== 'object') continue

    const type = ev.type
    if (type === 'session' && typeof ev.sessionId === 'string' && ev.sessionId) {
      dshSessionId = ev.sessionId
    } else if (type === 'status') {
      if (ev.phase === 'step_start') {
        currentStep += 1
      } else if (ev.phase === 'step_end') {
        steps += 1
        modelCalls += 1
        const u = extractUsageObject(ev)
        if (u) {
          addMetric('inputTokens', firstFiniteNumber(u, ['inputTokens', 'input', 'input_tokens', 'prompt_tokens']))
          addMetric('cacheReadTokens', firstFiniteNumber(u, ['cacheReadTokens', 'cachedInputTokens', 'cacheRead', 'cache_read_input_tokens']))
          addMetric('cacheWriteTokens', firstFiniteNumber(u, ['cacheWriteTokens', 'cacheWrite', 'cache_creation_input_tokens']))
          addMetric('outputTokens', firstFiniteNumber(u, ['outputTokens', 'output', 'output_tokens', 'completion_tokens']))
          addMetric('reasoningTokens', firstFiniteNumber(u, ['reasoningTokens', 'reasoning_tokens', 'thinkingTokens', 'thinking_tokens']))
        }
      }
      if (ev.reason && typeof ev.reason === 'object' && ev.reason.kind === 'error') {
        errorEvents.push(ev.reason)
      }
    } else if (type === 'tool_call') {
      toolCalls += 1
    } else if (type === 'tool_result') {
      if (ev.error != null || ev.status === 'error' || ev.isError === true) {
        toolErrors += 1
      }
    } else if (type === 'text' && typeof ev.text === 'string') {
      lastTextChunk = ev.text
    } else if (type === 'final') {
      if (!dshSessionId && typeof ev.sessionId === 'string' && ev.sessionId) {
        dshSessionId = ev.sessionId
      }
      if (typeof ev.text === 'string' && ev.text) {
        finalText = ev.text
      }
      if (ev.reason && typeof ev.reason === 'object' && typeof ev.reason.kind === 'string') {
        terminalReasonKind = ev.reason.kind
        if (ev.reason.kind === 'error') errorEvents.push(ev.reason)
      }
    } else if (type === 'error') {
      errorEvents.push(ev)
    }

    events.push({ step: currentStep || 1, event: ev })
  }

  return {
    dshSessionId,
    steps,
    modelCalls,
    toolCalls,
    toolErrors,
    usage,
    finalText: finalText || lastTextChunk,
    terminalReasonKind,
    errorEvents,
    events
  }
}

/**
 * Reads Harbor verifier output strictly enforcing `reward.json` precedence over `reward.txt`
 * and preserving multi-metric dictionaries and CTRF summaries.
 */
export function readHarborVerifierOutput(trialDir, resultJson = null) {
  const verifierDir = trialDir ? join(trialDir, 'verifier') : null
  const rewardJsonPath = verifierDir ? join(verifierDir, 'reward.json') : null
  const rewardTxtPath = verifierDir ? join(verifierDir, 'reward.txt') : null
  const ctrfPath = verifierDir ? join(verifierDir, 'ctrf.json') : null

  let source = null
  let rewards = null
  let parseError = null

  if (rewardJsonPath && existsSync(rewardJsonPath)) {
    source = 'reward.json'
    try {
      const raw = readFileSync(rewardJsonPath, 'utf8').trim()
      if (!raw) throw new Error('reward.json is empty')
      const parsed = JSON.parse(raw)
      if (typeof parsed === 'number' && Number.isFinite(parsed)) {
        rewards = { reward: parsed }
      } else if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const entries = Object.entries(parsed)
        if (entries.length === 0) throw new Error('reward.json object has no metrics')
        const out = {}
        for (const [k, v] of entries) {
          if (typeof v !== 'number' || !Number.isFinite(v)) {
            throw new Error(`Non-finite or non-numeric reward value for "${k}" in reward.json`)
          }
          out[k] = v
        }
        rewards = out
      } else {
        throw new Error('reward.json must be a finite number or numeric object')
      }
    } catch (err) {
      parseError = err.message
    }
  } else if (rewardTxtPath && existsSync(rewardTxtPath)) {
    source = 'reward.txt'
    try {
      const raw = readFileSync(rewardTxtPath, 'utf8').trim()
      if (!raw) throw new Error('reward.txt is empty')
      const num = Number(raw)
      if (!Number.isFinite(num)) throw new Error(`Non-finite numeric value "${raw}" in reward.txt`)
      rewards = { reward: num }
    } catch (err) {
      parseError = err.message
    }
  } else if (resultJson?.verifier_result?.rewards && typeof resultJson.verifier_result.rewards === 'object') {
    source = 'result.json'
    const out = {}
    for (const [k, v] of Object.entries(resultJson.verifier_result.rewards)) {
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        parseError = `Non-finite reward "${k}" in result.json`
        break
      }
      out[k] = v
    }
    if (!parseError && Object.keys(out).length > 0) {
      rewards = out
    }
  }

  let ctrfSummary = null
  if (ctrfPath && existsSync(ctrfPath)) {
    try {
      const ctrf = JSON.parse(readFileSync(ctrfPath, 'utf8'))
      const summary = ctrf?.results?.summary
      const tests = Array.isArray(ctrf?.results?.tests) ? ctrf.results.tests : []
      if (summary && typeof summary === 'object') {
        ctrfSummary = {
          tool: ctrf?.results?.tool?.name ?? null,
          tests: typeof summary.tests === 'number' ? summary.tests : tests.length,
          passed: typeof summary.passed === 'number' ? summary.passed : null,
          failed: typeof summary.failed === 'number' ? summary.failed : null,
          skipped: typeof summary.skipped === 'number' ? summary.skipped : null,
          failedNames: tests.filter(t => t?.status === 'failed').map(t => t.name).slice(0, 20)
        }
      }
    } catch {
      ctrfSummary = { parseError: true }
    }
  }

  return {
    source,
    rewards,
    parseError,
    ctrfSummary
  }
}

export function resolvePrimaryMetric(rewards, preferredMetric = null) {
  if (!rewards || typeof rewards !== 'object') {
    return { ok: false, key: null, value: null, error: 'Missing verifier rewards.' }
  }
  const keys = Object.keys(rewards)
  if (keys.length === 0) {
    return { ok: false, key: null, value: null, error: 'Verifier rewards object is empty.' }
  }
  if (preferredMetric) {
    if (Object.hasOwn(rewards, preferredMetric)) {
      return { ok: true, key: preferredMetric, value: rewards[preferredMetric], error: null }
    }
    return {
      ok: false,
      key: null,
      value: null,
      error: `Requested primary metric "${preferredMetric}" not found in rewards (${keys.join(', ')}).`
    }
  }
  if (Object.hasOwn(rewards, 'reward')) {
    return { ok: true, key: 'reward', value: rewards.reward, error: null }
  }
  if (keys.length === 1) {
    return { ok: true, key: keys[0], value: rewards[keys[0]], error: null }
  }
  return {
    ok: false,
    key: null,
    value: null,
    error: `Ambiguous multi-metric reward.json (${keys.join(', ')}): specify primary_metric or include a "reward" key.`
  }
}

/**
 * Classifies a Harbor trial into distinct bounded failure categories so
 * infrastructure, setup, API, and verifier faults never masquerade as reward=0.
 */
export function classifyHarborTrial({
  resultJson = null,
  verifierOutput = null,
  dshMetrics = null,
  runtimeSummary = null,
  procExitCode = 0,
  procTimedOut = false,
  primaryMetric = null,
  passThreshold = DEFAULT_PASS_THRESHOLD
} = {}) {
  const exc = resultJson?.exception_info ?? null
  const excType = typeof exc?.exception_type === 'string' ? exc.exception_type : null
  const excMsg = typeof exc?.exception_message === 'string' ? exc.exception_message : null
  const rewardValid = resultJson?.reward_valid === true
  const metric = verifierOutput && !verifierOutput.parseError
    ? resolvePrimaryMetric(verifierOutput.rewards, primaryMetric)
    : { ok: false, key: null, value: null, error: verifierOutput?.parseError || 'No verifier output found.' }

  if (procTimedOut || (excType && TIMEOUT_EXCEPTION_TYPES.has(excType))) {
    if (rewardValid && metric.ok) {
      return {
        failureCategory: metric.value >= passThreshold ? 'none' : 'timeout',
        armStatus: 'timeout',
        evalStatus: metric.value >= passThreshold ? 'pass' : 'fail',
        primaryKey: metric.key,
        primaryScore: metric.value,
        reason: excMsg || 'Agent execution timed out (verifier graded post-timeout artifacts).'
      }
    }
    return {
      failureCategory: 'timeout',
      armStatus: 'timeout',
      evalStatus: 'error',
      primaryKey: null,
      primaryScore: null,
      reason: excMsg || 'Harbor trial timed out without a valid verifier result.'
    }
  }

  if (excType && API_EXCEPTION_TYPES.has(excType)) {
    return {
      failureCategory: 'api_error',
      armStatus: 'error',
      evalStatus: 'error',
      primaryKey: null,
      primaryScore: null,
      reason: `${excType}: ${excMsg ?? 'API error during agent execution.'}`
    }
  }

  if (excType && VERIFIER_EXCEPTION_TYPES.has(excType)) {
    return {
      failureCategory: 'verifier_error',
      armStatus: 'error',
      evalStatus: 'error',
      primaryKey: null,
      primaryScore: null,
      reason: `${excType}: ${excMsg ?? 'Verifier execution failed.'}`
    }
  }

  const stepLimited = Boolean(runtimeSummary?.rootLimited || runtimeSummary?.treeLimited)
  if (
    excType === 'NonZeroAgentExitCodeError' &&
    stepLimited &&
    Boolean(resultJson?.agent_execution?.started_at) &&
    (dshMetrics?.terminalReasonKind === 'blocked' || dshMetrics == null)
  ) {
    if (rewardValid && metric.ok) {
      const passed = metric.value >= passThreshold
      return {
        failureCategory: passed ? 'none' : 'step_limit',
        armStatus: 'step_limit',
        evalStatus: passed ? 'pass' : 'fail',
        primaryKey: metric.key,
        primaryScore: metric.value,
        reason: passed
          ? `Hit ${runtimeSummary.limitScope || 'step'} limit, but verifier passed (${metric.key}=${metric.value}).`
          : `Hit ${runtimeSummary.limitScope || 'step'} limit and verifier failed (${metric.key}=${metric.value}).`
      }
    }
    return {
      failureCategory: 'verifier_error',
      armStatus: 'step_limit',
      evalStatus: 'error',
      primaryKey: null,
      primaryScore: null,
      reason: verifierOutput?.parseError || (!rewardValid ? 'Hit step limit and Harbor marked reward_valid=false.' : metric.error)
    }
  }

  if (exc !== null) {
    const agentExecRan = Boolean(resultJson?.agent_execution?.started_at)
    const agentSetupRan = Boolean(resultJson?.agent_setup?.started_at)
    const envSetupFinished = Boolean(resultJson?.environment_setup?.finished_at)
    let category = 'environment_error'
    if (envSetupFinished && agentSetupRan && !agentExecRan) {
      category = 'agent_setup_error'
    } else if (agentExecRan && resultJson?.verifier?.started_at && !rewardValid) {
      category = 'verifier_error'
    } else if (agentExecRan && /API|401|403|429|rate limit|auth|credit|quota/i.test(excMsg || '')) {
      category = 'api_error'
    }
    return {
      failureCategory: category,
      armStatus: 'error',
      evalStatus: 'error',
      primaryKey: null,
      primaryScore: null,
      reason: `${excType || 'TrialException'}: ${excMsg || 'Harbor trial exited with an exception.'}`
    }
  }

  if (!resultJson) {
    return {
      failureCategory: 'environment_error',
      armStatus: 'error',
      evalStatus: 'error',
      primaryKey: null,
      primaryScore: null,
      reason: `Harbor produced no trial result.json (exit=${procExitCode}).`
    }
  }

  if (verifierOutput?.parseError || !rewardValid || !metric.ok) {
    return {
      failureCategory: 'verifier_error',
      armStatus: 'error',
      evalStatus: 'error',
      primaryKey: null,
      primaryScore: null,
      reason: verifierOutput?.parseError || (!rewardValid ? 'Harbor marked reward_valid=false.' : metric.error)
    }
  }

  const passed = metric.value >= passThreshold
  if (stepLimited) {
    return {
      failureCategory: passed ? 'none' : 'step_limit',
      armStatus: 'step_limit',
      evalStatus: passed ? 'pass' : 'fail',
      primaryKey: metric.key,
      primaryScore: metric.value,
      reason: passed
        ? `Hit ${runtimeSummary.limitScope || 'step'} limit, but verifier passed (${metric.key}=${metric.value}).`
        : `Hit ${runtimeSummary.limitScope || 'step'} limit and verifier failed (${metric.key}=${metric.value}).`
    }
  }

  if (passed) {
    return {
      failureCategory: 'none',
      armStatus: 'completed',
      evalStatus: 'pass',
      primaryKey: metric.key,
      primaryScore: metric.value,
      reason: `Verifier passed (${metric.key}=${metric.value}, source=${verifierOutput.source}).`
    }
  }

  return {
    failureCategory: 'task_failed',
    armStatus: dshMetrics?.terminalReasonKind === 'error' ? 'error' : 'completed',
    evalStatus: 'fail',
    primaryKey: metric.key,
    primaryScore: metric.value,
    reason: `Verifier failed (${metric.key}=${metric.value} < ${passThreshold}, source=${verifierOutput.source}).`
  }
}

export function redactText(text, extraSecrets = []) {
  let out = String(text ?? '')
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, '[REDACTED]')
  }
  for (const secret of extraSecrets) {
    if (typeof secret === 'string' && secret.length >= 8) {
      out = out.split(secret).join('[REDACTED]')
    }
  }
  return out
}

function emitProgressLine(line, env = process.env) {
  if (env.DSH_TBENCH_QUIET === '1' || env.DSH_TBENCH_QUIET === 'true') return
  const progressFile = env.DSH_TBENCH_PROGRESS_FILE?.trim()
  if (progressFile) {
    try {
      mkdirSync(dirname(progressFile), { recursive: true })
      appendFileSync(progressFile, line, 'utf8')
      return
    } catch {
      // Fall back to stderr if progress file cannot be written; never abort a trial.
    }
  }
  process.stderr.write(line)
}

export function projectDiagnosticEvents(events, {
  detail = 'summary',
  stepRange = null,
  tools = null,
  failedOnly = false,
  maxPayloadBytes = 4096,
  extraSecrets = []
} = {}) {
  const toolSet = Array.isArray(tools) && tools.length > 0 ? new Set(tools) : null
  const truncate = (value) => {
    const str = redactText(typeof value === 'string' ? value : JSON.stringify(value ?? ''), extraSecrets)
    const buf = Buffer.from(str, 'utf8')
    if (buf.length <= maxPayloadBytes) return { text: str, truncated: false }
    return { text: buf.subarray(0, maxPayloadBytes).toString('utf8') + '…', truncated: true }
  }

  const out = []
  for (const entry of events ?? []) {
    const step = entry.step ?? 1
    const ev = entry.event
    if (!ev || typeof ev !== 'object') continue
    // Never leak hidden reasoning/thinking streams at any detail level.
    if (ev.type === 'thinking') continue
    if (Array.isArray(stepRange) && (step < stepRange[0] || step > stepRange[1])) continue

    if (toolSet && (ev.type === 'tool_call' || ev.type === 'tool_result')) {
      const tName = ev.tool || ev.name
      if (tName && !toolSet.has(tName)) continue
    }
    if (failedOnly) {
      const isErr = ev.type === 'error' ||
        (ev.type === 'tool_result' && (ev.error != null || ev.status === 'error' || ev.isError === true)) ||
        (ev.type === 'status' && ev.reason?.kind === 'error')
      if (!isErr) continue
    }

    if (detail === 'summary') {
      out.push({
        step,
        type: ev.type,
        ...(ev.phase && { phase: ev.phase }),
        ...(ev.tool && { tool: ev.tool }),
        ...(ev.status && { status: ev.status }),
        ...(ev.type === 'text' && ev.text ? { text: truncate(ev.text).text } : {}),
        ...(ev.type === 'final' && ev.text ? { text: truncate(ev.text).text } : {})
      })
    } else {
      const projected = { step, type: ev.type }
      if (ev.phase) projected.phase = ev.phase
      if (ev.tool || ev.name) projected.tool = ev.tool || ev.name
      if (ev.callId || ev.id) projected.callId = ev.callId || ev.id
      if (ev.status) projected.status = ev.status
      if (ev.input !== undefined) projected.input = truncate(ev.input)
      if (ev.result !== undefined) projected.result = truncate(ev.result)
      if (ev.error !== undefined) projected.error = truncate(ev.error)
      if (ev.text !== undefined) projected.text = truncate(ev.text)
      out.push(projected)
    }
  }
  return out
}

function findTrialDir(jobDir) {
  if (!existsSync(jobDir)) return null
  for (const entry of readdirSync(jobDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const candidate = join(jobDir, entry.name)
    if (existsSync(join(candidate, 'result.json'))) return candidate
  }
  return null
}

function resolveModelSpec(armSpec, env) {
  const rawModel = armSpec?.model || env.DSH_TBENCH_MODEL || 'deepseek-flash'
  const rawProvider = armSpec?.provider || env.DSH_TBENCH_PROVIDER || null
  if (rawModel.includes('/')) return rawModel
  if (rawProvider) return `${rawProvider}/${rawModel}`
  if (rawModel.startsWith('deepseek')) return `deepseek/${rawModel}`
  return rawModel
}

function collectRuntimeSecrets(env) {
  const secrets = []
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === 'string' && v.length >= 8 && /(?:API_KEY|TOKEN|SECRET|PASSWORD)/i.test(k)) {
      secrets.push(v)
    }
  }
  return secrets
}

function runSingleHarborArm({
  request,
  armSpec,
  group,
  repeat,
  taskId,
  taskMeta,
  taskDir,
  manifest,
  harborInv,
  dockerVersion,
  env
}) {
  if (request.account === true || armSpec?.account === true) {
    throw new Error(
      'Terminal-Bench refuses --account mode to avoid mounting host ~/.dsh credentials into containers. ' +
      'Provide an API key env var (e.g. DEEPSEEK_API_KEY) or a trusted --base-url inference proxy.'
    )
  }

  const armName = request.repeats > 1 ? `${group}-${repeat}` : group
  const outRoot = request.out || resolve(resolveRuntimeRoot(), 'runs', 'tbench-arms', randomUUID())
  const armCwd = join(outRoot, armName)
  const jobsDir = join(armCwd, '.harbor-jobs')
  const jobName = `arm-${randomUUID().slice(0, 8)}`
  const jobDir = join(jobsDir, jobName)
  const configDir = join(armCwd, '.harbor-input')
  mkdirSync(configDir, { recursive: true })
  mkdirSync(jobsDir, { recursive: true })

  const maxSteps = armSpec?.maxSteps ?? request.maxSteps ?? manifest.presets?.smoke?.defaultMaxSteps ?? 30
  const maxTreeSteps = armSpec?.maxTreeSteps ?? request.maxTreeSteps ?? null
  const rawAgentTimeout = env.DSH_TBENCH_AGENT_TIMEOUT_SEC !== undefined && String(env.DSH_TBENCH_AGENT_TIMEOUT_SEC).trim() !== ''
    ? Number(env.DSH_TBENCH_AGENT_TIMEOUT_SEC)
    : null
  if (rawAgentTimeout !== null && (!Number.isFinite(rawAgentTimeout) || rawAgentTimeout <= 0)) {
    throw new Error(`harbor-replay: invalid DSH_TBENCH_AGENT_TIMEOUT_SEC "${env.DSH_TBENCH_AGENT_TIMEOUT_SEC}" (must be positive number)`)
  }
  const agentTimeoutSec = rawAgentTimeout ?? manifest.presets?.smoke?.defaultAgentTimeoutSec ?? 900
  const baseTaskTimeoutSec = parseTaskAgentTimeoutSec(taskDir)
  const verifierTimeoutSec = taskMeta?.verifierTimeoutSec ?? 600
  const dshVersion = env.DSH_TBENCH_DSH_VERSION?.trim() || manifest.defaultDshVersion || '0.3.0-rc.4'
  const skipInstall = env.DSH_TBENCH_SKIP_INSTALL === '1' || env.DSH_TBENCH_SKIP_INSTALL === 'true'
  const baseUrl = env.DSH_TBENCH_BASE_URL?.trim() || null
  const apiKeyName = env.DSH_TBENCH_API_KEY_NAME?.trim() || null
  const reasoningEffort = armSpec?.reasoningEffort || env.DSH_TBENCH_REASONING_EFFORT?.trim() || null
  const envBackend = env.DSH_TBENCH_ENV?.trim() || 'docker'
  const modelSpec = resolveModelSpec(armSpec, env)
  const disableCache = env.DSH_TBENCH_DISABLE_CACHE === '1' || env.DSH_TBENCH_DISABLE_CACHE === 'true'
  const effectiveHome = env.DSH_DEMO_HOME?.trim() ? resolve(env.DSH_DEMO_HOME.trim()) : null
  let runtimeCacheDir = disableCache ? null : resolveTbenchCacheDir(effectiveHome)
  if (runtimeCacheDir) {
    try {
      ensureDemoRootMarker(effectiveHome ?? resolveRuntimeRoot())
      mkdirSync(runtimeCacheDir, { recursive: true })
      if (!statSync(runtimeCacheDir).isDirectory()) {
        throw new Error(`Cache path is not a directory: ${runtimeCacheDir}`)
      }
    } catch (err) {
      emitProgressLine(
        `[tbench] warn  disabling DSH runtime cache (${runtimeCacheDir}): ${err.message}\n`,
        env
      )
      runtimeCacheDir = null
    }
  }

  const agentKwargs = [
    `version=${dshVersion}`,
    `max_steps=${maxSteps}`,
    'permission_mode=danger-full-access',
    'approval_policy=never'
  ]
  if (skipInstall) agentKwargs.push('skip_install=true')
  if (runtimeCacheDir) agentKwargs.push(`runtime_cache_dir=${runtimeCacheDir}`)
  if (maxTreeSteps != null) agentKwargs.push(`max_tree_steps=${maxTreeSteps}`)
  if (reasoningEffort) agentKwargs.push(`reasoning_effort=${reasoningEffort}`)
  if (baseUrl) agentKwargs.push(`base_url=${baseUrl}`)

  if (typeof armSpec?.system === 'string' && armSpec.system.trim()) {
    const sysPath = join(configDir, 'variant-system.md')
    writeFileSync(sysPath, armSpec.system, 'utf8')
    agentKwargs.push(`system_prompt_file=${sysPath}`)
  }
  if (typeof armSpec?.patch === 'string' && armSpec.patch.trim()) {
    const patchPath = resolve(armSpec.patch)
    agentKwargs.push(`candidate_patch_file=${patchPath}`)
    const filesCandidate = join(dirname(patchPath), 'files')
    if (existsSync(filesCandidate)) {
      agentKwargs.push(`candidate_files_dir=${filesCandidate}`)
    }
  }

  const agentTimeoutMultiplier = Number((agentTimeoutSec / baseTaskTimeoutSec).toFixed(6))
  const harborArgs = [
    ...harborInv.prefixArgs,
    'run',
    '--path', taskDir,
    '--env', envBackend,
    '--agent', 'dsh_rsi_agent:DshRsiHarborAgent',
    '--model', modelSpec,
    '--jobs-dir', jobsDir,
    '--job-name', jobName,
    '--n-samples', '1',
    '--n-concurrent', '1',
    '--agent-timeout-multiplier', String(Math.max(0.001, agentTimeoutMultiplier)),
    '-y',
    '-q'
  ]
  if (apiKeyName) {
    harborArgs.push('--api-key-name', apiKeyName)
  }
  for (const kw of agentKwargs) {
    harborArgs.push('--ak', kw)
  }

  const pythonPathEntries = [HARBOR_INTEGRATION_DIR, env.PYTHONPATH].filter(Boolean)
  const childEnv = {
    ...env,
    PYTHONPATH: pythonPathEntries.join(process.platform === 'win32' ? ';' : ':')
  }

  emitProgressLine(`[tbench] start task=${taskId} arm=${armName} model=${modelSpec} maxSteps=${maxSteps}\n`, env)
  const startedAt = Date.now()
  const procTimeoutMs = (agentTimeoutSec + verifierTimeoutSec + 600) * 1000
  const res = spawnBin(harborInv.bin, harborArgs, {
    cwd: armCwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: procTimeoutMs,
    windowsHide: true,
    env: childEnv
  })
  const durationMs = Date.now() - startedAt
  const procTimedOut = res.error?.code === 'ETIMEDOUT'

  const trialDir = findTrialDir(jobDir)
  let resultJson = null
  if (trialDir && existsSync(join(trialDir, 'result.json'))) {
    try {
      resultJson = JSON.parse(readFileSync(join(trialDir, 'result.json'), 'utf8'))
    } catch {
      resultJson = null
    }
  }

  const eventsFile = trialDir ? join(trialDir, 'agent', 'dsh-events.jsonl') : null
  const dshMetrics = eventsFile && existsSync(eventsFile)
    ? parseDshEventsJsonl(readFileSync(eventsFile, 'utf8'))
    : parseDshEventsJsonl('')

  const runtimeSummaryFile = trialDir ? join(trialDir, 'agent', 'dsh-rsi-runtime.json') : null
  let runtimeSummary = null
  if (runtimeSummaryFile && existsSync(runtimeSummaryFile)) {
    try {
      runtimeSummary = JSON.parse(readFileSync(runtimeSummaryFile, 'utf8'))
    } catch {
      runtimeSummary = null
    }
  }

  const verifierOutput = readHarborVerifierOutput(trialDir, resultJson)
  const rawClassification = classifyHarborTrial({
    resultJson,
    verifierOutput,
    dshMetrics,
    runtimeSummary,
    procExitCode: res.status ?? (res.error ? 1 : 0),
    procTimedOut
  })
  const runtimeSecrets = collectRuntimeSecrets(env)
  const classification = {
    ...rawClassification,
    reason: redactText(rawClassification.reason, runtimeSecrets)
  }
  emitProgressLine(
    `[tbench] done  task=${taskId} arm=${armName} status=${classification.armStatus} ` +
    `category=${classification.failureCategory} score=${classification.primaryScore ?? 'null'} ` +
    `steps=${dshMetrics.steps} duration=${(durationMs / 1000).toFixed(1)}s\n`,
    env
  )

  const armId = `tb41-arm-${randomUUID()}`
  const storeDir = request.store || resolve(resolveRuntimeRoot(), 'runs', 'tbench-store')
  mkdirSync(storeDir, { recursive: true })
  const storeIndexPath = resolveContainedChild(storeDir, armId, '.json', 'armId')

  const modelProvider = modelSpec.includes('/') ? modelSpec.split('/')[0] : (armSpec?.provider ?? 'deepseek')
  const observedModelName = typeof resultJson?.agent_info?.model_info?.name === 'string' && resultJson.agent_info.model_info.name.trim()
    ? resultJson.agent_info.model_info.name.trim()
    : null
  const observedProvider = typeof resultJson?.agent_info?.model_info?.provider === 'string' && resultJson.agent_info.model_info.provider.trim()
    ? resultJson.agent_info.model_info.provider.trim()
    : null

  const provenance = {
    executionMode: EXECUTION_MODE,
    dataset: manifest.dataset,
    datasetVersion: manifest.version,
    datasetTag: manifest.tag,
    datasetCommit: manifest.commit,
    taskId,
    taskVersion: taskMeta?.taskVersion ?? null,
    taskChecksum: resultJson?.task_checksum ?? null,
    environmentBackend: `${envBackend === 'docker' ? ENVIRONMENT_BACKEND : `harbor-${envBackend}`}`,
    harborVersion: harborInv.version ?? null,
    dockerServerVersion: dockerVersion,
    dshVersion: resultJson?.agent_info?.version || dshVersion,
    modelSource: observedModelName ? 'observed' : 'inferred',
    verifierEnvironmentMode: resultJson?.verifier_environment_mode ?? taskMeta?.verifierEnvironmentMode ?? null,
    skipInstall,
    runtimeCacheEnabled: Boolean(runtimeCacheDir),
    baseUrlConfigured: Boolean(baseUrl),
    effectiveLimits: {
      maxSteps,
      maxTreeSteps,
      agentTimeoutSec,
      baseTaskTimeoutSec,
      verifierTimeoutSec,
      cpus: taskMeta?.cpus ?? null,
      memoryMb: taskMeta?.memoryMb ?? null
    }
  }

  const armResultArtifact = {
    schemaVersion: 1,
    armId,
    taskId,
    group,
    repeat,
    trialDir,
    eventsFile: eventsFile && existsSync(eventsFile) ? eventsFile : null,
    classification,
    verifierOutput,
    runtimeSummary,
    exceptionInfo: resultJson?.exception_info ?? null,
    rewardValid: resultJson?.reward_valid ?? null,
    provenance
  }
  writeFileSync(join(armCwd, '.tbench-arm-result.json'), JSON.stringify(armResultArtifact, null, 2) + '\n', 'utf8')
  writeFileSync(storeIndexPath, JSON.stringify({
    armId,
    taskId,
    eventsFile: armResultArtifact.eventsFile,
    provenance
  }, null, 2) + '\n', 'utf8')

  const patchSha256 = typeof armSpec?.patch === 'string' && existsSync(armSpec.patch)
    ? createHash('sha256').update(readFileSync(armSpec.patch)).digest('hex')
    : null

  return {
    name: armName,
    group,
    repeat,
    variant: armSpec ? { ...armSpec, ...(patchSha256 && { patchSha256 }) } : null,
    id: armId,
    parent: request.id,
    cwd: armCwd,
    store: storeDir,
    ...(request.project && { project: request.project }),
    at: request.at ?? 0,
    boundary: 'fresh_episode_start',
    turn: request.turn ?? 1,
    step: 1,
    inherited: 0,
    snapshot: null,
    notRestored: [...NOT_RESTORED],
    mode: EXECUTION_MODE,
    executionMode: EXECUTION_MODE,
    status: classification.armStatus,
    reason: classification.reason,
    failureCategory: classification.failureCategory,
    replay: EXECUTION_MODE,
    maxSteps,
    ...(maxTreeSteps != null && { maxTreeSteps }),
    ...(runtimeSummary?.limitScope && { limitScope: runtimeSummary.limitScope }),
    steps: dshMetrics.steps,
    modelCalls: dshMetrics.modelCalls,
    attemptsWithoutMessage: 0,
    toolCalls: dshMetrics.toolCalls,
    toolErrors: dshMetrics.toolErrors,
    usage: dshMetrics.usage,
    durationMs,
    // Never fabricate runtime-observed model from config when Harbor did not report model_info.
    model: observedModelName ? { provider: observedProvider ?? modelProvider, model: observedModelName } : null,
    finalText: redactText(dshMetrics.finalText, runtimeSecrets),
    validity: EXECUTION_MODE,
    scope: 'root_agent',
    provenance,
    workspaceDiff: {
      hasChanges: false,
      changedFiles: [],
      addedFiles: [],
      deletedFiles: [],
      stat: '',
      patch: '',
      patchTruncated: false
    }
  }
}

export function handleCompare(request, env = process.env) {
  const manifest = loadManifest()
  const taskId = resolveTaskIdFromSessionId(request.id)
  const { task: taskMeta } = findManifestTask(manifest, taskId)

  const tasksDir = env.DSH_TBENCH_TASKS_DIR
    ? resolve(env.DSH_TBENCH_TASKS_DIR)
    : join(resolveTbenchVaultDir(env.DSH_DEMO_HOME || null), 'tasks')
  const taskDir = resolveContainedChild(tasksDir, taskId, '', 'taskId')
  if (!existsSync(taskDir)) {
    throw new Error(
      `harbor-replay: Terminal-Bench task "${taskId}" not found at "${taskDir}". Run \`npm run tbench:fetch\` first.`
    )
  }

  const harborInv = resolveHarborInvocation(env)
  if (!harborInv) {
    throw new Error(
      'harbor-replay: Harbor CLI not found. Install via `uv tool install harbor` or set DSH_TBENCH_HARBOR_BIN.'
    )
  }
  const dockerVersion = probeDockerServerVersion()

  const repeats = Number.isSafeInteger(request.repeats) && request.repeats > 0 ? request.repeats : 1
  const variants = Array.isArray(request.variants) && request.variants.length >= 1
    ? request.variants
    : [
        { name: 'baseline' },
        { name: request.name || 'variant', system: request.system }
      ]

  const startedAt = new Date().toISOString()
  const t0 = Date.now()
  const arms = []
  for (const v of variants) {
    const group = v.name
    for (let r = 1; r <= repeats; r++) {
      arms.push(runSingleHarborArm({
        request: { ...request, repeats },
        armSpec: v,
        group,
        repeat: r,
        taskId,
        taskMeta,
        taskDir,
        manifest,
        harborInv,
        dockerVersion,
        env
      }))
    }
  }
  const finishedAt = new Date().toISOString()
  const totalMs = Date.now() - t0

  const baselineArm = arms[0]
  const deltas = arms.slice(1).map(arm => ({
    name: arm.name,
    sameStatus: arm.status === baselineArm.status,
    sameFinalText: arm.finalText === baselineArm.finalText,
    sameWorkspace: false,
    stepsDelta: arm.steps - baselineArm.steps,
    toolCallsDelta: arm.toolCalls - baselineArm.toolCalls,
    toolErrorsDelta: arm.toolErrors - baselineArm.toolErrors,
    outputTokensDelta: (typeof arm.usage.outputTokens === 'number' && typeof baselineArm.usage.outputTokens === 'number')
      ? arm.usage.outputTokens - baselineArm.usage.outputTokens
      : null
  }))

  return {
    schemaVersion: 1,
    producer: 'dsh-agent-rsi/replay',
    engineVersion: HARBOR_REPLAY_VERSION,
    action: 'compare',
    executionMode: EXECUTION_MODE,
    validity: EXECUTION_MODE,
    ...(request.project && { project: request.project }),
    parent: request.id,
    at: request.at ?? 0,
    boundary: 'fresh_episode_start',
    turn: request.turn ?? 1,
    step: 1,
    store: baselineArm.store,
    ...(request.out && { out: request.out }),
    repeats,
    notRestored: [...NOT_RESTORED],
    startedAt,
    finishedAt,
    timing: { forkMs: 0, runMs: totalMs, diffMs: 0, totalMs },
    arms,
    comparison: {
      baseline: baselineArm.name,
      deltas
    }
  }
}

export function handleInspect(request, env = process.env) {
  const armId = request.id
  if (typeof armId !== 'string' || !armId.trim()) {
    throw new Error('harbor-replay inspect requires a non-empty id')
  }
  const storeDir = request.store || resolve(resolveRuntimeRoot(), 'runs', 'tbench-store')
  const indexPath = resolveContainedChild(storeDir, armId, '.json', 'armId')
  if (!existsSync(indexPath)) {
    throw new Error(`harbor-replay inspect: arm record not found for "${armId}" in "${storeDir}"`)
  }
  const index = JSON.parse(readFileSync(indexPath, 'utf8'))
  const rawEvents = index.eventsFile && existsSync(index.eventsFile)
    ? parseDshEventsJsonl(readFileSync(index.eventsFile, 'utf8')).events
    : []
  const projected = projectDiagnosticEvents(rawEvents, {
    detail: request.detail ?? 'summary',
    stepRange: request.stepRange ?? (request.step ? [request.step, request.step] : null),
    tools: request.tools ?? null,
    failedOnly: Boolean(request.failedOnly),
    maxPayloadBytes: request.maxPayloadBytes ?? 4096,
    extraSecrets: collectRuntimeSecrets(env)
  })
  return {
    schemaVersion: 1,
    producer: 'dsh-agent-rsi/replay',
    engineVersion: HARBOR_REPLAY_VERSION,
    action: 'inspect',
    executionMode: EXECUTION_MODE,
    id: armId,
    taskId: index.taskId,
    detail: request.detail ?? 'summary',
    provenance: index.provenance,
    events: projected
  }
}

function main() {
  if (process.argv.includes('--version') || process.argv.includes('-v')) {
    console.log(HARBOR_REPLAY_VERSION)
    return
  }
  if (!process.argv.includes('--json')) {
    throw new Error('harbor-replay supports --json and --version only (Harbor Fresh-Episode adapter).')
  }
  const raw = readFileSync(0, 'utf8').replace(/^\uFEFF/, '')
  const req = JSON.parse(raw)
  if (req.action === 'compare') {
    console.log(JSON.stringify(handleCompare(req)))
    return
  }
  if (req.action === 'inspect') {
    console.log(JSON.stringify(handleInspect(req)))
    return
  }
  throw new Error(`harbor-replay unsupported action "${req.action}"`)
}

if (isDirectRun(import.meta.url)) {
  try {
    main()
  } catch (err) {
    console.log(JSON.stringify({
      schemaVersion: 1,
      producer: 'dsh-agent-rsi/replay',
      error: { message: err.message }
    }))
    process.exit(1)
  }
}
