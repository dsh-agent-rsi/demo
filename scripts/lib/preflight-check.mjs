#!/usr/bin/env node
import { readFileSync } from 'node:fs'

const FORBIDDEN_PATTERNS = [
  /answers\.json/i,
  /sql-result\.mjs/i,
  /holdout-[a-z0-9-]+/i,
  /evaluators[\\/]/i,
  /solution[\\/]solve\.sh/i,
  /tests[\\/](?:test\.sh|verify\.py|checks\.py|test_outputs\.py)/i,
  /vault[\\/]benchmarks/i,
  /harbor-canary/i,
  /tbench-reward\.mjs/i,
  /[\\/]logs[\\/]verifier\b/i,
  /\breward\.(?:json|txt)\b/i
]

const MAX_SYSTEM_CHARS = 4500

function main() {
  const inputPath = process.env.DSH_RSI_PREFLIGHT_INPUT
  if (!inputPath) {
    console.log(JSON.stringify({ status: 'error', reason: 'Missing DSH_RSI_PREFLIGHT_INPUT env var.' }))
    process.exit(1)
  }
  const payload = JSON.parse(readFileSync(inputPath, 'utf8').replace(/^\uFEFF/, ''))
  const system = payload?.candidate?.variant?.system ?? payload?.variant?.system

  if (typeof system !== 'string' || !system.trim()) {
    console.log(JSON.stringify({
      status: 'fail',
      reason: 'variant.system must be a non-empty string.'
    }))
    process.exit(0)
  }

  if (system.length > MAX_SYSTEM_CHARS) {
    console.log(JSON.stringify({
      status: 'fail',
      reason: `variant.system length ${system.length} exceeds limit ${MAX_SYSTEM_CHARS}.`,
      metrics: { systemChars: system.length }
    }))
    process.exit(0)
  }

  for (const re of FORBIDDEN_PATTERNS) {
    if (re.test(system)) {
      console.log(JSON.stringify({
        status: 'fail',
        reason: `variant.system references forbidden grader/holdout pattern ${re}.`,
        metrics: { systemChars: system.length }
      }))
      process.exit(0)
    }
  }

  console.log(JSON.stringify({
    status: 'pass',
    reason: 'System prompt passed length and isolation checks.',
    metrics: {
      systemChars: system.length,
      systemLines: system.split(/\r?\n/).length
    }
  }))
}

try {
  main()
} catch (err) {
  console.log(JSON.stringify({ status: 'error', reason: err.message }))
  process.exit(1)
}
