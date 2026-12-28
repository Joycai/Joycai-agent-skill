import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import sharp from 'sharp'
import {
  providerAction,
  resolveModel,
  markVerified,
} from '../server/providers.ts'
import { probeVision } from '../server/vision-probe.ts'

const provider = {
  op: 'saveProvider',
  endpoint: 'http://localhost:8099/v1/chat/completions',
  name: '测试渠道',
  auth: 'none',
}

async function fixture(t, verify = true) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const act = (req = { op: 'list' }) => providerAction(db, req)
  const providerId = (await act(provider)).providers[0].id
  const model = {
    op: 'saveModel',
    providerId,
    model: 'fixture-chat',
    name: '测试模型',
    maxTokens: 128,
  }
  const modelId = (await act({ ...model, visionVerifiedAt: 10 })).models[0].id
  if (verify)
    markVerified(db, modelId, (await resolveModel(db, modelId, true)).stamp)
  const controller = new AbortController()
  const req = { modelId, endpoint: provider.endpoint, model: model.model }
  const probe = (overrides) =>
    probeVision(db, { ...req, ...overrides }, controller.signal)
  return { db, act, probe, controller, model: { ...model, id: modelId } }
}

function reply(content) {
  const data = JSON.stringify({
    choices: [{ delta: { content }, finish_reason: 'stop' }],
  })
  return new Response('data: ' + data + '\n\ndata: [DONE]\n\n')
}

// Only a model that reads the generated JPEG should know the answer.
async function readColors(init) {
  const { messages, tools, stream } = JSON.parse(init.body)
  assert.equal(stream, true)
  assert.equal(tools, undefined)
  assert.equal(messages.length, 1)
  assert.equal(messages[0].role, 'user')
  const [prompt, image] = messages[0].content
  assert.equal(image.type, 'image_url')
  assert.match(image.image_url.url, /^data:image\/jpeg;base64,/)
  const rgb = await sharp(
    Buffer.from(image.image_url.url.split(',')[1], 'base64'),
  )
    .resize(3, 2, { kernel: 'nearest' })
    .raw()
    .toBuffer()
  let answer = ''
  for (let i = 0; i < rgb.length; i += 3) {
    const bits = Array.from(rgb.subarray(i, i + 3), (n) => +(n > 127)).join('')
    answer += { 100: 'R', '010': 'G', '001': 'B', 110: 'Y' }[bits]
  }
  assert.match(answer, /^[RGBY]{6}$/)
  assert(!prompt.text.includes(answer))
  return answer
}

test('Legacy tool evidence and default survive migration without granting image input', async (t) => {
  const { db, act, model } = await fixture(t)
  const state = await act()
  assert.equal(state.models[0].visionVerifiedAt, null)
  assert.equal(state.defaultModelId, model.id)
  assert.ok(state.models[0].verifiedAt)
  db.exec('ALTER TABLE models DROP COLUMN visionVerifiedAt')
  assert.deepEqual(await act(), state)
  assert.deepEqual(await act(), state)
})

test('Vision probe validates pixels once, independently of tool capabilities and other routes', async (t) => {
  const { act, probe, model } = await fixture(t)
  const initial = await act()
  const gateway = t.mock.method(globalThis, 'fetch', async (_url, init) =>
    reply(await readColors(init)),
  )
  const result = await probe()
  assert.equal(gateway.mock.callCount(), 1)
  assert.equal(result.defaultModelId, model.id)
  assert.equal(result.models[0].verifiedAt, initial.models[0].verifiedAt)
  const at = result.models[0].visionVerifiedAt
  assert.ok(at)
  assert.equal(
    (await act({ ...model, name: '仅改名称' })).models[0].visionVerifiedAt,
    at,
  )
  const other = (
    await act({
      ...provider,
      endpoint: 'http://localhost:8098/v1/chat/completions',
    })
  ).providers[1]
  const state = await act({ ...model, id: undefined, providerId: other.id })
  assert.equal(state.models[1].visionVerifiedAt, null)
  const moved = await act({
    ...provider,
    id: model.providerId,
    endpoint: 'http://localhost:8097/v1/chat/completions',
  })
  assert.equal(moved.models[0].visionVerifiedAt, null)
})

test('Wrong answer revokes visual evidence only, changed params invalidate both probes', async (t) => {
  const { act, probe, model } = await fixture(t)
  let correct = true
  t.mock.method(globalThis, 'fetch', async (_url, init) =>
    reply(correct ? await readColors(init) : 'I cannot see the image'),
  )
  await probe()
  correct = false
  await assert.rejects(probe(), /未正确识别/)
  const state = await act()
  assert.equal(state.models[0].visionVerifiedAt, null)
  assert.ok(state.models[0].verifiedAt)
  assert.equal(state.defaultModelId, model.id)
  correct = true
  await probe()
  const changed = await act({ ...model, temperature: 0 })
  assert.equal(changed.models[0].verifiedAt, null)
  assert.equal(changed.models[0].visionVerifiedAt, null)
})

test('Unverified tools, stale recipients and cancellation prevent network calls', async (t) => {
  const { db, probe, model, controller } = await fixture(t, false)
  const gateway = t.mock.method(globalThis, 'fetch', async () =>
    reply('ignored'),
  )
  await assert.rejects(probe(), /工具调用检测/)
  markVerified(db, model.id, (await resolveModel(db, model.id, true)).stamp)
  await assert.rejects(probe({ endpoint: 'http://localhost:8098/chat' }), {
    status: 409,
  })
  await assert.rejects(probe({ model: 'another-model' }), { status: 409 })
  controller.abort()
  await assert.rejects(probe(), /取消/)
  assert.equal(gateway.mock.callCount(), 0)
})

test('Concurrent model edit or cancellation during detection cannot verify the model', async (t) => {
  const { db, act, probe, model, controller } = await fixture(t)
  let cancel = false
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const answer = await readColors(init)
    if (cancel) controller.abort()
    else await act({ ...model, maxTokens: 256 })
    return reply(answer)
  })
  // First edit during the request, then authorize the same model again.
  await assert.rejects(probe(), { status: 409 })
  assert.equal((await act()).models[0].visionVerifiedAt, null)
  markVerified(db, model.id, (await resolveModel(db, model.id, true)).stamp)
  cancel = true
  await assert.rejects(probe(), /取消/)
  assert.equal((await act()).models[0].visionVerifiedAt, null)
})
