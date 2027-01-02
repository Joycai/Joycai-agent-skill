import assert from 'node:assert/strict'
import test from 'node:test'
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect } from '../server/storage/db.ts'
import {
  markVerified,
  providerAction,
  resolveModel,
} from '../server/providers.ts'
import {
  handleOpenFailure,
  openChosenRoot,
  rememberRepair,
  templateInitWorkspace,
} from '../server/project/repair.ts'
import {
  sanitizeAndValidateWorkspaceInitPlan,
  inspectWorkspaceDirectory,
} from '../server/project/workspace-init.ts'
import {
  applyWorkspaceInitTask,
  cancelAiTask,
  getAiTask,
  listAiTasks,
  startWorkspaceInitTask,
} from '../server/agent/task-manager.ts'
import { clearRuntimeStore } from '../server/core/runtime-store.ts'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=',
  'base64',
)

const endpoint = 'http://127.0.0.1:1234/v1/chat/completions'
const model = 'fake-init'

function makeSse(text, delayMs = 10, signal) {
  const encoder = new TextEncoder()
  return new Response(
    new ReadableStream({
      async start(controller) {
        if (signal?.aborted) {
          controller.error(new DOMException('Aborted', 'AbortError'))
          return
        }
        await new Promise((r) => setTimeout(r, delayMs))
        if (signal?.aborted) {
          controller.error(new DOMException('Aborted', 'AbortError'))
          return
        }
        controller.enqueue(
          encoder.encode(
            'data: ' +
              JSON.stringify({
                choices: [{ index: 0, delta: { content: text }, finish_reason: null }],
              }) +
              '\n\n',
          ),
        )
        controller.enqueue(
          encoder.encode(
            'data: ' +
              JSON.stringify({
                choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
                usage: { total_tokens: 33 },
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

async function waitForTask(db, taskId, expected, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const task = getAiTask(db, taskId)
    if (task && expected.includes(task.status)) return task
    await new Promise((r) => setTimeout(r, 30))
  }
  throw new Error(
    `Timed out waiting for task ${taskId} to reach ${expected.join('/')}; last=${getAiTask(db, taskId)?.status}`,
  )
}

async function setupVerifiedProvider(db) {
  const p = await providerAction(db, {
    op: 'saveProvider',
    endpoint,
    name: '测试初始化线路',
    auth: 'none',
  })
  const m = await providerAction(db, {
    op: 'saveModel',
    providerId: p.providers[0].id,
    model,
    name: model,
    maxTokens: 2048,
  })
  const modelId = m.models[0].id
  markVerified(db, modelId, (await resolveModel(db, modelId, true)).stamp)
  const verifiedAt = (await providerAction(db, { op: 'list' })).models[0]
    .verifiedAt
  return { modelId, verifiedAt }
}

test('openChosenRoot detects old skill directory without .studio and returns needsInit summary', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'framebase-init-detect-'))
  const prevDataDir = process.env.FRAMEBASE_DATA_DIR
  process.env.FRAMEBASE_DATA_DIR = join(dir, 'db')
  const root = await realpath(dir)
  const legacy = join(root, 'legacy-skill-dir')
  await mkdir(join(legacy, 'references'), { recursive: true })
  await mkdir(join(legacy, 'edits'), { recursive: true })
  await mkdir(join(legacy, 'generations'), { recursive: true })
  await writeFile(join(legacy, 'references/INDEX.md'), '# 旧索引\n')
  await writeFile(join(legacy, 'edits/a.png'), PNG)
  await writeFile(join(legacy, 'generations/b.png'), PNG)

  const db = connect()
  t.after(async () => {
    clearRuntimeStore()
    db.close()
    await rm(dir, { recursive: true, force: true })
    if (prevDataDir === undefined) delete process.env.FRAMEBASE_DATA_DIR
    else process.env.FRAMEBASE_DATA_DIR = prevDataDir
  })

  await assert.rejects(
    () => openChosenRoot(db, legacy),
    (err) => {
      assert.equal(err.status, 422)
      assert.equal(err.extra?.needsInit, true)
      assert.equal(err.extra?.initReason, 'missing_studio')
      assert.ok(err.extra?.repairToken)
      assert.equal(err.extra?.folder, 'legacy-skill-dir')
      const summary = err.extra?.workspaceSummary
      assert.ok(summary.missingFiles.includes('.studio/project.json'))
      assert.ok(summary.existingDirs.includes('edits'))
      assert.ok(summary.existingDirs.includes('generations'))
      assert.equal(summary.imageCount, 2)
      assert.equal(summary.hasIndexMd, true)
      return true
    },
  )
})

test('templateInitWorkspace initializes legacy dir, preserves custom AGENTS.md & INDEX.md, and opens snapshot', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'framebase-init-tpl-'))
  const prevDataDir = process.env.FRAMEBASE_DATA_DIR
  process.env.FRAMEBASE_DATA_DIR = join(dir, 'db')
  const root = await realpath(dir)
  const legacy = join(root, 'my-legacy')
  await mkdir(join(legacy, 'references'), { recursive: true })
  await mkdir(join(legacy, 'edits'), { recursive: true })
  await mkdir(join(legacy, 'generations'), { recursive: true })
  await writeFile(join(legacy, 'AGENTS.md'), '# Custom Project Rules\n')
  await writeFile(join(legacy, 'references/INDEX.md'), '# Keep My Index\n')
  await writeFile(join(legacy, 'edits/a.png'), PNG)
  await writeFile(join(legacy, 'generations/b.png'), PNG)

  const db = connect()
  t.after(async () => {
    clearRuntimeStore()
    db.close()
    await rm(dir, { recursive: true, force: true })
    if (prevDataDir === undefined) delete process.env.FRAMEBASE_DATA_DIR
    else process.env.FRAMEBASE_DATA_DIR = prevDataDir
  })

  const repairToken = rememberRepair(legacy)
  const snapshot = await templateInitWorkspace(db, { repairToken })
  assert.equal(snapshot.initialized, true)
  assert.equal(snapshot.title, 'my-legacy')
  assert.equal(snapshot.inventory.length, 2)

  assert.equal(
    await readFile(join(legacy, 'AGENTS.md'), 'utf8'),
    '# Custom Project Rules\n',
  )
  assert.equal(
    await readFile(join(legacy, 'references/INDEX.md'), 'utf8'),
    '# Keep My Index\n',
  )
  assert.ok((await lstat(join(legacy, 'REFERENCE_WORKSPACE.md'))).isFile())
  assert.ok((await lstat(join(legacy, 'dashboard/index.html'))).isFile())

  const projectJson = JSON.parse(
    await readFile(join(legacy, '.studio/project.json'), 'utf8'),
  )
  assert.ok(projectJson.scan_roots.includes('edits'))
  assert.ok(projectJson.scan_roots.includes('generations'))
})

test('startWorkspaceInitTask retries once on invalid JSON/schema, previews, backs up, and applies categories', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'framebase-init-ai-'))
  const prevDataDir = process.env.FRAMEBASE_DATA_DIR
  process.env.FRAMEBASE_DATA_DIR = join(dir, 'db')
  const root = await realpath(dir)
  const projectDir = join(root, 'ai-legacy')
  await mkdir(join(projectDir, '.studio'), { recursive: true })
  await mkdir(join(projectDir, 'references'), { recursive: true })
  await mkdir(join(projectDir, 'edits'), { recursive: true })
  await writeFile(join(projectDir, '.studio/project.json'), '{broken json')
  await writeFile(join(projectDir, 'references/ref1.png'), PNG)
  await writeFile(join(projectDir, 'edits/edit1.png'), PNG)

  const db = connect()
  t.after(async () => {
    clearRuntimeStore()
    db.close()
    await rm(dir, { recursive: true, force: true })
    if (prevDataDir === undefined) delete process.env.FRAMEBASE_DATA_DIR
    else process.env.FRAMEBASE_DATA_DIR = prevDataDir
  })

  const { modelId, verifiedAt } = await setupVerifiedProvider(db)

  let calls = 0
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    calls++
    if (calls === 1) {
      // Invalid non-JSON reply to trigger 1-shot self-repair retry; delay slightly
      // so the concurrent duplicate-start assertion observes the running task reliably.
      await new Promise((r) => setTimeout(r, 80))
      return makeSse('not valid json at all', 15, init.signal)
    }
    const validReply = JSON.stringify({
      summary: '已修复损坏的 project.json 并建立初始分类',
      project: {
        schema_version: 1,
        title: 'AI 修复项目',
        references: [
          {
            id: 'R001',
            title: '角色主参考',
            path: 'references/ref1.png',
            status: 'provisional',
            scope: '正面设定',
            source: '旧目录迁移',
          },
        ],
        tasks: [],
        retained: [],
        scan_roots: ['references', 'edits'],
      },
      sample_categories: ['角色参考', '修图记录'],
      sample_assignments: [
        { path: 'references/ref1.png', category: '角色参考' },
        { path: 'edits/edit1.png', category: '修图记录' },
      ],
      index_markdown: '# AI 生成参考索引\n\n- R001: references/ref1.png\n',
      notes: ['部分历史来源待核实'],
    })
    return makeSse(validReply, 15, init.signal)
  })

  const repairToken = rememberRepair(projectDir)
  const task = await startWorkspaceInitTask(db, {
    repairToken,
    modelId,
    model,
    endpoint,
    verifiedAt,
  })
  assert.equal(task.kind, 'workspace_init')
  assert.equal(task.status, 'running')

  // Duplicate concurrent start should be rejected with 409
  await assert.rejects(
    () =>
      startWorkspaceInitTask(db, {
        repairToken,
        modelId,
        model,
        endpoint,
        verifiedAt,
      }),
    (err) => err?.status === 409,
  )

  const reviewTask = await waitForTask(db, task.taskId, ['needs_review'])
  assert.equal(calls, 2)
  assert.equal(reviewTask.result?.preview.title, 'AI 修复项目')
  assert.equal(reviewTask.result?.preview.referenceCount, 1)
  assert.equal(reviewTask.result?.preview.categoryCount, 2)
  assert.ok(
    reviewTask.result?.preview.files.some(
      (f) => f.path === '.studio/project.json' && f.action === 'backup_and_update',
    ),
  )

  // Wrong planDigest must fail with 409
  await assert.rejects(
    () => applyWorkspaceInitTask(db, task.taskId, 'wrong-digest'),
    (err) => err?.status === 409,
  )

  const snapshot = await applyWorkspaceInitTask(
    db,
    task.taskId,
    reviewTask.result.preview.planDigest,
  )
  assert.equal(snapshot.title, 'AI 修复项目')
  assert.equal(snapshot.initialized, true)
  assert.ok(snapshot.meta.categories.includes('角色参考'))
  assert.ok(snapshot.meta.categories.includes('修图记录'))

  const backups = await readdir(join(projectDir, '.studio/backups'))
  assert.ok(backups.some((name) => name.includes('project.json')))
  assert.equal(
    await readFile(join(projectDir, 'references/INDEX.md'), 'utf8'),
    '# AI 生成参考索引\n\n- R001: references/ref1.png\n',
  )
  assert.equal(getAiTask(db, task.taskId)?.status, 'completed')
  assert.equal(listAiTasks(db).activeCount, 0)
})

test('cancelAiTask aborts a running workspace_init task cleanly', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'framebase-init-cancel-'))
  const prevDataDir = process.env.FRAMEBASE_DATA_DIR
  process.env.FRAMEBASE_DATA_DIR = join(dir, 'db')
  const root = await realpath(dir)
  const projectDir = join(root, 'cancel-dir')
  await mkdir(projectDir, { recursive: true })

  const db = connect()
  t.after(async () => {
    clearRuntimeStore()
    db.close()
    await rm(dir, { recursive: true, force: true })
    if (prevDataDir === undefined) delete process.env.FRAMEBASE_DATA_DIR
    else process.env.FRAMEBASE_DATA_DIR = prevDataDir
  })

  const { modelId, verifiedAt } = await setupVerifiedProvider(db)
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    return new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        reject(new DOMException('Aborted', 'AbortError'))
      })
    })
  })

  const repairToken = rememberRepair(projectDir)
  const task = await startWorkspaceInitTask(db, {
    repairToken,
    modelId,
    model,
    endpoint,
    verifiedAt,
  })
  const cancelled = await cancelAiTask(db, task.taskId)
  assert.equal(cancelled.cancelled, true)
  assert.equal(getAiTask(db, task.taskId)?.status, 'cancelled')
})

test('security checks: symlink .studio, missing dir, and path traversal sanitization', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'framebase-init-sec-'))
  const prevDataDir = process.env.FRAMEBASE_DATA_DIR
  process.env.FRAMEBASE_DATA_DIR = join(dir, 'db')
  const root = await realpath(dir)
  const outside = join(root, 'outside')
  const proj = join(root, 'proj')
  await mkdir(outside, { recursive: true })
  await mkdir(proj, { recursive: true })
  await writeFile(join(proj, 'ok.png'), PNG)
  await symlink(outside, join(proj, '.studio'))

  const db = connect()
  t.after(async () => {
    clearRuntimeStore()
    db.close()
    await rm(dir, { recursive: true, force: true })
    if (prevDataDir === undefined) delete process.env.FRAMEBASE_DATA_DIR
    else process.env.FRAMEBASE_DATA_DIR = prevDataDir
  })

  // Symlink .studio must be rejected with 422
  await assert.rejects(
    () => inspectWorkspaceDirectory(proj),
    (err) => err?.status === 422,
  )

  // Missing directory must return 404 (not needsInit)
  await assert.rejects(
    () => openChosenRoot(db, join(root, 'does-not-exist')),
    (err) => err?.status === 404,
  )

  // handleOpenFailure for missing dir also returns 404
  const fakeId = 'sync:missing-dir-test'
  db.prepare(
    'INSERT INTO projects(id,root,title,opened,project_id) VALUES(?,?,?,?,?)',
  ).run(fakeId, join(root, 'gone-dir'), 'Gone', Date.now(), null)
  await assert.rejects(
    () => handleOpenFailure(db, fakeId, Object.assign(new Error('ENOENT'), { code: 'ENOENT' })),
    (err) => err?.status === 404,
  )

  // Path traversal and reserved dirs from LLM must be stripped by sanitizer
  const cleanProj = join(root, 'clean-proj')
  await mkdir(cleanProj, { recursive: true })
  await writeFile(join(cleanProj, 'ok.png'), PNG)
  const summary = await inspectWorkspaceDirectory(cleanProj)
  const plan = await sanitizeAndValidateWorkspaceInitPlan(
    cleanProj,
    {
      summary: '安全测试',
      project: {
        schema_version: 1,
        title: 'Safe',
        references: [
          {
            id: 'BAD1',
            title: 'Traversal',
            path: '../secret.png',
            status: 'confirmed',
            scope: 'x',
          },
          {
            id: 'BAD2',
            title: 'Reserved',
            path: '.studio/project.json',
            status: 'confirmed',
            scope: 'x',
          },
        ],
        tasks: ['../evil/task.json'],
        retained: [],
        scan_roots: ['../outside', '.studio', 'dashboard', 'training'],
      },
    },
    summary,
  )
  assert.equal(plan.project.references.length, 0)
  assert.equal(plan.project.tasks.length, 0)
  assert.ok(!plan.project.scan_roots.includes('../outside'))
  assert.ok(!plan.project.scan_roots.includes('.studio'))
  assert.ok(!plan.project.scan_roots.includes('training'))
})
