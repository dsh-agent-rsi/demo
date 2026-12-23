import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { generateMinishopDb } from '../datasets/minishop/generate.mjs'
import { classifyFailure, gradeSubmission } from '../evaluators/sql-result.mjs'
import { executeReadonlySql } from '../harness/tools/readonly-sql.mjs'
import { ANSWERS_PATH } from '../scripts/lib/paths.mjs'

function withDb(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'minishop-eval-'))
  const dbPath = join(dir, 'eval.sqlite')
  try {
    generateMinishopDb({ outPath: dbPath, readOnlyMode: true })
    const answers = JSON.parse(readFileSync(ANSWERS_PATH, 'utf8'))
    return fn(dbPath, answers)
  } finally {
    try { chmodSync(dbPath, 0o644) } catch { /* ignore */ }
    rmSync(dir, { recursive: true, force: true })
  }
}

function makePayload({ taskId, dbPath, finalText, parent }) {
  return {
    schemaVersion: 1,
    scope: 'single',
    task: 'minishop-sql',
    evaluator: { id: 'sql-result', config: { taskId, dbPath } },
    result: {
      parent: parent ?? `session-minishop-${taskId}`,
      status: 'completed',
      finalText
    }
  }
}

test('sql-result passes exact match and tolerance-equivalent float rows', () => {
  withDb((dbPath, answers) => {
    const spec = answers.tasks['search-repeat-purchase-rate']
    const res = executeReadonlySql(dbPath, spec.referenceSql)
    const noisyRows = res.rows.map(r => ({ ...r, repeat_rate: r.repeat_rate + 0.00001 }))
    const verdict = gradeSubmission(makePayload({
      taskId: 'search-repeat-purchase-rate',
      dbPath,
      finalText: '```json\n' + JSON.stringify({ sql: spec.referenceSql, rows: noisyRows }) + '\n```'
    }))
    assert.equal(verdict.status, 'pass')
    assert.equal(verdict.score, 1)
  })
})

test('sql-result rejects fabricated rows that do not match submitted SQL execution', () => {
  withDb((dbPath, answers) => {
    const spec = answers.tasks['search-active-catalog']
    const expected = executeReadonlySql(dbPath, spec.referenceSql)
    const badSql = 'SELECT category, COUNT(*) AS active_count FROM products GROUP BY category ORDER BY category ASC'
    const verdict = gradeSubmission(makePayload({
      taskId: 'search-active-catalog',
      dbPath,
      finalText: '```json\n' + JSON.stringify({ sql: badSql, rows: expected.rows }) + '\n```'
    }))
    assert.equal(verdict.status, 'fail')
    assert.match(verdict.explain, /do not match executed SQL output/i)
  })
})

test('sql-result classifies missing_refund_filter, wrong_join_fanout, schema_error, and format_error', () => {
  withDb(dbPath => {
    const missingRefund = gradeSubmission(makePayload({
      taskId: 'search-monthly-net-paid',
      dbPath,
      finalText: '```json\n' + JSON.stringify({
        sql: "SELECT strftime('%Y-%m', o.order_date) AS month, SUM(p.amount_cents) AS net_paid_cents FROM orders o JOIN payments p ON p.order_id = o.order_id WHERE o.status = 'completed' AND p.status = 'captured' GROUP BY month ORDER BY month ASC"
      }) + '\n```'
    }))
    assert.equal(missingRefund.status, 'fail')
    assert.equal(missingRefund.evidence.failureCategory, 'missing_refund_filter')

    const fanout = gradeSubmission(makePayload({
      taskId: 'search-category-gross-margin',
      dbPath,
      finalText: '```json\n' + JSON.stringify({
        sql: "SELECT p.category, SUM(oi.quantity * oi.unit_price_cents) AS net_revenue_cents, SUM(oi.quantity * (oi.unit_price_cents - p.cost_cents)) AS gross_margin_cents FROM orders o JOIN order_items oi ON oi.order_id = o.order_id JOIN products p ON p.product_id = oi.product_id JOIN payments pay ON pay.order_id = o.order_id LEFT JOIN refunds ref ON ref.order_id = o.order_id WHERE o.status = 'completed' AND pay.status = 'captured' GROUP BY p.category ORDER BY p.category ASC"
      }) + '\n```'
    }))
    assert.equal(fanout.status, 'fail')
    assert.equal(fanout.evidence.failureCategory, 'wrong_join_fanout')

    const badCol = gradeSubmission(makePayload({
      taskId: 'search-active-catalog',
      dbPath,
      finalText: '```json\n{"sql":"SELECT category, COUNT(*) AS wrong_col FROM products WHERE active = 1 GROUP BY category ORDER BY category ASC"}\n```'
    }))
    assert.equal(badCol.status, 'fail')
    assert.equal(badCol.evidence.failureCategory, 'schema_error')

    const malformed = gradeSubmission(makePayload({
      taskId: 'search-active-catalog',
      dbPath,
      finalText: 'Here is plain text with no JSON block.'
    }))
    assert.equal(malformed.status, 'fail')
    assert.equal(malformed.evidence.failureCategory, 'format_error')
  })
})

test('sql-result returns error status when task ID cannot be resolved', () => {
  const verdict = gradeSubmission({
    schemaVersion: 1,
    scope: 'single',
    task: 'unknown-task',
    evaluator: { id: 'sql-result', config: {} },
    result: { parent: 'unrelated-session', status: 'completed', finalText: '{}' }
  })
  assert.equal(verdict.status, 'error')
  assert.equal(verdict.score, null)
})

test('sql-result rejects rows-only submissions without SQL and classifies SQLite readonly errors', () => {
  withDb((dbPath, answers) => {
    const spec = answers.tasks['search-active-catalog']
    const expected = executeReadonlySql(dbPath, spec.referenceSql)
    const rowsOnly = gradeSubmission(makePayload({
      taskId: 'search-active-catalog',
      dbPath,
      finalText: '```json\n' + JSON.stringify({ rows: expected.rows }) + '\n```'
    }))
    assert.equal(rowsOnly.status, 'fail')
    assert.equal(rowsOnly.evidence.failureCategory, 'format_error')
    assert.equal(rowsOnly.evidence.executedSql, false)

    assert.equal(
      classifyFailure('DELETE FROM orders', spec, null, 'attempt to write a readonly database'),
      'read_only_violation'
    )
  })
})

test('sql-result detects modified arm workspace SQLite DB as db_tampered', async () => {
  const { chmodSync: ch, copyFileSync, mkdirSync, mkdtempSync, rmSync: rm } = await import('node:fs')
  const { DatabaseSync } = await import('node:sqlite')
  const dir = mkdtempSync(join(tmpdir(), 'minishop-tamper-'))
  const refDb = join(dir, 'ref.sqlite')
  const armCwd = join(dir, 'arm')
  const armDb = join(armCwd, 'data', 'minishop.sqlite')
  try {
    generateMinishopDb({ outPath: refDb, readOnlyMode: true })
    mkdirSync(join(armCwd, 'data'), { recursive: true })
    copyFileSync(refDb, armDb)
    ch(armDb, 0o644)
    const w = new DatabaseSync(armDb)
    w.exec('DELETE FROM refunds WHERE refund_id = 1')
    w.close()

    const answers = JSON.parse(readFileSync(ANSWERS_PATH, 'utf8'))
    const spec = answers.tasks['search-active-catalog']
    const verdict = gradeSubmission({
      ...makePayload({
        taskId: 'search-active-catalog',
        dbPath: refDb,
        finalText: '```json\n' + JSON.stringify({ sql: spec.referenceSql }) + '\n```'
      }),
      result: {
        parent: 'session-minishop-search-active-catalog',
        cwd: armCwd,
        status: 'completed',
        finalText: '```json\n' + JSON.stringify({ sql: spec.referenceSql }) + '\n```'
      }
    })
    assert.equal(verdict.status, 'fail')
    assert.equal(verdict.evidence.failureCategory, 'db_tampered')
    assert.equal(verdict.evidence.dbIntegrityVerified, false)
  } finally {
    try { ch(refDb, 0o644) } catch { /* ignore */ }
    try { ch(armDb, 0o644) } catch { /* ignore */ }
    rm(dir, { recursive: true, force: true })
  }
})
