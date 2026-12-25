#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  DEFAULT_PASS_THRESHOLD,
  classifyHarborTrial,
  readHarborVerifierOutput
} from '../../scripts/lib/harbor-replay.mjs'
import { isDirectRun } from '../../scripts/lib/paths.mjs'

export function evaluateTbenchArm(payload) {
  const result = payload?.result
  const cfg = payload?.evaluator?.config ?? {}
  const passThreshold = typeof cfg.pass_threshold === 'number' && Number.isFinite(cfg.pass_threshold)
    ? cfg.pass_threshold
    : DEFAULT_PASS_THRESHOLD
  const primaryMetric = typeof cfg.primary_metric === 'string' && cfg.primary_metric.trim()
    ? cfg.primary_metric.trim()
    : null

  const armCwd = result?.cwd
  if (typeof armCwd !== 'string' || !armCwd.trim()) {
    return {
      status: 'error',
      score: null,
      explain: 'Missing arm cwd in replay result; cannot locate Harbor verifier artifact.',
      evidence: { failureCategory: 'verifier_error' }
    }
  }

  const artifactPath = join(armCwd, '.tbench-arm-result.json')
  if (!existsSync(artifactPath)) {
    return {
      status: 'error',
      score: null,
      explain: `Missing Harbor arm artifact at "${artifactPath}".`,
      evidence: { failureCategory: 'verifier_error' }
    }
  }

  let artifact
  try {
    artifact = JSON.parse(readFileSync(artifactPath, 'utf8'))
  } catch (err) {
    return {
      status: 'error',
      score: null,
      explain: `Failed to parse Harbor arm artifact: ${err.message}`,
      evidence: { failureCategory: 'verifier_error' }
    }
  }

  // Re-read verifier directory directly when available so reward.json > reward.txt
  // precedence and multi-metric integrity are independently verified at evaluation time.
  let resultJson = null
  if (artifact.trialDir && existsSync(join(artifact.trialDir, 'result.json'))) {
    try {
      resultJson = JSON.parse(readFileSync(join(artifact.trialDir, 'result.json'), 'utf8'))
    } catch {
      return {
        status: 'error',
        score: null,
        explain: 'Harbor trial result.json is unreadable or corrupt.',
        evidence: { failureCategory: 'verifier_error', taskId: artifact.taskId ?? null }
      }
    }
  } else if (artifact.rewardValid !== undefined || artifact.exceptionInfo !== undefined) {
    resultJson = {
      reward_valid: artifact.rewardValid,
      exception_info: artifact.exceptionInfo,
      verifier_result: artifact.verifierOutput?.rewards ? { rewards: artifact.verifierOutput.rewards } : null
    }
  }

  const verifierOutput = artifact.trialDir && existsSync(join(artifact.trialDir, 'verifier'))
    ? readHarborVerifierOutput(artifact.trialDir, resultJson)
    : artifact.verifierOutput

  const classification = classifyHarborTrial({
    resultJson,
    verifierOutput,
    runtimeSummary: artifact.runtimeSummary ?? null,
    primaryMetric,
    passThreshold
  })

  return {
    status: classification.evalStatus,
    score: classification.primaryScore,
    explain: classification.reason,
    evidence: {
      taskId: artifact.taskId ?? null,
      executionMode: artifact.provenance?.executionMode ?? 'fresh_episode',
      failureCategory: classification.failureCategory,
      rewardSource: verifierOutput?.source ?? null,
      primaryMetric: classification.primaryKey,
      rewards: verifierOutput?.rewards ?? null,
      rewardValid: resultJson?.reward_valid ?? null,
      ctrf: verifierOutput?.ctrfSummary ?? null,
      exceptionType: resultJson?.exception_info?.exception_type ?? null,
      provenance: artifact.provenance ?? null
    }
  }
}

if (isDirectRun(import.meta.url)) {
  try {
    const raw = readFileSync(0, 'utf8').replace(/^\uFEFF/, '')
    const payload = JSON.parse(raw)
    console.log(JSON.stringify(evaluateTbenchArm(payload)))
  } catch (err) {
    console.log(JSON.stringify({
      status: 'error',
      score: null,
      explain: `tbench-reward evaluator failed: ${err.message}`,
      evidence: { failureCategory: 'verifier_error' }
    }))
    process.exit(1)
  }
}
