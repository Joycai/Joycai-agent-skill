import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setup } from './fixture.mjs'
import {
  markVerified,
  providerAction,
  resolveModel,
} from '../server/providers.ts'
import {
  cancelAiTask,
  clearFinishedAiTasks,
  dismissAiTask,
  getAiTask,
  listAiTasks,
  markRunTaskResolved,
  startAssistantTask,
  startIndexUpdateTask,
} from '../server/agent/task-manager.ts'
import { clearRuntimeStore } from '../server/core/runtime-store.ts'
import { runMigrations } from '../server/storage/migrations.ts'

const endpoint = 'http://127.0.0.1:1234/v1/chat/completions'
const model = 'fake-bg'

async function createTaskFixture(t) {
  const f = await setup(t)
  const { db, id, root, sync } = f
  t.after(() => clearRuntimeStore())

  await mkdir(join(root, 'references'), { recursive: true })
  await writeFile(
    join(root, 'references/INDEX.md'),
    '# 参考索引\n\n- 现有分类记录\n',
  )
  await writeFile(
    join(root, '.studio/project.json'),
    JSON.stringify({
      schema_version: 1,
      title: 'AsyncTaskTest',
      references: [
        {
          id: 'R-INDEX',
          title: '总索引',
          path: 'references/INDEX.md',
          category: '参考索引',
          status: 'confirmed',
          scope: '全局',
          source: '项目维护',
          confirmation: '已确认',
        },
      ],
      tasks: [],
      retained: [],
      scan_roots: ['references', 'inputs'],
    }),
  )

  const state = await sync('initialize')
  const p = await providerAction(db, {
    op: 'saveProvider',
    endpoint,
    name: '测试线路',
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
  markVerified(db, modelId, (await resolveModel(db, modelId, true)).stamp)
  const verifiedAt = (await providerAction(db, { op: 'list' })).models[0]
    .verifiedAt

  return { ...f, state, modelId, verifiedAt }
}

function makeDelayedSseResponse(chunks, delayMs = 35, signal) {
  const encoder = new TextEncoder()
  return new Response(
    new ReadableStream({
      async start(controller) {
        for (const chunk of chunks) {
          if (signal?.aborted) {
            controller.error(new DOMException('Aborted', 'AbortError'))
            return
          }
          await new Promise((resolve) => setTimeout(resolve, delayMs))
          if (signal?.aborted) {
            controller.error(new DOMException('Aborted', 'AbortError'))
            return
          }
          controller.enqueue(
            encoder.encode(
              'data: ' +
                JSON.stringify({
                  choices: [
                    { index: 0, delta: { content: chunk }, finish_reason: null },
                  ],
                }) +
                '\n\n',
            ),
          )
        }
        controller.enqueue(
          encoder.encode(
            'data: ' +
              JSON.stringify({
                choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
                usage: { total_tokens: 42 },
              }) +
              '\n\ndata: [DONE]\n\n',
          ),
        )
        controller.close()
      },
    }),
    { headers: { 'Content-Type': 'text/event-stream' } },
  )
}

async function waitForTaskStatus(db, taskId, expected, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const task = getAiTask(db, taskId)
    if (task && expected.includes(task.status)) return task
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  const last = getAiTask(db, taskId)
  throw new Error(
    `Timed out waiting for task ${taskId} to reach ${expected.join('/')}; got ${last?.status}`,
  )
}

test('startIndexUpdateTask runs asynchronously, emits progress, prevents duplicates, and keeps draft for review', async (t) => {
  const f = await createTaskFixture(t)
  const jsonPayload = JSON.stringify({
    summary: '已同步最新样本分类结构',
    markdown: '# 参考索引\n\n- 更新后内容\n'.padEnd(200, '测'),
  })
  const part1 = jsonPayload.slice(0, 140)
  const part2 = jsonPayload.slice(140)

  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    return makeDelayedSseResponse([part1, part2], 60, init.signal)
  })

  const task = await startIndexUpdateTask(f.db, {
    id: f.id,
    path: 'references/INDEX.md',
    modelId: f.modelId,
    model,
    endpoint,
    verifiedAt: f.verifiedAt,
  })
  assert.equal(task.status, 'running')
  assert.equal(task.kind, 'index_update')
  assert.equal(task.docPath, 'references/INDEX.md')

  // Duplicate running update for the same doc must be rejected with 409
  await assert.rejects(
    () =>
      startIndexUpdateTask(f.db, {
        id: f.id,
        path: 'references/INDEX.md',
        modelId: f.modelId,
        model,
        endpoint,
        verifiedAt: f.verifiedAt,
      }),
    (err) => err?.status === 409,
  )

  const listWhileRunning = listAiTasks(f.db, f.id)
  assert.equal(listWhileRunning.activeCount, 1)
  assert.equal(listWhileRunning.reviewCount, 0)

  const finished = await waitForTaskStatus(f.db, task.taskId, ['needs_review'])
  assert.equal(finished.status, 'needs_review')
  assert.ok(finished.result?.content?.includes('更新后内容'))
  assert.equal(finished.result?.summary, '已同步最新样本分类结构')

  // List omits heavy content payload
  const listAfterDone = listAiTasks(f.db, f.id)
  assert.equal(listAfterDone.activeCount, 0)
  assert.equal(listAfterDone.reviewCount, 1)
  assert.equal(listAfterDone.tasks[0].hasResult, true)
  assert.equal(listAfterDone.tasks[0].result, undefined)

  // Marking applied moves needs_review -> completed
  const applied = await dismissAiTask(task.taskId, 'applied')
  assert.equal(applied.ok, true)
  const listAfterApply = listAiTasks(f.db, f.id)
  assert.equal(listAfterApply.reviewCount, 0)
  assert.equal(listAfterApply.tasks[0].status, 'completed')

  // clearFinished removes completed item
  const cleared = await clearFinishedAiTasks()
  assert.equal(cleared.cleared, 1)
  assert.equal(listAiTasks(f.db, f.id).tasks.length, 0)
})

test('cancelAiTask aborts a running index update task cleanly', async (t) => {
  const f = await createTaskFixture(t)
  let sawAbort = false
  let markFetchStarted
  const fetchStarted = new Promise((resolve) => {
    markFetchStarted = resolve
  })

  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    markFetchStarted()
    init.signal.addEventListener('abort', () => {
      sawAbort = true
    })
    return new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        reject(new DOMException('Aborted', 'AbortError'))
      })
    })
  })

  const task = await startIndexUpdateTask(f.db, {
    id: f.id,
    path: 'references/INDEX.md',
    modelId: f.modelId,
    model,
    endpoint,
    verifiedAt: f.verifiedAt,
  })
  assert.equal(listAiTasks(f.db, f.id).activeCount, 1)

  await fetchStarted
  const cancelled = await cancelAiTask(f.db, task.taskId)
  assert.equal(cancelled.cancelled, true)
  assert.equal(cancelled.task?.status, 'cancelled')
  assert.equal(listAiTasks(f.db, f.id).activeCount, 0)

  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.equal(sawAbort, true)
})

test('startAssistantTask runs detached, supports cancellation, and counts batch_jobs concurrently', async (t) => {
  const f = await createTaskFixture(t)
  runMigrations(f.db)

  // Seed a running batch_jobs row to verify unified activeCount
  f.db
    .prepare(
      `INSERT INTO batch_jobs(project,job,config,context,state,total,done,cached,owner,pid,heartbeat)
       VALUES(?,?,?,?,'running',10,3,0,'owner-1',?,?)`,
    )
    .run(
      f.id,
      'batch-test-job',
      JSON.stringify({ mode: 'category', model: 'fake-vision' }),
      'ctx-1',
      process.pid,
      Date.now(),
    )

  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    return makeDelayedSseResponse(['后台', '回复完成'], 40, init.signal)
  })

  const runId = randomUUID()
  const thread = randomUUID()
  const assistantTask = startAssistantTask(
    f.db,
    {
      id: f.id,
      thread,
      runId,
      modelId: f.modelId,
      model,
      endpoint,
      verifiedAt: f.verifiedAt,
      query: '总结当前样本情况',
      notes: false,
      scope: [f.state.meta.samples[0].sample_id],
      revision: f.state.meta.revision,
      fingerprint: f.state.fingerprint,
    },
    '测试线路 · fake-bg',
  )

  const list = listAiTasks(f.db, f.id)
  assert.equal(list.activeCount, 2)
  assert.ok(list.tasks.some((x) => x.kind === 'batch' && x.progress.current === 3))
  assert.ok(list.tasks.some((x) => x.taskId === assistantTask.taskId))

  const done = await waitForTaskStatus(f.db, assistantTask.taskId, ['completed'])
  assert.equal(done.result?.text, '后台回复完成')
  assert.equal(done.result?.tokens, 42)
  assert.equal(listAiTasks(f.db, f.id).activeCount, 1)

  // Test markRunTaskResolved on a needs_review assistant run
  const runId2 = randomUUID()
  const assistantTask2 = startAssistantTask(
    f.db,
    {
      id: f.id,
      thread: randomUUID(),
      runId: runId2,
      modelId: f.modelId,
      model,
      endpoint,
      verifiedAt: f.verifiedAt,
      query: '测试取消',
      notes: false,
      scope: [f.state.meta.samples[0].sample_id],
      revision: f.state.meta.revision,
      fingerprint: f.state.fingerprint,
    },
    '测试线路 · fake-bg',
  )
  markRunTaskResolved(runId2, 'cancelled')
  assert.equal(getAiTask(f.db, assistantTask2.taskId)?.status, 'cancelled')
})
