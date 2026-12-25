#!/usr/bin/env node
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PRESET_DIR = fileURLToPath(new URL('../harness/presets/', import.meta.url))
const TBENCH_PRESET_DIR = fileURLToPath(new URL('../harness/terminal-bench/presets/', import.meta.url))

const MINISHOP_CATALOG = [
  {
    name: 'candidate-a-schema-first',
    presetFile: 'schema-first.md',
    triggers: ['schema_error', 'missing_status_filter', 'format_error'],
    hypothesis: 'Inspect schema and distinct status/flag values before querying to eliminate wrong column assumptions and missing status filters.'
  },
  {
    name: 'candidate-b-semantic-verify',
    presetFile: 'semantic-verify.md',
    triggers: ['wrong_join_fanout', 'missing_refund_filter', 'wrong_aggregation', 'value_mismatch'],
    hypothesis: 'Pre-aggregate child tables per key in CTEs and subtract approved refunds from captured payments to prevent JOIN fan-out and refund leakage.'
  },
  {
    name: 'candidate-c-strict-audit',
    presetFile: 'strict-audit.md',
    triggers: ['wrong_aggregation', 'value_mismatch', 'read_only_violation'],
    hypothesis: 'Add a lightweight count/sum reconciliation sanity check before emitting final SQL and rows.'
  }
]

const TBENCH_CATALOG = [
  {
    name: 'candidate-a-repro-first',
    presetFile: 'repro-first.md',
    triggers: ['task_failed', 'step_limit'],
    hypothesis: 'Reproduce the failure and inspect build/test configuration before patching to avoid blind edits.'
  },
  {
    name: 'candidate-b-verify-artifacts',
    presetFile: 'verify-artifacts.md',
    triggers: ['task_failed', 'timeout'],
    hypothesis: 'Add boundary testing and a final deliverable/path audit before terminating.'
  }
]

function loadPreset(fileName, presetDir = PRESET_DIR) {
  return readFileSync(resolve(presetDir, fileName), 'utf8').trim()
}

function loadFailureCategories(payload) {
  const categories = new Set()
  const analysisPath = payload?.config?.analysisFile || process.env.DSH_DEMO_ANALYSIS_FILE
  if (typeof analysisPath === 'string' && analysisPath.trim() && existsSync(analysisPath)) {
    try {
      const parsed = JSON.parse(readFileSync(analysisPath, 'utf8'))
      const cats = parsed?.categories
      if (cats && typeof cats === 'object') {
        for (const [key, count] of Object.entries(cats)) {
          if (Number(count) > 0) categories.add(key)
        }
      }
      if (Array.isArray(parsed?.failureCategories)) {
        for (const key of parsed.failureCategories) {
          if (typeof key === 'string' && key.trim()) categories.add(key.trim())
        }
      }
    } catch {
      // Fall back to ordered preset progression if analysis file is unreadable.
    }
  }
  return categories
}

function isEligibleForPerfectEarlyStop(entry) {
  if (!entry || typeof entry !== 'object') return false
  if (entry.canonicalEligible === false) return false
  if (entry.validation && entry.validation.status !== 'admitted') return false
  if (entry.status !== undefined) {
    return entry.status === 'seed' || entry.status === 'admitted'
  }
  return entry.id === 'seed'
}

export function proposeDeterministic(payload) {
  const maxProposals = Number.isSafeInteger(payload?.maxProposals) && payload.maxProposals > 0
    ? payload.maxProposals
    : 2
  const history = Array.isArray(payload?.history) ? payload.history : []
  const triedNames = new Set(history.map(h => h?.id ?? h?.name).filter(Boolean))
  const isTbench = payload?.config?.dataset === 'terminal-bench'
  const catalog = isTbench ? TBENCH_CATALOG : MINISHOP_CATALOG
  const presetDir = isTbench ? TBENCH_PRESET_DIR : PRESET_DIR

  const stopOnPerfect =
    payload?.config?.stopOnPerfectPassRate !== false &&
    process.env.DSH_DEMO_STOP_ON_PERFECT !== '0' &&
    process.env.DSH_DEMO_STOP_ON_PERFECT !== 'false'

  // Stop early only if an eligible/validation-passing candidate already achieved a clean 100% pass rate on Search.
  if (stopOnPerfect) {
    const latestPassRate = history
      .filter(isEligibleForPerfectEarlyStop)
      .reduce((best, h) => {
        const pr = h?.metrics?.passRate
        const errs = h?.metrics?.errorCount ?? 0
        if (typeof pr === 'number' && Number.isFinite(pr) && errs === 0) {
          return Math.max(best, pr)
        }
        return best
      }, -1)
    if (latestPassRate >= 1) {
      return {
        proposals: [],
        stop: true,
        reason: 'Search split already reached 100% pass rate with zero evaluation errors.'
      }
    }
  }

  const categories = loadFailureCategories(payload)
  const untried = catalog.filter(item => !triedNames.has(item.name))
  if (untried.length === 0) {
    return {
      proposals: [],
      stop: true,
      reason: 'All built-in harness presets have been evaluated.'
    }
  }

  // Prioritize presets whose triggers match observed Search failure categories while keeping deterministic order.
  const scored = untried.map((item, idx) => {
    const hits = item.triggers.filter(t => categories.has(t)).length
    return { item, hits, idx }
  })
  if (categories.size > 0) {
    scored.sort((a, b) => (b.hits - a.hits) || (a.idx - b.idx))
  }

  const selected = scored.slice(0, maxProposals).map(({ item }) => ({
    name: item.name,
    hypothesis: item.hypothesis,
    variant: {
      system: loadPreset(item.presetFile, presetDir)
    }
  }))

  return {
    proposals: selected,
    stop: false,
    reason: categories.size > 0
      ? `Targeted Search failure categories: ${[...categories].sort().join(', ')}.`
      : `Proposed next ${selected.length} built-in harness preset(s).`
  }
}

const isMain = (() => {
  if (!process.argv[1]) return false
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)) } catch { return resolve(process.argv[1]) === fileURLToPath(import.meta.url) }
})()
if (isMain) {
  try {
    const raw = readFileSync(0, 'utf8').replace(/^\uFEFF/, '')
    const payload = JSON.parse(raw)
    const out = proposeDeterministic(payload)
    console.log(JSON.stringify(out))
  } catch (err) {
    console.log(JSON.stringify({
      schemaVersion: 1,
      producer: 'dsh-agent-rsi/demo-proposer',
      error: { message: err.message }
    }))
    process.exit(1)
  }
}
