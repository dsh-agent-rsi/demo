import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { formatDoctorText, runDoctor } from '../scripts/doctor.mjs'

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
    assert.equal(rep.commandAvailability.node, true)
    assert.equal(rep.credentialHints.detected, false)
    assert.equal(rep.authCheck.accountVerified, 'not_checked')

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

    // Desktop .credentials.yaml detection (existence-only, never read or leaked)
    const credYaml = join(emptyHome, '.credentials.yaml')
    writeFileSync(credYaml, 'apiKey: super-secret-do-not-read-999\n', 'utf8')
    const withCredYaml = await runDoctor({
      verifyAuth: false,
      env: { DSH_HOME: emptyHome }
    })
    assert.equal(withCredYaml.credentialHints.detected, true)
    assert.ok(withCredYaml.credentialHints.dshFiles.includes('.credentials.yaml'))
    assert.ok(withCredYaml.providerSources.includes('dsh-credentials:.credentials.yaml'))
    assert.equal(withCredYaml.modes.quick.providerConfigured, true)
    assert.equal(withCredYaml.authCheck.accountVerified, 'not_checked')
    assert.equal(JSON.stringify(withCredYaml).includes('super-secret-do-not-read-999'), false)
    const text = formatDoctorText(withCredYaml)
    assert.match(text, /Cred hints.*\.credentials\.yaml/)
    assert.match(text, /Auth check.*not_checked/)
    assert.equal(text.includes('super-secret-do-not-read-999'), false)
  } finally {
    rmSync(emptyHome, { recursive: true, force: true })
  }
})
