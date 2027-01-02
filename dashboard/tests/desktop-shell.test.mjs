import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  isAllowedNavigationUrl,
  isAllowedServerUrl,
} from '../desktop/src/window.mjs'
import { startPickerServer } from '../desktop/src/picker-server.mjs'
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
  const picker = await startPickerServer({
    pickDirectory: async (prompt) => {
      if (prompt === 'hold') {
        await new Promise((r) => {
          releaseDialog = r
        })
      }
      return { canceled: false, filePaths: ['/tmp/demo-project'] }
    },
  })
  t.after(() => picker.close())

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
  await new Promise((r) => setTimeout(r, 30))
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
