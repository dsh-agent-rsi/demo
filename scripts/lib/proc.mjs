import { spawnSync } from 'node:child_process'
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

/**
 * Cross-platform process spawner handling JS entry scripts and Windows npm .cmd shims.
 */
export function spawnBin(bin, args, spawnOpts = {}) {
  if (/\.(?:[cm]?js)$/i.test(bin) && existsSync(bin)) {
    return spawnSync(process.execPath, [bin, ...args], spawnOpts)
  }
  if (process.platform === 'win32') {
    const resolved = resolveWin32Command(bin, args, spawnOpts.env)
    if (resolved) {
      return spawnSync(resolved.command, resolved.args, {
        ...spawnOpts,
        ...(resolved.windowsVerbatimArguments && { windowsVerbatimArguments: true })
      })
    }
  }
  return spawnSync(bin, args, spawnOpts)
}
