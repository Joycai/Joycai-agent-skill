import { extname } from 'node:path'
import { deleteSamples, synchronize } from '../../project/sync.ts'
import { discardUpload, getUpload } from '../../uploads.ts'
import { encodeForTargetExtension } from '../../vision-images.ts'
import type { ProposalExecutionContext, ProposalHandler } from './types.ts'

function applySnapshot(
  ctx: ProposalExecutionContext,
  snapshot: { fingerprint: string; meta?: { revision?: number }; [k: string]: unknown } | null | undefined,
) {
  if (!snapshot) return
  ctx.snapshot = snapshot
  ctx.currentFingerprint = snapshot.fingerprint
  if (snapshot.meta && typeof snapshot.meta.revision === 'number') {
    ctx.currentRevision = snapshot.meta.revision
  }
}

function editTargetsOf(ctx: ProposalExecutionContext) {
  const deleteSet = new Set((ctx.data.deletions ?? []).map((d) => d.path))
  return ctx.data.changes.filter((c) => !deleteSet.has(c.path))
}

export const artworkProposalHandler: ProposalHandler = {
  kind: 'artwork',
  matches: (ctx) => Boolean(ctx.data.artwork && ctx.png),
  async commit(ctx) {
    const { db, key, data, png, scope, question, query } = ctx
    if (!data.artwork || !png) return
    const refs =
      data.artwork.mode === 'edit' || data.referencePaths?.length
        ? (data.referencePaths ?? (scope[0] ? [scope[0].path] : undefined))
        : undefined
    const snapshot = await synchronize(
      db,
      key.id,
      'artwork',
      undefined,
      ctx.currentFingerprint,
      query,
      undefined,
      {
        run: key.runId,
        engine: data.artwork.engine,
        mode: data.artwork.mode,
        prompt: data.artworkPrompt ?? question,
        source:
          data.artwork.mode === 'edit'
            ? (data.referencePaths?.[0] ?? scope[0]?.path)
            : undefined,
        sources: refs,
        png: png.toString('base64'),
        sha256: data.artwork.sha256,
        ...(data.artwork.targetCategory
          ? { category: data.artwork.targetCategory }
          : {}),
        ...(data.artwork.targetSubcategory
          ? { subcategory: data.artwork.targetSubcategory }
          : {}),
      },
    )
    if (snapshot) {
      ctx.snapshot = snapshot
      ctx.currentFingerprint = snapshot.fingerprint
      if (snapshot.meta && typeof snapshot.meta.revision === 'number') {
        ctx.currentRevision = snapshot.meta.revision
      }
    }
  },
}

export const metadataPatchProposalHandler: ProposalHandler = {
  kind: 'metadata-patch',
  matches: (ctx) => editTargetsOf(ctx).length > 0,
  async commit(ctx) {
    const { db, key, meta, scope, query } = ctx
    const editTargets = editTargetsOf(ctx)
    const categories = new Set(meta.categories)
    const hasSubs =
      meta.subcategories !== undefined ||
      editTargets.some((c) => !!c.patch.subcategory)
    const subcategories: Record<string, string[]> | undefined = hasSubs
      ? Object.fromEntries(
          Object.entries(meta.subcategories ?? {}).map(([k, v]) => [k, [...v]]),
        )
      : undefined
    const byPath = new Map(scope.map((s) => [s.path, s]))
    for (const c of editTargets) {
      if (c.patch.category) categories.add(c.patch.category)
      if (c.patch.subcategory && subcategories) {
        const cat =
          c.patch.category !== undefined
            ? c.patch.category
            : byPath.get(c.path)?.category
        if (cat) {
          categories.add(cat)
          let list: string[]
          if (Object.hasOwn(subcategories, cat)) {
            list = subcategories[cat]
          } else {
            list = []
            Object.defineProperty(subcategories, cat, {
              value: list,
              writable: true,
              enumerable: true,
              configurable: true,
            })
          }
          if (!list.includes(c.patch.subcategory)) list.push(c.patch.subcategory)
        }
      }
    }
    const snapshot = await synchronize(
      db,
      key.id,
      'apply',
      {
        operation_id: key.runId,
        base_revision: ctx.currentRevision,
        fingerprint: ctx.currentFingerprint,
        changes: editTargets,
        categories: [...categories],
        ...(subcategories !== undefined ? { subcategories } : {}),
      },
      undefined,
      query,
    )
    if (snapshot) {
      ctx.snapshot = snapshot
      ctx.currentFingerprint = snapshot.fingerprint
      if (snapshot.meta && typeof snapshot.meta.revision === 'number') {
        ctx.currentRevision = snapshot.meta.revision
      }
    }
  },
}

function cleanupUploads(ctx: ProposalExecutionContext) {
  for (const uploadId of ctx.usedUploadIds) {
    discardUpload(uploadId, { project: ctx.key.id, thread: ctx.key.thread })
  }
}

export const importFileProposalHandler: ProposalHandler = {
  kind: 'import-file',
  matches: (ctx) => Boolean(ctx.data.imports?.length),
  prepare(ctx) {
    const imports = ctx.data.imports ?? []
    ctx.preparedImports = imports.map((imp) => ({
      imp,
      upload: getUpload(ctx.key.id, ctx.key.thread, imp.uploadId, imp.sha256),
    }))
    for (const imp of imports) ctx.usedUploadIds.add(imp.uploadId)
  },
  async commit(ctx) {
    for (const { imp, upload } of ctx.preparedImports) {
      const snapshot = await synchronize(
        ctx.db,
        ctx.key.id,
        'import_file',
        undefined,
        ctx.currentFingerprint,
        ctx.query,
        undefined,
        undefined,
        {
          directory: imp.directory,
          filename: imp.filename,
          bytes: upload.buffer.toString('base64'),
          sha256: imp.sha256,
          ...(imp.title ? { title: imp.title } : {}),
          ...(imp.category ? { category: imp.category } : {}),
          ...(imp.subcategory ? { subcategory: imp.subcategory } : {}),
          ...(imp.decision ? { decision: imp.decision } : {}),
          ...(imp.note !== undefined ? { note: imp.note } : {}),
        },
      )
      applySnapshot(ctx, snapshot)
    }
  },
  cleanup: cleanupUploads,
}

export const replaceFileProposalHandler: ProposalHandler = {
  kind: 'replace-file',
  matches: (ctx) => Boolean(ctx.data.replacements?.length),
  async prepare(ctx) {
    const replacements = ctx.data.replacements ?? []
    ctx.preparedReplacements = await Promise.all(
      replacements.map(async (rep) => {
        const upload = getUpload(
          ctx.key.id,
          ctx.key.thread,
          rep.uploadId,
          rep.sha256,
        )
        const encoded = await encodeForTargetExtension(
          upload.buffer,
          extname(rep.targetPath),
          AbortSignal.timeout(30000),
        )
        return { rep, encoded }
      }),
    )
    for (const rep of replacements) ctx.usedUploadIds.add(rep.uploadId)
  },
  async commit(ctx) {
    for (const { rep, encoded } of ctx.preparedReplacements) {
      const snapshot = await synchronize(
        ctx.db,
        ctx.key.id,
        'replace_file',
        undefined,
        ctx.currentFingerprint,
        ctx.query,
        undefined,
        undefined,
        undefined,
        {
          path: rep.targetPath,
          expected_target_sha256: rep.targetSha256,
          bytes: encoded.buffer.toString('base64'),
          sha256: encoded.sha256,
          reason: rep.reason,
          ...(rep.category ? { category: rep.category } : {}),
          ...(rep.subcategory ? { subcategory: rep.subcategory } : {}),
          ...(rep.decision ? { decision: rep.decision } : {}),
          ...(rep.note !== undefined ? { note: rep.note } : {}),
        },
      )
      applySnapshot(ctx, snapshot)
    }
  },
  cleanup: cleanupUploads,
}

export const deleteSamplesProposalHandler: ProposalHandler = {
  kind: 'delete-samples',
  matches: (ctx) => Boolean(ctx.data.deletions?.length),
  async commit(ctx) {
    const deletions = ctx.data.deletions ?? []
    if (!deletions.length) return
    const reasons = [...new Set(deletions.map((d) => d.reason))]
      .join('；')
      .slice(0, 300)
    const snapshot = await deleteSamples(
      ctx.db,
      ctx.key.id,
      deletions.map((d) => d.path),
      reasons || '用户确认 AI 助手删除提案',
      ctx.currentFingerprint,
      ctx.query,
    )
    if (snapshot) {
      ctx.snapshot = snapshot
      ctx.currentFingerprint = snapshot.fingerprint
      if (snapshot.meta && typeof snapshot.meta.revision === 'number') {
        ctx.currentRevision = snapshot.meta.revision
      }
    }
  },
}
