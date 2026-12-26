#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import {
  TBENCH_MANIFEST_PATH,
  ensureDemoRootMarker,
  isDirectRun,
  resolveRuntimeRoot,
  resolveTbenchVaultDir
} from './lib/paths.mjs'
import { chmodTreeWritable } from './lib/workspace.mjs'

export function loadTbenchManifest() {
  return JSON.parse(readFileSync(TBENCH_MANIFEST_PATH, 'utf8'))
}

export function getTbenchPreset(presetName = 'smoke') {
  const manifest = loadTbenchManifest()
  const preset = manifest.presets?.[presetName]
  if (!preset) {
    const valid = Object.keys(manifest.presets ?? {}).join(', ')
    throw new Error(`Unknown Terminal-Bench preset "${String(presetName)}": expected one of ${valid}`)
  }
  const tasks = preset.tasks ?? []
  return {
    manifest,
    presetName,
    preset,
    all: tasks,
    search: tasks.filter(t => t.split === 'search'),
    validation: tasks.filter(t => t.split === 'validation'),
    holdout: tasks.filter(t => t.split === 'holdout')
  }
}

export function computeDirectorySha256(dirPath) {
  const absDir = resolve(dirPath)
  const hash = createHash('sha256')
  const walk = (current) => {
    const entries = readdirSync(current, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      if (entry.name === '.git') continue
      const full = join(current, entry.name)
      const rel = relative(absDir, full).replaceAll('\\', '/')
      const st = lstatSync(full)
      if (st.isSymbolicLink()) {
        hash.update(`S:${rel}->${readlinkSync(full)}\0`)
      } else if (st.isDirectory()) {
        hash.update(`D:${rel}\0`)
        walk(full)
      } else if (st.isFile()) {
        hash.update(`F:${rel}\0`)
        hash.update(readFileSync(full))
        hash.update('\0')
      }
    }
  }
  walk(absDir)
  return hash.digest('hex')
}

function setOwnerOnlyPermissions(dirPath) {
  if (process.platform === 'win32') return
  try {
    chmodSync(dirPath, 0o700)
  } catch {
    // Best-effort on filesystems without POSIX mode bits.
  }
}

function readGitHeadIfRepo(repoDir) {
  if (!existsSync(join(repoDir, '.git'))) return null
  try {
    return execFileSync('git', ['-C', repoDir, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  } catch {
    return null
  }
}

export function inspectTbenchTasksDir({ tasksDir, presetName = 'smoke', requireExactCommit = true } = {}) {
  const { manifest, all } = getTbenchPreset(presetName)
  const absTasksDir = resolve(tasksDir)
  const repoRoot = existsSync(join(absTasksDir, '.git'))
    ? absTasksDir
    : (existsSync(join(resolve(absTasksDir, '..'), '.git')) ? resolve(absTasksDir, '..') : null)
  const resolvedTasksDir = existsSync(join(absTasksDir, 'tasks')) && !existsSync(join(absTasksDir, all[0]?.id ?? ''))
    ? join(absTasksDir, 'tasks')
    : absTasksDir

  const commit = repoRoot ? readGitHeadIfRepo(repoRoot) : null
  const commitMatches = commit === null ? null : commit === manifest.commit
  if (requireExactCommit && commit !== null && !commitMatches) {
    throw new Error(
      `Terminal-Bench checkout at "${repoRoot}" is at commit ${commit}, expected pinned ${manifest.tag} (${manifest.commit}).`
    )
  }

  const missingTasks = []
  const invalidTasks = []
  const verifiedTasks = {}

  for (const task of all) {
    const taskDir = join(resolvedTasksDir, task.id)
    if (!existsSync(taskDir)) {
      missingTasks.push(task.id)
      continue
    }
    const requiredPaths = ['instruction.md', 'task.toml', 'environment', 'tests']
    const missingParts = requiredPaths.filter(p => !existsSync(join(taskDir, p)))
    if (missingParts.length > 0) {
      invalidTasks.push({ id: task.id, missingParts })
      continue
    }
    verifiedTasks[task.id] = {
      path: taskDir,
      split: task.split,
      sha256: computeDirectorySha256(taskDir),
      hasSolution: existsSync(join(taskDir, 'solution'))
    }
  }

  return {
    dataset: manifest.dataset,
    version: manifest.version,
    tag: manifest.tag,
    expectedCommit: manifest.commit,
    actualCommit: commit,
    commitMatches,
    preset: presetName,
    repoRoot,
    tasksDir: resolvedTasksDir,
    ready: missingTasks.length === 0 && invalidTasks.length === 0 && (commit === null || commitMatches === true),
    taskCount: all.length,
    verifiedCount: Object.keys(verifiedTasks).length,
    missingTasks,
    invalidTasks,
    tasks: verifiedTasks
  }
}

export function fetchTbenchDataset({
  presetName = 'smoke',
  tasksDir = null,
  force = false,
  rootDir = null
} = {}) {
  const { manifest, all } = getTbenchPreset(presetName)
  const runtimeRoot = rootDir ? resolve(rootDir) : resolveRuntimeRoot()
  ensureDemoRootMarker(runtimeRoot)

  if (tasksDir) {
    const info = inspectTbenchTasksDir({ tasksDir, presetName, requireExactCommit: true })
    if (!info.ready) {
      throw new Error(
        `Provided --tasks-dir "${tasksDir}" is incomplete for preset "${presetName}": ` +
        `missing=[${info.missingTasks.join(', ')}], invalid=${JSON.stringify(info.invalidTasks)}`
      )
    }
    return {
      source: 'external_tasks_dir',
      ...info
    }
  }

  const vaultRoot = resolve(runtimeRoot, 'vault')
  const benchmarksRoot = join(vaultRoot, 'benchmarks')
  const repoDir = resolveTbenchVaultDir(runtimeRoot)
  mkdirSync(benchmarksRoot, { recursive: true })
  setOwnerOnlyPermissions(vaultRoot)
  setOwnerOnlyPermissions(benchmarksRoot)

  const sparsePaths = all.map(t => `tasks/${t.id}`)
  const existingCommit = existsSync(repoDir) ? readGitHeadIfRepo(repoDir) : null

  if (force && existsSync(repoDir)) {
    chmodTreeWritable(repoDir)
    rmSync(repoDir, { recursive: true, force: true })
  }

  if (!existsSync(repoDir) || existingCommit !== manifest.commit) {
    if (existsSync(repoDir)) {
      chmodTreeWritable(repoDir)
      rmSync(repoDir, { recursive: true, force: true })
    }
    execFileSync(
      'git',
      ['clone', '--depth', '1', '--branch', manifest.tag, '--filter=blob:none', '--sparse', manifest.repo, repoDir],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    )
    setOwnerOnlyPermissions(repoDir)
  }

  execFileSync('git', ['-C', repoDir, 'sparse-checkout', 'set', ...sparsePaths], {
    stdio: ['ignore', 'pipe', 'pipe']
  })

  const actualCommit = readGitHeadIfRepo(repoDir)
  if (actualCommit !== manifest.commit) {
    throw new Error(
      `Pinned Terminal-Bench commit mismatch after checkout: got ${actualCommit}, expected ${manifest.commit} (${manifest.tag}).`
    )
  }

  const info = inspectTbenchTasksDir({
    tasksDir: join(repoDir, 'tasks'),
    presetName,
    requireExactCommit: true
  })
  if (!info.ready) {
    throw new Error(
      `Fetched Terminal-Bench checkout is missing expected tasks for preset "${presetName}": ${info.missingTasks.join(', ')}`
    )
  }

  const recordPath = join(repoDir, '.tbench-vault-manifest.json')
  writeFileSync(
    recordPath,
    JSON.stringify({
      fetchedAt: new Date().toISOString(),
      ...info
    }, null, 2) + '\n',
    'utf8'
  )

  return {
    source: 'vault_sparse_checkout',
    manifestRecordPath: recordPath,
    ...info
  }
}

function parseCliArgs(argv) {
  const args = [...argv]
  const opts = { preset: 'smoke', tasksDir: null, force: false, json: false }
  while (args.length) {
    const tok = args.shift()
    if (tok === '--json') opts.json = true
    else if (tok === '--force') opts.force = true
    else if (tok === '--preset') {
      if (!args.length) throw new Error('Missing value for --preset')
      opts.preset = args.shift()
    } else if (tok === '--tasks-dir') {
      if (!args.length) throw new Error('Missing value for --tasks-dir')
      opts.tasksDir = args.shift()
    } else if (tok === '--help' || tok === '-h') {
      opts.help = true
    } else {
      throw new Error(`Unknown option: ${tok}`)
    }
  }
  return opts
}

if (isDirectRun(import.meta.url)) {
  try {
    const opts = parseCliArgs(process.argv.slice(2))
    if (opts.help) {
      console.log(
        'Usage: node scripts/tbench-fetch.mjs [--preset smoke|quick] [--tasks-dir <DIR>] [--force] [--json]\n' +
        'Fetches pinned Terminal-Bench v4.1.0 tasks via git sparse-checkout into Host Vault (.demo/vault/benchmarks/terminal-bench-4.1/).'
      )
      process.exit(0)
    }
    const result = fetchTbenchDataset({
      presetName: opts.preset,
      tasksDir: opts.tasksDir,
      force: opts.force
    })
    if (opts.json) {
      console.log(JSON.stringify(result, null, 2))
    } else {
      console.log(`Terminal-Bench ${result.tag} (${result.actualCommit?.slice(0, 12) ?? 'external'}) ready [preset=${result.preset}]`)
      console.log(`  Tasks dir : ${result.tasksDir}`)
      console.log(`  Verified  : ${result.verifiedCount}/${result.taskCount} tasks`)
      for (const [id, meta] of Object.entries(result.tasks)) {
        console.log(`    - [${meta.split.padEnd(10)}] ${id} (sha256=${meta.sha256.slice(0, 12)})`)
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
