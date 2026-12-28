import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { copyFile, readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import sharp from 'sharp'
import { setup, invoke, publish } from './fixture.mjs'
import { connect } from '../server/storage/db.ts'
import { batchAction } from '../server/batch.ts'
import { approve } from '../server/agent/orchestrator.ts'
import {
  providerAction,
  markVerified,
  recordVisionProbe,
  resolveModel,
} from '../server/providers.ts'

const endpoint = 'http://127.0.0.1:1234/v1/chat/completions'
async function picture(root, n, color = n) {
  await sharp({
    create: {
      width: 12,
      height: 12,
      channels: 3,
      background: { r: 0, g: color, b: 88 },
    },
  })
    .png()
    .toFile(join(root, 'inputs', n + '.png'))
}
async function fixture(t, n = 5, total = n) {
  const f = await setup(t)
  const { db, root, id } = f
  for (let i = 1; i < n; i++) await picture(root, i)
  for (let i = n; i < total; i += 50) {
    await Promise.all(
      Array.from({ length: Math.min(50, total - i) }, (_, k) =>
        copyFile(
          join(root, 'inputs/a.png'),
          join(root, 'inputs', String(i + k) + '.png'),
        ),
      ),
    )
  }
  const state = await f.sync('initialize')
  const p = await providerAction(db, {
    op: 'saveProvider',
    name: 'only local',
    auth: 'none',
    endpoint,
  })
  const model = 'test'
  const params = {
    op: 'saveModel',
    providerId: p.providers[0].id,
    name: model,
    model,
    maxTokens: 1024,
  }
  const modelId = (await providerAction(db, params)).models[0].id
  async function verify() {
    const { stamp } = await resolveModel(db, modelId, true)
    markVerified(db, modelId, stamp)
    recordVisionProbe(db, modelId, stamp, true)
    const { verifiedAt, visionVerifiedAt } = (
      await providerAction(db, { op: 'list' })
    ).models[0]
    return {
      id,
      modelId,
      endpoint,
      model,
      verifiedAt,
      visionVerifiedAt,
      sendImages: true,
    }
  }
  const target = await verify()
  const scope = state.meta.samples.map((s) => s.sample_id)
  const start = {
    op: 'start',
    ...target,
    scope,
    batchSize: 2,
    mode: 'category',
    query: '按颜色分类',
    fingerprint: state.fingerprint,
    revision: state.meta.revision,
  }
  const requests = []
  let reply
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const { messages, tools } = JSON.parse(init.body)
    const images = messages.at(-1).content.filter((p) => p.type === 'image_url')
    const raw = JSON.stringify(messages)
    requests.push(images.length)
    assert.equal(String(url), endpoint)
    assert.equal(tools, undefined)
    assert(
      !raw.includes('inputs/') &&
        !raw.includes(root) &&
        !raw.includes(scope[0]),
    )
    const content =
      (await reply?.(requests.length, images, messages)) ??
      JSON.stringify(
        images.map((_, i) => ({
          id: i + 1,
          description: '蓝绿色',
          category: '色彩',
        })),
      )
    return new Response(
      'data: ' +
        JSON.stringify({
          choices: [{ delta: { content }, finish_reason: 'stop' }],
          usage: { total_tokens: 42 },
        }) +
        '\n\ndata: [DONE]\n\n',
    )
  })
  const act = (op, job) => batchAction(db, { id, op, job })
  const launch = (extra = {}) => batchAction(db, { ...start, ...extra })
  const resume = (job, extra = {}) =>
    batchAction(db, { op: 'resume', ...target, job, ...extra })
  const wait = async (desired = 'completed') => {
    for (let i = 0; i < 500; i++) {
      const status = await act('status')
      if (!['running', 'pausing'].includes(status.state)) {
        assert.equal(status.state, desired, status.error)
        return status
      }
      await delay(10)
    }
    assert.fail('job timed out')
  }
  return {
    ...f,
    requests,
    launch,
    resume,
    act,
    wait,
    scope,
    verify,
    params,
    modelId,
    setReply: (fn) => (reply = fn),
  }
}
test('automatic batches, checkpoint totals, approval, reordering, changed content and stamp invalidate only affected keys', async (t) => {
  const {
    db,
    launch,
    requests,
    act,
    wait,
    scope,
    root,
    sync,
    verify,
    params,
    modelId,
  } = await fixture(t, 11)
  const { job } = await launch({ batchSize: 4 })
  const first = await wait()
  assert.deepEqual(requests, [4, 4, 3])
  assert.equal(first.done, 11)
  assert.equal(first.tokens, 126)
  assert.equal(first.cached, 0)
  assert(!('owner' in first))
  assert.equal(invoke(root, 'inspect').meta.samples[0].category, '')
  const report = await act('report', job)
  assert.equal(report.changes.length, 11)
  assert.deepEqual(
    report.rows.map((r) => r.sampleId),
    scope,
  )
  assert.deepEqual((await act('report', job)).proposal, report.proposal)
  db.prepare('UPDATE agent_runs SET expires=1 WHERE run=?').run(
    report.proposal.runId,
  )
  const renewed = await act('report', job)
  assert.notEqual(renewed.proposal.runId, report.proposal.runId)
  await assert.rejects(approve(db, report.proposal), { status: 409 })
  const saved = await approve(db, renewed.proposal)
  assert.equal(saved.meta.revision, first.revision + 1)
  assert(saved.meta.samples.every((s) => s.category === '色彩'))
  await publish(db, saved)
  assert(
    (await readFile(join(root, 'dashboard/index.html'), 'utf8')).includes(
      '色彩',
    ),
  )
  assert.equal((await act('report', job)).applied, true)
  const cached = await launch({
    revision: saved.meta.revision,
    fingerprint: saved.fingerprint,
    scope: scope.toReversed(),
  })
  assert.equal(cached.cached, 11)
  assert.equal(cached.calls, 0)
  const same = await act('report', cached.job)
  assert.equal(same.changes.length, 0)
  assert.deepEqual(
    same.rows.map((r) => r.sampleId),
    scope.toReversed(),
  )
  await picture(root, 1, 220)
  const next = await sync('refresh')
  const updated = {
    revision: next.meta.revision,
    fingerprint: next.fingerprint,
  }
  await launch(updated)
  assert.equal((await wait()).cached, 10)
  assert.deepEqual(requests, [4, 4, 3, 1])
  await providerAction(db, { ...params, id: modelId, maxTokens: 2048 })
  await launch({ ...updated, ...(await verify()), batchSize: 8 })
  assert.equal((await wait()).cached, 0)
  assert.deepEqual(requests, [4, 4, 3, 1, 8, 3])
  for (const table of ['batch_jobs', 'batch_cache', 'batch_items'])
    assert(
      !JSON.stringify(db.prepare('SELECT * FROM ' + table).all()).includes(
        'data:image',
      ),
    )
})
test('pause drains only the in-flight batch, reopen, enforce consent, reject duplicate resume and discard superseded proposals', async (t) => {
  const { db, id, launch, act, wait, resume, setReply, requests } =
    await fixture(t)
  const sent = Promise.withResolvers(),
    release = Promise.withResolvers()
  setReply(async () => {
    sent.resolve()
    await release.promise
  })
  const { job } = await launch()
  await sent.promise
  assert.equal((await act('pause', job)).state, 'pausing')
  await assert.rejects(act('report', job), { status: 409 })
  await assert.rejects(launch(), { status: 409 })
  release.resolve()
  const paused = await wait('paused')
  assert.equal(paused.done, 2)
  const reopened = connect()
  try {
    assert.deepEqual(await batchAction(reopened, { op: 'status', id }), paused)
  } finally {
    reopened.close()
  }
  await assert.rejects(resume(job, { sendImages: false }), /授权/)
  await assert.rejects(resume(job, { endpoint: 'wrong' }), { status: 409 })
  const attempts = await Promise.allSettled([resume(job), resume(job)])
  assert.equal(attempts.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal((await wait()).done, 5)
  assert.deepEqual(requests, [2, 2, 1])
  const { proposal } = await act('report', job)
  const replacement = await launch()
  assert.equal(replacement.calls, 0)
  await assert.rejects(approve(db, proposal), { status: 409 })
  const latest = await act('report', replacement.job)
  await act('discard', replacement.job)
  assert.equal(await act('status'), null)
  await assert.rejects(approve(db, latest.proposal), { status: 409 })
})
test('partial stream or malformed result never commits or retries a batch; crash recovery is opt-in', async (t) => {
  const { db, launch, act, resume, wait, setReply, requests } = await fixture(t)
  setReply((n) => (n === 2 ? '[{"id":1,"description":"bad"}]' : undefined))
  const { job } = await launch()
  const failed = await wait('failed')
  assert.equal(failed.done, 2)
  assert.equal(failed.calls, 2)
  assert.equal(db.prepare('SELECT count(*) n FROM batch_cache').get().n, 2)
  await assert.rejects(act('report', job), { status: 409 })
  db.prepare("UPDATE batch_jobs SET state='running',heartbeat=0").run()
  assert.equal((await act('status')).state, 'paused')
  assert.deepEqual(requests, [2, 2])
  await assert.rejects(resume(job, { batchSize: 9 }), /每批张数/)
  await resume(job, { batchSize: 1 })
  const complete = await wait()
  assert.equal(complete.batchSize, 1)
  assert.equal(complete.calls, 5)
  assert.equal(complete.cached, 0)
  assert.deepEqual(requests, [2, 2, 1, 1, 1])
})
test('deduplicate by digest, isolate mode/query, filter is read-only, reject stale project and invalid input', async (t) => {
  const { db, root, sync, scope, launch, act, wait, requests, setReply } =
    await fixture(t, 3)
  for (const invalid of [
    { scope: [] },
    { scope: [...scope, scope[0]] },
    { batchSize: 9 },
    { batchSize: 0 },
    { mode: 'bogus' },
    { query: ' ' },
    { sendImages: 1 },
    { visionVerifiedAt: null },
    { scope: ['outside'] },
  ]) {
    await assert.rejects(launch(invalid))
  }
  assert.equal(requests.length, 0)
  await copyFile(join(root, 'inputs/1.png'), join(root, 'inputs/2.png'))
  const next = await sync('refresh')
  const base = { revision: next.meta.revision, fingerprint: next.fingerprint }
  await launch(base)
  const complete = await wait()
  assert.equal(complete.cached, 1)
  assert.equal(complete.done, 3)
  assert.deepEqual(requests, [2])
  const { proposal } = await act('report', complete.job)
  await picture(root, 1, 211)
  await assert.rejects(approve(db, proposal), { status: 409 })
  await assert.rejects(launch(base), { status: 409 })
  await copyFile(join(root, 'inputs/2.png'), join(root, 'inputs/1.png'))
  const synced = await sync('refresh')
  setReply((_, images) =>
    JSON.stringify(
      images.map((_, i) => ({ id: i + 1, description: '蓝', match: true })),
    ),
  )
  const filter = {
    mode: 'filter',
    revision: synced.meta.revision,
    fingerprint: synced.fingerprint,
  }
  const { job } = await launch(filter)
  await wait()
  const report = await act('report', job)
  assert(!report.proposal && !report.changes.length)
  assert.deepEqual(
    report.rows.filter((r) => r.match).map((r) => r.sampleId),
    scope,
  )
  await launch({ ...filter, query: '另一种要求' })
  await wait()
  assert.deepEqual(requests, [2, 2, 2])
})

test('129 different sources pass the conversation limit, with a final singleton and no calls on repeat', async (t) => {
  const { launch, wait, requests, act, scope } = await fixture(t, 129)
  const { job } = await launch({ batchSize: 8 })
  const complete = await wait()
  assert.equal(complete.done, 129)
  assert.deepEqual(requests, [...Array(16).fill(8), 1])
  const report = await act('report', job)
  assert.deepEqual(
    report.rows.map((r) => r.sampleId),
    scope,
  )
  assert.equal(report.changes.length, 129)
  const cached = await launch({ batchSize: 1 })
  assert.equal(cached.cached, 129)
  assert.equal(cached.calls, 0)
  assert.equal(requests.length, 17)
})

test('subcategory mode forwards knownCategories/knownSubcategories/parentCategory hints in system prompt', async (t) => {
  const { db, id, sync, launch, act, wait, setReply, scope } = await fixture(t, 2)
  const initial = await sync('open')
  const seeded = await sync('apply', {
    operation_id: crypto.randomUUID(),
    base_revision: initial.meta.revision,
    fingerprint: initial.fingerprint,
    categories: ['角色'],
    subcategories: { 角色: ['主角', '配角'] },
    changes: initial.meta.samples.map((s) => ({
      path: s.path,
      patch: { category: '角色' },
    })),
  })
  const prompts = []
  setReply((_n, images, messages) => {
    prompts.push(messages[0].content)
    return JSON.stringify(
      images.map((_, i) => ({
        id: i + 1,
        description: '主角色立绘',
        subcategory: '主角',
      })),
    )
  })
  const { job } = await launch({
    mode: 'subcategory',
    scope,
    revision: seeded.meta.revision,
    fingerprint: seeded.fingerprint,
    parentCategory: '角色',
    knownCategories: ['角色', '场景'],
    knownSubcategories: { 角色: ['主角', '配角'] },
  })
  await wait()
  assert.equal(prompts.length, 1)
  assert.ok(prompts[0].includes('角色'))
  assert.ok(prompts[0].includes('主角'))
  assert.ok(prompts[0].includes('配角'))
  const report = await act('report', job)
  assert.equal(report.changes.length, 2)
  assert.ok(report.changes.every((c) => c.patch.subcategory === '主角'))
  const saved = await approve(db, report.proposal)
  assert.ok(saved.meta.samples.every((s) => s.subcategory === '主角'))
})

if (process.env.FRAMEBASE_TEST_LARGE === '1') {
  test('10,000 files with 17 distinct images including duplicates across batches', async (t) => {
    const { launch, wait, requests, act, scope } = await fixture(t, 17, 10000)
    const { job } = await launch({ batchSize: 8 })
    const complete = await wait()
    assert.equal(complete.done, 10000)
    assert.equal(complete.cached, 9983)
    assert.deepEqual(requests, [8, 8, 1])
    const report = await act('report', job)
    assert.equal(report.changes.length, 10000)
    assert.deepEqual(
      report.rows.map((r) => r.sampleId),
      scope,
    )
    const cached = await launch({ batchSize: 4 })
    assert.equal(cached.cached, 10000)
    assert.equal(cached.calls, 0)
  })
}
