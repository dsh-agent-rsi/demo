import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { generateMinishopDb } from '../datasets/minishop/generate.mjs'
import { executeReadonlySql, inspectSchema, validateReadonlySql } from '../harness/tools/readonly-sql.mjs'

function withTempDb(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'minishop-ro-'))
  const dbPath = join(dir, 'ro.sqlite')
  try {
    generateMinishopDb({ outPath: dbPath, readOnlyMode: true })
    return fn(dbPath)
  } finally {
    try { chmodSync(dbPath, 0o644) } catch { /* ignore */ }
    rmSync(dir, { recursive: true, force: true })
  }
}

test('readonly-sql permits valid SELECT, WITH CTE, EXPLAIN, and read-only PRAGMA', () => {
  withTempDb(dbPath => {
    const sel = executeReadonlySql(dbPath, 'SELECT product_id, name FROM products WHERE active = 1 ORDER BY product_id LIMIT 3;')
    assert.equal(sel.rowCount, 3)
    assert.equal(sel.truncated, false)

    const cte = executeReadonlySql(dbPath, 'WITH c AS (SELECT COUNT(*) AS n FROM customers) SELECT n FROM c')
    assert.equal(cte.rows[0].n, 40)

    const lit = executeReadonlySql(dbPath, "SELECT 'DELETE FROM orders; DROP TABLE customers' AS safe_text")
    assert.equal(lit.rows[0].safe_text, 'DELETE FROM orders; DROP TABLE customers')

    const pragma = executeReadonlySql(dbPath, 'PRAGMA table_info(orders)')
    assert.ok(pragma.rowCount >= 4)

    const capped = executeReadonlySql(dbPath, 'SELECT order_id FROM orders', { maxRows: 5 })
    assert.equal(capped.rowCount, 5)
    assert.equal(capped.truncated, true)
    assert.equal(capped.totalRows, 160)

    const schema = inspectSchema(dbPath)
    assert.ok(schema.tables.orders)
  })
})

test('readonly-sql blocks write, DDL, pragma mutation, comment-obfuscated, and multi-statement queries', () => {
  const blocked = [
    '',
    '   -- comment only',
    'INSERT INTO customers VALUES (999, "a", "a@b", "smb", "NA", "2025-01-01")',
    'UPDATE orders SET status = "cancelled"',
    'DELETE FROM orders WHERE order_id = 1',
    'DROP TABLE customers',
    'ALTER TABLE orders ADD COLUMN foo TEXT',
    'CREATE TABLE evil (id INT)',
    'ATTACH DATABASE ":memory:" AS evil',
    'VACUUM',
    'PRAGMA journal_mode = WAL',
    'PRAGMA writable_schema = ON',
    'SELECT 1; DELETE FROM orders',
    '/* harmless */ DELETE FROM orders',
    'WITH x AS (SELECT 1) DELETE FROM orders',
    'WITH x AS (SELECT 1 AS "/*") DELETE FROM orders -- */',
    "SELECT 1 AS [/*], load_extension('/tmp/evil') -- */",
    'SELECT 1 AS `/*`; DROP TABLE orders -- */',
    'SELECT 1 AS "--"; DELETE FROM orders',
    "SELECT 'unterminated",
    'SELECT 1 /* unclosed comment'
  ]
  for (const sql of blocked) {
    assert.throws(() => validateReadonlySql(sql), `expected query to be rejected: ${sql}`)
  }

  withTempDb(dbPath => {
    assert.throws(() => executeReadonlySql(dbPath, 'DELETE FROM orders WHERE order_id = 1'))
    const verify = executeReadonlySql(dbPath, 'SELECT COUNT(*) AS n FROM orders')
    assert.equal(verify.rows[0].n, 160)
  })
})
