#!/usr/bin/env node
import { existsSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { RUNTIME_ROOT, isDirectRun } from './lib/paths.mjs'
import { chmodTreeWritable } from './lib/workspace.mjs'

export function resetDemo({ dryRun = false, keepDb = false } = {}) {
  if (!existsSync(RUNTIME_ROOT)) {
    return { removed: [], kept: [], exists: false }
  }
  const entries = readdirSync(RUNTIME_ROOT)
  const removed = []
  const kept = []
  for (const entry of entries) {
    if (keepDb && entry === 'db') {
      kept.push(join(RUNTIME_ROOT, entry))
      continue
    }
    const full = join(RUNTIME_ROOT, entry)
    removed.push(full)
    if (!dryRun) {
      chmodTreeWritable(full)
      rmSync(full, { recursive: true, force: true })
    }
  }
  if (!dryRun && !keepDb && existsSync(RUNTIME_ROOT)) {
    chmodTreeWritable(RUNTIME_ROOT)
    rmSync(RUNTIME_ROOT, { recursive: true, force: true })
  }
  return { removed, kept, exists: true }
}

if (isDirectRun(import.meta.url)) {
  const dryRun = process.argv.includes('--dry-run')
  const keepDb = process.argv.includes('--keep-db')
  const jsonMode = process.argv.includes('--json')
  const result = resetDemo({ dryRun, keepDb })
  if (jsonMode) {
    console.log(JSON.stringify(result, null, 2))
  } else if (!result.exists) {
    console.log('Nothing to reset (.demo/ does not exist).')
  } else {
    console.log(`${dryRun ? 'Would remove' : 'Removed'} ${result.removed.length} runtime item(s) under .demo/.`)
    if (result.kept.length) console.log(`Kept: ${result.kept.join(', ')}`)
  }
}
