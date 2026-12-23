#!/usr/bin/env node
import { existsSync, readdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { KNOWN_RUNTIME_ITEMS, ROOT_MARKER_FILE, isDirectRun, resolveRuntimeRoot } from './lib/paths.mjs'
import { chmodTreeWritable, isValidDemoRootMarker } from './lib/workspace.mjs'

const KNOWN_SET = new Set(KNOWN_RUNTIME_ITEMS)

export function resetDemo({ dryRun = false, keepDb = false, rootDir = null } = {}) {
  const targetRoot = rootDir ? resolve(rootDir) : resolveRuntimeRoot()
  if (!existsSync(targetRoot)) {
    return { rootDir: targetRoot, removed: [], kept: [], skippedUnknown: [], exists: false }
  }

  if (!isValidDemoRootMarker(targetRoot)) {
    throw new Error(
      `Refusing to reset "${targetRoot}": missing or invalid ${ROOT_MARKER_FILE} marker. ` +
      'Verify DSH_DEMO_HOME points to a directory initialized by @dsh-agent-rsi/demo.'
    )
  }

  const entries = readdirSync(targetRoot)
  const removed = []
  const kept = []
  const skippedUnknown = []

  for (const entry of entries) {
    const full = join(targetRoot, entry)
    if (!KNOWN_SET.has(entry)) {
      skippedUnknown.push(full)
      continue
    }
    if (keepDb && (entry === 'db' || entry === ROOT_MARKER_FILE)) {
      kept.push(full)
      continue
    }
    if (entry === ROOT_MARKER_FILE) {
      // Remove marker last, only after all known entries succeed and no unknown entries remain.
      continue
    }
    removed.push(full)
    if (!dryRun) {
      chmodTreeWritable(full)
      rmSync(full, { recursive: true, force: true })
    }
  }

  if (!keepDb && skippedUnknown.length === 0) {
    const markerPath = join(targetRoot, ROOT_MARKER_FILE)
    if (existsSync(markerPath)) {
      removed.push(markerPath)
      if (!dryRun) {
        chmodTreeWritable(markerPath)
        rmSync(markerPath, { force: true })
      }
    }
    if (!dryRun && existsSync(targetRoot) && readdirSync(targetRoot).length === 0) {
      chmodTreeWritable(targetRoot)
      rmSync(targetRoot, { recursive: true, force: true })
    }
  } else if (!keepDb && skippedUnknown.length > 0) {
    kept.push(join(targetRoot, ROOT_MARKER_FILE))
  }

  return { rootDir: targetRoot, removed, kept, skippedUnknown, exists: true }
}

if (isDirectRun(import.meta.url)) {
  try {
    const dryRun = process.argv.includes('--dry-run')
    const keepDb = process.argv.includes('--keep-db')
    const jsonMode = process.argv.includes('--json')
    const result = resetDemo({ dryRun, keepDb })
    if (jsonMode) {
      console.log(JSON.stringify(result, null, 2))
    } else if (!result.exists) {
      console.log(`Nothing to reset (${result.rootDir} does not exist).`)
    } else {
      console.log(`${dryRun ? 'Would remove' : 'Removed'} ${result.removed.length} known runtime item(s) under ${result.rootDir}.`)
      if (result.kept.length) console.log(`Kept: ${result.kept.join(', ')}`)
      if (result.skippedUnknown.length) {
        console.log(`Skipped ${result.skippedUnknown.length} unrelated item(s): ${result.skippedUnknown.join(', ')}`)
      }
    }
  } catch (err) {
    if (process.argv.includes('--json')) {
      console.log(JSON.stringify({ error: { message: err.message } }))
    } else {
      console.error(`Error: ${err.message}`)
    }
    process.exit(1)
  }
}
