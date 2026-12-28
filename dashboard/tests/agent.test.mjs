import test from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { setup, invoke, publish } from './fixture.mjs'
import {
  providerAction,
  resolveModel,
  markVerified,
  recordVisionProbe,
} from '../server/providers.ts'
import { runAgent, cancelRun, approve, probe } from '../server/agent/orchestrator.ts'
import { toolRegistry } from '../server/agent/tools/registry.ts'

const endpoint = 'http://127.0.0.1:1234/v1/chat/completions'
const model = 'fake'
const signal = new AbortController().signal
function text(content) {
  return { content }
}
function calls(...tools) {
  return {
    tool_calls: tools.map(([name, args], index) => ({
      index,
      id: 'call_' + name + (index ? '_' + index : ''),
      type: 'function',
      function: { name, arguments: JSON.stringify(args) },
    })),
  }
}
function response(delta, done = true) {
  return new Response(
    'data: ' +
      JSON.stringify({
        choices: [
          {
            index: 0,
            delta,
            finish_reason: delta.tool_calls ? 'tool_calls' : 'stop',
          },
        ],
        usage: { total_tokens: 53 },
      }) +
      '\n\n' +
      (done ? 'data: [DONE]\n\n' : ''),
  )
}
async function fixture(t, verify = true, multi = false) {
  const f = await setup(t)
  const { db, id, sync } = f
  if (multi) {
    await sharp({
      create: { width: 48, height: 48, channels: 3, background: 'blue' },
    })
      .png()
      .toFile(join(f.root, 'inputs/b.png'))
  }
  const state = await sync('initialize')
  const saved = await sync('apply', {
    operation_id: randomUUID(),
    base_revision: state.meta.revision,
    fingerprint: state.fingerprint,
    categories: [],
    changes: [{ path: 'inputs/a.png', patch: { note: 'private note' } }],
  })
  const p = await providerAction(db, {
    op: 'saveProvider',
    endpoint,
    name: '测试',
    auth: 'none',
  })
  const m = await providerAction(db, {
    op: 'saveModel',
    providerId: p.providers[0].id,
    model,
    name: model,
    maxTokens: 1024,
  })
  const modelId = m.models[0].id
  if (verify)
    markVerified(db, modelId, (await resolveModel(db, modelId, true)).stamp)
  const verifiedAt = (await providerAction(db, { op: 'list' })).models[0]
    .verifiedAt
  const base = {
    id,
    modelId,
    model,
    endpoint,
    verifiedAt,
    thread: randomUUID(),
    query: '整理',
    notes: false,
    scope: [saved.meta.samples[0].sample_id],
    revision: saved.meta.revision,
    fingerprint: saved.fingerprint,
  }
  const requests = [],
    replies = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(String(url), endpoint)
    const request = JSON.parse(init.body)
    requests.push(request)
    const r = replies.shift()
    if (!r) throw new Error('unexpected request')
    return typeof r === 'function' ? r(request, init.signal) : response(r)
  })
  async function run(options = {}) {
    const events = []
    await runAgent(
      db,
      { ...base, runId: randomUUID(), ...options },
      signal,
      (e) => events.push(e),
    )
    assert.equal(events.at(-1)?.type, 'done')
    return { events, ...events.find((e) => e.type === 'proposal') }
  }
  return { ...f, run, base, requests, replies }
}

const edit = calls(
  ['propose_category', { ids: [1], value: '场景' }],
  ['propose_decision', { ids: [1], value: 'accepted' }],
  ['propose_note', { ids: [1], value: '候选' }],
)
test('probe requires endpoint pin, real tool call, paired result and correct nonce', async (t) => {
  const { db, base, run, replies, requests } = await fixture(t, false)
  await assert.rejects(run(), /尚未通过/)
  await assert.rejects(probe(db, { ...base, endpoint: 'other' }, signal), {
    status: 409,
  })
  assert.equal(requests.length, 0)
  replies.push(text('ok'), calls(['check_connection', {}]), text('wrong'))
  await assert.rejects(probe(db, base, signal), /尚未验证/)
  await assert.rejects(probe(db, base, signal), /工具结果/)
  assert.equal((await providerAction(db, { op: 'list' })).defaultModelId, null)
  replies.push(calls(['check_connection', {}]), ({ messages }) =>
    response(text(JSON.parse(messages.at(-1).content).code)),
  )
  const ok = await probe(db, base, signal)
  assert.equal(ok.defaultModelId, base.modelId)
  assert(!JSON.stringify(requests).includes('private note'))
  assert(!JSON.stringify(requests).includes('a.png'))
})

test('three paired changes in one proposal: immutable approval, CAS and Skill rebuild', async (t) => {
  const { db, run, replies, requests, root, base } = await fixture(t)
  replies.push(calls(['list_samples', {}]), edit, text('核对后应用'))
  const { proposal, events, changes } = await run()
  assert.deepEqual(changes, [
    {
      path: 'inputs/a.png',
      patch: { category: '场景', decision: 'accepted', note: '候选' },
    },
  ])
  assert.equal(events.filter((e) => e.type === 'result').length, 4)
  assert.equal(
    events.filter((e) => e.type === 'usage').at(-1).usage.total_tokens,
    159,
  )
  assert.deepEqual(
    requests[2].messages.slice(-3).map((m) => m.tool_call_id),
    edit.tool_calls.map((c) => c.id),
  )
  const data = JSON.stringify(requests)
  for (const needle of [
    'inputs/',
    'private note',
    base.id,
    base.scope[0],
    base.fingerprint,
    root,
  ])
    assert(!data.includes(needle))
  assert.equal(invoke(root, 'inspect').meta.revision, base.revision)
  await assert.rejects(approve(db, { ...proposal, thread: randomUUID() }), {
    status: 409,
  })
  await assert.rejects(approve(db, { ...proposal, digest: 'tampered' }), {
    status: 409,
  })
  const approved = await approve(db, {
    ...proposal,
    changes: [{ path: 'inputs/a.png', patch: { note: 'tampered' } }],
  })
  assert.equal(approved.meta.samples[0].note, '候选')
  assert.equal(approved.meta.revision, base.revision + 1)
  assert.equal(approved.meta.last_operation_id, proposal.runId)
  await publish(db, approved)
  assert(
    (await readFile(join(root, 'dashboard/index.html'), 'utf8')).includes(
      '候选',
    ),
  )
  await assert.rejects(approve(db, proposal), { status: 409 })
})

test('scoped reads and bounded conversation reconstruction respect per-request note consent', async (t) => {
  const { run, replies, requests } = await fixture(t)
  replies.push(
    calls(['get_sample', { id: 1 }]),
    text('private note'),
    text('fresh'),
    text('next'),
  )
  await run({ notes: true })
  assert(JSON.stringify(requests[1]).includes('private note'))
  await run()
  assert(!JSON.stringify(requests[2]).includes('private note'))
  await run({ query: '然后呢' })
  assert.deepEqual(
    requests[3].messages.map((m) => m.role),
    ['system', 'user', 'assistant', 'user'],
  )
  assert(!JSON.stringify(requests[3]).includes('private note'))
})

test('reject, expiry, supersession and external edits prevent approval', async (t) => {
  const { db, run, replies, base, root } = await fixture(t)
  for (let n = 0; n < 4; n++) replies.push(edit, text('done'))
  const first = await run()
  assert.equal(
    cancelRun(db, { ...first.proposal, thread: randomUUID() }).cancelled,
    false,
  )
  assert(cancelRun(db, first.proposal).cancelled)
  await assert.rejects(approve(db, first.proposal), { status: 409 })
  const second = await run()
  db.prepare('UPDATE agent_runs SET expires=1 WHERE run=?').run(
    second.proposal.runId,
  )
  await assert.rejects(approve(db, second.proposal), { status: 409 })
  const third = await run()
  const fourth = await run()
  await assert.rejects(approve(db, third.proposal), { status: 409 })
  invoke(root, 'meta-apply', {
    operation_id: randomUUID(),
    base_revision: base.revision,
    fingerprint: base.fingerprint,
    changes: [{ path: 'inputs/a.png', patch: { note: 'external' } }],
  })
  await assert.rejects(approve(db, fourth.proposal), { status: 409 })
  assert.equal(invoke(root, 'inspect').meta.samples[0].note, 'external')
})

test('disallow out-of-scope reads, stale receivers, partial results and replay on retry', async (t) => {
  const { db, run, base, requests, replies, root } = await fixture(t)
  await assert.rejects(run({ scope: ['other'] }), { status: 403 })
  await assert.rejects(run({ endpoint: 'other' }), /线路已更改/)
  await assert.rejects(run({ scope: [...base.scope, ...base.scope] }))
  assert.equal(requests.length, 0)
  replies.push(
    calls(['get_sample', { id: 2 }]),
    edit,
    () => response(text('not complete'), false),
    text('new'),
  )
  await assert.rejects(run(), /越界/)
  await assert.rejects(run(), /完整/)
  assert.equal(requests.length, 3)
  await run()
  assert.equal(requests[3].messages.length, 2)
  assert.equal(
    db
      .prepare(
        'SELECT count(*) AS n FROM agent_runs WHERE proposal IS NOT NULL',
      )
      .get().n,
    0,
  )
  assert.equal(invoke(root, 'inspect').meta.revision, base.revision)
})

test('cancel one running tool loop and retain its sibling', async (t) => {
  const { db, run, replies, base } = await fixture(t)
  const runId = randomUUID()
  const { promise, resolve } = Promise.withResolvers()
  replies.push(
    edit,
    (_, signal) =>
      new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason))
        resolve()
      }),
    edit,
    text('other'),
  )
  const cancelled = assert.rejects(run({ runId }), /停止/)
  await promise
  const other = await run({ thread: randomUUID() })
  assert(cancelRun(db, { ...base, runId }).cancelled)
  await cancelled
  assert.equal(
    db.prepare('SELECT state FROM agent_runs WHERE run=?').get(runId).state,
    'cancelled',
  )
  assert.equal(
    db
      .prepare('SELECT state FROM agent_runs WHERE run=?')
      .get(other.proposal.runId).state,
    'pending',
  )
})

test('tool registry validates full arguments and enforces bounded fields', () => {
  const reg = toolRegistry(
    [
      {
        title: '标题',
        note: 'secret',
        category: '',
        decision: 'pending',
        path: 'x',
      },
    ],
    false,
  )
  for (const [name, args] of [
    ['__proto__', {}],
    ['shell', {}],
    ['list_samples', { all: true }],
    ['get_sample', { id: 0 }],
    ['propose_category', { ids: [1], value: '未分类' }],
    ['propose_note', { ids: [1], value: 'x'.repeat(1001) }],
    ['propose_decision', { ids: [1], value: 'confirmed' }],
    ['propose_category', { ids: [1, 1], value: 'a' }],
    ['propose_note', { ids: [1], value: 'x', path: 'y' }],
  ])
    assert.throws(() => reg.execute(name, JSON.stringify(args)))
  assert.deepEqual(reg.changes(), [])
})

test('transient network failure requires explicit retry, round limit discards staged edits', async (t) => {
  const { run, replies, requests, db } = await fixture(t)
  replies.push(() => {
    throw Error('private upstream error')
  })
  await assert.rejects(run(), /连接中断/)
  assert.equal(requests.length, 1)
  replies.push(edit, ...Array(5).fill(calls(['summarize', {}])))
  await assert.rejects(run(), /轮次上限/)
  assert.equal(requests.length, 7)
  assert.equal(
    db
      .prepare(
        'SELECT COUNT(*) AS n FROM agent_runs WHERE proposal IS NOT NULL',
      )
      .get().n,
    0,
  )
  replies.push(text('恢复'))
  await run()
  assert.equal(requests[7].messages.length, 2)
})

async function enableVision(db, modelId) {
  const { stamp } = await resolveModel(db, modelId)
  recordVisionProbe(db, modelId, stamp, true)
  return (await providerAction(db, { op: 'list' })).models[0].visionVerifiedAt
}

test('authorized previews are sent once in requested order, with no metadata or tools, filter IDs match actual pixels, edit requires approval', async (t) => {
  const { db, base, run, requests, replies, root } = await fixture(
    t,
    true,
    true,
  )
  const visionVerifiedAt = await enableVision(db, base.modelId)
  const scope = invoke(root, 'inspect')
    .meta.samples.map((s) => s.sample_id)
    .reverse()
  const query = '筛选蓝色图，归到冷色'
  let seen
  replies.push(
    async ({ messages }) => {
      const parts = messages.at(-1).content
      seen = await Promise.all(
        parts
          .filter((p) => p.type === 'image_url')
          .map(async (p, i) => {
            const [r, , b] = await sharp(
              Buffer.from(p.image_url.url.split(',')[1], 'base64'),
            )
              .raw()
              .toBuffer()
            return { id: i + 1, description: r > b ? '红色' : '蓝色' }
          }),
      )
      return response(text(JSON.stringify(seen)))
    },
    calls(['list_samples', {}]),
    ({ messages }) => {
      const { observations } = JSON.parse(messages[1].content)
      const ids = observations
        .filter((x) => x.description === '蓝色')
        .map((x) => x.id)
      return response(
        calls(
          ['select_samples', { ids }],
          ['propose_category', { ids, value: '冷色' }],
        ),
      )
    },
    text('blue-match'),
  )
  const { events, proposal, changes } = await run({
    sendImages: true,
    visionVerifiedAt,
    scope,
    query,
  })
  assert.deepEqual(seen, [
    { id: 1, description: '蓝色' },
    { id: 2, description: '红色' },
  ])
  const first = requests[0]
  assert.deepEqual(events.find((e) => e.type === 'observations').descriptions, [
    '蓝色',
    '红色',
  ])
  assert.equal(first.tools, undefined)
  assert.deepEqual(
    first.messages[1].content.map((p) => p.text ?? p.type),
    [query, 'id=1', 'image_url', 'id=2', 'image_url'],
  )
  assert(!JSON.stringify(first).includes('a.png'))
  assert.deepEqual(
    events.filter((e) => e.type === 'vision').map((e) => e.stage),
    ['prepare', 'analyze'],
  )
  assert.deepEqual(events.find((e) => e.type === 'matches').ids, [scope[0]])
  assert.equal(
    events.filter((e) => e.type === 'usage').at(-1).usage.total_tokens,
    212,
  )
  assert.deepEqual(changes, [
    { path: 'inputs/b.png', patch: { category: '冷色' } },
  ])
  assert(!JSON.stringify(requests).includes('private note'))
  for (const s of [root, ...scope])
    assert(!JSON.stringify(requests).includes(s))
  assert(!JSON.stringify(events).includes('base64'))
  const audit = db.prepare('SELECT * FROM vision_requests').get()
  assert.equal(audit.image_count, 2)
  assert.equal(audit.run, proposal.runId)
  assert(
    !JSON.stringify(db.prepare('SELECT * FROM agent_runs').all()).includes(
      'base64',
    ),
  )
  assert.equal(invoke(root, 'inspect').meta.samples[1].category, '')
  const saved = await approve(db, proposal)
  assert.equal(saved.meta.samples[1].category, '冷色')
  assert.equal(saved.meta.samples[0].category, '')
  await publish(db, saved)
  assert(
    (await readFile(join(root, 'dashboard/index.html'), 'utf8')).includes(
      '冷色',
    ),
  )
  assert(!JSON.stringify(requests.slice(1)).includes('data:image'))
})

test('a vision request needs current evidence, scope and unique run, and its results cannot leak into a text request', async (t) => {
  const { db, base, run, replies, requests } = await fixture(t)
  await assert.rejects(
    run({ sendImages: true, visionVerifiedAt: 1234 }),
    /视觉检测/,
  )
  const visionVerifiedAt = await enableVision(db, base.modelId)
  await assert.rejects(run({ visionVerifiedAt }), /图片授权/)
  await assert.rejects(run({ sendImages: false, visionVerifiedAt }), /图片授权/)
  await assert.rejects(run({ sendImages: true }), /图片授权/)
  for (const stamp of [null, false, 'yes', 0, visionVerifiedAt - 1])
    await assert.rejects(
      run({ sendImages: true, visionVerifiedAt: stamp }),
      /图片授权/,
    )
  await assert.rejects(
    run({
      sendImages: true,
      visionVerifiedAt,
      scope: Array.from({ length: 101 }, () => randomUUID()),
    }),
    /1 至 100/,
  )
  await assert.rejects(
    run({ sendImages: true, visionVerifiedAt, scope: ['other'] }),
    {
      status: 403,
    },
  )
  await assert.rejects(
    run({ sendImages: true, visionVerifiedAt, fingerprint: 'stale' }),
    {
      status: 409,
    },
  )
  assert.equal(requests.length, 0)
  replies.push(
    text('[{"id":1,"description":"画面观察A"}]'),
    calls(['select_samples', { ids: [] }]),
    text('视觉答复B'),
    text('文字答复'),
  )
  const runId = randomUUID()
  const { events, proposal } = await run({
    sendImages: true,
    visionVerifiedAt,
    runId,
  })
  assert.equal(proposal, undefined)
  assert.deepEqual(events.find((e) => e.type === 'matches').ids, [])
  await assert.rejects(
    run({ sendImages: true, visionVerifiedAt, runId }),
    /已使用/,
  )
  await run()
  assert.equal(requests.length, 4)
  assert.equal(requests.at(-1).messages.length, 2)
  assert(!/视觉答复B|画面观察A|image_url/.test(JSON.stringify(requests.at(-1))))
})

test('invalid, interrupted or tool-bearing observations and deactivated routes never reach the tool loop', async (t) => {
  const { db, base, run, requests, replies } = await fixture(t)
  const visionVerifiedAt = await enableVision(db, base.modelId)
  for (const bad of [
    text('oops'),
    text('[]'),
    text('[{"id":2,"description":"foo"}]'),
    text('[{"id":1,"description":" "}]'),
    edit,
  ]) {
    replies.push(bad)
    await assert.rejects(
      run({ sendImages: true, visionVerifiedAt }),
      /逐图分析/,
    )
  }
  const good = text('[{"id":1,"description":"红色"}]')
  replies.push(() => response(good, false))
  await assert.rejects(run({ sendImages: true, visionVerifiedAt }), /完整/)
  replies.push(async () => {
    recordVisionProbe(
      db,
      base.modelId,
      (await resolveModel(db, base.modelId)).stamp,
      false,
    )
    return response(good)
  })
  await assert.rejects(run({ sendImages: true, visionVerifiedAt }), /视觉检测/)
  assert(requests.every((r) => !r.tools))
  assert.equal(
    db
      .prepare(
        'SELECT count(*) AS n FROM agent_runs WHERE proposal IS NOT NULL',
      )
      .get().n,
    0,
  )
})

test('stop while reading images cancels the entire run without retry or tool calls', async (t) => {
  const { db, base, run, requests, replies } = await fixture(t)
  const visionVerifiedAt = await enableVision(db, base.modelId)
  const runId = randomUUID()
  const started = Promise.withResolvers()
  replies.push(
    (_, signal) =>
      new Promise((_, reject) => {
        started.resolve()
        signal.addEventListener('abort', () => reject(signal.reason))
      }),
  )
  const result = assert.rejects(
    run({ sendImages: true, visionVerifiedAt, runId }),
    /停止/,
  )
  await started.promise
  assert(cancelRun(db, { ...base, runId }).cancelled)
  await result
  assert.equal(requests.length, 1)
  assert.equal(
    db.prepare('SELECT state FROM agent_runs WHERE run=?').get(runId).state,
    'cancelled',
  )
})

test('filtering validates unique ordinals and never writes or accepts competing selections', () => {
  const reg = toolRegistry(
    [
      {
        sample_id: 'one',
        path: '1',
        category: '',
        decision: 'pending',
        title: 'a',
        note: '',
      },
    ],
    false,
  )
  for (const ids of [[0], [2], ['1'], [1, 1], null])
    assert.throws(() => reg.execute('select_samples', JSON.stringify({ ids })))
  reg.execute('select_samples', '{"ids":[1]}')
  assert.throws(() => reg.execute('select_samples', '{"ids":[]}'))
  assert.deepEqual(reg.matches(), ['one'])
  assert.deepEqual(reg.changes(), [])
})

test('multi-round remote visual loop inspects category refs and >8 uncategorized samples via inspect_images', async (t) => {
  const { db, base, run, replies, requests, root, sync } = await fixture(t)
  const visionVerifiedAt = await enableVision(db, base.modelId)
  // Create 9 more PNGs (total 10 samples: 2 categorized refs + 8 uncategorized)
  for (let i = 1; i <= 9; i++) {
    await sharp({
      create: { width: 32, height: 32, channels: 3, background: i <= 2 ? 'green' : 'yellow' },
    })
      .png()
      .toFile(join(root, `inputs/s${i}.png`))
  }
  const fresh = await sync('refresh')
  const allSamples = fresh.meta.samples
  assert.equal(allSamples.length, 10)
  // Categorize first 2 samples as reference anchors
  const categorized = await sync('apply', {
    operation_id: randomUUID(),
    base_revision: fresh.meta.revision,
    fingerprint: fresh.fingerprint,
    categories: ['校服', '常服'],
    changes: [
      { path: allSamples[0].path, patch: { category: '校服' } },
      { path: allSamples[1].path, patch: { category: '常服' } },
    ],
  })
  const scopeIds = categorized.meta.samples.map((s) => s.sample_id)

  // Round 1: plan via list_categories + list_samples
  // Round 2: inspect_images on the 2 reference samples (ids 1, 2)
  // Round 3: inspect_images on the 8 uncategorized samples (ids 3..10)
  // Round 4: propose_category on ids 3..6 -> 校服, 7..10 -> 常服
  // Round 5: final summary
  replies.push(
    calls(['list_categories', {}], ['list_samples', {}]),
    calls(['inspect_images', { ids: [1, 2], focus: '识别各分类服装特征' }]),
    text(
      JSON.stringify([
        { id: 1, description: '校服参考图' },
        { id: 2, description: '常服参考图' },
      ]),
    ),
    calls(['inspect_images', { ids: [3, 4, 5, 6, 7, 8, 9, 10] }]),
    text(
      JSON.stringify(
        Array.from({ length: 8 }, (_, idx) => ({
          id: idx + 1,
          description: idx < 4 ? '类似校服' : '类似常服',
        })),
      ),
    ),
    calls(
      ['propose_category', { ids: [3, 4, 5, 6], value: '校服' }],
      ['propose_category', { ids: [7, 8, 9, 10], value: '常服' }],
    ),
    text('已完成多轮看图并提交 8 条分类提案。'),
  )

  const runId = randomUUID()
  const { events, proposal, changes } = await run({
    runId,
    scope: scopeIds,
    fingerprint: categorized.fingerprint,
    revision: categorized.meta.revision,
    sendImages: true,
    visionVerifiedAt,
  })
  assert.ok(proposal)
  assert.equal(changes.length, 8)
  assert.ok(events.some((e) => e.type === 'tool' && e.name === 'inspect_images'))
  // vision_requests row accumulates across batches (2 + 8 = 10)
  const vr = db
    .prepare('SELECT image_count FROM vision_requests WHERE run=?')
    .get(runId)
  assert.equal(vr.image_count, 10)
  // Ensure no raw path or sample_id UUID leaked into any chat request
  const sentJson = JSON.stringify(requests)
  for (const s of categorized.meta.samples) {
    assert.ok(!sentJson.includes(s.sample_id))
    assert.ok(!sentJson.includes(s.path))
  }
  const applied = await approve(db, proposal)
  assert.equal(
    applied.meta.samples.filter((s) => s.category === '校服').length,
    5,
  )
  assert.equal(
    applied.meta.samples.filter((s) => s.category === '常服').length,
    5,
  )
})
