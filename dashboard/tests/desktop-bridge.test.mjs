import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import {
  chooseDirectory,
  getSkillPath,
  resolvePluginsDir,
} from '../server/bridge/python-cli.ts'
import { getWorkspaceAssetsDir } from '../server/project/workspace-init.ts'
import { connectDrafts } from '../server/storage/drafts.ts'

test('resolvePluginsDir, getSkillPath, and getWorkspaceAssetsDir honor FRAMEBASE_PLUGINS_DIR', () => {
  const prev = process.env.FRAMEBASE_PLUGINS_DIR
  try {
    delete process.env.FRAMEBASE_PLUGINS_DIR
    assert.equal(resolvePluginsDir(), resolve(process.cwd(), '../plugins'))

    const custom = '/tmp/custom-framebase-plugins'
    process.env.FRAMEBASE_PLUGINS_DIR = custom
    assert.equal(resolvePluginsDir(), resolve(custom))
    assert.equal(
      getSkillPath(),
      join(
        resolve(custom),
        'reference-image-studio/skills/reference-image-dashboard/scripts/dashboard.py',
      ),
    )
    assert.equal(
      getWorkspaceAssetsDir(),
      join(
        resolve(custom),
        'reference-image-studio/skills/reference-image-workspace/assets',
      ),
    )
  } finally {
    if (prev === undefined) delete process.env.FRAMEBASE_PLUGINS_DIR
    else process.env.FRAMEBASE_PLUGINS_DIR = prev
  }
})

test('connectDrafts honors FRAMEBASE_DATA_DIR', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fb-drafts-'))
  const prevData = process.env.FRAMEBASE_DATA_DIR
  const prevTest = process.env.FRAMEBASE_TEST
  try {
    process.env.FRAMEBASE_DATA_DIR = dir
    delete process.env.FRAMEBASE_TEST
    const db = connectDrafts()
    db.close()
    assert.equal(existsSync(join(dir, 'prototype.sqlite')), true)

    process.env.FRAMEBASE_TEST = '1'
    const testDb = connectDrafts()
    testDb.close()
    assert.equal(existsSync(join(dir, 'test', 'prototype.sqlite')), true)
  } finally {
    if (prevData === undefined) delete process.env.FRAMEBASE_DATA_DIR
    else process.env.FRAMEBASE_DATA_DIR = prevData
    if (prevTest === undefined) delete process.env.FRAMEBASE_TEST
    else process.env.FRAMEBASE_TEST = prevTest
    rmSync(dir, { recursive: true, force: true })
  }
})

test('chooseDirectory uses loopback desktop picker with Bearer token', async () => {
  const token = 'test-picker-token-123'
  let mode = 'select'
  let seenAuth = ''

  const server = createServer((req, res) => {
    seenAuth = req.headers.authorization || ''
    if (seenAuth !== `Bearer ${token}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'unauthorized' }))
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    if (mode === 'cancel') {
      res.end(JSON.stringify({ canceled: true }))
    } else if (mode === 'relative') {
      res.end(JSON.stringify({ canceled: false, path: 'relative/path' }))
    } else {
      res.end(JSON.stringify({ canceled: false, path: '/tmp/sample-project' }))
    }
  })

  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const url = `http://127.0.0.1:${address.port}/pick-directory`

  const prevUrl = process.env.FRAMEBASE_PICKER_URL
  const prevToken = process.env.FRAMEBASE_PICKER_TOKEN
  try {
    process.env.FRAMEBASE_PICKER_URL = url
    process.env.FRAMEBASE_PICKER_TOKEN = token

    const chosen = await chooseDirectory()
    assert.equal(chosen, '/tmp/sample-project')
    assert.equal(seenAuth, `Bearer ${token}`)

    mode = 'cancel'
    await assert.rejects(
      () => chooseDirectory(),
      (err) => err?.status === 400,
    )

    mode = 'relative'
    await assert.rejects(
      () => chooseDirectory(),
      (err) => err?.status === 400,
    )

    process.env.FRAMEBASE_PICKER_TOKEN = 'wrong-token'
    await assert.rejects(
      () => chooseDirectory(),
      (err) => err?.status === 503,
    )

    process.env.FRAMEBASE_PICKER_URL = 'http://example.com:8080/pick-directory'
    process.env.FRAMEBASE_PICKER_TOKEN = token
    await assert.rejects(
      () => chooseDirectory(),
      (err) => err?.status === 503,
    )
  } finally {
    if (prevUrl === undefined) delete process.env.FRAMEBASE_PICKER_URL
    else process.env.FRAMEBASE_PICKER_URL = prevUrl
    if (prevToken === undefined) delete process.env.FRAMEBASE_PICKER_TOKEN
    else process.env.FRAMEBASE_PICKER_TOKEN = prevToken
    await new Promise((resolveClose) => server.close(resolveClose))
  }
})
