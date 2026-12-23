import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { DEFAULT_SEED, TABLES, generateMinishopDb } from '../datasets/minishop/generate.mjs'
import { executeReadonlySql, inspectSchema } from '../harness/tools/readonly-sql.mjs'
import { ANSWERS_PATH, TASKS_PATH } from '../scripts/lib/paths.mjs'

function makeTmp() {
  return mkdtempSync(join(tmpdir(), 'minishop-test-'))
}

function cleanup(dir, files = []) {
  for (const f of files) {
    try { chmodSync(f, 0o644) } catch { /* ignore */ }
  }
  rmSync(dir, { recursive: true, force: true })
}

test('generateMinishopDb is deterministic across runs and creates all 7 tables', () => {
  const dir = makeTmp()
  const dbA = join(dir, 'a.sqlite')
  const dbB = join(dir, 'b.sqlite')
  try {
    const resA = generateMinishopDb({ outPath: dbA, seed: DEFAULT_SEED, readOnlyMode: true })
    const resB = generateMinishopDb({ outPath: dbB, seed: DEFAULT_SEED, readOnlyMode: true })
    assert.equal(resA.sha256, resB.sha256)
    assert.deepEqual(resA.tables, resB.tables)

    const resDiff = generateMinishopDb({ outPath: dbB, seed: DEFAULT_SEED + 1, readOnlyMode: true })
    assert.notEqual(resA.sha256, resDiff.sha256)

    const schema = inspectSchema(dbA)
    assert.deepEqual(Object.keys(schema.tables).sort(), [...TABLES].sort())
    assert.equal(schema.tables.customers.rowCount, 40)
    assert.equal(schema.tables.products.rowCount, 18)
    assert.equal(schema.tables.inventory.rowCount, 36)
    assert.equal(schema.tables.orders.rowCount, 160)
  } finally {
    cleanup(dir, [dbA, dbB])
  }
})

test('tasks.json has 12 tasks with exact difficulty/split counts and zero leaked answers', () => {
  const tasksDoc = JSON.parse(readFileSync(TASKS_PATH, 'utf8'))
  const answersDoc = JSON.parse(readFileSync(ANSWERS_PATH, 'utf8'))

  assert.equal(tasksDoc.tasks.length, 12)
  const ids = new Set()
  const bySplit = { search: 0, validation: 0, holdout: 0 }
  const byDifficulty = { easy: 0, medium: 0, hard: 0 }

  for (const t of tasksDoc.tasks) {
    assert.equal(ids.has(t.id), false, `duplicate task id: ${t.id}`)
    ids.add(t.id)
    bySplit[t.split]++
    byDifficulty[t.difficulty]++
    assert.equal(Object.hasOwn(t, 'referenceSql'), false)
    assert.equal(Object.hasOwn(t, 'expectedRows'), false)
    assert.equal(Object.hasOwn(t, 'answer'), false)
    assert.ok(answersDoc.tasks[t.id], `missing answer spec for ${t.id}`)
    assert.equal(answersDoc.tasks[t.id].split, t.split)
    assert.equal(answersDoc.tasks[t.id].difficulty, t.difficulty)
  }

  assert.deepEqual(bySplit, { search: 6, validation: 3, holdout: 3 })
  assert.deepEqual(byDifficulty, { easy: 3, medium: 5, hard: 4 })
})

test('all 12 referenceSql queries execute cleanly and return declared columns', () => {
  const dir = makeTmp()
  const dbPath = join(dir, 'ref.sqlite')
  try {
    generateMinishopDb({ outPath: dbPath, seed: DEFAULT_SEED, readOnlyMode: true })
    const answersDoc = JSON.parse(readFileSync(ANSWERS_PATH, 'utf8'))
    for (const [taskId, spec] of Object.entries(answersDoc.tasks)) {
      const res = executeReadonlySql(dbPath, spec.referenceSql, { maxRows: 200 })
      assert.ok(res.rowCount > 0, `expected non-empty result for ${taskId}`)
      assert.deepEqual(res.columns, spec.columns, `column mismatch for ${taskId}`)
    }
  } finally {
    cleanup(dir, [dbPath])
  }
})
