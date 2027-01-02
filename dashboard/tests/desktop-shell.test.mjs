import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  isAllowedNavigationUrl,
  isAllowedServerUrl,
} from '../desktop/src/window.mjs'
import { startPickerServer } from '../desktop/src/picker-server.mjs'
import { createServerManager } from '../desktop/src/server-process.mjs'
import { createLogTail, rotateLogIfNeeded } from '../desktop/src/logger.mjs'
import { selectProbeShell } from '../desktop/src/shell-env.mjs'
import { getDataDirLabel, SPLASH_FILE_URL } from '../desktop/src/config.mjs'

test('desktop navigation guards prevent prefix bypass and arbitrary file:// URLs', () => {
  const origin = 'http://127.0.0.1:5000'
  assert.equal(isAllowedServerUrl('http://127.0.0.1:5000/api/health', origin), true)
  assert.equal(isAllowedServerUrl('http://127.0.0.1:50001/evil', origin), false)
  assert.equal(isAllowedServerUrl('http://127.0.0.1:5000.evil.com/', origin), false)
  assert.equal(isAllowedNavigationUrl(SPLASH_FILE_URL, origin), true)
  assert.equal(isAllowedNavigationUrl('file:///etc/passwd', origin), false)
})

test('picker-server enforces 401, 409 single-flight, 413 payload limit, and returns 200', async (t) => {
  let releaseDialog
  let markStarted
  const dialogStarted = new Promise((r) => {
    markStarted = r
  })
  const picker = await startPickerServer({
    pickDirectory: async (prompt) => {
      if (prompt === 'hold') {
        markStarted()
        await new Promise((r) => {
          releaseDialog = r
        })
      }
      return { canceled: false, filePaths: ['/tmp/demo-project'] }
    },
  })
  t.after(() => {
    releaseDialog?.()
    picker.close()
  })

  const unauth = await fetch(picker.url, { method: 'POST' })
  assert.equal(unauth.status, 401)

  const tooLarge = await fetch(picker.url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${picker.token}` },
    body: JSON.stringify({ prompt: 'a'.repeat(20 * 1024) }),
  })
  assert.equal(tooLarge.status, 413)

  const first = fetch(picker.url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${picker.token}` },
    body: JSON.stringify({ prompt: 'hold' }),
  })
  await dialogStarted
  const second = await fetch(picker.url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${picker.token}` },
    body: JSON.stringify({ prompt: 'second' }),
  })
  assert.equal(second.status, 409)
  releaseDialog?.()
  const firstRes = await first
  assert.equal(firstRes.status, 200)
  const payload = await firstRes.json()
  assert.equal(payload.path, '/tmp/demo-project')
})

test('picker-server ignores aborted request bodies without opening native dialog', async (t) => {
  let called = 0
  const picker = await startPickerServer({
    pickDirectory: async () => {
      called++
      return { canceled: false, filePaths: ['/tmp/should-not-open'] }
    },
  })
  t.after(() => picker.close())

  const url = new URL(picker.url)
  await new Promise((resolve) => {
    const req = httpRequest({
      hostname: url.hostname,
      port: url.port,
      path: url.pathname,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${picker.token}`,
        'Content-Length': '50',
      },
    })
    req.on('error', () => resolve())
    req.write('{"prompt":"par')
    setTimeout(() => {
      req.destroy()
      resolve()
    }, 20)
  })
  await new Promise((r) => setTimeout(r, 40))
  assert.equal(called, 0)
})

function makeFakeChild() {
  const proc = new EventEmitter()
  proc.stdout = new EventEmitter()
  proc.stderr = new EventEmitter()
  proc.killCalls = 0
  proc.kill = () => {
    proc.killCalls++
  }
  return proc
}

test('server-process hides unready origin, retries port conflict, and cleans up on timeout', async () => {
  const procs = []
  let portSeq = 41000
  let originDuringWait = 'unset'
  const mgr = createServerManager({
    isPackaged: false,
    getDataDir: () => '/tmp/fb-srv-data',
    getLogDir: () => '/tmp/fb-srv-log',
    getPickerEnv: () => ({ url: 'http://127.0.0.1:1', token: 'tok' }),
    existsSyncFn: () => true,
    mkdirSyncFn: () => {},
    resolvePathFn: async () => '/usr/bin',
    getPortFn: async () => ++portSeq,
    createLogWriterFn: () => ({
      logFile: '/tmp/fb-srv-log/server.log',
      write: () => {},
      close: () => {},
    }),
    shutdownTimeoutMs: 25,
    forkProcess: async () => {
      const p = makeFakeChild()
      procs.push(p)
      return p
    },
    waitForHealthFn: async () => {
      originDuringWait = mgr.getOrigin()
      if (procs.length === 1) {
        procs[0].stderr.emit('data', 'Error: EADDRINUSE')
        procs[0].emit('exit', 1)
        throw new Error('early exit')
      }
    },
  })

  const started = await mgr.start()
  assert.equal(originDuringWait, null)
  assert.equal(procs.length, 2)
  assert.equal(started.origin, 'http://127.0.0.1:41002')
  assert.equal(mgr.getOrigin(), 'http://127.0.0.1:41002')

  await mgr.stop()
  assert.equal(procs[1].killCalls, 2)

  // Health timeout must terminate child before rejecting start()
  const hungProcs = []
  const hungMgr = createServerManager({
    isPackaged: false,
    getDataDir: () => '/tmp/fb-srv-data',
    getLogDir: () => '/tmp/fb-srv-log',
    getPickerEnv: () => ({ url: 'http://127.0.0.1:1', token: 'tok' }),
    existsSyncFn: () => true,
    mkdirSyncFn: () => {},
    resolvePathFn: async () => '/usr/bin',
    getPortFn: async () => 42001,
    createLogWriterFn: () => ({
      logFile: '/tmp/fb-srv-log/server.log',
      write: () => {},
      close: () => {},
    }),
    shutdownTimeoutMs: 20,
    forkProcess: async () => {
      const p = makeFakeChild()
      hungProcs.push(p)
      return p
    },
    waitForHealthFn: async () => {
      throw new Error('health timeout')
    },
  })
  await assert.rejects(() => hungMgr.start(), /health timeout/)
  assert.equal(hungProcs.length, 1)
  assert.equal(hungProcs[0].killCalls, 2)
  assert.equal(hungMgr.getOrigin(), null)

  // Quit during startup must not fork a child process
  let forkedOnCancel = 0
  let releasePath
  const cancelMgr = createServerManager({
    isPackaged: false,
    getDataDir: () => '/tmp/fb-srv-data',
    getLogDir: () => '/tmp/fb-srv-log',
    getPickerEnv: () => ({ url: 'http://127.0.0.1:1', token: 'tok' }),
    existsSyncFn: () => true,
    mkdirSyncFn: () => {},
    resolvePathFn: () =>
      new Promise((r) => {
        releasePath = () => r('/usr/bin')
      }),
    forkProcess: async () => {
      forkedOnCancel++
      return makeFakeChild()
    },
  })
  const startPromise = cancelMgr.start()
  cancelMgr.markStopping()
  releasePath()
  await assert.rejects(() => startPromise, /取消启动/)
  assert.equal(forkedOnCancel, 0)
})

test('desktop logger rotates oversized logs and bounds tail buffer', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fb-logger-'))
  try {
    const file = join(dir, 'server.log')
    writeFileSync(file, 'x'.repeat(120))
    assert.equal(rotateLogIfNeeded(file, 100), true)
    assert.equal(existsSync(`${file}.1`), true)
    assert.equal(rotateLogIfNeeded(file, 100), false)

    const tail = createLogTail(10)
    tail.append('123456')
    tail.append('7890abcd')
    assert.equal(tail.get(), '7890abcd'.padStart(10, '56').slice(-10))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('desktop shell-env falls back to /bin/sh for fish and localizes menu label', () => {
  assert.equal(selectProbeShell('/opt/homebrew/bin/fish'), '/bin/sh')
  assert.equal(selectProbeShell('/bin/zsh'), '/bin/zsh')
  assert.match(getDataDirLabel('darwin'), /Finder/)
  assert.match(getDataDirLabel('win32'), /资源管理器/)
  assert.match(getDataDirLabel('linux'), /文件管理器/)
})
