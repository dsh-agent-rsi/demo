import { randomBytes } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const LIB_DIR = dirname(fileURLToPath(import.meta.url))
export const DEMO_ROOT = resolve(LIB_DIR, '..', '..')
export const ROOT_MARKER_FILE = '.dsh-demo-root'
export const ROOT_MARKER_KIND = 'dsh-agent-rsi-demo'
export const KNOWN_RUNTIME_ITEMS = Object.freeze([
  'db',
  'agent-workspace',
  'research-workspace',
  'vault',
  'cache',
  'runs',
  'latest.json',
  'mock-branches',
  'mock-store',
  ROOT_MARKER_FILE
])

export function resolveRuntimeRoot() {
  return process.env.DSH_DEMO_HOME
    ? resolve(process.env.DSH_DEMO_HOME)
    : resolve(DEMO_ROOT, '.demo')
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

export function ensureDemoRootMarker(rootDir = resolveRuntimeRoot()) {
  const absRoot = resolve(rootDir)
  const markerPath = join(absRoot, ROOT_MARKER_FILE)
  if (existsSync(absRoot)) {
    const stat = lstatSync(absRoot)
    if (!stat.isDirectory()) {
      throw new Error(`Refusing to initialize "${absRoot}": path exists and is not a directory.`)
    }
    if (isValidDemoRootMarker(absRoot)) {
      return markerPath
    }
    if (existsSync(markerPath)) {
      throw new Error(
        `Refusing to initialize "${absRoot}": existing ${ROOT_MARKER_FILE} marker is invalid or a symlink. ` +
        'Verify DSH_DEMO_HOME points to a dedicated directory.'
      )
    }
    if (readdirSync(absRoot).length > 0) {
      throw new Error(
        `Refusing to initialize "${absRoot}": directory is non-empty and lacks a valid ${ROOT_MARKER_FILE} marker. ` +
        'Point DSH_DEMO_HOME to an empty or dedicated directory.'
      )
    }
  } else {
    mkdirSync(absRoot, { recursive: true })
  }
  writeFileSync(
    markerPath,
    JSON.stringify({
      marker: ROOT_MARKER_KIND,
      version: 1,
      createdAt: new Date().toISOString()
    }, null, 2) + '\n',
    'utf8'
  )
  return markerPath
}

export function resolveResearchWorkspaceDir() {
  return resolve(resolveRuntimeRoot(), 'research-workspace')
}

export function resolveTbenchVaultDir(rootDir = null) {
  const base = rootDir ? resolve(rootDir) : resolveRuntimeRoot()
  return resolve(base, 'vault', 'benchmarks', 'terminal-bench-4.1')
}

export function resolveTbenchCacheDir(rootDir = null) {
  const base = rootDir ? resolve(rootDir) : resolveRuntimeRoot()
  return resolve(base, 'cache', 'dsh-runtime')
}

export const RUNTIME_ROOT = resolveRuntimeRoot()
export const DB_DIR = resolve(RUNTIME_ROOT, 'db')
export const DB_PATH = resolve(DB_DIR, 'minishop.sqlite')
export const AGENT_WORKSPACE_DIR = resolve(RUNTIME_ROOT, 'agent-workspace')
export const RESEARCH_WORKSPACE_DIR = resolve(RUNTIME_ROOT, 'research-workspace')
export const RUNS_DIR = resolve(RUNTIME_ROOT, 'runs')
export const LATEST_PATH = resolve(RUNTIME_ROOT, 'latest.json')

export const DATASETS_DIR = resolve(DEMO_ROOT, 'datasets', 'minishop')
export const TASKS_PATH = resolve(DATASETS_DIR, 'tasks.json')
export const SCHEMA_PATH = resolve(DATASETS_DIR, 'schema.sql')
export const TBENCH_DATASETS_DIR = resolve(DEMO_ROOT, 'datasets', 'terminal-bench')
export const TBENCH_MANIFEST_PATH = resolve(TBENCH_DATASETS_DIR, 'manifest.json')
export const EVALUATORS_DIR = resolve(DEMO_ROOT, 'evaluators')
export const EVAL_SPEC_PATH = resolve(EVALUATORS_DIR, 'evaluation.yaml')
export const ANSWERS_PATH = resolve(EVALUATORS_DIR, 'answers.json')
export const TBENCH_EVALUATORS_DIR = resolve(EVALUATORS_DIR, 'terminal-bench')
export const TBENCH_EVAL_SPEC_PATH = resolve(TBENCH_EVALUATORS_DIR, 'evaluation.yaml')
export const BASELINE_SYSTEM_PATH = resolve(DEMO_ROOT, 'harness', 'baseline', 'system.md')
export const TBENCH_BASELINE_SYSTEM_PATH = resolve(DEMO_ROOT, 'harness', 'terminal-bench', 'baseline', 'system.md')
export const TBENCH_PRESETS_DIR = resolve(DEMO_ROOT, 'harness', 'terminal-bench', 'presets')
export const READONLY_SQL_SRC = resolve(DEMO_ROOT, 'harness', 'tools', 'readonly-sql.mjs')
export const PRESETS_DIR = resolve(DEMO_ROOT, 'harness', 'presets')
export const PROPOSERS_DIR = resolve(DEMO_ROOT, 'proposers')
export const CAMPAIGNS_DIR = resolve(DEMO_ROOT, 'campaigns')
export const HARBOR_INTEGRATION_DIR = resolve(DEMO_ROOT, 'integrations', 'harbor')
export const MOCK_REPLAY_BIN = resolve(LIB_DIR, 'mock-replay.mjs')
export const HARBOR_REPLAY_BIN = resolve(LIB_DIR, 'harbor-replay.mjs')
export const PREFLIGHT_CHECK_BIN = resolve(LIB_DIR, 'preflight-check.mjs')

export function isDirectRun(metaUrl) {
  if (!process.argv[1]) return false
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(metaUrl))
  } catch {
    return resolve(process.argv[1]) === fileURLToPath(metaUrl)
  }
}

function resolvePkgCli(pkgName, relPath, fallbackCmd) {
  try {
    const pkgJson = require.resolve(`${pkgName}/package.json`)
    const candidate = join(dirname(pkgJson), ...relPath.split('/'))
    if (existsSync(candidate)) return candidate
  } catch {
    // Fall back to local node_modules or PATH lookup.
  }
  const local = join(DEMO_ROOT, 'node_modules', ...pkgName.split('/'), ...relPath.split('/'))
  if (existsSync(local)) return local
  return fallbackCmd
}

export function resolveCoreBins() {
  return {
    replay: process.env.DSH_REPLAY_BIN || resolvePkgCli('@dsh-agent-rsi/replay', 'cli.mjs', 'dsh-replay'),
    eval: process.env.DSH_EVAL_BIN || resolvePkgCli('@dsh-agent-rsi/eval', 'cli.mjs', 'dsh-eval'),
    reader: process.env.DSH_READER_BIN || resolvePkgCli('@dsh-agent-rsi/reader', 'bin/cli.mjs', 'dsh-reader'),
    orchestrator: process.env.DSH_ORCHESTRATOR_BIN || resolvePkgCli('@dsh-agent-rsi/orchestrator', 'cli.mjs', 'dsh-orchestrator')
  }
}

const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
export const DEMO_MODES = Object.freeze(['offline', 'quick', 'minimal', 'autonomous', 'tbench-smoke', 'tbench-autonomous'])
export const DEMO_DATASETS = Object.freeze(['minishop', 'terminal-bench'])
export const OFFLINE_SCENARIOS = Object.freeze(['improved', 'overfit', 'maintained', 'regression'])

export function validateMode(mode) {
  if (typeof mode !== 'string' || !DEMO_MODES.includes(mode)) {
    throw new Error(`Invalid --mode "${String(mode)}": expected one of ${DEMO_MODES.join(', ')}`)
  }
  return mode
}

export function validateDataset(dataset) {
  if (typeof dataset !== 'string' || !DEMO_DATASETS.includes(dataset)) {
    throw new Error(`Invalid --dataset "${String(dataset)}": expected one of ${DEMO_DATASETS.join(', ')}`)
  }
  return dataset
}

export function validateOfflineScenario(scenario) {
  if (typeof scenario !== 'string' || !OFFLINE_SCENARIOS.includes(scenario)) {
    throw new Error(`Invalid --scenario "${String(scenario)}": expected one of ${OFFLINE_SCENARIOS.join(', ')}`)
  }
  return scenario
}

export function validateRunId(runId) {
  if (typeof runId !== 'string' || !RUN_ID_RE.test(runId) || runId === '.' || runId === '..') {
    throw new Error(`Invalid --run-id "${String(runId)}": must match ${RUN_ID_RE}`)
  }
  return runId
}

export function generateRunId(now = new Date()) {
  const pad = (n, len = 2) => String(n).padStart(len, '0')
  const stamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`
  return `${stamp}-${randomBytes(2).toString('hex')}`
}

export function runDirFor(mode, runId = null) {
  const validMode = validateMode(mode)
  const runsRoot = resolve(resolveRuntimeRoot(), 'runs')
  return runId ? resolve(runsRoot, validMode, validateRunId(runId)) : resolve(runsRoot, validMode)
}

export function modeLatestRunPath(mode) {
  return resolve(resolveRuntimeRoot(), 'runs', validateMode(mode), 'latest-run.json')
}

export function resolveLatestRunDir(mode) {
  const validMode = validateMode(mode)
  const pointerPath = modeLatestRunPath(validMode)
  if (existsSync(pointerPath)) {
    try {
      const pointer = JSON.parse(readFileSync(pointerPath, 'utf8'))
      if (pointer?.runId && RUN_ID_RE.test(pointer.runId)) {
        const candidate = runDirFor(validMode, pointer.runId)
        if (existsSync(candidate)) {
          return { runId: pointer.runId, runDir: candidate }
        }
      }
    } catch {
      // Fall through to legacy flat layout check.
    }
  }
  const legacyDir = runDirFor(validMode)
  if (existsSync(join(legacyDir, 'archive', 'state.json'))) {
    return { runId: null, runDir: legacyDir }
  }
  return null
}
