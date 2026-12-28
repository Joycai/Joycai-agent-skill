import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setup } from './fixture.mjs'
import { toolRegistry } from '../server/agent/tools/registry.ts'
import { startLocalMcpServer } from '../server/agent/local/mcp-server.ts'

async function rpc(url, token, body, method = 'POST') {
  return fetch(url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
  })
}

test('local MCP server enforces Bearer auth, path check, and readOnlyHint annotations', async (t) => {
  const { db, id, sync } = await setup(t)
  const state = await sync('initialize')
  const registry = toolRegistry(state.meta.samples, false, {
    meta: state.meta,
    active: state.meta.samples,
    allowInspectImages: false,
  })
  const mcp = await startLocalMcpServer({
    db,
    projectId: id,
    registry,
    signal: new AbortController().signal,
  })
  t.after(() => mcp.close())

  // Missing / wrong token -> 401
  assert.equal((await rpc(mcp.url, '', { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 401)
  assert.equal((await rpc(mcp.url, 'wrong', { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 401)
  // Wrong path -> 404
  assert.equal(
    (await rpc(`http://127.0.0.1:${mcp.port}/other`, mcp.token, { jsonrpc: '2.0', id: 1, method: 'ping' })).status,
    404,
  )
  // GET /mcp -> 405
  assert.equal((await rpc(mcp.url, mcp.token, undefined, 'GET')).status, 405)
  // DELETE /mcp -> 200
  assert.equal((await rpc(mcp.url, mcp.token, undefined, 'DELETE')).status, 200)

  // initialize
  const initRes = await rpc(mcp.url, mcp.token, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-03-26' },
  })
  assert.equal(initRes.status, 200)
  assert.ok(initRes.headers.get('mcp-session-id'))
  const initJson = await initRes.json()
  assert.equal(initJson.result.serverInfo.name, 'framebase')

  // notifications/initialized -> 202
  const notifRes = await rpc(mcp.url, mcp.token, {
    jsonrpc: '2.0',
    method: 'notifications/initialized',
  })
  assert.equal(notifRes.status, 202)

  // ping
  const pingJson = await (
    await rpc(mcp.url, mcp.token, { jsonrpc: '2.0', id: 2, method: 'ping' })
  ).json()
  assert.deepEqual(pingJson.result, {})

  // tools/list: readOnlyHint true, inspect_images hidden when allowInspectImages=false
  const listJson = await (
    await rpc(mcp.url, mcp.token, { jsonrpc: '2.0', id: 3, method: 'tools/list' })
  ).json()
  const names = listJson.result.tools.map((tool) => tool.name)
  assert.ok(names.includes('list_categories'))
  assert.ok(names.includes('propose_category'))
  assert.ok(!names.includes('inspect_images'))
  for (const tool of listJson.result.tools) {
    assert.equal(tool.annotations.readOnlyHint, true)
    assert.equal(tool.annotations.destructiveHint, false)
  }
})

test('local MCP server executes inspect_images with dual delivery and stages proposals', async (t) => {
  const { db, id, sync } = await setup(t)
  const state = await sync('initialize')
  const workDir = await mkdtemp(join(tmpdir(), 'fb-mcp-work-'))
  t.after(() => rm(workDir, { recursive: true, force: true }))

  const registry = toolRegistry(state.meta.samples, false, {
    meta: state.meta,
    active: state.meta.samples,
    allowInspectImages: true,
  })
  const events = []
  const mcp = await startLocalMcpServer({
    db,
    projectId: id,
    registry,
    signal: new AbortController().signal,
    emit: (e) => events.push(e),
  })
  mcp.setWorkDir(workDir)
  t.after(() => mcp.close())

  // inspect_images returns multimodal text + image content AND writes inspect-b1-1.jpg
  const inspectRes = await (
    await rpc(mcp.url, mcp.token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'inspect_images', arguments: { ids: [1] } },
    })
  ).json()
  assert.equal(inspectRes.result.isError, undefined)
  assert.equal(inspectRes.result.content.length, 2)
  assert.equal(inspectRes.result.content[0].type, 'text')
  assert.equal(inspectRes.result.content[1].type, 'image')
  assert.equal(inspectRes.result.content[1].mimeType, 'image/jpeg')
  const metaText = inspectRes.result.content[0].text
  assert.ok(!metaText.includes(state.meta.samples[0].path))
  assert.ok(!metaText.includes(state.meta.samples[0].sample_id))
  const metaRows = JSON.parse(metaText)
  assert.equal(metaRows[0].file, 'inspect-b1-1.jpg')
  const written = await readFile(join(workDir, 'inspect-b1-1.jpg'))
  assert.deepEqual(written, Buffer.from(inspectRes.result.content[1].data, 'base64'))
  assert.ok(events.some((e) => e.type === 'vision' && e.stage === 'analyze'))

  // propose_category with subcategory
  const propRes = await (
    await rpc(mcp.url, mcp.token, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'propose_category',
        arguments: { ids: [1], value: '人物', subcategory: '校服' },
      },
    })
  ).json()
  assert.equal(propRes.result.isError, undefined)
  assert.deepEqual(registry.changes(), [
    { path: 'inputs/a.png', patch: { category: '人物', subcategory: '校服' } },
  ])

  // Invalid args return isError: true without throwing server error
  const badRes = await (
    await rpc(mcp.url, mcp.token, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'propose_category', arguments: { ids: [999], value: '越界' } },
    })
  ).json()
  assert.equal(badRes.result.isError, true)
  assert.ok((await stat(join(workDir, 'inspect-b1-1.jpg'))).isFile())
})
