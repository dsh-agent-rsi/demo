#!/usr/bin/env node
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { executeReadonlySql } from '../../harness/tools/readonly-sql.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const DEMO_ROOT = resolve(HERE, '..', '..')
const ANSWERS_PATH = resolve(DEMO_ROOT, 'evaluators', 'answers.json')

const NOT_RESTORED = ['gitignored_files', 'env_vars', 'external_side_effects']

// Realistic naive SQL bugs executed live against MiniShop SQLite so offline mode
// surfaces genuine failure modes (missing status/refund filters, JOIN fan-out).
const NAIVE_SQL = {
  'search-monthly-net-paid': `
    SELECT strftime('%Y-%m', o.order_date) AS month, SUM(p.amount_cents) AS net_paid_cents
    FROM orders o
    JOIN payments p ON p.order_id = o.order_id
    WHERE o.status = 'completed' AND p.status = 'captured'
    GROUP BY month
    ORDER BY month ASC
  `,
  'search-repeat-purchase-rate': `
    WITH qualifying AS (
      SELECT o.customer_id, COUNT(*) AS qualifying_orders
      FROM orders o
      WHERE o.status = 'completed'
      GROUP BY o.customer_id
    )
    SELECT
      SUM(CASE WHEN qualifying_orders >= 2 THEN 1 ELSE 0 END) AS repeat_customers,
      COUNT(*) AS eligible_customers,
      ROUND(1.0 * SUM(CASE WHEN qualifying_orders >= 2 THEN 1 ELSE 0 END) / COUNT(*), 4) AS repeat_rate
    FROM qualifying
  `,
  'search-category-gross-margin': `
    SELECT
      p.category,
      SUM(oi.quantity * oi.unit_price_cents) AS net_revenue_cents,
      SUM(oi.quantity * (oi.unit_price_cents - p.cost_cents)) AS gross_margin_cents
    FROM orders o
    JOIN order_items oi ON oi.order_id = o.order_id
    JOIN products p ON p.product_id = oi.product_id
    JOIN payments pay ON pay.order_id = o.order_id
    LEFT JOIN refunds ref ON ref.order_id = o.order_id
    WHERE o.status = 'completed' AND pay.status = 'captured'
    GROUP BY p.category
    ORDER BY p.category ASC
  `,
  'val-payment-method-captured': `
    SELECT method, COUNT(*) AS captured_count, SUM(amount_cents) AS captured_cents
    FROM payments
    GROUP BY method
    ORDER BY method ASC
  `,
  'val-top-customers-net-spend': `
    SELECT c.customer_id, c.name, SUM(p.amount_cents) AS net_spend_cents
    FROM orders o
    JOIN customers c ON c.customer_id = o.customer_id
    JOIN payments p ON p.order_id = o.order_id
    WHERE o.status = 'completed' AND p.status = 'captured'
    GROUP BY c.customer_id, c.name
    ORDER BY net_spend_cents DESC, c.customer_id ASC
    LIMIT 5
  `,
  'holdout-refund-rate-by-category': `
    WITH order_cats AS (
      SELECT DISTINCT oi.order_id, p.category
      FROM order_items oi
      JOIN products p ON p.product_id = oi.product_id
    ), refunded AS (
      SELECT DISTINCT order_id FROM refunds WHERE status = 'approved'
    )
    SELECT oc.category, COUNT(*) AS completed_orders, SUM(CASE WHEN r.order_id IS NOT NULL THEN 1 ELSE 0 END) AS refunded_orders
    FROM order_cats oc
    LEFT JOIN refunded r ON r.order_id = oc.order_id
    GROUP BY oc.category
    ORDER BY oc.category ASC
  `,
  'holdout-segment-aov-net': `
    WITH cap AS (
      SELECT order_id, SUM(amount_cents) AS captured_cents
      FROM payments WHERE status = 'captured' GROUP BY order_id
    )
    SELECT c.segment, COUNT(*) AS qualifying_orders, ROUND(AVG(cap.captured_cents), 2) AS avg_net_order_cents
    FROM orders o
    JOIN customers c ON c.customer_id = o.customer_id
    JOIN cap ON cap.order_id = o.order_id
    WHERE o.status = 'completed'
    GROUP BY c.segment
    ORDER BY c.segment ASC
  `
}

// Residual edge-case mistake kept for semantic-verify so offline demo shows realistic
// non-100% progress (Search 5/6, Holdout 2/3) rather than pretending perfection.
const PARTIAL_SEMANTIC_BUG_SQL = {
  'search-category-gross-margin': `
    SELECT
      p.category,
      SUM(oi.quantity * oi.unit_price_cents) AS net_revenue_cents,
      SUM(oi.quantity * (oi.unit_price_cents - p.cost_cents)) AS gross_margin_cents
    FROM orders o
    JOIN order_items oi ON oi.order_id = o.order_id
    JOIN products p ON p.product_id = oi.product_id
    WHERE o.status = 'completed'
    GROUP BY p.category
    ORDER BY p.category ASC
  `,
  'holdout-segment-aov-net': `
    WITH cap AS (
      SELECT order_id, SUM(amount_cents) AS captured_cents
      FROM payments WHERE status = 'captured' GROUP BY order_id
    ), ref AS (
      SELECT order_id, SUM(amount_cents) AS refunded_cents
      FROM refunds WHERE status = 'approved' GROUP BY order_id
    )
    SELECT
      c.segment,
      COUNT(*) AS qualifying_orders,
      ROUND(AVG(COALESCE(cap.captured_cents, 0) - COALESCE(ref.refunded_cents, 0)), 2) AS avg_net_order_cents
    FROM orders o
    JOIN customers c ON c.customer_id = o.customer_id
    LEFT JOIN cap ON cap.order_id = o.order_id
    LEFT JOIN ref ON ref.order_id = o.order_id
    WHERE o.status = 'completed'
    GROUP BY c.segment
    ORDER BY c.segment ASC
  `
}

// Intentional valid read-only SQL regressions used by offline `--scenario overfit`
// and `--scenario regression` to demonstrate Validation/regression gates.
const REGRESSION_SQL = {
  'search-top-product': `
    SELECT p.product_id, p.name, SUM(oi.quantity) AS total_qty
    FROM orders o
    JOIN order_items oi ON oi.order_id = o.order_id
    JOIN products p ON p.product_id = oi.product_id
    WHERE o.status = 'completed'
    GROUP BY p.product_id, p.name
    ORDER BY total_qty ASC, p.product_id ASC
    LIMIT 1
  `,
  'val-region-customer-count': `
    SELECT region, COUNT(*) AS customer_count
    FROM customers
    WHERE segment = 'vip'
    GROUP BY region
    ORDER BY region ASC
  `
}

function detectTier(variant) {
  const sys = String(variant?.system ?? '').toLowerCase()
  if (sys.includes('reconciliation') || sys.includes('self-check')) return 'strict-audit'
  if (sys.includes('fan-out') || sys.includes('pre-aggregat')) return 'semantic-verify'
  if (sys.includes('schema-first') || sys.includes('--schema')) return 'schema-first'
  return 'baseline'
}

function selectSqlFor(taskId, tier, answers, scenario = 'improved') {
  const ref = answers.tasks[taskId].referenceSql
  if (scenario === 'maintained') {
    // Keep one Canary task passing identically across all tiers so candidates pass
    // allowZeroPass + Validation while tying baseline (seed wins Occam tie-break).
    if (taskId === 'search-monthly-net-paid') return ref
    return NAIVE_SQL[taskId] ?? ref
  }
  if (scenario === 'regression') {
    if (tier === 'baseline') return NAIVE_SQL[taskId] ?? ref
    if (taskId === 'search-monthly-net-paid' || taskId === 'search-repeat-purchase-rate') return ref
    if (taskId === 'search-top-product') return REGRESSION_SQL['search-top-product']
    return NAIVE_SQL[taskId] ?? ref
  }
  if (scenario === 'overfit' && tier !== 'baseline' && taskId.startsWith('val-')) {
    return REGRESSION_SQL[taskId] ?? NAIVE_SQL[taskId] ?? ref
  }
  if (tier === 'strict-audit') return ref
  if (tier === 'semantic-verify') {
    return PARTIAL_SEMANTIC_BUG_SQL[taskId] ?? ref
  }
  if (tier === 'schema-first') {
    if (taskId === 'search-monthly-net-paid' || taskId === 'val-payment-method-captured' || taskId === 'holdout-refund-rate-by-category') {
      return ref
    }
    return NAIVE_SQL[taskId] ?? ref
  }
  return NAIVE_SQL[taskId] ?? ref
}

function resolveTaskId(sessionId, answers) {
  if (typeof sessionId === 'string' && sessionId.startsWith('session-minishop-')) {
    const id = sessionId.slice('session-minishop-'.length)
    if (answers.tasks[id]) return id
  }
  throw new Error(`mock-replay: cannot resolve MiniShop taskId from sessionId "${sessionId}"`)
}

function resolveDbPath() {
  if (process.env.MINISHOP_DB) return resolve(process.env.MINISHOP_DB)
  return resolve(DEMO_ROOT, '.demo', 'db', 'minishop.sqlite')
}

function usageForTier(tier, taskId) {
  const seed = [...taskId].reduce((acc, ch) => acc + ch.charCodeAt(0), 0)
  const baseSteps = tier === 'baseline' ? 3 : tier === 'schema-first' ? 4 : 5
  return {
    steps: baseSteps,
    toolCalls: baseSteps,
    inputTokens: 650 + (seed % 140) + (baseSteps - 3) * 180,
    cacheReadTokens: 120,
    cacheWriteTokens: 0,
    outputTokens: 280 + (seed % 90) + (baseSteps - 3) * 75,
    reasoningTokens: 90 + (seed % 40),
    durationMs: 120 + (seed % 60)
  }
}

function buildArm({ request, armSpec, group, repeat, taskId, answers, dbPath }) {
  const tier = detectTier(armSpec)
  const scenario = process.env.DSH_DEMO_OFFLINE_SCENARIO || 'improved'
  const sql = selectSqlFor(taskId, tier, answers, scenario).trim().replace(/\s+/g, ' ')
  const res = executeReadonlySql(dbPath, sql, { maxRows: 200 })
  const usage = usageForTier(tier, taskId)
  const armName = request.repeats > 1 ? `${group}-${repeat}` : group
  const outRoot = request.out || resolve(DEMO_ROOT, '.demo', 'mock-branches', randomUUID())
  const armCwd = join(outRoot, armName)
  mkdirSync(armCwd, { recursive: true })
  const marker = join(armCwd, '.mock-arm.json')
  writeFileSync(marker, JSON.stringify({ taskId, tier, armName }), 'utf8')

  const finalText = [
    `Executed read-only SQL against MiniShop (${tier} mode).`,
    '',
    '```json',
    JSON.stringify({ sql, rows: res.rows }, null, 2),
    '```'
  ].join('\n')

  return {
    name: armName,
    group,
    repeat,
    variant: armSpec.name ? { ...armSpec } : null,
    id: `session-mock-${randomUUID()}`,
    parent: request.id,
    cwd: armCwd,
    store: request.store || resolve(DEMO_ROOT, '.demo', 'mock-store'),
    ...(request.project && { project: request.project }),
    at: request.at ?? 0,
    boundary: 'step/start',
    turn: request.turn ?? 1,
    step: 1,
    inherited: 1,
    snapshot: {
      seq: 0,
      type: 'step/start',
      turn: request.turn ?? 1,
      step: 1,
      commit: '0000000000000000000000000000000000000000',
      tree: '0000000000000000000000000000000000000000',
      untracked: 0,
      ignored: 0,
      scope: 'worktree-non-ignored'
    },
    notRestored: NOT_RESTORED,
    mode: 'branch',
    status: 'completed',
    reason: 'completed',
    replay: 'original_user_input',
    maxSteps: request.maxSteps ?? 6,
    steps: usage.steps,
    modelCalls: usage.steps,
    attemptsWithoutMessage: 0,
    toolCalls: usage.toolCalls,
    toolErrors: 0,
    usage: {
      inputTokens: usage.inputTokens,
      cacheReadTokens: usage.cacheReadTokens,
      cacheWriteTokens: usage.cacheWriteTokens,
      outputTokens: usage.outputTokens,
      reasoningTokens: usage.reasoningTokens
    },
    durationMs: usage.durationMs,
    model: { provider: 'mock-offline', model: 'minishop-sim-v1' },
    finalText,
    validity: 'conditional_new_turn',
    scope: 'root_agent',
    workspaceDiff: {
      hasChanges: false,
      changedFiles: [],
      addedFiles: [],
      deletedFiles: [],
      stat: '',
      patch: '',
      patchTruncated: false,
      tree: '0000000000000000000000000000000000000000'
    }
  }
}

function handleCompare(request) {
  const answers = JSON.parse(readFileSync(ANSWERS_PATH, 'utf8'))
  const dbPath = resolveDbPath()
  if (!existsSync(dbPath)) {
    throw new Error(`mock-replay: MiniShop DB not found at ${dbPath}`)
  }
  const taskId = resolveTaskId(request.id, answers)
  const repeats = Number.isSafeInteger(request.repeats) && request.repeats > 0 ? request.repeats : 1
  const variants = Array.isArray(request.variants) && request.variants.length >= 2
    ? request.variants
    : [
        { name: 'baseline' },
        { name: request.name || 'variant', system: request.system }
      ]

  const startedAt = new Date().toISOString()
  const arms = []
  for (const v of variants) {
    const group = v.name
    for (let r = 1; r <= repeats; r++) {
      arms.push(buildArm({
        request: { ...request, repeats },
        armSpec: v,
        group,
        repeat: r,
        taskId,
        answers,
        dbPath
      }))
    }
  }
  const finishedAt = new Date().toISOString()

  const baselineName = arms[0].name
  const deltas = arms.slice(1).map(arm => ({
    name: arm.name,
    sameStatus: arm.status === arms[0].status,
    sameFinalText: arm.finalText === arms[0].finalText,
    sameWorkspace: true,
    stepsDelta: arm.steps - arms[0].steps,
    toolCallsDelta: arm.toolCalls - arms[0].toolCalls,
    toolErrorsDelta: arm.toolErrors - arms[0].toolErrors,
    outputTokensDelta: arm.usage.outputTokens - arms[0].usage.outputTokens
  }))

  return {
    schemaVersion: 1,
    producer: 'dsh-agent-rsi/replay',
    engineVersion: '0.2.1',
    action: 'compare',
    ...(request.project && { project: request.project }),
    parent: request.id,
    at: request.at ?? 0,
    boundary: 'step/start',
    turn: request.turn ?? 1,
    step: 1,
    store: request.store || resolve(DEMO_ROOT, '.demo', 'mock-store'),
    ...(request.out && { out: request.out }),
    repeats,
    notRestored: NOT_RESTORED,
    startedAt,
    finishedAt,
    timing: { forkMs: 1, runMs: 5, diffMs: 1, totalMs: 7 },
    arms,
    comparison: {
      baseline: baselineName,
      deltas
    }
  }
}

function main() {
  if (process.argv.includes('--version') || process.argv.includes('-v')) {
    console.log('0.2.1-mock-offline')
    return
  }
  if (!process.argv.includes('--json')) {
    throw new Error('mock-replay supports --json and --version only (offline simulation adapter).')
  }
  const raw = readFileSync(0, 'utf8').replace(/^\uFEFF/, '')
  const req = JSON.parse(raw)
  if (req.action === 'compare') {
    console.log(JSON.stringify(handleCompare(req)))
    return
  }
  throw new Error(`mock-replay unsupported action "${req.action}"`)
}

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
