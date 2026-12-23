import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { DEFAULT_SEED, canonicalDbHash, generateMinishopDb, makeWritableIfExists } from '../../datasets/minishop/generate.mjs'
import { executeReadonlySql } from '../../harness/tools/readonly-sql.mjs'
import { AGENT_WORKSPACE_DIR, DB_PATH, READONLY_SQL_SRC, ROOT_MARKER_FILE, ROOT_MARKER_KIND, RUNTIME_ROOT } from './paths.mjs'

export function ensureDemoRootMarker(rootDir = RUNTIME_ROOT) {
  const absRoot = resolve(rootDir)
  mkdirSync(absRoot, { recursive: true })
  const markerPath = join(absRoot, ROOT_MARKER_FILE)
  if (!existsSync(markerPath)) {
    writeFileSync(
      markerPath,
      JSON.stringify({
        marker: ROOT_MARKER_KIND,
        version: 1,
        createdAt: new Date().toISOString()
      }, null, 2) + '\n',
      'utf8'
    )
  }
  return markerPath
}

export function isValidDemoRootMarker(rootDir) {
  const markerPath = join(resolve(rootDir), ROOT_MARKER_FILE)
  try {
    const stat = lstatSync(markerPath)
    if (!stat.isFile()) return false
    const parsed = JSON.parse(readFileSync(markerPath, 'utf8'))
    return parsed?.marker === ROOT_MARKER_KIND && parsed?.version === 1
  } catch {
    return false
  }
}

export function computeDbFileCanonicalHash(dbPath) {
  const absPath = resolve(dbPath)
  if (!existsSync(absPath)) {
    throw new Error(`SQLite database not found: ${absPath}`)
  }
  const db = new DatabaseSync(absPath, { readOnly: true })
  try {
    return canonicalDbHash(db)
  } finally {
    db.close()
  }
}

export function chmodTreeWritable(targetPath) {
  if (!existsSync(targetPath)) return
  let stat
  try {
    stat = lstatSync(targetPath)
  } catch {
    return
  }
  if (stat.isSymbolicLink()) return
  if (!stat.isDirectory()) {
    makeWritableIfExists(targetPath)
    return
  }
  try {
    chmodSync(targetPath, 0o755)
  } catch {
    // Best-effort on filesystems without POSIX mode bits.
  }
  for (const entry of readdirSync(targetPath)) {
    chmodTreeWritable(join(targetPath, entry))
  }
}

export function verifyReadonlyEnforcement(dbPath) {
  let blocked = false
  try {
    executeReadonlySql(dbPath, 'DELETE FROM orders WHERE order_id = 1')
  } catch (err) {
    if (/read-only policy|readonly/i.test(err.message)) {
      blocked = true
    } else {
      throw err
    }
  }
  if (!blocked) {
    throw new Error('Read-only policy verification failed: DELETE statement was not blocked.')
  }
  const check = executeReadonlySql(dbPath, 'SELECT COUNT(*) AS n FROM orders')
  return {
    verified: true,
    orderCount: Number(check.rows[0]?.n ?? 0)
  }
}

export function prepareEnvironment({
  dbPath = DB_PATH,
  workspaceDir = AGENT_WORKSPACE_DIR,
  seed = DEFAULT_SEED,
  rootDir = RUNTIME_ROOT
} = {}) {
  ensureDemoRootMarker(rootDir)
  const dbSummary = generateMinishopDb({ outPath: dbPath, seed, readOnlyMode: true })
  const roCheck = verifyReadonlyEnforcement(dbPath)

  // Recreate a clean, isolated agent workspace containing zero grader/answer files.
  const absWs = resolve(workspaceDir)
  if (existsSync(absWs)) {
    chmodTreeWritable(absWs)
    rmSync(absWs, { recursive: true, force: true })
  }
  mkdirSync(join(absWs, 'tools'), { recursive: true })
  mkdirSync(join(absWs, 'data'), { recursive: true })

  copyFileSync(READONLY_SQL_SRC, join(absWs, 'tools', 'readonly-sql.mjs'))
  const wsDb = join(absWs, 'data', 'minishop.sqlite')
  copyFileSync(dbPath, wsDb)
  chmodSync(wsDb, 0o444)

  const wsReadme = [
    '# MiniShop Read-Only SQL Workspace',
    '',
    'Query `data/minishop.sqlite` strictly through:',
    '',
    '```bash',
    'node --disable-warning=ExperimentalWarning tools/readonly-sql.mjs --schema',
    'node --disable-warning=ExperimentalWarning tools/readonly-sql.mjs --query "SELECT 1"',
    '```',
    '',
    'Write SQL statements and direct edits to the database are disabled.',
    ''
  ].join('\n')
  writeFileSync(join(absWs, 'README.md'), wsReadme, 'utf8')
  writeFileSync(join(absWs, '.gitignore'), 'node_modules/\n', 'utf8')

  execFileSync('git', ['init', '-b', 'main'], { cwd: absWs, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'MiniShop Demo'], { cwd: absWs, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'demo@dsh-agent-rsi.local'], { cwd: absWs, stdio: 'ignore' })
  execFileSync('git', ['config', 'commit.gpgsign', 'false'], { cwd: absWs, stdio: 'ignore' })
  execFileSync('git', ['add', '.'], { cwd: absWs, stdio: 'ignore' })
  execFileSync('git', ['commit', '--no-gpg-sign', '--no-verify', '-m', 'chore: initialize read-only MiniShop workspace'], { cwd: absWs, stdio: 'ignore' })

  return {
    db: dbSummary,
    readOnly: roCheck,
    workspaceDir: absWs,
    workspaceDbPath: wsDb
  }
}
