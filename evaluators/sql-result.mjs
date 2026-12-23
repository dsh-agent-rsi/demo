#!/usr/bin/env node
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { canonicalDbHash } from '../datasets/minishop/generate.mjs'
import { executeReadonlySql, stripCommentsAndLiterals } from '../harness/tools/readonly-sql.mjs'

function hashDbReadonly(filePath) {
  const db = new DatabaseSync(resolve(filePath), { readOnly: true })
  try {
    return canonicalDbHash(db)
  } finally {
    db.close()
  }
}

const HERE = dirname(fileURLToPath(import.meta.url))
const DEMO_ROOT = resolve(HERE, '..')
const ANSWERS_PATH = fileURLToPath(new URL('./answers.json', import.meta.url))

function loadAnswers() {
  return JSON.parse(readFileSync(ANSWERS_PATH, 'utf8'))
}

function resolveTaskId(payload, answers) {
  const fromConfig = payload?.evaluator?.config?.taskId
  if (typeof fromConfig === 'string' && answers.tasks[fromConfig]) return fromConfig

  const fromTask = payload?.task
  if (typeof fromTask === 'string' && answers.tasks[fromTask]) return fromTask

  const parent = payload?.result?.parent
  if (typeof parent === 'string') {
    if (parent.startsWith('session-minishop-')) {
      const candidate = parent.slice('session-minishop-'.length)
      if (answers.tasks[candidate]) return candidate
    }
    const manifestPath = process.env.DSH_DEMO_SESSIONS_FILE
    if (manifestPath && existsSync(manifestPath)) {
      try {
        const parsed = JSON.parse(readFileSync(manifestPath, 'utf8'))
        const mapped = parsed?.bySessionId?.[parent] ?? parsed?.[parent]
        if (typeof mapped === 'string' && answers.tasks[mapped]) return mapped
      } catch {
        // Ignore unreadable manifest and return null.
      }
    }
  }
  return null
}

function resolveDbPath(payload) {
  if (typeof payload?.evaluator?.config?.dbPath === 'string' && payload.evaluator.config.dbPath.trim()) {
    return resolve(payload.evaluator.config.dbPath)
  }
  if (process.env.MINISHOP_DB) {
    return resolve(process.env.MINISHOP_DB)
  }
  return resolve(DEMO_ROOT, '.demo', 'db', 'minishop.sqlite')
}

export function extractSubmission(finalText) {
  if (typeof finalText !== 'string' || !finalText.trim()) {
    return { sql: null, rows: null, error: 'Empty finalText; expected fenced JSON block with { sql, rows }.' }
  }

  const jsonFences = [...finalText.matchAll(/```(?:json)?\s*\r?\n([\s\S]*?)```/gi)]
  for (let i = jsonFences.length - 1; i >= 0; i--) {
    try {
      const parsed = JSON.parse(jsonFences[i][1].trim())
      if (Array.isArray(parsed)) return { sql: null, rows: parsed, error: null }
      if (parsed && typeof parsed === 'object') {
        const sql = typeof parsed.sql === 'string' && parsed.sql.trim() ? parsed.sql.trim() : null
        const rows = Array.isArray(parsed.rows) ? parsed.rows : null
        if (sql || rows) return { sql, rows, error: null }
      }
    } catch {
      // Keep scanning remaining blocks.
    }
  }

  const trimmed = finalText.trim()
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed)
      if (Array.isArray(parsed)) return { sql: null, rows: parsed, error: null }
      if (parsed && typeof parsed === 'object') {
        const sql = typeof parsed.sql === 'string' && parsed.sql.trim() ? parsed.sql.trim() : null
        const rows = Array.isArray(parsed.rows) ? parsed.rows : null
        if (sql || rows) return { sql, rows, error: null }
      }
    } catch {
      // Fall through to SQL fence check.
    }
  }

  const sqlFence = /```sql\s*\r?\n([\s\S]*?)```/i.exec(finalText)
  if (sqlFence && sqlFence[1].trim()) {
    return { sql: sqlFence[1].trim(), rows: null, error: null }
  }

  return { sql: null, rows: null, error: 'Could not extract { sql, rows } JSON or SQL block from finalText.' }
}

function normalizeRowByColumns(row, expectedCols) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null
  const lowerMap = new Map()
  for (const [k, v] of Object.entries(row)) {
    lowerMap.set(k.toLowerCase(), v)
  }
  const out = {}
  for (const col of expectedCols) {
    const key = col.toLowerCase()
    if (!lowerMap.has(key)) return { missingColumn: col }
    out[col] = lowerMap.get(key)
  }
  return { values: out }
}

function valuesEqual(actual, expected, tolerance) {
  if (actual === null || actual === undefined) return expected === null || expected === undefined
  if (expected === null || expected === undefined) return false
  if (typeof actual === 'number' && typeof expected === 'number') {
    if (!Number.isFinite(actual) || !Number.isFinite(expected)) return false
    return Math.abs(actual - expected) <= tolerance
  }
  if (typeof actual === 'boolean' || typeof expected === 'boolean') {
    return actual === expected
  }
  return String(actual) === String(expected)
}

function compareResultSets(actualRows, expectedRows, { columns, ordered = true, tolerance = 1e-4 }) {
  if (!Array.isArray(actualRows)) {
    return { match: false, reason: 'Submitted rows is not an array.', kind: 'format_error' }
  }
  const normActual = []
  for (let i = 0; i < actualRows.length; i++) {
    const norm = normalizeRowByColumns(actualRows[i], columns)
    if (!norm) {
      return { match: false, reason: `Row ${i} is not an object.`, kind: 'format_error' }
    }
    if (norm.missingColumn) {
      return {
        match: false,
        reason: `Missing required column "${norm.missingColumn}" (expected columns: ${columns.join(', ')}).`,
        kind: 'schema_error'
      }
    }
    normActual.push(norm.values)
  }
  const normExpected = expectedRows.map(r => normalizeRowByColumns(r, columns).values)

  if (normActual.length !== normExpected.length) {
    return {
      match: false,
      reason: `Row count mismatch: got ${normActual.length}, expected ${normExpected.length}.`,
      kind: 'row_count_mismatch'
    }
  }

  if (ordered) {
    for (let i = 0; i < normExpected.length; i++) {
      for (const col of columns) {
        if (!valuesEqual(normActual[i][col], normExpected[i][col], tolerance)) {
          return {
            match: false,
            reason: `Value mismatch at row ${i}, column "${col}": got ${JSON.stringify(normActual[i][col])}, expected ${JSON.stringify(normExpected[i][col])}.`,
            kind: 'value_mismatch'
          }
        }
      }
    }
    return { match: true, reason: `Matched all ${normExpected.length} row(s) and column(s).`, kind: null }
  }

  const used = new Array(normExpected.length).fill(false)
  for (const aRow of normActual) {
    let foundIdx = -1
    for (let j = 0; j < normExpected.length; j++) {
      if (used[j]) continue
      if (columns.every(col => valuesEqual(aRow[col], normExpected[j][col], tolerance))) {
        foundIdx = j
        break
      }
    }
    if (foundIdx === -1) {
      return { match: false, reason: `Unmatched row: ${JSON.stringify(aRow)}.`, kind: 'value_mismatch' }
    }
    used[foundIdx] = true
  }
  return { match: true, reason: `Matched all ${normExpected.length} row(s) (unordered).`, kind: null }
}

export function classifyFailure(sql, taskSpec, cmpKind, execError = null) {
  if (execError) {
    if (/read-only policy|readonly database|forbidden keyword|multi-statement|PRAGMA|unclosed comment/i.test(execError)) {
      return 'read_only_violation'
    }
    return 'schema_error'
  }
  if (cmpKind === 'format_error') return 'format_error'
  if (cmpKind === 'schema_error') return 'schema_error'

  const lowerRaw = String(sql ?? '').toLowerCase()
  const lowerStripped = stripCommentsAndLiterals(String(sql ?? '')).toLowerCase()
  const refLower = String(taskSpec.referenceSql ?? '').toLowerCase()

  const hasMultipleChildJoins = (lowerStripped.match(/\bjoin\s+(payments|refunds|order_items|inventory)\b/g) ?? []).length >= 2
  const usesCteOrSubquery = /\bwith\b/.test(lowerStripped) || /\bjoin\s*\(\s*select\b/.test(lowerStripped)
  if (hasMultipleChildJoins && !usesCteOrSubquery) {
    return 'wrong_join_fanout'
  }
  if (refLower.includes('refunds') && !lowerStripped.includes('refunds')) {
    return 'missing_refund_filter'
  }
  if (refLower.includes("'approved'") && lowerStripped.includes('refunds') && !lowerRaw.includes('approved')) {
    return 'missing_refund_filter'
  }
  if (refLower.includes("'completed'") && !lowerRaw.includes('completed')) {
    return 'missing_status_filter'
  }
  if (refLower.includes('active = 1') && !lowerStripped.includes('active')) {
    return 'missing_status_filter'
  }
  if (refLower.includes("'captured'") && lowerStripped.includes('payments') && !lowerRaw.includes('captured')) {
    return 'missing_status_filter'
  }
  if (/\bsum\s*\(|\bcount\s*\(|\bavg\s*\(/.test(refLower) && cmpKind === 'row_count_mismatch') {
    return 'wrong_aggregation'
  }
  return 'value_mismatch'
}

export function gradeSubmission(payload) {
  const answers = loadAnswers()
  const taskId = resolveTaskId(payload, answers)
  if (!taskId) {
    return {
      status: 'error',
      score: null,
      explain: `Could not resolve MiniShop task ID from evaluator config, payload.task (${JSON.stringify(payload?.task ?? null)}), or result.parent (${JSON.stringify(payload?.result?.parent ?? null)}).`
    }
  }

  const taskSpec = answers.tasks[taskId]
  const dbPath = resolveDbPath(payload)
  if (!existsSync(dbPath)) {
    return {
      status: 'error',
      score: null,
      explain: `MiniShop SQLite database not found at ${dbPath}. Run npm run generate:db or npm run offline first.`
    }
  }

  let referenceDbHash
  try {
    referenceDbHash = hashDbReadonly(dbPath)
  } catch (err) {
    return {
      status: 'error',
      score: null,
      explain: `Failed to verify MiniShop SQLite integrity at ${dbPath}: ${err.message}`
    }
  }
  const expectedEnvHash = process.env.MINISHOP_DB_SHA256
  if (expectedEnvHash && referenceDbHash !== expectedEnvHash) {
    return {
      status: 'fail',
      score: 0,
      explain: `[${taskId}] Reference MiniShop database hash mismatch (expected ${expectedEnvHash.slice(0, 12)}, got ${referenceDbHash.slice(0, 12)}).`,
      evidence: {
        taskId,
        split: taskSpec.split,
        difficulty: taskSpec.difficulty,
        failureCategory: 'db_tampered',
        dbIntegrityVerified: false
      }
    }
  }

  const armCwd = payload?.result?.cwd
  if (typeof armCwd === 'string' && armCwd.trim()) {
    const armDbPath = join(resolve(armCwd), 'data', 'minishop.sqlite')
    if (existsSync(armDbPath)) {
      let armDbHash
      try {
        armDbHash = hashDbReadonly(armDbPath)
      } catch (err) {
        return {
          status: 'fail',
          score: 0,
          explain: `[${taskId}] Agent workspace database could not be verified: ${err.message}`,
          evidence: {
            taskId,
            split: taskSpec.split,
            difficulty: taskSpec.difficulty,
            failureCategory: 'db_tampered',
            dbIntegrityVerified: false
          }
        }
      }
      if (armDbHash !== referenceDbHash) {
        return {
          status: 'fail',
          score: 0,
          explain: `[${taskId}] Agent workspace database was modified (expected ${referenceDbHash.slice(0, 12)}, got ${armDbHash.slice(0, 12)}).`,
          evidence: {
            taskId,
            split: taskSpec.split,
            difficulty: taskSpec.difficulty,
            failureCategory: 'db_tampered',
            dbIntegrityVerified: false
          }
        }
      }
    }
  }

  let expected
  try {
    expected = executeReadonlySql(dbPath, taskSpec.referenceSql, { maxRows: 500 })
  } catch (err) {
    return {
      status: 'error',
      score: null,
      explain: `Reference SQL failed for task "${taskId}": ${err.message}`
    }
  }

  const extracted = extractSubmission(payload?.result?.finalText)
  if (extracted.error) {
    return {
      status: 'fail',
      score: 0,
      explain: `[${taskId}] ${extracted.error}`,
      evidence: {
        taskId,
        split: taskSpec.split,
        difficulty: taskSpec.difficulty,
        failureCategory: 'format_error'
      }
    }
  }

  if (!extracted.sql) {
    return {
      status: 'fail',
      score: 0,
      explain: `[${taskId}] Submission is missing a non-empty "sql" query; raw rows without verifiable SQL are rejected.`,
      evidence: {
        taskId,
        split: taskSpec.split,
        difficulty: taskSpec.difficulty,
        failureCategory: 'format_error',
        executedSql: false
      }
    }
  }

  let gradedRows = extracted.rows
  let executedSql = false
  if (extracted.sql) {
    let execRes
    try {
      execRes = executeReadonlySql(dbPath, extracted.sql, { maxRows: 500 })
      executedSql = true
    } catch (err) {
      const failureCategory = classifyFailure(extracted.sql, taskSpec, null, err.message)
      return {
        status: 'fail',
        score: 0,
        explain: `[${taskId}] Submitted SQL failed read-only execution: ${err.message}`,
        evidence: {
          taskId,
          split: taskSpec.split,
          difficulty: taskSpec.difficulty,
          failureCategory,
          sqlError: err.message
        }
      }
    }

    if (extracted.rows !== null) {
      const consistency = compareResultSets(extracted.rows, execRes.rows, {
        columns: taskSpec.columns,
        ordered: taskSpec.ordered,
        tolerance: taskSpec.tolerance
      })
      if (!consistency.match) {
        const failureCategory = consistency.kind === 'schema_error' ? 'schema_error' : 'format_error'
        return {
          status: 'fail',
          score: 0,
          explain: `[${taskId}] Reported rows do not match executed SQL output: ${consistency.reason}`,
          evidence: {
            taskId,
            split: taskSpec.split,
            difficulty: taskSpec.difficulty,
            failureCategory,
            executedSql: true
          }
        }
      }
    }
    gradedRows = execRes.rows
  }

  const cmp = compareResultSets(gradedRows, expected.rows, {
    columns: taskSpec.columns,
    ordered: taskSpec.ordered,
    tolerance: taskSpec.tolerance
  })
  if (cmp.match) {
    return {
      status: 'pass',
      score: 1,
      explain: `[${taskId}] ${cmp.reason}`,
      evidence: {
        taskId,
        split: taskSpec.split,
        difficulty: taskSpec.difficulty,
        executedSql,
        dbIntegrityVerified: true,
        rowCount: expected.rows.length
      }
    }
  }

  const failureCategory = classifyFailure(extracted.sql, taskSpec, cmp.kind)
  return {
    status: 'fail',
    score: 0,
    explain: `[${taskId}] ${cmp.reason}`,
    evidence: {
      taskId,
      split: taskSpec.split,
      difficulty: taskSpec.difficulty,
      failureCategory,
      executedSql,
      expectedRowCount: expected.rows.length
    }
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
    const verdict = gradeSubmission(payload)
    console.log(JSON.stringify(verdict))
  } catch (err) {
    console.log(JSON.stringify({
      status: 'error',
      score: null,
      explain: `Evaluator internal error: ${err.message}`
    }))
  }
}
