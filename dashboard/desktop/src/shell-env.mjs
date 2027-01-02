import { execFile } from 'node:child_process'
import { delimiter } from 'node:path'
import { resolveFallbackPathDirs, TIMINGS } from './config.mjs'

const NON_POSIX_SHELL_RE = /(?:^|\/)(?:fish|nu|nushell|pwsh|powershell|elvish|xonsh)$/i

export function selectProbeShell(envShell = process.env.SHELL || '') {
  if (!envShell || NON_POSIX_SHELL_RE.test(envShell)) return '/bin/sh'
  return envShell
}

export function mergePathDirs(rawPath, currentPath = process.env.PATH || '') {
  const parts = [
    ...(rawPath ? rawPath.split(delimiter) : []),
    ...(currentPath ? currentPath.split(delimiter) : []),
    ...resolveFallbackPathDirs(),
  ].filter(Boolean)
  return Array.from(new Set(parts)).join(delimiter)
}

export async function resolveUserPath() {
  if (process.platform === 'win32') {
    return mergePathDirs(process.env.PATH || '')
  }
  const probeShell = selectProbeShell(process.env.SHELL)
  const flags = probeShell === '/bin/sh' ? ['-lc'] : ['-ilc']
  return new Promise((resolvePath) => {
    execFile(
      probeShell,
      [...flags, 'printf "__FB_PATH__%s__FB_PATH__" "$PATH"'],
      {
        timeout: TIMINGS.shellPathTimeoutMs,
        encoding: 'utf8',
        maxBuffer: 64 * 1024,
      },
      (err, stdout) => {
        if (!err && stdout) {
          const match = /__FB_PATH__(.*?)__FB_PATH__/s.exec(stdout)
          if (match?.[1]) {
            resolvePath(mergePathDirs(match[1].trim()))
            return
          }
        }
        resolvePath(mergePathDirs(''))
      },
    )
  })
}
