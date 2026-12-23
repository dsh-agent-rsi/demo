import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { runDoctor } from '../scripts/doctor.mjs'

test('doctor separates runtime, provider, auth, proposer, and readiness honestly', async () => {
  const emptyHome = mkdtempSync(join(tmpdir(), 'dsh-doctor-home-'))
  try {
    const rep = await runDoctor({
      verifyAuth: false,
      env: { DSH_HOME: emptyHome }
    })
    assert.equal(rep.modes.offline.readyToExecute, true)
    assert.equal(rep.modes.offline.authenticationVerified, 'not_required')
    assert.equal(rep.modes.minimal.authenticationVerified, 'not_checked')
    assert.equal(rep.modes.minimal.providerConfigured, false)
    assert.equal(rep.modes.autonomous.proposerConfigured, false)
    assert.equal(rep.modes.autonomous.readyToExecute, false)

    const withEnv = await runDoctor({
      verifyAuth: false,
      env: {
        DSH_HOME: emptyHome,
        DEEPSEEK_API_KEY: 'sk-dummy-not-called',
        DSH_DEMO_PROPOSER_CMD: 'echo ok'
      }
    })
    assert.equal(withEnv.modes.minimal.providerConfigured, true)
    assert.ok(withEnv.providerSources.includes('env:DEEPSEEK_API_KEY'))
    assert.equal(withEnv.modes.autonomous.proposerConfigured, true)
    assert.equal(withEnv.modes.minimal.authenticationVerified, 'not_checked')
    assert.equal(JSON.stringify(withEnv).includes('sk-dummy-not-called'), false)
  } finally {
    rmSync(emptyHome, { recursive: true, force: true })
  }
})
