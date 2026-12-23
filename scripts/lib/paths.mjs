import { existsSync, realpathSync } from 'node:fs'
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

export const RUNTIME_ROOT = resolveRuntimeRoot()
export const DB_DIR = resolve(RUNTIME_ROOT, 'db')
export const DB_PATH = resolve(DB_DIR, 'minishop.sqlite')
export const AGENT_WORKSPACE_DIR = resolve(RUNTIME_ROOT, 'agent-workspace')
export const RUNS_DIR = resolve(RUNTIME_ROOT, 'runs')
export const LATEST_PATH = resolve(RUNTIME_ROOT, 'latest.json')

export const DATASETS_DIR = resolve(DEMO_ROOT, 'datasets', 'minishop')
export const TASKS_PATH = resolve(DATASETS_DIR, 'tasks.json')
export const SCHEMA_PATH = resolve(DATASETS_DIR, 'schema.sql')
export const EVALUATORS_DIR = resolve(DEMO_ROOT, 'evaluators')
export const EVAL_SPEC_PATH = resolve(EVALUATORS_DIR, 'evaluation.yaml')
export const ANSWERS_PATH = resolve(EVALUATORS_DIR, 'answers.json')
export const BASELINE_SYSTEM_PATH = resolve(DEMO_ROOT, 'harness', 'baseline', 'system.md')
export const READONLY_SQL_SRC = resolve(DEMO_ROOT, 'harness', 'tools', 'readonly-sql.mjs')
export const PRESETS_DIR = resolve(DEMO_ROOT, 'harness', 'presets')
export const PROPOSERS_DIR = resolve(DEMO_ROOT, 'proposers')
export const CAMPAIGNS_DIR = resolve(DEMO_ROOT, 'campaigns')
export const MOCK_REPLAY_BIN = resolve(LIB_DIR, 'mock-replay.mjs')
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

export function runDirFor(mode) {
  return resolve(RUNS_DIR, mode)
}
