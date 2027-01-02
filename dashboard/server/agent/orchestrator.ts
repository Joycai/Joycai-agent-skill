import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  visionLimit,
  type AgentEvent,
  type Artwork,
  type LocalRoute,
  type Proposal,
  type RunInput,
  type RunKey,
} from '../../shared/agent.ts'
import type { CatalogQuery } from '../../shared/catalog.ts'
import type { Change } from '../../shared/library.ts'
import { SyncError } from '../core/errors.ts'
import {
  discardImage,
  keepImage,
  pendingImage,
} from '../media/backends/local-cli-backend.ts'
import '../media/backends/remote-image-backend.ts'
import { resolveImageBackend } from '../media/backends/registry.ts'
import { resolveImageModel } from '../providers.ts'
import { inspectScope } from '../project/media.ts'
import type { observations } from '../vision.ts'
import type { ContextProvider } from './context.ts'
import { executeImagePlan, localTurn, validateLocal } from './local/runner.ts'
import { validateLocalRoute } from './local/validation.ts'
import { probe, safeFailure, validateAttachments } from './preflight.ts'
import { approveProposal } from './proposals/pipeline.ts'
import {
  defaultProposalRegistry,
  type ProposalRegistry,
} from './proposals/registry.ts'
import type { ProposalPayload } from './proposals/types.ts'
import { runRemoteLoop } from './remote-loop.ts'
import {
  activeRuns,
  agentLimits,
  ensureAgentSchema,
  hashProposal,
  validateRunKey,
} from './run-store.ts'
import type { ToolRegistry, ToolSource } from './tools/registry.ts'

export { discardImage, keepImage, pendingImage, probe, safeFailure }

export function validateRunInput(input: RunInput) {
  validateRunKey(input)
  const {
    id,
    thread,
    query,
    scope: ids,
    notes,
    visionVerifiedAt,
  } = input
  const attachments = validateAttachments(id, thread, input.attachments)
  const local = input.local === undefined ? undefined : validateLocal(input)
  const modelId = local ? 'local:' + local.engine : input.modelId
  if (
    typeof query !== 'string' ||
    !query.trim() ||
    query.length > 4000 ||
    typeof notes !== 'boolean' ||
    !Array.isArray(ids) ||
    (!ids.length && local?.mode !== 'generate' && !attachments.length) ||
    ids.length > agentLimits.scope ||
    new Set(ids).size !== ids.length ||
    !ids.every((key) => typeof key === 'string' && key.length > 0) ||
    typeof modelId !== 'string'
  )
    throw new SyncError('请选取 1 至 100 张样本，问题不超过 4000 字。')
  const visual = input.sendImages === true
  const remoteVisualCount = (visual ? ids.length : 0) + attachments.length
  if (
    !visual &&
    attachments.length === 0 &&
    (visionVerifiedAt !== undefined ||
      (input.sendImages !== undefined && input.sendImages !== false))
  )
    throw new SyncError('请明确确认本次图片授权。')
  if (
    remoteVisualCount > 0 &&
    !local &&
    (typeof visionVerifiedAt !== 'number' ||
      !Number.isSafeInteger(visionVerifiedAt) ||
      visionVerifiedAt <= 0)
  )
    throw new SyncError('请核对本次图片授权与视觉检测状态。')
  const batchedRemoteVisual =
    !local &&
    visual &&
    (ids.length > visionLimit || remoteVisualCount > visionLimit)
  return {
    attachments,
    local,
    modelId,
    visual,
    remoteVisualCount,
    batchedRemoteVisual,
  }
}

export async function runAgent(
  db: DatabaseSync,
  input: RunInput,
  client: AbortSignal,
  emit: (event: AgentEvent) => void,
  options?: {
    toolSources?: readonly ToolSource[]
    contextProviders?: readonly ContextProvider[]
    reservedStop?: AbortController
  },
) {
  const {
    id,
    thread,
    runId,
    query,
    scope: ids,
    notes,
    revision,
    fingerprint,
    visionVerifiedAt,
  } = input
  const {
    attachments,
    local,
    modelId,
    visual,
    remoteVisualCount,
    batchedRemoteVisual,
  } = validateRunInput(input)
  ensureAgentSchema(db)
  const reserved = options?.reservedStop
  if (
    activeRuns.size >= (reserved ? 5 : 4) ||
    (reserved
      ? activeRuns.get(runId) !== reserved
      : activeRuns.has(runId))
  )
    throw new SyncError('助手正忙，请稍后重试。')
  const stop = reserved ?? new AbortController()
  const signal = AbortSignal.any([
    client,
    stop.signal,
    AbortSignal.timeout(
      local
        ? agentLimits.localMs
        : batchedRemoteVisual
          ? agentLimits.visualMs
          : agentLimits.ms,
    ),
  ])
  const audit: { name: string; id: string }[] = []
  const usage: Record<string, number> = {}
  const context = hashProposal([
    modelId,
    ...(local ? [local.stamp, local.mode, visual] : []),
    input.model,
    input.endpoint,
    input.verifiedAt,
    fingerprint,
    ids,
    notes,
    visionVerifiedAt,
    attachments.map((a) => a.sha256),
  ])
  if (
    !db
      .prepare(
        `INSERT OR IGNORE INTO agent_runs(run,project,thread,model,context,started,state,question)
    VALUES(?,?,?,?,?,?,'running',?)`,
      )
      .run(runId, id, thread, modelId, context, Date.now(), query).changes
  )
    throw new SyncError('当前对话正在处理，或运行编号已使用。')
  activeRuns.set(runId, stop)
  try {
    for (const row of db
      .prepare(
        "UPDATE agent_runs SET state='superseded' WHERE project=? AND thread=? AND state='pending' RETURNING run",
      )
      .all(id, thread))
      discardImage(String(row.run))
    const {
      meta,
      scope,
      active: activeSamples,
      scanRoots,
    } = await inspectScope(db, id, fingerprint, revision, ids)
    signal.throwIfAborted()
    const toolContext = {
      meta,
      active: activeSamples,
      scanRoots,
      attachments,
      allowInspectImages: visual,
    }
    const history = db
      .prepare(
        `SELECT question,answer,state FROM agent_runs WHERE project=? AND thread=? AND context=?
      AND state IN ('completed','rejected','superseded') ORDER BY started DESC LIMIT 3`,
      )
      .all(id, thread, context)
    let details: ReturnType<typeof observations> | undefined
    const finish = (
      text: string,
      registry: ToolRegistry,
      artwork?: Artwork,
      png?: Buffer,
    ) => {
      signal.throwIfAborted()
      const changes = registry.changes()
      const deletions = registry.deletions()
      const imagePlan = registry.imagePlan()
      const imports = registry.imports()
      const replacements = registry.replacements()
      const extensions = registry.extensions()
      const expires = Date.now() + agentLimits.approval
      const payload: ProposalPayload = {
        runId,
        id,
        thread,
        scope: ids,
        revision,
        fingerprint,
        changes,
        ...(deletions.length && { deletions }),
        ...(artwork && { artwork, promptDigest: hashProposal(query) }),
        ...(imagePlan && { imagePlan }),
        ...(imports.length && { imports }),
        ...(replacements.length && { replacements }),
        ...(extensions && { extensions }),
        expires,
      }
      const needsApproval = !!(
        changes.length ||
        deletions.length ||
        artwork ||
        imagePlan ||
        imports.length ||
        replacements.length ||
        extensions
      )
      const digest = hashProposal(payload)
      if (png) keepImage(runId, png, expires)
      const result = db
        .prepare(
          `UPDATE agent_runs SET answer=?,usage=?,calls=?,state=?,proposal=?,digest=?,expires=?
        WHERE run=? AND state='running'`,
        )
        .run(
          text,
          JSON.stringify(usage),
          JSON.stringify(audit),
          needsApproval ? 'pending' : 'completed',
          needsApproval ? JSON.stringify(payload) : null,
          needsApproval ? digest : null,
          expires,
          runId,
        )
      if (!result.changes) throw new SyncError('请求已取消。')
      if (details)
        emit({
          type: 'observations',
          descriptions: details.map((d) => d.description),
        })
      const matches = registry.matches()
      if (matches) emit({ type: 'matches', ids: matches })
      if (needsApproval)
        emit({
          type: 'proposal',
          proposal: { id, thread, runId, digest, expires },
          changes,
          ...(deletions.length && { deletions }),
          ...(artwork && { artwork }),
          ...(imagePlan && { imagePlan }),
          ...(imports.length && { imports }),
          ...(replacements.length && { replacements }),
          ...(extensions && { extensions }),
        })
      emit({ type: 'done' })
    }
    if (local) {
      emit({ type: 'tool', name: local.mode, callId: runId })
      const result = await localTurn(
        db,
        local,
        { ...input, attachments },
        scope,
        signal,
        history.reverse().map((row) => ({
          question: row.question,
          answer: String(row.answer).slice(0, 3000),
          state: row.state,
        })),
        toolContext,
        emit,
        {
          toolSources: options?.toolSources,
          contextProviders: options?.contextProviders,
        },
      )
      signal.throwIfAborted()
      audit.push(...result.calls)
      emit({ type: 'text', text: result.text })
      if ('artwork' in result)
        finish(result.text, result.registry, result.artwork, result.png)
      else finish(result.text, result.registry)
      return
    }
    const result = await runRemoteLoop({
      db,
      input,
      modelId,
      attachments,
      visual,
      remoteVisualCount,
      batchedRemoteVisual,
      meta,
      scope,
      active: activeSamples,
      scanRoots,
      history: history.reverse().map((row) => ({
        question: String(row.question),
        answer: String(row.answer),
        state: String(row.state),
      })),
      signal,
      audit,
      usage,
      emit,
      toolSources: options?.toolSources,
      contextProviders: options?.contextProviders,
    })
    details = result.details
    finish(result.text, result.registry)
  } catch (error) {
    discardImage(runId)
    db.prepare(
      `UPDATE agent_runs SET state=?,usage=?,calls=? WHERE run=? AND state IN ('running','pending')`,
    ).run(
      signal.aborted ? 'cancelled' : 'failed',
      JSON.stringify(usage),
      JSON.stringify(audit),
      runId,
    )
    if (signal.aborted) throw new SyncError('请求已停止或超时。')
    throw error
  } finally {
    activeRuns.delete(runId)
  }
}

export function cancelRun(db: DatabaseSync, key: RunKey) {
  validateRunKey(key)
  ensureAgentSchema(db)
  const result = db
    .prepare(
      `UPDATE agent_runs SET state=CASE WHEN state='pending' THEN 'rejected' ELSE 'cancelled' END
    WHERE project=? AND thread=? AND run=? AND state IN ('running','pending')`,
    )
    .run(key.id, key.thread, key.runId)
  if (result.changes) {
    discardImage(key.runId)
    activeRuns.get(key.runId)?.abort()
  }
  return { cancelled: !!result.changes }
}

export async function executePlan(
  db: DatabaseSync,
  key: Proposal,
  localRoute: LocalRoute | undefined,
  client: AbortSignal,
  remoteImageModelId?: string,
) {
  validateRunKey(key)
  ensureAgentSchema(db)
  const { runId, id, thread, digest } = key
  const row = db
    .prepare(
      "SELECT proposal,digest,question FROM agent_runs WHERE project=? AND thread=? AND run=? AND state='pending'",
    )
    .get(id, thread, runId)
  const data: ProposalPayload | undefined =
    row && JSON.parse(String(row.proposal))
  const stale = () => new SyncError('提案已失效，请重新发送并核对。', 409)
  if (
    !data ||
    !data.imagePlan ||
    data.id !== id ||
    data.thread !== thread ||
    data.runId !== runId ||
    row?.digest !== digest ||
    hashProposal(data) !== digest ||
    data.expires <= Date.now() ||
    key.expires !== data.expires
  )
    throw stale()
  const validatedLocal = remoteImageModelId
    ? undefined
    : (() => {
        if (!localRoute) {
          throw new SyncError('请选择本机 CLI 引擎或远程生图模型。', 400)
        }
        return validateLocalRoute(localRoute, { requireMode: false })
      })()
  const plan = data.imagePlan
  const { scope: planSamples } = await inspectScope(
    db,
    id,
    data.fingerprint,
    data.revision,
    plan.referenceSampleIds,
  ).catch((error) => {
    db.prepare(
      "UPDATE agent_runs SET state='invalid' WHERE run=? AND state='pending'",
    ).run(runId)
    throw error
  })
  const signal = AbortSignal.any([
    client,
    AbortSignal.timeout(agentLimits.localMs),
  ])
  const { artwork, png } = remoteImageModelId
    ? await (async () => {
        const { route: remoteRoute } = await resolveImageModel(
          db,
          remoteImageModelId,
          plan.mode,
        )
        const backend = resolveImageBackend({
          db,
          projectId: id,
          route: remoteRoute,
          samples: planSamples,
          prompt: plan.prompt,
          signal,
          targetCategory: plan.targetCategory,
          targetSubcategory: plan.targetSubcategory,
        })
        return backend.generate({
          db,
          projectId: id,
          route: remoteRoute,
          samples: planSamples,
          prompt: plan.prompt,
          signal,
          targetCategory: plan.targetCategory,
          targetSubcategory: plan.targetSubcategory,
        })
      })()
    : await executeImagePlan(
        db,
        {
          ...validatedLocal!,
          mode: plan.mode,
        },
        id,
        planSamples,
        plan.prompt,
        signal,
        plan.targetCategory,
        plan.targetSubcategory,
      )
  signal.throwIfAborted()
  const expires = Date.now() + agentLimits.approval
  const nextPayload: ProposalPayload = {
    runId,
    id,
    thread,
    scope: data.scope,
    revision: data.revision,
    fingerprint: data.fingerprint,
    changes: data.changes,
    ...(data.deletions?.length && { deletions: data.deletions }),
    ...(data.imports?.length && { imports: data.imports }),
    ...(data.replacements?.length && { replacements: data.replacements }),
    artwork,
    artworkPrompt: plan.prompt,
    referencePaths: plan.referencePaths,
    promptDigest: hashProposal(plan.prompt),
    expires,
  }
  const nextDigest = hashProposal(nextPayload)
  keepImage(runId, png, expires)
  const updated = db
    .prepare(
      `UPDATE agent_runs SET proposal=?,digest=?,expires=? WHERE run=? AND state='pending'`,
    )
    .run(JSON.stringify(nextPayload), nextDigest, expires, runId)
  if (!updated.changes) {
    discardImage(runId)
    throw stale()
  }
  const text =
    plan.mode === 'edit'
      ? '已按计划生成修改版，请预览后确认是否加入项目。'
      : '已按计划生成图片，请预览后确认是否加入项目。'
  return {
    proposal: { id, thread, runId, digest: nextDigest, expires },
    artwork,
    text,
    changes: data.changes,
    ...(data.deletions?.length && { deletions: data.deletions }),
    ...(data.imports?.length && { imports: data.imports }),
    ...(data.replacements?.length && { replacements: data.replacements }),
  }
}

export async function approve(
  db: DatabaseSync,
  key: Proposal,
  query?: CatalogQuery,
  registry: ProposalRegistry = defaultProposalRegistry,
) {
  return approveProposal(
    db,
    key,
    query,
    { get: pendingImage, discard: discardImage },
    registry,
  )
}

export function batchProposal(
  db: DatabaseSync,
  job: string,
  project: string,
  input?: {
    modelId: string
    query: string
    fingerprint: string
    revision: number
    scope: string[]
    changes: Change[]
  },
): { applied: boolean; proposal?: Proposal } {
  ensureAgentSchema(db)
  const row = db
    .prepare(
      'SELECT run,state,digest,expires FROM agent_runs WHERE project=? AND thread=? AND context=? ORDER BY rowid DESC LIMIT 1',
    )
    .get(project, job, 'batch:' + job)
  if (!input) {
    db.prepare(
      "UPDATE agent_runs SET state='superseded' WHERE project=? AND thread=? AND state='pending'",
    ).run(project, job)
    return { applied: row?.state === 'applied' }
  }
  const key = { id: project, thread: job }
  if (row?.state === 'pending')
    return {
      applied: false,
      proposal: {
        ...key,
        runId: String(row.run),
        digest: String(row.digest),
        expires: Number(row.expires),
      },
    }
  if (
    (row &&
      row.state !== 'expired' &&
      row.state !== 'rejected' &&
      row.state !== 'cancelled') ||
    !input.changes.length
  )
    return { applied: row?.state === 'applied' }
  const runId = randomUUID()
  const expires = Date.now() + agentLimits.approval
  const { fingerprint, revision, scope, changes } = input
  const payload: ProposalPayload = {
    ...key,
    runId,
    fingerprint,
    revision,
    scope,
    changes,
    expires,
  }
  const digest = hashProposal(payload)
  db.prepare(
    `INSERT INTO agent_runs(run,project,thread,model,context,started,state,question,proposal,digest,expires)
    VALUES(?,?,?,?,?,?,'pending',?,?,?,?)`,
  ).run(
    runId,
    project,
    job,
    input.modelId,
    'batch:' + job,
    Date.now(),
    input.query,
    JSON.stringify(payload),
    digest,
    expires,
  )
  return { applied: false, proposal: { ...key, runId, digest, expires } }
}
