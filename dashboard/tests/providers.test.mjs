import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import childProcess from 'node:child_process'
import {
  providerAction,
  resolveModel,
  markVerified,
} from '../server/providers.ts'

const provider = {
  op: 'saveProvider',
  name: '本机渠道',
  endpoint: 'http://127.0.0.1:9200/v1/chat/completions',
  auth: 'none',
}
const model = {
  op: 'saveModel',
  name: '工作模型',
  model: 'upstream/v1',
  maxTokens: 2048,
}

function setup(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const act = (req) => providerAction(db, req)
  const list = () => act({ op: 'list' })
  return { db, act, list }
}

test('Custom routes isolate evidence, default choice and upstream parameters by provider', async (t) => {
  const { db, act, list } = setup(t)
  const { id, routeId } = (await act(provider)).providers[0]
  const other = (
    await act({
      ...provider,
      endpoint: 'http://[::1]:9300/v1/chat/completions',
    })
  ).providers[1]
  assert.notEqual(other.id, id)
  assert.notEqual(other.routeId, routeId)
  const first = (await act({ ...model, providerId: id })).models[0]
  const second = (await act({ ...model, providerId: other.id, temperature: 0 }))
    .models[1]
  assert.notEqual(first.id, second.id)
  await assert.rejects(resolveModel(db, first.id), /检测/)
  const { route, stamp } = await resolveModel(db, first.id, true)
  assert.deepEqual(route, {
    endpoint: provider.endpoint,
    apiKey: '',
    model: model.model,
    maxTokens: model.maxTokens,
    protocol: 'chat-completions',
    streaming: true,
    contextWindow: 262144,
  })
  markVerified(db, first.id, stamp)
  assert.equal((await list()).defaultModelId, first.id)
  await assert.rejects(act({ op: 'default', modelId: second.id }), /检测/)
  assert.equal((await list()).defaultModelId, first.id)
  const probe = await resolveModel(db, second.id, true)
  assert.equal(probe.route.temperature, 0)
  markVerified(db, second.id, probe.stamp)
  assert.equal((await list()).defaultModelId, first.id)
  await act({ op: 'default', modelId: second.id })
  await act({ ...provider, id, name: '新名称' })
  await act({ ...model, providerId: id, id: first.id, name: '仅改名' })
  assert.equal((await resolveModel(db, first.id)).stamp, stamp)
  await assert.rejects(
    act({ ...model, providerId: other.id, id: first.id }),
    /单独/,
  )
  await act({ ...model, providerId: id, id: first.id, maxTokens: 500 })
  assert.throws(() => markVerified(db, first.id, stamp), { status: 409 })
  await assert.rejects(resolveModel(db, first.id), /检测/)
  assert.equal((await list()).defaultModelId, second.id)
  const moved = await act({
    ...provider,
    id: other.id,
    endpoint: 'http://localhost:8888/chat',
  })
  assert.equal(moved.providers[1].routeId, other.routeId)
  assert.equal(moved.models[1].verifiedAt, null)
  assert.equal(moved.defaultModelId, null)
  assert.throws(() => markVerified(db, second.id, probe.stamp), { status: 409 })
  await act({ op: 'deleteProvider', providerId: id })
  assert.deepEqual(
    (await list()).models.map((m) => m.id),
    [second.id],
  )
  await act({ op: 'deleteModel', modelId: second.id })
  assert.deepEqual((await list()).models, [])
})

test('Credentials stay server-side, bind to an endpoint and reject non-Framebase variables', async (t) => {
  const { db, act, list } = setup(t)
  const env = 'FRAMEBASE_KEY_TEST_' + process.pid
  const token = 'sample-test-token'
  const cloud = {
    ...provider,
    endpoint: 'https://example.invalid/inference',
    auth: 'env',
    env,
  }
  for (const invalid of [
    'PATH',
    'HOME',
    'OPENAI_API_KEY',
    'FRAMEBASE_KEY_xxx',
    'FRAMEBASE_KEY_',
  ]) {
    await assert.rejects(act({ ...cloud, env: invalid }), /环境变量名/)
  }
  const { id } = (await act(cloud)).providers[0]
  const m = (await act({ ...model, providerId: id })).models[0]
  const tmp = process.env[env]
  t.after(() => {
    if (tmp === undefined) delete process.env[env]
    else process.env[env] = tmp
  })
  delete process.env[env]
  await assert.rejects(resolveModel(db, m.id, true), /未找到/)
  process.env[env] = token
  const probe = await resolveModel(db, m.id, true)
  assert.equal(probe.route.apiKey, token)
  markVerified(db, m.id, probe.stamp)
  assert.equal(JSON.stringify(await list()).includes(token), false)
  assert.equal(
    JSON.stringify(db.prepare('SELECT * FROM provider_routes').all()).includes(
      token,
    ),
    false,
  )
  const endpoint = 'https://example.invalid/other'
  await assert.rejects(act({ ...cloud, id, endpoint }), /绑定其他地址/)
  await assert.rejects(act({ ...cloud, endpoint }), /绑定其他地址/)
  assert.equal((await resolveModel(db, m.id)).route.endpoint, cloud.endpoint)
  await act({ ...cloud, id, env: env + '_OTHER' })
  await assert.rejects(resolveModel(db, m.id), /检测/)
})

test('Reject unsafe endpoints, invalid auth, malformed IDs and out-of-range parameters', async (t) => {
  const { act } = setup(t)
  for (const endpoint of [
    'https://example.invalid/chat',
    'http://127.0.0.1.evil.invalid/chat',
    'http://localhost:1000',
    'file:///etc',
    'https://name:pass@localhost/test',
    'http://localhost/abc?key=abc',
    'http://localhost/test#frag',
    'http://localhost\\evil.invalid/chat',
  ]) {
    await assert.rejects(act({ ...provider, endpoint }), { status: 422 })
  }
  await assert.rejects(act({ ...provider, auth: 'xxx' }), { status: 422 })
  await assert.rejects(act({ ...provider, auth: 'keychain' }), /重新输入/)
  await assert.rejects(
    act({
      ...provider,
      auth: 'env',
      env: 'FRAMEBASE_KEY_DEMO',
      endpoint: 'http://example.invalid/chat',
    }),
    /HTTPS/,
  )
  const { id: providerId } = (await act(provider)).providers[0]
  for (const patch of [
    { model: 'a b' },
    { name: ' ' },
    { temperature: 3 },
    { temperature: null },
    { temperature: -1 },
    { maxTokens: 1.1 },
    { maxTokens: 0 },
    { maxTokens: 262145 },
  ]) {
    await assert.rejects(act({ ...model, providerId, ...patch }), {
      status: 422,
    })
  }
})

test(
  'Keychain transport uses stdin, rotates references and rolls back a failed replacement',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const { db, act, list } = setup(t)
    const vault = new Map()
    const token = 'demo-Keychain-token'
    let fail = false
    // Intercept all child processes. Never create or query actual keychain items.
    t.mock.method(childProcess, 'execFile', (command, args, _options, done) => {
      assert.equal(command, '/usr/bin/security')
      assert.equal(JSON.stringify(args).includes(token), false)
      return {
        stdin: {
          on() {},
          end(input) {
            const ref = args[args.indexOf('-a') + 1]
            if (args[0] === '-i') {
              const parts = input.trim().split(' ')
              vault.set(
                parts[parts.indexOf('-a') + 1],
                Buffer.from(parts.at(-1), 'hex').toString(),
              )
              done(null, '')
            } else if (args[0] === 'find-generic-password') {
              if (fail) done(Error(token), '')
              else done(null, vault.get(ref) + '\n')
            } else {
              assert.equal(args[0], 'delete-generic-password')
              vault.delete(ref)
              done(null, '')
            }
          },
        },
      }
    })
    const p = { ...provider, auth: 'keychain' }
    const { id } = (await act({ ...p, apiKey: token })).providers[0]
    const m = (await act({ ...model, providerId: id })).models[0]
    await act({ ...p, id, name: '改名' })
    assert.equal((await resolveModel(db, m.id, true)).route.apiKey, token)
    const endpoint = 'https://example.invalid/test'
    await assert.rejects(act({ ...p, id, endpoint }), /重新输入/)
    fail = true
    await assert.rejects(
      act({ ...p, id, endpoint, apiKey: token + '2' }),
      (e) => e.status === 503 && !String(e).includes(token),
    )
    assert.deepEqual([...vault.values()], [token])
    fail = false
    await act({ ...p, id, endpoint, apiKey: token + '2' })
    assert.deepEqual([...vault.values()], [token + '2'])
    assert.equal(JSON.stringify(await list()).includes(token), false)
    assert.equal(
      JSON.stringify(
        db.prepare('SELECT * FROM provider_routes').all(),
      ).includes(token),
      false,
    )
    await act({ op: 'deleteProvider', providerId: id })
    assert.equal(vault.size, 0)
  },
)
