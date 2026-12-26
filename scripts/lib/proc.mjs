import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'

function parseWin32Shim(cmdPath, content) {
  const match = content.match(
    /^(?!\s*(?:@?rem\b|::)).*?(?:"(?:%_prog%|(?:(?:%dp0%|%~dp0|%basedir%)[\\/])?node(?:\.exe)?)"|\bnode(?:\.exe)?)\s+"(?:%dp0%|%~dp0|%basedir%)[\\/]([^"]+\.(?:[cm]?js))"(?:[ \t]+%\*)?[ \t]*\r?$/im
  )
  if (!match) return null
  return resolve(dirname(cmdPath), match[1].replaceAll('\\', '/'))
}

function buildWin32CmdInvocation(cmdPath, args, env) {
  const quote = value => {
    const s = String(value)
    if (/["\r\n\0]/.test(s)) throw new Error('Invalid Windows command argument')
    return '"' + s.replace(/\\+(?=$|%)/g, '$&$&').replaceAll('%', '"^%"') + '"'
  }
  const cmdLine = [cmdPath, ...args].map(quote).join(' ')
  return {
    command: env?.ComSpec || process.env.ComSpec || 'cmd.exe',
    args: ['/d', '/s', '/c', `"${cmdLine}"`],
    windowsVerbatimArguments: true
  }
}

function resolveWin32Candidates(bin, env) {
  if (isAbsolute(bin) || /[\\/]/.test(bin)) {
    const full = resolve(bin)
    if (/\.(?:exe|cmd|bat)$/i.test(full)) return existsSync(full) ? [full] : []
    return ['.exe', '.cmd', '.bat'].map(ext => full + ext).filter(existsSync)
  }
  const res = spawnSync('where.exe', [bin], {
    encoding: 'utf8',
    windowsHide: true,
    ...(env && { env })
  })
  if (res.status !== 0 || !res.stdout) return []
  return res.stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
}

function resolveWin32Command(bin, args, env) {
  const candidates = resolveWin32Candidates(bin, env)
  const found = candidates.find(p => /\.exe$/i.test(p))
    || candidates.find(p => /\.(?:cmd|bat)$/i.test(p))
    || candidates[0]
  if (!found) return null
  if (/\.exe$/i.test(found)) return { command: found, args, windowsVerbatimArguments: false }
  if (/\.(?:cmd|bat)$/i.test(found)) {
    const target = parseWin32Shim(found, readFileSync(found, 'utf8'))
    if (target && existsSync(target)) {
      return { command: process.execPath, args: [target, ...args], windowsVerbatimArguments: false }
    }
    return buildWin32CmdInvocation(found, args, env)
  }
  return { command: found, args, windowsVerbatimArguments: false }
}

function resolveSpawnSpec(bin, args, spawnOpts = {}) {
  if (/\.(?:[cm]?js)$/i.test(bin) && existsSync(bin)) {
    return { command: process.execPath, args: [bin, ...args], options: spawnOpts }
  }
  if (process.platform === 'win32') {
    const resolved = resolveWin32Command(bin, args, spawnOpts.env)
    if (resolved) {
      return {
        command: resolved.command,
        args: resolved.args,
        options: {
          ...spawnOpts,
          ...(resolved.windowsVerbatimArguments && { windowsVerbatimArguments: true })
        }
      }
    }
  }
  return { command: bin, args, options: spawnOpts }
}

/**
 * Cross-platform process spawner handling JS entry scripts and Windows npm .cmd shims.
 */
export function spawnBin(bin, args, spawnOpts = {}) {
  const spec = resolveSpawnSpec(bin, args, spawnOpts)
  return spawnSync(spec.command, spec.args, spec.options)
}

/**
 * Async counterpart to spawnBin so parent callers can keep timers/tailers running
 * (e.g. streaming progress files) while waiting on a synchronous subprocess chain.
 */
export function spawnBinAsync(bin, args, spawnOpts = {}) {
  const { input, maxBuffer = 64 * 1024 * 1024, timeout, killSignal = 'SIGTERM', encoding = 'utf8', ...rest } = spawnOpts
  const spec = resolveSpawnSpec(bin, args, { ...rest, stdio: ['pipe', 'pipe', 'pipe'] })
  return new Promise((resolvePromise) => {
    let settled = false
    let spawnError = null
    let timer = null
    let killTimer = null
    let stdoutBytes = 0
    let stderrBytes = 0
    const stdoutChunks = []
    const stderrChunks = []

    let child
    try {
      child = spawn(spec.command, spec.args, spec.options)
    } catch (err) {
      resolvePromise({ status: null, signal: null, stdout: '', stderr: '', error: err })
      return
    }

    const finish = (status, signal) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (killTimer) clearTimeout(killTimer)
      const stdoutBuf = Buffer.concat(stdoutChunks)
      const stderrBuf = Buffer.concat(stderrChunks)
      const enc = encoding && encoding !== 'buffer' ? encoding : null
      resolvePromise({
        status,
        signal,
        stdout: enc ? stdoutBuf.toString(enc) : stdoutBuf,
        stderr: enc ? stderrBuf.toString(enc) : stderrBuf,
        ...(spawnError && { error: spawnError })
      })
    }

    const abortChild = (err) => {
      if (spawnError) return
      spawnError = err
      try { child.kill(killSignal) } catch { /* process already exited */ }
      child.stdin.destroy()
      child.stdout.destroy()
      child.stderr.destroy()
      killTimer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch { /* process already exited */ }
        finish(null, killSignal)
      }, 2000)
      killTimer.unref?.()
    }

    const failWithBufferLimit = (streamName) => {
      const err = new Error(`${streamName} maxBuffer length exceeded`)
      err.code = 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
      abortChild(err)
    }

    if (typeof timeout === 'number' && timeout > 0) {
      timer = setTimeout(() => {
        const err = new Error(`Command timed out after ${timeout}ms`)
        err.code = 'ETIMEDOUT'
        abortChild(err)
      }, timeout)
    }

    child.stdout.on('data', (chunk) => {
      if (spawnError) return
      stdoutBytes += chunk.length
      if (stdoutBytes > maxBuffer) {
        failWithBufferLimit('stdout')
        return
      }
      stdoutChunks.push(chunk)
    })

    child.stderr.on('data', (chunk) => {
      if (spawnError) return
      stderrBytes += chunk.length
      if (stderrBytes > maxBuffer) {
        failWithBufferLimit('stderr')
        return
      }
      stderrChunks.push(chunk)
    })

    child.stdin.on('error', () => {
      // Child may exit before consuming stdin (EPIPE); surface exit status/error via 'close'.
    })

    child.on('error', (err) => {
      if (!spawnError) spawnError = err
      finish(null, null)
    })

    child.on('close', (code, signal) => {
      finish(code, signal)
    })

    if (input !== undefined && input !== null) {
      child.stdin.end(input)
    } else {
      child.stdin.end()
    }
  })
}
