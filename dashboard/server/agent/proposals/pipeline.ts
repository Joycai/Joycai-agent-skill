import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { Proposal } from '../../../shared/agent.ts'
import type { CatalogQuery } from '../../../shared/catalog.ts'
import { SyncError } from '../../core/errors.ts'
import { inspectScope } from '../../project/media.ts'
import { ensureAgentSchema, hashProposal, isUuid } from '../run-store.ts'
import { defaultProposalRegistry, type ProposalRegistry } from './registry.ts'
import type { ProposalExecutionContext, ProposalPayload } from './types.ts'

export type PendingImageLookup = {
  get: (db: DatabaseSync, key: Omit<Proposal, 'expires'>) => Buffer
  discard: (runId: string) => void
}

export async function approveProposal(
  db: DatabaseSync,
  key: Proposal,
  query: CatalogQuery | undefined,
  imageLookup: PendingImageLookup,
  registry: ProposalRegistry = defaultProposalRegistry,
) {
  ensureAgentSchema(db)
  if (!key || typeof key.id !== 'string' || !isUuid(key.thread) || !isUuid(key.runId)) {
    throw new SyncError('无效的助手请求。', 400)
  }
  const { id, thread, runId, digest } = key
  const row = db
    .prepare(
      "SELECT question,proposal,digest FROM agent_runs WHERE project=? AND thread=? AND run=? AND state='pending'",
    )
    .get(id, thread, runId)
  const data: ProposalPayload | undefined = row && JSON.parse(String(row.proposal))
  const stale = () => new SyncError('提案已失效，请重新发送并核对。', 409)
  if (
    !data ||
    data.id !== id ||
    data.thread !== thread ||
    data.runId !== runId ||
    row?.digest !== digest ||
    hashProposal(data) !== digest ||
    (data.artwork &&
      hashProposal(data.artworkPrompt ?? row.question) !== data.promptDigest) ||
    data.expires <= Date.now() ||
    key.expires !== data.expires
  )
    throw stale()

  const {
    meta,
    scope,
    active: activeSamples,
  } = await inspectScope(
    db,
    id,
    data.fingerprint,
    data.revision,
    data.scope,
  ).catch((error) => {
    imageLookup.discard(runId)
    db.prepare(
      "UPDATE agent_runs SET state='invalid' WHERE run=? AND state='pending'",
    ).run(runId)
    throw error
  })

  const png = data.artwork ? imageLookup.get(db, key) : undefined
  if (
    png &&
    createHash('sha256').update(png).digest('hex') !== data.artwork?.sha256
  )
    throw stale()

  const targets = new Set(scope.map((s) => s.path))
  const activeByPath = new Map(activeSamples.map((s) => [s.path, s]))
  const deletions = data.deletions ?? []
  const deleteSet = new Set<string>()
  const replacements = data.replacements ?? []
  if (!data.changes.every((c) => targets.has(c.path))) throw stale()
  if (
    !deletions.every(
      (d) =>
        targets.has(d.path) &&
        !deleteSet.has(d.path) &&
        (deleteSet.add(d.path), true),
    )
  )
    throw stale()
  for (const r of replacements) {
    const found = activeByPath.get(r.targetPath)
    if (!found || found.content_sha256 !== r.targetSha256) throw stale()
  }
  const editTargets = data.changes.filter((c) => !deleteSet.has(c.path))
  const seenEdit = new Set<string>()
  if (
    !editTargets.every(
      (c) => !seenEdit.has(c.path) && (seenEdit.add(c.path), true),
    )
  )
    throw stale()

  const ctx: ProposalExecutionContext = {
    db,
    key,
    data,
    question: String(row.question),
    meta,
    scope,
    activeSamples,
    png,
    currentFingerprint: data.fingerprint,
    currentRevision: data.revision,
    query,
    preparedImports: [],
    preparedReplacements: [],
    usedUploadIds: new Set<string>(),
  }

  const activeHandlers = registry.list().filter((h) => h.matches(ctx))
  if (!activeHandlers.length) {
    throw new SyncError(
      data.imagePlan
        ? '该生图方案尚未执行，请先点击确认生成。'
        : '提案不包含可应用的修改。',
      400,
    )
  }

  if (
    !db
      .prepare(
        "UPDATE agent_runs SET state='approved' WHERE run=? AND state='pending' AND expires>?",
      )
      .run(runId, Date.now()).changes
  )
    throw stale()

  let committed = false
  try {
    // Pre-resolve and transcode all uploads before mutating disk so a shared
    // uploadId or invalid attachment fails cleanly without partial writes.
    for (const handler of activeHandlers) {
      await handler.prepare?.(ctx)
    }
    committed = true
    for (const handler of activeHandlers) {
      await handler.commit(ctx)
    }
    // Only discard uploads after all handlers have committed successfully.
    const cleaned = new Set<ProposalHandlerCleanup>()
    for (const handler of activeHandlers) {
      if (handler.cleanup && !cleaned.has(handler.cleanup)) {
        cleaned.add(handler.cleanup)
        await handler.cleanup(ctx)
      }
    }
    db.prepare("UPDATE agent_runs SET state='applied' WHERE run=?").run(runId)
    return ctx.snapshot!
  } catch (e) {
    db.prepare(
      committed
        ? "UPDATE agent_runs SET state='check_operation' WHERE run=?"
        : "UPDATE agent_runs SET state='pending' WHERE run=?",
    ).run(runId)
    throw e
  } finally {
    if (committed) imageLookup.discard(runId)
  }
}

type ProposalHandlerCleanup = (ctx: ProposalExecutionContext) => Promise<void> | void
