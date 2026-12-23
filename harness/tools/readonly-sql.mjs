#!/usr/bin/env node
import { existsSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

const FORBIDDEN_KEYWORDS = new Set([
  'INSERT',
  'UPDATE',
  'DELETE',
  'REPLACE',
  'DROP',
  'ALTER',
  'CREATE',
  'ATTACH',
  'DETACH',
  'VACUUM',
  'REINDEX',
  'LOAD_EXTENSION',
  'BEGIN',
  'COMMIT',
  'ROLLBACK',
  'SAVEPOINT',
  'RELEASE',
  'TRUNCATE',
  'ANALYZE'
])

const ALLOWED_PRAGMAS = new Set([
  'TABLE_LIST',
  'TABLE_INFO',
  'TABLE_XINFO',
  'FOREIGN_KEY_LIST',
  'INDEX_LIST',
  'INDEX_INFO'
])

const DEFAULT_MAX_ROWS = 200

/**
 * Replaces SQL comments and single-quoted string literals with whitespace while
 * preserving token boundaries so keyword and multi-statement checks cannot be bypassed.
 */
export function stripCommentsAndLiterals(sql) {
  let out = ''
  let i = 0
  let inSingle = false
  let inDouble = false
  let inBacktick = false
  let inBracket = false
  let inLineComment = false
  let inBlockComment = false
  const len = sql.length

  while (i < len) {
    const ch = sql[i]
    const next = i + 1 < len ? sql[i + 1] : ''

    if (inLineComment) {
      if (ch === '\n' || ch === '\r') {
        inLineComment = false
        out += ch
      } else {
        out += ' '
      }
      i++
      continue
    }

    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false
        out += '  '
        i += 2
      } else {
        out += ch === '\n' ? '\n' : ' '
        i++
      }
      continue
    }

    if (inSingle) {
      if (ch === "'" && next === "'") {
        out += '  '
        i += 2
      } else if (ch === "'") {
        inSingle = false
        out += ' '
        i++
      } else {
        out += ch === '\n' ? '\n' : ' '
        i++
      }
      continue
    }

    if (inDouble) {
      if (ch === '"' && next === '"') {
        out += '  '
        i += 2
      } else if (ch === '"') {
        inDouble = false
        out += ' '
        i++
      } else {
        out += ch === '\n' ? '\n' : ' '
        i++
      }
      continue
    }

    if (inBacktick) {
      if (ch === '`' && next === '`') {
        out += '  '
        i += 2
      } else if (ch === '`') {
        inBacktick = false
        out += ' '
        i++
      } else {
        out += ch === '\n' ? '\n' : ' '
        i++
      }
      continue
    }

    if (inBracket) {
      if (ch === ']') {
        inBracket = false
      }
      out += ch === '\n' ? '\n' : ' '
      i++
      continue
    }

    if (ch === '-' && next === '-') {
      inLineComment = true
      out += '  '
      i += 2
      continue
    }

    if (ch === '/' && next === '*') {
      inBlockComment = true
      out += '  '
      i += 2
      continue
    }

    if (ch === "'") {
      inSingle = true
      out += ' '
      i++
      continue
    }

    if (ch === '"') {
      inDouble = true
      out += ' '
      i++
      continue
    }

    if (ch === '`') {
      inBacktick = true
      out += ' '
      i++
      continue
    }

    if (ch === '[') {
      inBracket = true
      out += ' '
      i++
      continue
    }

    out += ch
    i++
  }

  if (inBlockComment || inSingle || inDouble || inBacktick || inBracket) {
    throw new Error('SQL query contains an unclosed comment, string literal, or quoted identifier.')
  }

  return out
}

export function validateReadonlySql(sql) {
  if (typeof sql !== 'string' || !sql.trim()) {
    throw new Error('SQL query must be a non-empty string.')
  }
  if (sql.includes('\0')) {
    throw new Error('SQL query must not contain null bytes.')
  }

  const stripped = stripCommentsAndLiterals(sql)
  const trimmed = stripped.trim()
  if (!trimmed) {
    throw new Error('SQL query contains no executable statement.')
  }

  // Allow at most one trailing semicolon; reject any semicolon followed by more tokens.
  const semiIdx = trimmed.indexOf(';')
  if (semiIdx !== -1 && trimmed.slice(semiIdx + 1).trim().length > 0) {
    throw new Error('Multi-statement SQL queries are forbidden in read-only mode.')
  }
  const body = (semiIdx !== -1 ? trimmed.slice(0, semiIdx) : trimmed).trim()
  if (!body) {
    throw new Error('SQL query contains no executable statement.')
  }

  const tokens = body.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []
  if (tokens.length === 0) {
    throw new Error('SQL query contains no recognizable statement keyword.')
  }

  const first = tokens[0].toUpperCase()
  if (first !== 'SELECT' && first !== 'WITH' && first !== 'EXPLAIN' && first !== 'PRAGMA') {
    throw new Error(`Read-only policy rejected statement starting with "${first}". Only SELECT, WITH, EXPLAIN, or read-only PRAGMA are allowed.`)
  }

  if (first === 'PRAGMA') {
    if (body.includes('=')) {
      throw new Error('Read-only policy rejected PRAGMA assignment.')
    }
    const pragmaNameMatch = /^PRAGMA\s+(?:[A-Za-z_][A-Za-z0-9_]*\s*\.\s*)?([A-Za-z_][A-Za-z0-9_]*)/i.exec(body)
    const pragmaName = pragmaNameMatch ? pragmaNameMatch[1].toUpperCase() : ''
    if (!ALLOWED_PRAGMAS.has(pragmaName)) {
      throw new Error(`Read-only policy rejected PRAGMA "${pragmaName || 'unknown'}". Allowed: ${[...ALLOWED_PRAGMAS].join(', ')}.`)
    }
  }

  for (const tok of tokens) {
    const upper = tok.toUpperCase()
    if (FORBIDDEN_KEYWORDS.has(upper)) {
      throw new Error(`Read-only policy rejected forbidden keyword "${upper}".`)
    }
  }

  return sql.trim()
}

function openReadonlyDb(dbPath) {
  const absPath = resolve(dbPath)
  if (!existsSync(absPath)) {
    throw new Error(`SQLite database not found: ${absPath}`)
  }
  const db = new DatabaseSync(absPath, { readOnly: true })
  try {
    db.exec('PRAGMA query_only = ON')
  } catch (err) {
    db.close()
    throw err
  }
  return db
}

export function executeReadonlySql(dbPath, sql, { maxRows = DEFAULT_MAX_ROWS } = {}) {
  const safeSql = validateReadonlySql(sql)
  const cap = Number.isSafeInteger(maxRows) && maxRows > 0 ? maxRows : DEFAULT_MAX_ROWS
  const db = openReadonlyDb(dbPath)
  try {
    const stmt = db.prepare(safeSql)
    const allRows = stmt.all()
    const truncated = allRows.length > cap
    const rows = truncated ? allRows.slice(0, cap) : allRows
    const columns = rows.length > 0
      ? Object.keys(rows[0])
      : (typeof stmt.columns === 'function' ? stmt.columns().map(c => c.name) : [])
    return { columns, rows, rowCount: rows.length, totalRows: allRows.length, truncated }
  } finally {
    db.close()
  }
}

export function inspectSchema(dbPath) {
  const db = openReadonlyDb(dbPath)
  try {
    const tables = db.prepare(
      "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC"
    ).all()
    const result = {}
    for (const t of tables) {
      const safeName = String(t.name).replaceAll('"', '""')
      const columns = db.prepare(`PRAGMA table_info("${safeName}")`).all().map(c => ({
        name: c.name,
        type: c.type,
        notNull: Boolean(c.notnull),
        primaryKey: Boolean(c.pk)
      }))
      const countRow = db.prepare(`SELECT COUNT(*) AS n FROM "${safeName}"`).get()
      result[t.name] = {
        rowCount: Number(countRow.n),
        columns,
        ddl: t.sql
      }
    }
    return { tables: result }
  } finally {
    db.close()
  }
}

function parseCliArgs(argv) {
  const opts = {
    db: resolve(process.cwd(), 'data', 'minishop.sqlite'),
    schema: false,
    query: null,
    maxRows: DEFAULT_MAX_ROWS
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--db' && argv[i + 1]) {
      opts.db = resolve(argv[++i])
    } else if (arg === '--schema') {
      opts.schema = true
    } else if ((arg === '--query' || arg === '--sql') && argv[i + 1]) {
      opts.query = argv[++i]
    } else if (arg === '--max-rows' && argv[i + 1]) {
      opts.maxRows = Number(argv[++i])
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node readonly-sql.mjs [--db PATH] (--schema | --query SQL) [--max-rows N]')
      process.exit(0)
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  return opts
}

const isMain = (() => {
  if (!process.argv[1]) return false
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)) } catch { return resolve(process.argv[1]) === fileURLToPath(import.meta.url) }
})()
if (isMain) {
  try {
    const opts = parseCliArgs(process.argv.slice(2))
    if (opts.schema) {
      console.log(JSON.stringify(inspectSchema(opts.db), null, 2))
    } else if (opts.query !== null) {
      console.log(JSON.stringify(executeReadonlySql(opts.db, opts.query, { maxRows: opts.maxRows }), null, 2))
    } else {
      throw new Error('Specify either --schema or --query <SQL>.')
    }
  } catch (err) {
    console.error(JSON.stringify({ error: err.message }))
    process.exit(1)
  }
}
