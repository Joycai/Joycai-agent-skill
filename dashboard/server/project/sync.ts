import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import {
  cli,
  metrics,
  runDeleteCli,
  verify,
  type FileImport,
  type FileReplacement,
  type ImageImport,
  type Metrics,
  type Mutation,
  type Row,
  type Snapshot,
  type State,
} from '../bridge/python-cli.ts'
import { SyncError } from '../core/errors.ts'
import {
  getRebuilderWorker,
  getRuntimeStore,
  setRebuilderWorker,
} from '../core/runtime-store.ts'
import { connect, withTransaction } from '../storage/db.ts'
import { firstPage } from '../storage/browse.ts'
import { ensureCatalog } from '../storage/catalog.ts'
import * as queue from '../storage/rebuild.ts'
import { mediaId, updateSampleIndex } from '../storage/sample-index.ts'
import { checkpoint, saveUndo } from '../storage/undo.ts'
import type { CatalogQuery } from '../../shared/catalog.ts'
import type { CategoryOp } from '../../shared/library.ts'
import {
  getProjectRow,
  priorScan,
  readStoredState,
  staleBatch,
} from './media.ts'
import { observe, stamp, unobserve } from './watcher.ts'

export type { CategoryOp } from '../../shared/library.ts'
export type {
  FileImport,
  FileReplacement,
  ImageImport,
  Item,
  Mutation,
  Row,
  State,
} from '../bridge/python-cli.ts'

export function recents(db: DatabaseSync) {
  const pinned = db
    .prepare(
      'SELECT id,title,root AS folder,opened,pinned,pinned_at FROM projects WHERE pinned=1 ORDER BY COALESCE(pinned_at, opened) DESC, opened DESC',
    )
    .all() as Record<string, unknown>[]
  const unpinned = db
    .prepare(
      'SELECT id,title,root AS folder,opened,pinned,pinned_at FROM projects WHERE pinned=0 ORDER BY opened DESC LIMIT 10',
    )
    .all() as Record<string, unknown>[]
  return [...pinned, ...unpinned].map((r) => ({
    id: String(r.id),
    title: String(r.title),
    folder: String(r.folder),
    opened: Number(r.opened),
    pinned: Boolean(r.pinned),
    ...(r.pinned_at != null && { pinnedAt: Number(r.pinned_at) }),
  }))
}

export function pinProject(db: DatabaseSync, id: string, pinned: boolean) {
  const existing = db.prepare('SELECT id FROM projects WHERE id=?').get(id)
  if (!existing) throw new SyncError('项目记录不存在。', 404)
  const pinnedAt = pinned ? Date.now() : null
  db.prepare('UPDATE projects SET pinned=?, pinned_at=? WHERE id=?').run(
    Number(pinned),
    pinnedAt,
    id,
  )
  return {
    id,
    pinned,
    ...(pinnedAt !== null && { pinnedAt }),
    recents: recents(db),
  }
}

export async function removeProject(db: DatabaseSync, id: string) {
  const store = getRuntimeStore()
  const pending = store.edits
  const before = pending.get(id)
  const task = (async () => {
    await before?.catch(() => {})
    const removed = withTransaction(db, () => {
      const activeAgent = db
        .prepare(
          "SELECT 1 FROM agent_runs WHERE project=? AND state='running' LIMIT 1",
        )
        .get(id)
      const activeBatch = db
        .prepare(
          "SELECT 1 FROM batch_jobs WHERE project=? AND state='running' LIMIT 1",
        )
        .get(id)
      if (activeAgent || activeBatch) {
        throw new SyncError(
          '该项目有正在运行的 AI 或批量任务，请先取消后再移除记录。',
          409,
        )
      }
      const row = db
        .prepare('SELECT id, root FROM projects WHERE id=?')
        .get(id) as { id: string; root: string } | undefined
      if (!row) return null
      // operations and agent_runs reference projects(id) without ON DELETE CASCADE.
      db.prepare('DELETE FROM agent_runs WHERE project=?').run(id)
      db.prepare('DELETE FROM operations WHERE project=?').run(id)
      db.prepare('DELETE FROM projects WHERE id=?').run(id)
      return row
    })
    if (removed) {
      store.prompts.delete(id)
      unobserve(removed.root)
      for (const [key, entry] of store.uploads) {
        if (entry.project === id) {
          clearTimeout(entry.timer)
          store.uploads.delete(key)
        }
      }
      for (const [key, entry] of store.repairs) {
        if (entry.root === removed.root) {
          store.repairs.delete(key)
        }
      }
    }
    return {
      id,
      removed: Boolean(removed),
      recents: recents(db),
    }
  })()
  pending.set(id, task)
  try {
    return await task
  } finally {
    if (pending.get(id) === task) pending.delete(id)
  }
}

export async function register(db: DatabaseSync, path: string) {
  const root = await realpath(resolve(path))
  const prior = db.prepare('SELECT id FROM projects WHERE root=?').get(root)
  const row = prior && getProjectRow(db, String(prior.id))
  const stats = metrics()
  const loaded = await cli(root, 'inspect', stats, {
    prior: row ? priorScan(db, row) : undefined,
  })
  const { state } = loaded
  if (
    row?.project_id &&
    (!state.initialized || state.meta.project_id !== row.project_id)
  )
    throw new SyncError(
      '此路径已指向不同项目，先核对 .studio/meta.json 与备份。',
      409,
    )
  const id = row?.id ?? 'sync:' + randomUUID()
  db.prepare(
    'INSERT OR IGNORE INTO projects(id,root,title,opened,project_id) VALUES(?,?,?,?,?)',
  ).run(
    id,
    root,
    state.title,
    Date.now(),
    state.initialized ? state.meta.project_id : null,
  )
  const actual = db.prepare('SELECT id FROM projects WHERE root=?').get(root)!
  const registered = getProjectRow(db, String(actual.id))
  if (
    registered.project_id &&
    (!state.initialized || state.meta.project_id !== registered.project_id)
  )
    throw staleBatch()
  // The CAS baseline must predate inspection. Another process may have
  // registered and edited this root while our first scan was running.
  if (!loaded.unchanged)
    index(
      db,
      row ?? { ...registered, fingerprint: null },
      loaded,
      '',
      true,
      stats,
      true,
    )
  else
    db.prepare('UPDATE projects SET opened=? WHERE id=?').run(
      Date.now(),
      registered.id,
    )
  return registered.id
}

function index(
  db: DatabaseSync,
  row: Row,
  loaded: Snapshot,
  signature: string,
  opened: boolean,
  stats: Metrics,
  registering = false,
  entry?: ReturnType<typeof checkpoint>,
) {
  const projectPrompts = getRuntimeStore().prompts
  const { state, cache } = loaded
  const meta = state.meta
  const dirty = state.initialized && (state.needs_build || state.needs_sync)
  const prompts = new Map<string, string>()
  const projected = JSON.stringify({
    ...state,
    inventory: state.inventory.map(({ prompt, ...item }) => {
      if (prompt !== undefined) prompts.set(item.path, prompt)
      return item
    }),
  })
  db.exec('BEGIN IMMEDIATE')
  try {
    const current = getProjectRow(db, row.id)
    if (
      current.fingerprint !== row.fingerprint &&
      current.fingerprint !== state.fingerprint
    )
      throw new SyncError('项目已在另一窗口更新，请重新同步。', 409)
    // A background publish may have completed while this read was in flight.
    if (
      row.dirty &&
      !current.dirty &&
      dirty &&
      current.fingerprint === state.fingerprint
    ) {
      db.exec('COMMIT')
      state.needs_build = false
      return
    }
    db.prepare(
      `UPDATE projects SET title=?,project_id=?,cached=?,fingerprint=?,dirty=?,stamp=?,
      opened=CASE WHEN ? THEN ? ELSE opened END WHERE id=?`,
    ).run(
      state.title,
      state.initialized ? meta.project_id : null,
      projected,
      state.fingerprint,
      Number(dirty),
      signature,
      Number(opened),
      Date.now(),
      row.id,
    )
    db.prepare(
      `INSERT INTO project_scans(project,fingerprint,cache,has_prompts) VALUES(?,?,?,?)
      ON CONFLICT(project) DO UPDATE SET fingerprint=excluded.fingerprint,cache=excluded.cache,
      has_prompts=excluded.has_prompts`,
    ).run(
      row.id,
      state.fingerprint,
      JSON.stringify(cache),
      Number(prompts.size > 0),
    )
    // Registration alone is read-only. Only opening or editing an initialized
    // project authorizes generation of a missing static page.
    if (registering && dirty && !queue.pageStatus(db, row.id)?.needs_build) {
      // A previous ready record does not authorize a new build from the
      // read-only connect command. Open will queue the newly observed version.
      db.prepare(
        "DELETE FROM rebuild_jobs WHERE project=? AND state='ready'",
      ).run(row.id)
    } else if (state.initialized)
      queue.targetPage(db, row.id, state.fingerprint, meta.revision, dirty)
    const delta = updateSampleIndex(db, row.id, state)
    if (entry) saveUndo(db, row.id, state.fingerprint, meta.revision, entry)
    if (meta.last_operation_id)
      db.prepare(
        "UPDATE operations SET state='applied' WHERE project=? AND id=? AND state!='applied'",
      ).run(row.id, meta.last_operation_id)
    db.exec('COMMIT')
    stats.inserted += delta.inserted
    stats.updated += delta.updated
    stats.deleted += delta.deleted
    projectPrompts.delete(row.id)
    if (prompts.size) {
      if (projectPrompts.size >= 10)
        projectPrompts.delete(projectPrompts.keys().next().value!)
      projectPrompts.set(row.id, { fingerprint: state.fingerprint, prompts })
    }
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

export function lookupPrompt(id: string, known: string, path: string) {
  const recent = getRuntimeStore().prompts.get(id)
  return recent?.fingerprint === known ? recent.prompts.get(path) : undefined
}

// Internal CLI consumers still use a full snapshot. HTTP provides a bounded
// page and an explicit header, never arbitrary extension data or link lists.
function present(
  db: DatabaseSync,
  row: Row,
  state: State,
  stats: Metrics,
  query?: CatalogQuery,
  offline?: string,
) {
  if (query) {
    ensureCatalog(db, row.id, state)
    const {
      schema_version,
      project_id,
      revision,
      categories,
      subcategories,
      samples,
    } = state.meta
    return {
      id: row.id,
      title: state.title,
      folder: row.root,
      initialized: state.initialized,
      needs_build: state.needs_build,
      fingerprint: state.fingerprint,
      offline,
      scan: stats,
      warningCount: state.warnings?.length ?? 0,
      warnings: state.warnings?.slice(0, 50),
      recordCount: samples.length,
      meta: {
        schema_version,
        project_id,
        revision,
        categories,
        ...(subcategories !== undefined && { subcategories }),
      },
      ...firstPage(
        db,
        row.id,
        state.fingerprint,
        query,
        !!offline,
        lookupPrompt,
      ),
    }
  }
  const ids = new Map(state.meta.samples.map((s) => [s.path, s]))
  const inventory = state.inventory
    .filter((x) => !x.archived && !x.deleted)
    .map((item) => {
      const sample = ids.get(item.path)!
      const params = new URLSearchParams({
        project: row.id,
        sample: mediaId(state, sample),
        v: sample.content_sha256 || state.fingerprint,
      })
      return {
        ...item,
        url: !offline && item.exists ? '/api/sync?' + params : undefined,
      }
    })
  return {
    ...state,
    id: row.id,
    folder: row.root,
    inventory,
    offline,
    scan: stats,
  }
}

export type Action =
  'audit' | 'open' | 'refresh' | 'initialize' | 'apply' | 'poll'

export async function synchronize(
  db: DatabaseSync,
  id: string,
  action: Action | 'artwork' | 'import_file' | 'replace_file',
  mutation?: Mutation,
  known?: string,
  query?: CatalogQuery,
  undo?: string,
  artwork?: ImageImport,
  fileImport?: FileImport,
  replacement?: FileReplacement,
) {
  const pending = getRuntimeStore().edits
  // The Python lock and fingerprint protect cross-process writers. This queue
  // serializes foreground changes only. Rendering never holds this queue.
  const before = pending.get(id)
  const task = (async () => {
    await before?.catch(() => {})
    const row = getProjectRow(db, id)
    const root = row.root
    const stats = metrics()
    try {
      await verify(root)
      const monitor = observe(root)
      const signature = await stamp(root)
      if (
        action === 'poll' &&
        known === row.fingerprint &&
        monitor &&
        !monitor.changed &&
        Date.now() - monitor.checked < 30000 &&
        signature === row.stamp
      )
        return null
      if (monitor) {
        monitor.changed = false
        monitor.checked = Date.now()
      }
      const prior = action === 'audit' ? undefined : priorScan(db, row)
      let loaded: Snapshot
      try {
        loaded = await cli(root, 'inspect', stats, { prior })
      } catch (error) {
        // A page/marker rename during a read can invalidate the dependency
        // pass. Re-read once. Never replay an edit or bypass the CAS check.
        if (!(error instanceof SyncError && error.status === 409)) throw error
        loaded = await cli(root, 'inspect', stats, { prior })
      }
      let state = loaded.state
      if (
        row.project_id &&
        (!state.initialized || state.meta.project_id !== row.project_id)
      )
        throw new SyncError('项目 ID 发生变化，请核对目录和备份。', 409)
      if (action === 'artwork') {
        if (!artwork || !state.initialized || state.fingerprint !== known)
          throw new SyncError('项目已变化，请重新核对图片。', 409)
        loaded = await cli(root, 'meta-init', stats, {
          prior: loaded,
          expected: known,
          artwork,
        })
        state = loaded.state
      }
      if (action === 'import_file') {
        if (!fileImport || !state.initialized || state.fingerprint !== known)
          throw new SyncError('项目已变化，请重新核对导入文件。', 409)
        loaded = await cli(root, 'meta-init', stats, {
          prior: loaded,
          expected: known,
          file_import: fileImport,
        })
        state = loaded.state
      }
      if (action === 'replace_file') {
        if (!replacement || !state.initialized || state.fingerprint !== known)
          throw new SyncError('项目已变化，请重新核对替换文件。', 409)
        loaded = await cli(root, 'meta-init', stats, {
          prior: loaded,
          expected: known,
          replacement,
        })
        state = loaded.state
      }
      if (action === 'initialize') {
        if (known !== state.fingerprint)
          throw new SyncError('预览已过期，请载入最新项目。', 409)
        if (!state.initialized)
          loaded = await cli(root, 'meta-init', stats, {
            prior: loaded,
            expected: state.fingerprint,
          })
        state = loaded.state
      }
      let entry: ReturnType<typeof checkpoint> | undefined
      if (action === 'apply') {
        if (
          !mutation ||
          !state.initialized ||
          typeof mutation.operation_id !== 'string' ||
          !Array.isArray(mutation.changes) ||
          !Array.isArray(mutation.categories)
        )
          throw new SyncError('项目尚未升级或修改命令不完整。')
        if (mutation.category_op !== undefined) {
          const op = mutation.category_op
          const validRename =
            op &&
            op.type === 'rename' &&
            typeof op.from === 'string' &&
            typeof op.to === 'string'
          const validDelete =
            op && op.type === 'delete' && typeof op.name === 'string'
          const validRenameSub =
            op &&
            op.type === 'rename_sub' &&
            typeof op.category === 'string' &&
            typeof op.from === 'string' &&
            typeof op.to === 'string'
          const validDeleteSub =
            op &&
            op.type === 'delete_sub' &&
            typeof op.category === 'string' &&
            typeof op.name === 'string'
          const validReorder =
            op &&
            op.type === 'reorder' &&
            Array.isArray(op.order) &&
            op.order.every((item) => typeof item === 'string')
          const validReorderSub =
            op &&
            op.type === 'reorder_sub' &&
            typeof op.category === 'string' &&
            Array.isArray(op.order) &&
            op.order.every((item) => typeof item === 'string')
          if (
            (!validRename &&
              !validDelete &&
              !validRenameSub &&
              !validDeleteSub &&
              !validReorder &&
              !validReorderSub) ||
            mutation.changes.length > 0
          )
            throw new SyncError('无效的分类操作命令。', 400)
        }
        const data = JSON.stringify(mutation)
        const existing = db
          .prepare('SELECT project,request FROM operations WHERE id=?')
          .get(mutation.operation_id)
        if (existing && (existing.project !== id || existing.request !== data))
          throw new SyncError('重复操作编号。', 409)
        if (
          !existing &&
          (mutation.fingerprint !== state.fingerprint ||
            mutation.base_revision !== state.meta.revision)
        )
          throw new SyncError('项目已被修改，请重新载入并核对变更。', 409)
        db.prepare(
          "INSERT OR IGNORE INTO operations VALUES(?,?,?,'prepared',?)",
        ).run(mutation.operation_id, id, data, Date.now())
        try {
          loaded = await cli(root, 'meta-apply', stats, {
            prior: loaded,
            mutation,
            undo: !!undo,
          })
          if (
            query &&
            !existing &&
            state.fingerprint !== loaded.state.fingerprint
          )
            entry = checkpoint(state.meta, mutation, undo)
          state = loaded.state
        } catch (error) {
          if (error instanceof SyncError && error.status === 409)
            db.prepare(
              "UPDATE operations SET state='conflict' WHERE id=? AND state='prepared'",
            ).run(mutation.operation_id)
          throw error
        }
      }
      // Reconcile discovered assets before returning. An asynchronous build
      // must never silently advance the revision behind the editor's back.
      if (state.initialized && state.needs_sync) {
        loaded = await cli(root, 'meta-init', stats, {
          prior: loaded,
          expected: state.fingerprint,
        })
        state = loaded.state
      }
      const after = await stamp(root)
      if (loaded.unchanged) {
        if (action === 'open' || after !== row.stamp)
          db.prepare(
            'UPDATE projects SET stamp=?, opened=CASE WHEN ? THEN ? ELSE opened END WHERE id=? AND fingerprint=?',
          ).run(
            signature === after ? after : '',
            Number(action === 'open'),
            Date.now(),
            id,
            state.fingerprint,
          )
      } else
        index(
          db,
          row,
          loaded,
          signature === after ? after : '',
          action === 'open',
          stats,
          false,
          entry,
        )
      let status = queue.pageStatus(db, id)
      if (state.initialized && !status) {
        // Older libraries and newly registered roots can have a cached
        // projection without a queue row.
        db.exec('BEGIN IMMEDIATE')
        try {
          const current = getProjectRow(db, id)
          if (current.fingerprint !== state.fingerprint)
            throw new SyncError('项目已在另一窗口更新，请重新同步。', 409)
          queue.targetPage(
            db,
            id,
            state.fingerprint,
            state.meta.revision,
            !!current.dirty,
          )
          status = queue.pageStatus(db, id)
          db.exec('COMMIT')
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
      }
      if (
        action === 'poll' &&
        known === state.fingerprint &&
        !!row.dirty === state.needs_build
      )
        return null
      return {
        ...present(db, row, state, stats, query),
        ...(entry && !entry.undo && { undoId: entry.edit.operation_id }),
        ...(status?.fingerprint === state.fingerprint && status),
      }
    } catch (e) {
      if (action === 'open') {
        const saved = readStoredState(db, row)
        if (saved)
          return present(
            db,
            row,
            saved,
            stats,
            query,
            e instanceof Error ? e.message : '项目不可用',
          )
      }
      throw e
    }
  })()
  pending.set(id, task)
  try {
    return await task
  } finally {
    if (pending.get(id) === task) pending.delete(id)
  }
}

export function buildStatus(db: DatabaseSync, id: string) {
  const status = queue.pageStatus(db, id)
  if (!status) throw new SyncError('该项目尚未启用静态页同步。', 404)
  return status
}

export function retryBuild(db: DatabaseSync, id: string) {
  queue.expedite(db, id)
  return buildStatus(db, id)
}

// Never keep the request connection alive or block the foreground operation
// queue while Python prepares the page. Both publishers use a fingerprint CAS:
// Python under the project lock and SQLite under the job's unique lease.
export async function runRebuild(
  db: DatabaseSync,
  id: string,
  immediate = true,
) {
  const run = queue.claim(db, id, immediate)
  if (!run) return
  try {
    const row = getProjectRow(db, id)
    if (!row.project_id || row.fingerprint !== run.fingerprint)
      throw new SyncError('重建目标已变更，请重新同步。', 409)
    const prior = priorScan(db, row, true)
    const built = await cli(row.root, 'build', metrics(), {
      prior,
      expected: run.fingerprint,
    })
    if (
      !built.state.initialized ||
      built.state.needs_build ||
      built.state.needs_sync ||
      built.state.meta.project_id !== row.project_id ||
      built.state.meta.revision !== run.revision ||
      built.state.fingerprint !== run.fingerprint
    )
      throw new SyncError('重建期间项目发生变化，请重新同步。', 409)
    const signature = await stamp(row.root)
    db.exec('BEGIN IMMEDIATE')
    try {
      if (queue.complete(db, run, built.incremental ? 'incremental' : 'full')) {
        db.prepare('UPDATE projects SET dirty=0, stamp=? WHERE id=?').run(
          signature,
          id,
        )
        // Only the generated file signatures and renderer baseline change.
        // Keep the existing sanitized projection and all sample rows intact.
        db.prepare(
          'UPDATE project_scans SET cache=? WHERE project=? AND fingerprint=?',
        ).run(JSON.stringify(built.cache), id, run.fingerprint)
      }
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  } catch (error) {
    const message =
      error instanceof SyncError
        ? error.message
        : '静态页更新失败，请检查目录权限和项目文件。'
    if (
      queue.fail(db, run, message) &&
      error instanceof SyncError &&
      error.status === 409
    ) {
      // External Skill edits may have superseded this target. A fresh
      // inspection can adopt the new revision, never replay the old patch.
      await synchronize(db, id, 'refresh').catch(() => {})
    }
  } finally {
    queue.release(db, run)
  }
}

// A single local worker drains all projects even when the tab is closed.
// Reopening the process reclaims abandoned jobs directly from SQLite.
export function startRebuilder() {
  if (getRebuilderWorker()) return
  const pending = getRuntimeStore().edits
  let db: DatabaseSync | undefined
  let active = false
  async function tick() {
    if (active) return
    active = true
    try {
      db ??= connect()
      const id = queue.nextProject(db, pending)
      if (id) await runRebuild(db, id, false)
    } catch (error) {
      console.error('静态页队列暂时不可用', error)
      db?.close()
      db = undefined
    } finally {
      active = false
    }
  }
  setRebuilderWorker(setInterval(tick, 500).unref())
}

export async function deleteSamples(
  db: DatabaseSync,
  id: string,
  paths: unknown,
  reason: unknown,
  known?: string,
  query?: CatalogQuery,
) {
  if (
    !Array.isArray(paths) ||
    !paths.length ||
    paths.length > 100 ||
    paths.some((p) => typeof p !== 'string' || !p.trim()) ||
    new Set(paths).size !== paths.length
  )
    throw new SyncError('请选择 1 到 100 张要删除的样本。', 400)
  if (
    typeof reason !== 'string' ||
    !reason.trim() ||
    reason.trim().length > 300
  )
    throw new SyncError('请填写 1 到 300 字的删除原因。', 400)
  if (typeof known !== 'string' || !known.trim())
    throw new SyncError('项目已在其他窗口更新，请重新载入后核对。', 409)
  const pending = getRuntimeStore().edits
  const before = pending.get(id)
  const task = (async () => {
    await before?.catch(() => {})
    const row = getProjectRow(db, id)
    if (!row.fingerprint || known !== row.fingerprint)
      throw new SyncError('项目已在其他窗口更新，请重新载入后核对。', 409)
    await runDeleteCli(row.root, paths as string[], reason.trim())
  })()
  pending.set(id, task)
  try {
    await task
  } finally {
    if (pending.get(id) === task) pending.delete(id)
  }
  return synchronize(db, id, 'refresh', undefined, undefined, query)
}
