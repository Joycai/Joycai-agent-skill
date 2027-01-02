import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { visionLimit } from '../shared/agent.ts'
import { batchLimit, type BatchRequest, type BatchSummary, type BatchTarget, type BatchStart, type BatchReport, type BatchResult } from '../shared/batch.ts'
import type { Meta, Sample } from '../shared/library.ts'
import { batchProposal, safeFailure } from './agent/orchestrator.ts'
import { analyzeBatch, batchVersion } from './batch-model.ts'
import { providerAction, resolveModel } from './providers.ts'
import { connect, withTransaction as transaction } from './storage/db.ts'
import { runMigrations } from './storage/migrations.ts'
import { getRuntimeStore } from './core/runtime-store.ts'
import { inspectScope } from './project/media.ts'
import { SyncError } from './core/errors.ts'
import { toolRegistry } from './agent/tools/registry.ts'
import { prepareBatchImages } from './vision-images.ts'

type Config = Omit<BatchStart, 'op' | 'scope' | 'sendImages'>
type Job = BatchSummary & {
  context: string
  owner: string
  pid: number
  heartbeat: number
  started_at?: number | null
}
type Group = { sample: Sample; count: number }
const conflict = () =>
  new SyncError('任务状态已变化，请重新打开批量视觉。', 409)

function schema(db: DatabaseSync) {
  runMigrations(db)
}
function read(db: DatabaseSync, id: string): Job | null {
  const row = db.prepare('SELECT * FROM batch_jobs WHERE project=?').get(id)
  if (!row) return null
  const { config, project, error, ...fields } = row
  return { ...JSON.parse(String(config)), ...fields, ...(error && { error }) }
}
function summary(job: Job | null): BatchSummary | null {
  if (!job) return null
  const { context, owner, pid, heartbeat, started_at, ...publicJob } = job
  return publicJob
}
function target(t: BatchTarget): BatchTarget {
  const { modelId, endpoint, model, verifiedAt, visionVerifiedAt } = t
  return { modelId, endpoint, model, verifiedAt, visionVerifiedAt }
}
function validate(req: BatchStart): Config {
  const { id, scope, fingerprint, revision, mode, batchSize } = req
  if (
    !Array.isArray(scope) ||
    !scope.length ||
    scope.length > batchLimit ||
    new Set(scope).size !== scope.length ||
    !scope.every((s) => typeof s === 'string' && s.length > 0) ||
    typeof fingerprint !== 'string' ||
    !Number.isSafeInteger(revision) ||
    !Number.isInteger(batchSize) ||
    batchSize < 1 ||
    batchSize > visionLimit ||
    !['category', 'subcategory', 'decision', 'note', 'filter', 'describe'].includes(mode) ||
    typeof req.query !== 'string' ||
    !req.query.trim() ||
    req.query.length > 2000 ||
    !req.query.isWellFormed()
  )
    throw new SyncError('请检查任务范围、类型、每批张数和整理要求。')
  return {
    id,
    ...target(req),
    fingerprint,
    revision,
    mode,
    batchSize,
    query: req.query.trim(),
    ...(req.parentCategory ? { parentCategory: req.parentCategory } : {}),
    ...(req.knownCategories ? { knownCategories: req.knownCategories } : {}),
    ...(req.knownSubcategories
      ? { knownSubcategories: req.knownSubcategories }
      : {}),
  }
}
async function recipient(db: DatabaseSync, config: Config) {
  const {
    modelId,
    endpoint,
    model,
    verifiedAt,
    visionVerifiedAt,
    mode,
    query,
  } = config
  const { route, stamp } = await resolveModel(db, modelId)
  const state = await providerAction(db, { op: 'list' })
  const m = state.models.find((m) => m.id === modelId)
  const effectiveVision =
    m?.visionVerifiedAt ?? (m?.supportsVision ? m.verifiedAt : null)
  if (
    !verifiedAt ||
    !visionVerifiedAt ||
    route.endpoint !== endpoint ||
    route.model !== model ||
    m?.verifiedAt !== verifiedAt ||
    effectiveVision !== visionVerifiedAt
  )
    throw new SyncError(
      '视觉线路或检测状态已变化，请核对接收方并重新创建任务。',
      409,
    )
  // Re-probing the same configuration does not invalidate old observations.
  // Editing a route, credential reference or model parameters rotates stamp.
  const context = createHash('sha256')
    .update(
      JSON.stringify([
        batchVersion,
        modelId,
        stamp,
        endpoint,
        model,
        mode,
        query,
        ...(config.parentCategory ? ['parent', config.parentCategory] : []),
        ...(config.knownCategories?.length ? ['cats', config.knownCategories] : []),
        ...(config.knownSubcategories ? ['subs', config.knownSubcategories] : []),
      ]),
    )
    .digest('hex')
  return { context, route, stamp }
}

function isJobProcessLost(pid: number, heartbeat: number): boolean {
  if (Date.now() - Number(heartbeat) > 45000) return true
  if (Number(pid) === process.pid) return false
  try {
    process.kill(Number(pid), 0)
    return false
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ESRCH'
  }
}

export function recoverStaleBatchJobs(db: DatabaseSync, projectId?: string) {
  const rows = (
    projectId
      ? db
          .prepare(
            "SELECT job, owner, pid, heartbeat, state FROM batch_jobs WHERE project=? AND state IN ('running','pausing')",
          )
          .all(projectId)
      : db
          .prepare(
            "SELECT job, owner, pid, heartbeat, state FROM batch_jobs WHERE state IN ('running','pausing')",
          )
          .all()
  ) as Array<{
    job: string
    owner: string
    pid: number
    heartbeat: number
    state: string
  }>
  for (const row of rows) {
    if (!isJobProcessLost(row.pid, row.heartbeat)) continue
    db.prepare(
      `UPDATE batch_jobs SET state='paused',error=?,owner=''
       WHERE job=? AND owner=? AND heartbeat=? AND state IN ('running','pausing')`,
    ).run(
      '服务中断，已保留完成的结果。未完成的请求可能已计费。',
      row.job,
      row.owner,
      row.heartbeat,
    )
  }
}

// A worker owns a separate connection for its whole lifetime. HTTP disconnects
// do not restart it. A new process must wait for explicit consent to resume.
function recover(db: DatabaseSync, current: Job) {
  if (!['running', 'pausing'].includes(current.state)) return current
  if (!isJobProcessLost(current.pid, current.heartbeat)) return current
  db.prepare(
    `UPDATE batch_jobs SET state='paused',error=?,owner=''
    WHERE job=? AND owner=? AND heartbeat=? AND state IN ('running','pausing')`,
  ).run(
    '服务中断，已保留完成的结果。未完成的请求可能已计费。',
    current.job,
    current.owner,
    current.heartbeat,
  )
  return read(db, current.id)
}

function manifest(db: DatabaseSync, job: Job) {
  return db
    .prepare(
      `SELECT i.sample,i.sha,c.result FROM batch_items i
    LEFT JOIN batch_cache c ON c.project=? AND c.context=? AND c.sha=i.sha
    WHERE i.job=? ORDER BY i.ordinal`,
    )
    .all(job.id, job.context, job.job)
}
function plan(db: DatabaseSync, job: Job, scope: Sample[]) {
  const pending = new Map<string, Group>()
  const items = manifest(db, job)
  if (items.length !== job.total || scope.length !== items.length)
    throw conflict()
  let hits = 0
  items.forEach(({ sample, sha, result }, i) => {
    if (scope[i].sample_id !== sample || scope[i].content_sha256 !== sha)
      throw conflict()
    if (result) {
      hits++
      return
    }
    const group = pending.get(String(sha))
    if (group) group.count++
    else pending.set(String(sha), { sample: scope[i], count: 1 })
  })
  return { hits, groups: [...pending.values()] }
}

async function execute(db: DatabaseSync, job: Job, groups: Group[]) {
  const { id, owner, context, mode, query, batchSize, fingerprint, revision } =
    job
  const beat = db.prepare(
    `UPDATE batch_jobs SET heartbeat=? WHERE owner=? AND job=? AND state IN ('running','pausing')`,
  )
  const timer = setInterval(() => {
    try {
      beat.run(Date.now(), owner, job.job)
    } catch {
      /* ownership is checked before dispatch and commit */
    }
  }, 5000).unref()
  const runKey = `batch:${job.job}`
  const shutdownController = new AbortController()
  getRuntimeStore().activeRuns.set(runKey, shutdownController)
  try {
    const store = db.prepare(
      'INSERT INTO batch_cache VALUES(?,?,?,?,?) ON CONFLICT(project,context,sha) DO UPDATE SET result=excluded.result, created=excluded.created',
    )
    let cachedRecipient: Awaited<ReturnType<typeof recipient>> | undefined
    for (let n = 0; n < groups.length; n += batchSize) {
      const batch = groups.slice(n, n + batchSize)
      const signal = AbortSignal.any([
        shutdownController.signal,
        AbortSignal.timeout(90000),
      ])
      const images = await prepareBatchImages(
        db,
        id,
        fingerprint,
        revision,
        batch.map((g) => g.sample),
        signal,
      )
      const currentStampRow = db
        .prepare('SELECT stamp, verifiedAt, visionVerifiedAt, supportsVision FROM models WHERE id=?')
        .get(job.modelId) as
        | {
            stamp?: string
            verifiedAt?: number | null
            visionVerifiedAt?: number | null
            supportsVision?: number
          }
        | undefined
      const effectiveVision =
        currentStampRow?.visionVerifiedAt ??
        (currentStampRow?.supportsVision ? currentStampRow?.verifiedAt : null)
      if (
        !cachedRecipient ||
        !currentStampRow ||
        currentStampRow.stamp !== cachedRecipient.stamp ||
        currentStampRow.verifiedAt !== job.verifiedAt ||
        effectiveVision !== job.visionVerifiedAt
      ) {
        const next = await recipient(db, job)
        if (next.context !== context) throw conflict()
        cachedRecipient = next
      }
      const next = cachedRecipient
      signal.throwIfAborted()
      // Serialize pause with dispatch. Do not interrupt or silently replay an
      // already billed request. Only a complete reply can advance the checkpoint.
      const sent = db
        .prepare(
          `UPDATE batch_jobs SET calls=calls+1 WHERE job=? AND owner=? AND state='running'`,
        )
        .run(job.job, owner)
      if (!sent.changes) {
        db.prepare(
          "UPDATE batch_jobs SET state='paused' WHERE job=? AND owner=? AND state='pausing'",
        ).run(job.job, owner)
        return
      }
      const hints =
        job.knownCategories || job.knownSubcategories || job.parentCategory
          ? {
              categories: job.knownCategories,
              subcategories: job.knownSubcategories,
              parentCategory: job.parentCategory,
            }
          : undefined
      const { results, usage } = await analyzeBatch(
        next.route,
        mode,
        query,
        images,
        signal,
        hints,
      )
      const done = batch.reduce((sum, g) => sum + g.count, 0)
      const tokens =
        usage.total_tokens ||
        (usage.prompt_tokens || 0) + (usage.completion_tokens || 0)
      const state = transaction(db, () => {
        const updated = db
          .prepare(
            `UPDATE batch_jobs SET done=done+?,cached=cached+?,tokens=tokens+?,
          state=CASE WHEN done+?=total THEN 'completed' WHEN state='pausing' THEN 'paused' ELSE 'running' END
          WHERE job=? AND owner=? AND state IN ('running','pausing') RETURNING state`,
          )
          .get(done, done - batch.length, tokens, done, job.job, owner)
        if (!updated) throw conflict()
        for (const [i, g] of batch.entries())
          store.run(
            id,
            context,
            g.sample.content_sha256!,
            JSON.stringify(results[i]),
            Date.now(),
          )
        return updated.state
      })
      if (state !== 'running') return
    }
  } catch (e) {
    const updated = db
      .prepare(
        `UPDATE batch_jobs SET state=CASE WHEN state='pausing' THEN 'paused' ELSE 'failed' END,error=? WHERE job=? AND owner=? AND state IN ('running','pausing')`,
      )
      .run(safeFailure(e), job.job, owner)
    void updated
  } finally {
    if (getRuntimeStore().activeRuns.get(runKey) === shutdownController) {
      getRuntimeStore().activeRuns.delete(runKey)
    }
    clearInterval(timer)
    db.close()
  }
}

async function launch(
  req: Extract<BatchRequest, { op: 'start' | 'resume' }>,
  previous: Job | null,
) {
  if (req.sendImages !== true || typeof req.modelId !== 'string')
    throw new SyncError('请明确授权本次任务的图片发送范围。')
  if (req.op === 'start' && previous && previous.state !== 'completed')
    throw conflict()
  if (
    req.op === 'resume' &&
    (!previous ||
      !['paused', 'failed'].includes(previous.state) ||
      JSON.stringify(target(req)) !== JSON.stringify(target(previous)))
  )
    throw conflict()
  const config = req.op === 'start' ? validate(req) : previous!
  const size = req.batchSize === undefined ? config.batchSize : req.batchSize
  if (!Number.isInteger(size) || size < 1 || size > visionLimit)
    throw new SyncError('每批张数超出范围。')
  const { id, fingerprint, revision } = config
  const db = connect()
  let launched = false
  try {
    const ids =
      req.op === 'start'
        ? req.scope
        : db
            .prepare(
              'SELECT sample FROM batch_items WHERE job=? ORDER BY ordinal',
            )
            .all(req.job)
            .map((row) => String(row.sample))
    const { scope } = await inspectScope(db, id, fingerprint, revision, ids)
    if (scope.some((s) => !s.content_sha256))
      throw new SyncError(
        '选取范围有缺图或缺少内容指纹，请重新同步或缩小范围。',
      )
    const { context } = await recipient(db, config)
    const owner = randomUUID()
    const { current, groups } = transaction(db, () => {
      const old = read(db, id)
      if (
        old?.job !== previous?.job ||
        old?.state !== previous?.state ||
        old?.owner !== previous?.owner
      )
        throw conflict()
      if (req.op === 'start') {
        if (old) discard(db, old)
        const job = randomUUID()
        const startedAt = Date.now()
        db.prepare(
          `INSERT INTO batch_jobs(project,job,config,context,state,total,done,cached,owner,pid,heartbeat,started_at)
          VALUES(?,?,?,?,'running',?,0,0,?,?,?,?)`,
        ).run(
          id,
          job,
          JSON.stringify(config),
          context,
          scope.length,
          owner,
          process.pid,
          startedAt,
          startedAt,
        )
        const put = db.prepare('INSERT INTO batch_items VALUES(?,?,?,?)')
        scope.forEach((s, i) =>
          put.run(job, i, s.sample_id!, s.content_sha256!),
        )
      } else {
        if (old?.context !== context)
          throw new SyncError('模型参数或分析版本已变化，请新建任务。', 409)
        const resumedAt = Date.now()
        db.prepare(
          `UPDATE batch_jobs SET owner=?,pid=?,heartbeat=?,started_at=COALESCE(started_at,?),error=NULL,state='running',
            config=json_set(config,'$.batchSize',?) WHERE job=?`,
        ).run(owner, process.pid, resumedAt, resumedAt, size, req.job)
      }
      const job = read(db, id)!
      const { hits, groups } = plan(db, job, scope)
      if (hits < job.done) throw conflict()
      db.prepare(
        `UPDATE batch_jobs SET cached=cached+?-done,done=?,state=? WHERE project=?`,
      ).run(hits, hits, groups.length ? 'running' : 'completed', id)
      return { current: read(db, id)!, groups }
    })
    if (groups.length) {
      launched = true
      void execute(db, current, groups).catch(() =>
        console.error('批量视觉任务中断，需重新打开任务以核对进度。'),
      )
    }
    return summary(current)
  } finally {
    if (!launched) db.close()
  }
}

function discard(db: DatabaseSync, current: Job) {
  if (
    !db
      .prepare(
        "DELETE FROM batch_jobs WHERE job=? AND state IN ('completed','paused','failed')",
      )
      .run(current.job).changes
  )
    throw conflict()
  batchProposal(db, current.job, current.id)
}

function report(db: DatabaseSync, current: Job): BatchReport {
  const { id, job, fingerprint, revision, mode } = current
  const active = read(db, id)
  if (active?.job !== job || active.state !== 'completed') throw conflict()
  const rows = manifest(db, current).map(({ sample, result }) => {
    if (!result) throw conflict()
    const row: BatchResult = JSON.parse(String(result))
    return { ...row, sampleId: String(sample) }
  })
  if (rows.length !== current.total) throw conflict()
  const cached = db
    .prepare('SELECT cached FROM projects WHERE id=? AND fingerprint=?')
    .get(id, fingerprint)
  const meta: Meta | undefined =
    cached?.cached && JSON.parse(String(cached.cached)).meta
  if (!meta || meta.revision !== revision)
    return { rows, changes: [], changedIds: [], ...batchProposal(db, job, id) }
  const byId = new Map(meta.samples.map((s) => [s.sample_id, s]))
  const scope = rows.map((row) => row.sampleId)
  const scopeSamples = scope.map((key) => {
    const sample = byId.get(key)
    if (!sample) throw conflict()
    return sample
  })
  const tools = toolRegistry(scopeSamples, false)
  if (mode === 'category' || mode === 'note' || mode === 'decision')
    rows.forEach((row, i) => {
      const value = row[mode]
      if (value !== undefined)
        tools.execute(
          'propose_' + mode,
          JSON.stringify({ ids: [i + 1], value }),
        )
    })
  else if (mode === 'subcategory')
    rows.forEach((row, i) => {
      const value = row.subcategory
      if (value !== undefined && scopeSamples[i].category)
        tools.execute(
          'propose_subcategory',
          JSON.stringify({ ids: [i + 1], value }),
        )
    })
  const changes = tools.changes()
  const edited = new Set(changes.map((change) => change.path))
  return {
    rows,
    changes,
    changedIds: scope.filter((key) => edited.has(byId.get(key)!.path)),
    ...batchProposal(db, job, id, { ...current, scope, changes }),
  }
}

export async function batchAction(db: DatabaseSync, req: BatchRequest) {
  if (!req || typeof req.id !== 'string')
    throw new SyncError('批量任务参数无效。', 400)
  schema(db)
  const existing = read(db, req.id)
  const current = existing && recover(db, existing)
  if (req.op === 'status') return summary(current)
  if (req.op === 'start') return launch(req, current)
  if (!current || current.job !== req.job) throw conflict()
  switch (req.op) {
    case 'resume':
      return launch(req, current)
    case 'pause':
      db.prepare(
        "UPDATE batch_jobs SET state='pausing' WHERE job=? AND state='running'",
      ).run(req.job)
      return summary(read(db, req.id))
    case 'discard':
      transaction(db, () => discard(db, current))
      return summary({ ...current, state: 'discarded' })
    case 'report':
      return transaction(db, () => report(db, current))
    default:
      throw new SyncError('未知的批量操作。', 400)
  }
}
