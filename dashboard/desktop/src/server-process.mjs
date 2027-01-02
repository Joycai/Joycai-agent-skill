import { existsSync, mkdirSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { join } from 'node:path'
import { LIMITS, resolveRuntimeDir, TIMINGS } from './config.mjs'
import { createAsyncLogWriter, createLogTail } from './logger.mjs'
import { resolveUserPath } from './shell-env.mjs'

async function defaultForkProcess(script, args, options) {
  const { utilityProcess } = await import('electron')
  return utilityProcess.fork(script, args, options)
}

function getFreeLoopbackPort() {
  return new Promise((resolvePort, reject) => {
    const srv = createNetServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = addr && typeof addr === 'object' ? addr.port : 0
      srv.close(() => {
        if (port > 0) resolvePort(port)
        else reject(new Error('无法分配本地监听端口。'))
      })
    })
  })
}

async function waitForHealth(origin, childExited) {
  const deadline = Date.now() + TIMINGS.healthTimeoutMs
  while (Date.now() < deadline) {
    if (childExited.value) {
      throw new Error('本地服务进程已提前退出。')
    }
    try {
      const res = await fetch(`${origin}/api/health`, {
        signal: AbortSignal.timeout(TIMINGS.healthFetchTimeoutMs),
      })
      if (res.ok) return
    } catch {
      /* keep polling until deadline */
    }
    await new Promise((r) => setTimeout(r, TIMINGS.healthPollMs))
  }
  throw new Error('等待本地服务就绪超时。')
}

function terminateProcess(proc, alreadyExited, timeoutMs) {
  return new Promise((resolveStop) => {
    if (!proc || alreadyExited?.value) {
      resolveStop()
      return
    }
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolveStop()
    }
    const timer = setTimeout(() => {
      try {
        if (process.platform !== 'win32' && proc.pid) {
          process.kill(proc.pid, 'SIGKILL')
        }
      } catch {
        /* ignore */
      }
      try {
        proc.kill()
      } catch {
        /* ignore */
      }
      finish()
    }, timeoutMs)
    proc.once('exit', finish)
    try {
      if (process.platform !== 'win32' && proc.pid) {
        process.kill(proc.pid, 'SIGTERM')
      } else {
        proc.kill()
      }
    } catch {
      finish()
    }
  })
}

export function createServerManager({
  isPackaged,
  getDataDir,
  getLogDir,
  getPickerEnv,
  onUnexpectedExit,
  forkProcess = defaultForkProcess,
  waitForHealthFn = waitForHealth,
  getPortFn = getFreeLoopbackPort,
  resolvePathFn = resolveUserPath,
  existsSyncFn = existsSync,
  mkdirSyncFn = mkdirSync,
  createLogWriterFn = createAsyncLogWriter,
  shutdownTimeoutMs = TIMINGS.shutdownTimeoutMs,
}) {
  let child = null
  let childExitedRef = { value: false }
  let exited = false
  let ready = false
  let origin = null
  let stopping = false
  const tail = createLogTail()

  async function start() {
    const runtimeDir = resolveRuntimeDir(isPackaged)
    const appDir = join(runtimeDir, 'app')
    const serverScript = join(appDir, 'server.js')
    const pluginsDir = join(runtimeDir, 'plugins')
    const dataDir = getDataDir()

    if (!existsSyncFn(serverScript)) {
      throw new Error(
        `缺少内置服务端入口：${serverScript}\n请先运行 pnpm desktop:pack 或 pnpm --dir desktop prepare-runtime。`,
      )
    }

    mkdirSyncFn(dataDir, { recursive: true, mode: 0o700 })
    const userPath = await resolvePathFn()
    if (stopping) {
      throw new Error('服务已取消启动。')
    }
    const picker = getPickerEnv()
    let lastError = null

    for (let attempt = 1; attempt <= LIMITS.maxPortRetries; attempt++) {
      if (stopping) {
        throw new Error('服务已取消启动。')
      }
      const log = createLogWriterFn(getLogDir())
      let port
      let candidateOrigin
      let proc
      try {
        port = await getPortFn()
        if (stopping) {
          log.close()
          throw new Error('服务已取消启动。')
        }
        candidateOrigin = `http://127.0.0.1:${port}`
        origin = candidateOrigin
        ready = false
        exited = false
        tail.clear()
        log.write(`\n[${new Date().toISOString()}] Starting Framebase server on ${candidateOrigin} (attempt ${attempt})\n`)

        proc = await forkProcess(serverScript, [], {
          cwd: appDir,
          env: {
            ...process.env,
            NODE_ENV: 'production',
            HOSTNAME: '127.0.0.1',
            PORT: String(port),
            PATH: userPath,
            FRAMEBASE_DATA_DIR: dataDir,
            FRAMEBASE_PLUGINS_DIR: pluginsDir,
            FRAMEBASE_PICKER_URL: picker.url,
            FRAMEBASE_PICKER_TOKEN: picker.token,
          },
          stdio: 'pipe',
          serviceName: 'Framebase Server',
        })
      } catch (err) {
        log.close()
        origin = null
        ready = false
        exited = true
        throw err
      }
      child = proc
      const childExited = { value: false }
      childExitedRef = childExited

      proc.stdout?.on('data', (chunk) => {
        log.write(chunk)
        tail.append(chunk)
        if (!isPackaged) process.stdout.write(chunk)
      })
      proc.stderr?.on('data', (chunk) => {
        log.write(chunk)
        tail.append(chunk)
        if (!isPackaged) process.stderr.write(chunk)
      })
      proc.once('exit', (code) => {
        childExited.value = true
        log.write(`[${new Date().toISOString()}] Server exited (code=${code})\n`)
        log.close()
        if (child === proc) {
          const wasReady = ready
          child = null
          exited = true
          ready = false
          origin = null
          if (wasReady && !stopping) {
            void onUnexpectedExit?.(code, tail.get())
          }
        }
      })

      if (stopping) {
        await terminateProcess(proc, childExited, shutdownTimeoutMs)
        log.close()
        if (child === proc) {
          child = null
          exited = true
          ready = false
          origin = null
        }
        throw new Error('服务已取消启动。')
      }

      try {
        await waitForHealthFn(candidateOrigin, childExited)
        ready = true
        return { origin: candidateOrigin, dataDir, logFile: log.logFile }
      } catch (err) {
        lastError = err
        const sawPortConflict = /EADDRINUSE/i.test(tail.get())
        await terminateProcess(proc, childExited, shutdownTimeoutMs)
        log.close()
        if (child === proc) {
          child = null
          exited = true
          ready = false
          origin = null
        }
        if (!sawPortConflict || stopping || attempt === LIMITS.maxPortRetries) {
          throw err
        }
      }
    }
    throw lastError ?? new Error('无法启动内置服务。')
  }

  function stop() {
    stopping = true
    const proc = child
    const exitedRef = childExitedRef
    child = null
    if (!proc || exited || exitedRef.value) {
      return Promise.resolve()
    }
    return terminateProcess(proc, exitedRef, shutdownTimeoutMs)
  }

  return {
    start,
    stop,
    getOrigin: () => (ready ? origin : null),
    isRunning: () => Boolean(child && !exited),
    getLogTail: () => tail.get(),
    markStopping: () => {
      stopping = true
    },
    resetStopping: () => {
      stopping = false
    },
  }
}
