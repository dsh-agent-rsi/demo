import { writeFileSync } from 'node:fs'
import { dirname, relative } from 'node:path'

function escapeHtml(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function fmtRate(metrics, taskCount) {
  if (!metrics || typeof metrics.passRate !== 'number' || !Number.isFinite(metrics.passRate)) return 'N/A'
  if (typeof metrics.passRuns === 'number' && typeof metrics.totalRuns === 'number' && metrics.totalRuns > 0) {
    return `${metrics.passRuns}/${metrics.totalRuns} (${(metrics.passRate * 100).toFixed(1)}%)`
  }
  if (typeof taskCount === 'number' && taskCount > 0) {
    const passed = Math.round(metrics.passRate * taskCount)
    return `${passed}/${taskCount} (${(metrics.passRate * 100).toFixed(1)}%)`
  }
  return `${(metrics.passRate * 100).toFixed(1)}%`
}

function fmtModelLabel(name, source) {
  if (!name) return 'unknown'
  return source === 'inferred' ? `${name} (inferred)` : name
}

function fmtPairedDelta(cand) {
  if (!cand || cand.id === 'seed' || (!cand.pairedDelta && !cand.pairedBaselineMetrics)) return '—'
  const d = cand.pairedDelta?.passRate
  const b = cand.pairedBaselineMetrics?.passRate
  const dStr = typeof d === 'number' && Number.isFinite(d)
    ? `${d > 0 ? '+' : ''}${(d * 100).toFixed(1)}pp`
    : 'N/A'
  const bStr = typeof b === 'number' && Number.isFinite(b)
    ? `${(b * 100).toFixed(1)}%`
    : 'N/A'
  return `${dStr} (vs ${bStr})`
}

function toRelativeArtifactPath(filePath, baseDir) {
  if (!filePath) return ''
  if (!baseDir) return String(filePath).replaceAll('\\', '/')
  const rel = relative(baseDir, filePath).replaceAll('\\', '/')
  return rel || '.'
}

function formatMissingTelemetryFields(budgetSummary) {
  const counts = budgetSummary?.usageMissingCounts
  if (!counts || typeof counts !== 'object') return []
  return Object.entries(counts).filter(([, n]) => typeof n === 'number' && n > 0)
}

export function renderSummaryMarkdown(summary, { baseDir = null } = {}) {
  const outcome = summary.outcome ?? { search: 'inconclusive', validation: null, holdout: null, overall: 'inconclusive' }
  const valPassed = Array.isArray(outcome.validationPassedCandidates) ? outcome.validationPassedCandidates : []
  const hasPairedDeltas = (summary.candidates ?? []).some(c => c.pairedDelta || c.pairedBaselineMetrics)
  const isTbench = summary.dataset === 'terminal-bench'
  const datasetLine = isTbench
    ? `- **Dataset**: Terminal-Bench \`${summary.datasetTag ?? summary.datasetVersion ?? 'v4.1.0'}\` (commit \`${String(summary.datasetCommit ?? 'unknown').slice(0, 12)}\`, preset \`${summary.preset ?? 'smoke'}\`, ${summary.splits.search} search / ${summary.splits.validation} validation / ${summary.splits.holdout} holdout)`
    : `- **Dataset**: MiniShop SQLite (seed \`${summary.seed}\`, ${summary.splits.search} search / ${summary.splits.validation} validation / ${summary.splits.holdout} holdout)`
  const integrityLine = isTbench
    ? `- **Execution semantics**: \`${summary.executionMode ?? 'fresh_episode'}\` (${summary.environmentBackend ?? 'harbor-docker'}; isolated container per arm, not checkpoint fork)`
    : `- **DB integrity**: ${summary.dbIntegrity?.verified ? `verified (\`${summary.dbIntegrity.initialSha256.slice(0, 12)}\`)` : 'NOT VERIFIED'}`

  const lines = [
    `# DSH Agent RSI Demo — ${summary.mode.toUpperCase()}${summary.quick ? ' (QUICK)' : ''} Report`,
    '',
    ...(summary.runId ? [`- **Run ID**: \`${summary.runId}\``] : []),
    `- **Generated at**: ${summary.finishedAt}`,
    `- **Mode**: \`${summary.mode}\`${summary.simulated ? ' (simulated offline model against real SQLite DB)' : (isTbench ? ' (live Harbor Docker Fresh-Episode execution)' : ' (live DSH execution)')}`,
    ...(summary.scenario ? [`- **Scenario**: \`${summary.scenario}\``] : []),
    `- **Optimization level**: ${summary.optimizationLevel ?? 'Preset Selection (canonical L1 starter)'}`,
    datasetLine,
    integrityLine,
    `- **Stop reason**: \`${summary.stopReason}\``,
    `- **Validation passed**: ${valPassed.length > 0 ? valPassed.map(id => `\`${id}\``).join(', ') : 'none'}`,
    `- **Final selected**: \`${summary.bestCandidateId ?? 'none'}\`${outcome.selectionReason ? ` (\`${outcome.selectionReason}\`)` : ''}`,
    `- **Verdict**: \`${outcome.overall}\` (search: \`${outcome.search}\`, validation: \`${outcome.validation ?? '—'}\`, holdout: \`${outcome.holdout ?? 'skipped'}\`)`,
    `- **Outcome**: ${summary.headline}`
  ]
  if (summary.contaminationDisclosure) {
    lines.push(`- **Benchmark disclosure**: ${summary.contaminationDisclosure}`)
  }
  if (summary.models) {
    const m = summary.models
    const evalLabel = fmtModelLabel(m.evaluate, m.evaluateSource)
    if (m.recordSource === 'not_applicable') {
      lines.push(`- **Models**: evaluate=\`${evalLabel}\` (fresh_episode)`)
    } else {
      const alignStr = m.aligned === true ? 'aligned' : m.aligned === false ? 'MISMATCH' : 'unknown'
      const recLabel = fmtModelLabel(m.record, m.recordSource)
      lines.push(`- **Models**: record=\`${recLabel}\`, evaluate=\`${evalLabel}\` (${alignStr})`)
    }
  }
  const headerCols = [
    'Candidate',
    'Status',
    'Stage',
    'Search Pass Rate',
    ...(hasPairedDeltas ? ['Paired Δ'] : []),
    'Validation Pass Rate',
    'Hypothesis'
  ]
  lines.push(
    '',
    '## Candidates',
    '',
    `| ${headerCols.join(' | ')} |`,
    `| ${headerCols.map(() => '---').join(' | ')} |`
  )

  for (const c of summary.candidates) {
    const searchStr = fmtRate(c.metrics, summary.splits.search)
    const valStr = c.validation?.metrics ? fmtRate(c.validation.metrics, summary.splits.validation) : '—'
    const hyp = (c.hypothesis ?? '—').replaceAll('|', '\\|').replaceAll('\n', ' ')
    const row = [
      `\`${c.id}\``,
      `\`${c.status}\``,
      `\`${c.stage ?? 'full'}\``,
      searchStr,
      ...(hasPairedDeltas ? [fmtPairedDelta(c)] : []),
      valStr,
      hyp
    ]
    lines.push(`| ${row.join(' | ')} |`)
  }

  const holdoutLabel = summary.dataset === 'terminal-bench' ? 'Fresh Episode' : 'Fresh Seed'
  lines.push('', `## Holdout Verification (${holdoutLabel})`, '')
  if (summary.holdout) {
    const h = summary.holdout
    lines.push(
      `- **Status**: \`${h.status}\``,
      `- **Outcome verdict**: \`${outcome.holdout ?? 'inconclusive'}\``,
      `- **Baseline (${holdoutLabel})**: ${fmtRate(h.baselineMetrics, summary.splits.holdout)}`,
      `- **Candidate (\`${h.candidateId}\`)**: ${fmtRate(h.candidateMetrics, summary.splits.holdout)}`,
      `- **Reason**: ${h.reason ?? '—'}`
    )
  } else {
    const skipMsg = outcome.holdoutSkipMessage ?? 'Holdout verification was not run.'
    const skipTag = outcome.holdoutSkipReason ? ` (\`${outcome.holdoutSkipReason}\`)` : ''
    lines.push(`- Skipped${skipTag}: ${skipMsg}`)
  }

  if (summary.budgetSummary) {
    const b = summary.budgetSummary
    const missingFields = formatMissingTelemetryFields(b)
    lines.push('', '## Execution & Budget Summary', '')
    lines.push(`- **Task executions (arms)**: ${b.totalArms} (billable usage reported: ${b.armsWithUsage ?? 0}/${b.totalArms})`)
    lines.push(`- **Recorded model calls**: ${b.totalModelCalls}`)
    if (b.costKnown && typeof b.estimatedCostUsd === 'number') {
      lines.push(`- **Estimated total cost**: $${b.estimatedCostUsd.toFixed(4)} (${b.rateSource})`)
    } else if (typeof b.knownCostUsd === 'number') {
      lines.push(`- **Estimated total cost**: unknown/partial (known floor $${b.knownCostUsd.toFixed(4)}, missing usage or unmetered proposer; ${b.rateSource ?? 'unknown rate'})`)
    } else {
      lines.push(`- **Estimated total cost**: N/A (${b.rateSource ?? 'missing usage or unknown model rate'})`)
    }
    if (missingFields.length > 0) {
      const detail = missingFields.map(([k, n]) => `${k}=${n}/${b.totalArms}`).join(', ')
      lines.push(`- **Telemetry completeness**: partial (missing ${detail}; billableUsageComplete=\`${Boolean(b.billableUsageComplete)}\`, telemetryComplete=\`${Boolean(b.telemetryComplete)}\`). Unreported optional fields do not imply extra billing.`)
    }
    if (b.replay) {
      const rCost = b.replay.costKnown && typeof b.replay.estimatedCostUsd === 'number'
        ? `$${b.replay.estimatedCostUsd.toFixed(4)}`
        : (typeof b.replay.knownCostUsd === 'number' ? `partial $${b.replay.knownCostUsd.toFixed(4)} (costKnown=false)` : 'N/A (costKnown=false)')
      lines.push(`- **Replay / DSH cost**: ${rCost} (${b.replay.armsWithUsage}/${b.replay.totalArms} arms with usage)`)
    }
    if (b.proposer) {
      const pCost = b.proposer.costKnown && typeof b.proposer.estimatedCostUsd === 'number'
        ? `$${b.proposer.estimatedCostUsd.toFixed(4)}`
        : (typeof b.proposer.knownCostUsd === 'number' ? `partial $${b.proposer.knownCostUsd.toFixed(4)} (costKnown=false)` : 'N/A (unmetered)')
      lines.push(`- **Proposer cost**: ${pCost} (${b.proposer.calls} call(s), ${b.proposer.unmeteredCalls ?? 0} unmetered)`)
    }
    if (b.guardTriggered) {
      lines.push(`- **Budget guard**: triggered — ${b.guardReason ?? 'limit reached'}`)
    }
    lines.push('- **Enforcement distinction**: `maxSteps` / `maxRounds` / `maxCandidates` / `maxReplayCalls` are hard limits; USD caps and `--max-total-model-calls` are soft/estimated checkpoints checked between tasks and candidates.')
  }

  if (summary.failureCategories && Object.keys(summary.failureCategories).length > 0) {
    lines.push('', '## Baseline Search Failure Analysis', '')
    for (const [cat, count] of Object.entries(summary.failureCategories).sort((a, b) => b[1] - a[1])) {
      lines.push(`- \`${cat}\`: ${count}`)
    }
  }

  if (summary.reportFiles?.length) {
    lines.push('', '## Generated Artifacts', '')
    for (const f of summary.reportFiles) {
      const rel = toRelativeArtifactPath(f, baseDir)
      lines.push(`- [${rel}](${rel})`)
    }
  }

  if (!summary.simulated) {
    lines.push(
      '',
      '> Real LLM evaluations can show no improvement, maintained ties, regressions, or variance across runs. The workflow guarantees reproducibility of the harness and grader, not guaranteed evolution.'
    )
  }
  lines.push('')
  return lines.join('\n')
}

export function renderSummaryHtml(summary, { baseDir = null } = {}) {
  const outcome = summary.outcome ?? { search: 'inconclusive', validation: null, holdout: null, overall: 'inconclusive' }
  const valPassed = Array.isArray(outcome.validationPassedCandidates) ? outcome.validationPassedCandidates : []
  const hasPairedDeltas = (summary.candidates ?? []).some(c => c.pairedDelta || c.pairedBaselineMetrics)
  const rows = summary.candidates.map(c => {
    const searchStr = fmtRate(c.metrics, summary.splits.search)
    const valStr = c.validation?.metrics ? fmtRate(c.validation.metrics, summary.splits.validation) : '—'
    const badgeClass = c.status === 'admitted' ? 'ok' : c.status === 'seed' ? 'seed' : c.status === 'rejected' ? 'fail' : 'warn'
    return `<tr>
      <td><code>${escapeHtml(c.id)}</code></td>
      <td><span class="badge ${badgeClass}">${escapeHtml(c.status)}</span></td>
      <td><code>${escapeHtml(c.stage ?? 'full')}</code></td>
      <td>${escapeHtml(searchStr)}</td>
      ${hasPairedDeltas ? `<td>${escapeHtml(fmtPairedDelta(c))}</td>` : ''}
      <td>${escapeHtml(valStr)}</td>
      <td>${escapeHtml(c.hypothesis ?? '—')}</td>
    </tr>`
  }).join('\n')

  const verdictBadgeClass = outcome.overall === 'improved' || outcome.overall === 'cost_improved'
    ? 'ok'
    : outcome.overall === 'regressed'
      ? 'fail'
      : outcome.overall === 'maintained'
        ? 'seed'
        : 'warn'

  const isTbench = summary.dataset === 'terminal-bench'
  const holdoutLabel = isTbench ? 'Fresh Episode' : 'Fresh Seed'
  const holdoutHtml = summary.holdout
    ? `<div class="grid">
        <div class="card"><div class="label">Holdout Verdict</div><div class="value"><span class="badge ${verdictBadgeClass}">${escapeHtml(outcome.holdout ?? 'inconclusive')}</span></div></div>
        <div class="card"><div class="label">Baseline (${holdoutLabel})</div><div class="value">${escapeHtml(fmtRate(summary.holdout.baselineMetrics, summary.splits.holdout))}</div></div>
        <div class="card"><div class="label">Candidate (${escapeHtml(summary.holdout.candidateId)})</div><div class="value">${escapeHtml(fmtRate(summary.holdout.candidateMetrics, summary.splits.holdout))}</div></div>
      </div>
      <p class="muted">${escapeHtml(summary.holdout.reason ?? '')}</p>`
    : `<p class="muted">Skipped${outcome.holdoutSkipReason ? ` (<code>${escapeHtml(outcome.holdoutSkipReason)}</code>)` : ''}: ${escapeHtml(outcome.holdoutSkipMessage ?? 'Holdout verification was not run.')}</p>`

  const formatBudgetCost = b => {
    if (b.costKnown && typeof b.estimatedCostUsd === 'number') return '$' + escapeHtml(b.estimatedCostUsd.toFixed(4))
    if (typeof b.knownCostUsd === 'number') return `partial $${escapeHtml(b.knownCostUsd.toFixed(4))}`
    return 'N/A'
  }
  const missingFields = summary.budgetSummary ? formatMissingTelemetryFields(summary.budgetSummary) : []
  const missingTelemetryHtml = missingFields.length > 0
    ? `<p class="muted"><strong>Telemetry completeness:</strong> partial (missing ${escapeHtml(missingFields.map(([k, n]) => `${k}=${n}/${summary.budgetSummary.totalArms}`).join(', '))}; billableUsageComplete=<code>${escapeHtml(String(Boolean(summary.budgetSummary.billableUsageComplete)))}</code>, telemetryComplete=<code>${escapeHtml(String(Boolean(summary.budgetSummary.telemetryComplete)))}</code>). Unreported optional fields do not imply extra billing.</p>`
    : ''
  const budgetHtml = summary.budgetSummary
    ? `<h2>Execution &amp; Budget Summary</h2>
       <div class="grid">
         <div class="card"><div class="label">Task Executions (Arms)</div><div class="value">${escapeHtml(summary.budgetSummary.totalArms)}</div><div class="muted">usage: ${escapeHtml(summary.budgetSummary.armsWithUsage ?? 0)}/${escapeHtml(summary.budgetSummary.totalArms)}</div></div>
         <div class="card"><div class="label">Recorded Model Calls</div><div class="value">${escapeHtml(summary.budgetSummary.totalModelCalls)}</div>${summary.budgetSummary.proposer ? `<div class="muted">proposer: ${escapeHtml(summary.budgetSummary.proposer.calls)} (${escapeHtml(summary.budgetSummary.proposer.unmeteredCalls ?? 0)} unmetered)</div>` : ''}</div>
         <div class="card"><div class="label">Estimated Total Cost</div><div class="value">${formatBudgetCost(summary.budgetSummary)}</div><div class="muted">costKnown: ${escapeHtml(String(Boolean(summary.budgetSummary.costKnown)))}</div></div>
       </div>
       ${missingTelemetryHtml}
       <p class="muted">Hard limits: <code>maxSteps</code>, <code>maxRounds</code>, <code>maxCandidates</code>, <code>maxReplayCalls</code>. Estimated/soft guards: <code>--max-total-model-calls</code>, <code>--max-cost-usd</code> (checked between tasks and candidates; proposer cost tracked separately).</p>
       ${summary.budgetSummary.guardTriggered ? `<p class="muted"><strong>Budget guard triggered:</strong> ${escapeHtml(summary.budgetSummary.guardReason ?? 'limit reached')}</p>` : ''}`
    : ''

  const modelsHtml = summary.models
    ? (summary.models.recordSource === 'not_applicable'
        ? ` · Eval: <code>${escapeHtml(fmtModelLabel(summary.models.evaluate, summary.models.evaluateSource))}</code> (fresh_episode)`
        : ` · Record: <code>${escapeHtml(fmtModelLabel(summary.models.record, summary.models.recordSource))}</code> · Eval: <code>${escapeHtml(fmtModelLabel(summary.models.evaluate, summary.models.evaluateSource))}</code>${summary.models.aligned === false ? ' <strong>(model mismatch)</strong>' : ''}`)
    : ''

  const failureItems = Object.entries(summary.failureCategories ?? {})
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `<li><code>${escapeHtml(k)}</code>: ${escapeHtml(v)}</li>`)
    .join('')

  const artifactItems = (summary.reportFiles ?? [])
    .map(f => {
      const rel = toRelativeArtifactPath(f, baseDir)
      return `<li><a href="${escapeHtml(rel)}"><code>${escapeHtml(rel)}</code></a></li>`
    })
    .join('')

  const dbBadge = isTbench
    ? `Execution: <code>${escapeHtml(summary.executionMode ?? 'fresh_episode')}</code> (${escapeHtml(summary.environmentBackend ?? 'harbor-docker')}) · Dataset: <code>${escapeHtml(summary.datasetTag ?? 'v4.1.0')}</code>`
    : (summary.dbIntegrity?.verified
        ? `DB hash verified (${escapeHtml(summary.dbIntegrity.initialSha256.slice(0, 12))})`
        : 'DB hash NOT verified')
  const disclosureHtml = summary.contaminationDisclosure
    ? `<p class="muted"><strong>Disclosure:</strong> ${escapeHtml(summary.contaminationDisclosure)}</p>`
    : ''

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';">
<title>DSH Agent RSI Demo — ${escapeHtml(summary.mode.toUpperCase())}</title>
<style>
  :root { color-scheme: light dark; }
  body { font-family: system-ui, -apple-system, sans-serif; max-width: 960px; margin: 2rem auto; padding: 0 1.25rem; line-height: 1.5; }
  h1, h2 { margin-top: 1.6rem; }
  .banner { border: 1px solid #8884; border-radius: 10px; padding: 1rem 1.25rem; background: #4d6bfe14; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 0.75rem; margin: 0.75rem 0; }
  .card { border: 1px solid #8884; border-radius: 8px; padding: 0.75rem 1rem; }
  .label { font-size: 0.8rem; opacity: 0.75; }
  .value { font-size: 1.2rem; font-weight: 600; margin-top: 0.25rem; }
  table { width: 100%; border-collapse: collapse; margin-top: 0.5rem; font-size: 0.92rem; }
  th, td { border-bottom: 1px solid #8883; padding: 0.55rem 0.6rem; text-align: left; vertical-align: top; }
  .badge { display: inline-block; padding: 0.1rem 0.5rem; border-radius: 999px; font-size: 0.78rem; font-weight: 600; }
  .badge.ok { background: #10b98126; color: #047857; }
  .badge.seed { background: #4d6bfe24; color: #3730a3; }
  .badge.fail { background: #ef444424; color: #b91c1c; }
  .badge.warn { background: #f59e0b29; color: #92400e; }
  .muted { opacity: 0.78; font-size: 0.92rem; }
  a { color: inherit; }
  @media (prefers-color-scheme: dark) {
    .badge.ok { color: #6ee7b7; }
    .badge.seed { color: #a5b4fc; }
    .badge.fail { color: #fca5a5; }
    .badge.warn { color: #fcd34d; }
  }
</style>
</head>
<body>
  <h1>DSH Agent RSI Demo — ${escapeHtml(summary.mode.toUpperCase())}${summary.quick ? ' (QUICK)' : ''}</h1>
  <div class="banner">
    <span class="badge ${verdictBadgeClass}">${escapeHtml(outcome.overall)}</span>
    <strong> ${escapeHtml(summary.headline)}</strong>
    <div class="muted">
      ${summary.runId ? `Run ID: <code>${escapeHtml(summary.runId)}</code> · ` : ''}Generated: ${escapeHtml(summary.finishedAt)} · ${isTbench ? '' : `Seed: <code>${escapeHtml(summary.seed)}</code> · `}
      Level: <code>${escapeHtml(summary.optimizationLevel ?? 'Preset Selection (canonical L1 starter)')}</code> ·
      Mode: <code>${escapeHtml(summary.mode)}</code>${summary.simulated ? ' (simulated offline model against real SQLite)' : (isTbench ? ' (live Harbor Docker Fresh-Episode execution)' : ' (live DSH execution)')} ·
      ${summary.scenario ? `Scenario: <code>${escapeHtml(summary.scenario)}</code> · ` : ''}
      Validation passed: <code>${escapeHtml(valPassed.length > 0 ? valPassed.join(', ') : 'none')}</code> ·
      Selected: <code>${escapeHtml(summary.bestCandidateId ?? 'none')}</code>${outcome.selectionReason ? ` (<code>${escapeHtml(outcome.selectionReason)}</code>)` : ''} ·
      ${dbBadge}${modelsHtml}
    </div>
    ${disclosureHtml}
  </div>

  <h2>Candidates</h2>
  <table>
    <thead><tr><th>Candidate</th><th>Status</th><th>Stage</th><th>Search</th>${hasPairedDeltas ? '<th>Paired Δ</th>' : ''}<th>Validation</th><th>Hypothesis</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>

  <h2>Holdout Verification (${holdoutLabel})</h2>
  ${holdoutHtml}

  ${budgetHtml}
  ${failureItems ? `<h2>Baseline Search Failure Analysis</h2><ul>${failureItems}</ul>` : ''}
  ${artifactItems ? `<h2>Generated Artifacts</h2><ul>${artifactItems}</ul>` : ''}
</body>
</html>
`
}

export function writeDemoReports(summary, { mdPath, htmlPath }) {
  writeFileSync(mdPath, renderSummaryMarkdown(summary, { baseDir: dirname(mdPath) }), 'utf8')
  writeFileSync(htmlPath, renderSummaryHtml(summary, { baseDir: dirname(htmlPath) }), 'utf8')
}
