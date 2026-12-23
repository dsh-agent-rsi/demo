import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { DEMO_ROOT } from '../scripts/lib/paths.mjs'
import { ensureDemoRootMarker } from '../scripts/lib/workspace.mjs'
import { resetDemo } from '../scripts/reset.mjs'

test('resetDemo refuses unmarked directories, symlink markers, and preserves unrelated files', () => {
  const unmarked = mkdtempSync(join(tmpdir(), 'dsh-demo-unmarked-'))
  const marked = mkdtempSync(join(tmpdir(), 'dsh-demo-marked-'))
  const symRoot = mkdtempSync(join(tmpdir(), 'dsh-demo-symroot-'))
  try {
    const keepUnmarked = join(unmarked, 'important.txt')
    writeFileSync(keepUnmarked, 'do not delete', 'utf8')
    assert.throws(() => resetDemo({ dryRun: true, rootDir: unmarked }), /\.dsh-demo-root/i)
    assert.throws(() => resetDemo({ dryRun: false, rootDir: unmarked }), /\.dsh-demo-root/i)
    assert.equal(existsSync(keepUnmarked), true)

    ensureDemoRootMarker(marked)
    try {
      symlinkSync(join(marked, '.dsh-demo-root'), join(symRoot, '.dsh-demo-root'))
      assert.throws(() => resetDemo({ dryRun: true, rootDir: symRoot }), /\.dsh-demo-root/i)
    } catch {
      // Symlinks may require elevated privileges on some Windows setups.
    }

    const knownDir = join(marked, 'runs')
    const dbDir = join(marked, 'db')
    const unrelatedFile = join(marked, 'my-notes.txt')
    mkdirSync(knownDir, { recursive: true })
    mkdirSync(dbDir, { recursive: true })
    writeFileSync(join(knownDir, 'state.json'), '{}', 'utf8')
    writeFileSync(join(dbDir, 'minishop.sqlite'), 'stub', 'utf8')
    writeFileSync(unrelatedFile, 'keep me', 'utf8')

    // Regression: `dsh-demo reset --dry-run` must NOT delete anything.
    const cliDryOut = execFileSync(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', 'scripts/run.mjs', 'reset', '--dry-run', '--json'],
      { cwd: DEMO_ROOT, encoding: 'utf8', env: { ...process.env, DSH_DEMO_HOME: marked } }
    )
    const cliDry = JSON.parse(cliDryOut)
    assert.equal(existsSync(knownDir), true)
    assert.equal(existsSync(dbDir), true)
    assert.equal(cliDry.skippedUnknown.includes(unrelatedFile), true)

    // Regression: `dsh-demo reset --keep-db` must preserve db/ and unrelated files.
    execFileSync(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', 'scripts/run.mjs', 'reset', '--keep-db', '--json'],
      { cwd: DEMO_ROOT, encoding: 'utf8', env: { ...process.env, DSH_DEMO_HOME: marked } }
    )
    assert.equal(existsSync(knownDir), false)
    assert.equal(existsSync(dbDir), true)
    assert.equal(existsSync(unrelatedFile), true)

    // Remove remaining db/ and unrelated file so final reset removes marker and root.
    rmSync(unrelatedFile, { force: true })
    resetDemo({ dryRun: false, rootDir: marked })
    assert.equal(existsSync(marked), false)
  } finally {
    rmSync(unmarked, { recursive: true, force: true })
    rmSync(marked, { recursive: true, force: true })
    rmSync(symRoot, { recursive: true, force: true })
  }
})

test('ensureDemoRootMarker and offline run refuse non-empty unmarked DSH_DEMO_HOME directories', () => {
  const occupied = mkdtempSync(join(tmpdir(), 'dsh-demo-occupied-'))
  try {
    const keepFile = join(occupied, 'existing-work.txt')
    writeFileSync(keepFile, 'do not touch', 'utf8')
    assert.throws(() => ensureDemoRootMarker(occupied), /non-empty.*lacks a valid \.dsh-demo-root/i)
    assert.equal(existsSync(join(occupied, '.dsh-demo-root')), false)
    assert.equal(existsSync(keepFile), true)

    let failed = false
    try {
      execFileSync(
        process.execPath,
        ['--disable-warning=ExperimentalWarning', 'scripts/run.mjs', 'offline', '--json'],
        { cwd: DEMO_ROOT, encoding: 'utf8', env: { ...process.env, DSH_DEMO_HOME: occupied } }
      )
    } catch {
      failed = true
    }
    assert.equal(failed, true)
    assert.equal(existsSync(join(occupied, '.dsh-demo-root')), false)
    assert.equal(existsSync(join(occupied, 'runs')), false)
    assert.equal(existsSync(keepFile), true)
  } finally {
    rmSync(occupied, { recursive: true, force: true })
  }
})

test('generate.mjs default output respects DSH_DEMO_HOME and writes .dsh-demo-root marker', () => {
  const freshHome = mkdtempSync(join(tmpdir(), 'dsh-demo-gen-home-'))
  try {
    const out = execFileSync(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', 'datasets/minishop/generate.mjs'],
      { cwd: DEMO_ROOT, encoding: 'utf8', env: { ...process.env, DSH_DEMO_HOME: freshHome } }
    )
    const summary = JSON.parse(out)
    assert.equal(summary.path, join(freshHome, 'db', 'minishop.sqlite'))
    assert.equal(existsSync(join(freshHome, '.dsh-demo-root')), true)
    assert.equal(existsSync(join(freshHome, 'db', 'minishop.sqlite')), true)
    resetDemo({ dryRun: false, rootDir: freshHome })
    assert.equal(existsSync(freshHome), false)
  } finally {
    rmSync(freshHome, { recursive: true, force: true })
  }
})
