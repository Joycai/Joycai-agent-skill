import {
  visionLimit,
  type AttachmentRef,
  type ImagePlan,
  type ImportProposal,
  type ReplaceProposal,
} from '../../../shared/agent.ts'
import { states, type Patch, type Sample } from '../../../shared/library.ts'
import {
  requireValid,
  validCategoryName,
  validFilename,
  validText,
} from './ref-table.ts'
import type { RefTable, ToolArgs, ToolDefinition, ToolSessionContext } from './types.ts'

export type ProposalMutators = {
  changes: Map<number, Patch>
  deletions: Map<number, string>
  imports: ImportProposal[]
  replacements: ReplaceProposal[]
  setImagePlan: (plan: ImagePlan) => void
}

export function createProposalTools(
  refs: RefTable,
  context: ToolSessionContext,
  mutators: ProposalMutators,
): ToolDefinition[] {
  const { activeSamples, resolveRef, sample, idsSchema, refIdSchema } = refs
  const { changes, deletions, imports, replacements, setImagePlan } = mutators
  const validateIds: (ids: unknown) => asserts ids is number[] = refs.validateIds

  const attachments = context.attachments ?? []
  const rawRoots =
    context.scanRoots?.filter(
      (d) => d !== '.' && !/^(?:\.studio|dashboard)$/i.test(d),
    ) ?? ['references', 'inputs', 'tasks', 'retained']
  const allowedDirs = rawRoots.length
    ? rawRoots
    : ['references', 'inputs', 'tasks', 'retained']

  function validateAttachmentId(attachmentId: unknown): AttachmentRef {
    requireValid(
      typeof attachmentId === 'number' &&
        Number.isInteger(attachmentId) &&
        attachmentId >= 1 &&
        attachmentId <= attachments.length,
    )
    return attachments[attachmentId - 1]
  }

  function proposeField(
    name: string,
    field: keyof Patch,
    description: string,
    schema: ToolArgs,
  ): ToolDefinition {
    return {
      name,
      kind: 'propose',
      description,
      properties: {
        ids: idsSchema,
        value: { type: 'string', ...schema },
      },
      required: ['ids', 'value'],
      execute({ ids, value }) {
        validateIds(ids)
        requireValid(validText(value, field === 'note' ? 1000 : 64))
        if (field === 'decision') requireValid(states.some((s) => s === value))
        if (field === 'category' || field === 'subcategory')
          requireValid(validCategoryName(value))
        for (const key of ids) {
          const original = sample(key)
          const patch = changes.get(key) ?? {}
          requireValid(!(field in patch) || patch[field] === value)
          if (original[field] !== value)
            changes.set(key, { ...patch, [field]: value })
        }
        return { status: 'preview_only', targets: ids.length }
      },
    }
  }

  return [
    {
      name: 'propose_category',
      kind: 'propose',
      description:
        '为指定样本提议分类（可选同时设置二级分类 subcategory），可新建，空字符串表示移除分类。',
      properties: {
        ids: idsSchema,
        value: { type: 'string', maxLength: 64 },
        subcategory: { type: 'string', maxLength: 64 },
      },
      required: ['ids', 'value'],
      execute({ ids, value, subcategory }) {
        validateIds(ids)
        requireValid(validCategoryName(value))
        if (subcategory !== undefined) {
          requireValid(validCategoryName(subcategory))
          if (subcategory !== '') requireValid(value !== '')
        }
        for (const key of ids) {
          const original = sample(key)
          const patch = changes.get(key) ?? {}
          requireValid(!('category' in patch) || patch.category === value)
          const next: Patch = { ...patch }
          if (original.category !== value) next.category = value
          if (subcategory !== undefined) {
            requireValid(
              !('subcategory' in patch) || patch.subcategory === subcategory,
            )
            if ((original.subcategory ?? '') !== subcategory)
              next.subcategory = subcategory
          } else if (
            original.category !== value &&
            original.subcategory &&
            !('subcategory' in patch)
          ) {
            next.subcategory = ''
          }
          if (Object.keys(next).length) changes.set(key, next)
        }
        return { status: 'preview_only', targets: ids.length }
      },
    },
    {
      name: 'propose_subcategory',
      kind: 'propose',
      description:
        '为指定样本提议二级分类（目标样本必须已有或已在本轮提议一级分类）。空字符串表示清空二级分类。',
      properties: {
        ids: idsSchema,
        value: { type: 'string', maxLength: 64 },
      },
      required: ['ids', 'value'],
      execute({ ids, value }) {
        validateIds(ids)
        requireValid(validCategoryName(value))
        for (const key of ids) {
          const original = sample(key)
          const patch = changes.get(key) ?? {}
          const effectiveCategory =
            patch.category !== undefined ? patch.category : original.category
          requireValid(Boolean(effectiveCategory))
          requireValid(!('subcategory' in patch) || patch.subcategory === value)
          if ((original.subcategory ?? '') !== value)
            changes.set(key, { ...patch, subcategory: value })
        }
        return { status: 'preview_only', targets: ids.length }
      },
    },
    proposeField('propose_decision', 'decision', '为指定样本提议采用状态。', {
      enum: states,
    }),
    proposeField(
      'propose_note',
      'note',
      '提议替换指定样本的备注，空字符串表示清空。',
      { maxLength: 1000 },
    ),
    {
      name: 'propose_generate_image',
      kind: 'propose',
      description:
        '提议使用本机代理生成或编辑图片（仅预览计划，需用户点击执行并确认后才会调用生图工具）。',
      properties: {
        prompt: { type: 'string', minLength: 1, maxLength: 4000 },
        mode: { type: 'string', enum: ['generate', 'edit'] },
        reference_ids: {
          type: 'array',
          items: refIdSchema,
          maxItems: visionLimit,
        },
        reference_category: { type: 'string', maxLength: 64 },
        reference_subcategory: { type: 'string', maxLength: 64 },
        target_category: { type: 'string', maxLength: 64 },
        target_subcategory: { type: 'string', maxLength: 64 },
      },
      required: ['prompt', 'mode'],
      execute(args) {
        requireValid(
          validText(args.prompt, 4000) && args.prompt.trim().length > 0,
        )
        const mode = args.mode
        requireValid(mode === 'generate' || mode === 'edit')
        const targetCategory =
          args.target_category === undefined
            ? undefined
            : (requireValid(validCategoryName(args.target_category)),
              args.target_category || undefined)
        const targetSubcategory =
          args.target_subcategory === undefined
            ? undefined
            : (requireValid(validCategoryName(args.target_subcategory)),
              args.target_subcategory || undefined)
        if (targetSubcategory) requireValid(Boolean(targetCategory))

        const chosen: Sample[] = []
        const seenPaths = new Set<string>()
        const addRef = (s: Sample) => {
          if (!s.content_sha256 || !s.sample_id) return false
          if (seenPaths.has(s.path)) return false
          if (chosen.length >= visionLimit) return false
          seenPaths.add(s.path)
          chosen.push(s)
          return true
        }

        if (args.reference_ids !== undefined) {
          requireValid(
            Array.isArray(args.reference_ids) &&
              args.reference_ids.length <= visionLimit,
          )
          for (const ref of args.reference_ids) {
            const s = resolveRef(ref)
            addRef(s)
          }
        }

        const refCat =
          args.reference_category === undefined
            ? undefined
            : (requireValid(validCategoryName(args.reference_category)),
              args.reference_category)
        const refSub =
          args.reference_subcategory === undefined
            ? undefined
            : (requireValid(validCategoryName(args.reference_subcategory)),
              args.reference_subcategory)

        if (refCat !== undefined && chosen.length < visionLimit) {
          const matching = activeSamples.filter(
            (s) =>
              Boolean(s.content_sha256) &&
              Boolean(s.sample_id) &&
              s.category === refCat &&
              (refSub === undefined || (s.subcategory ?? '') === refSub),
          )
          const order = (s: Sample) =>
            s.decision === 'accepted' ? 0 : s.decision === 'pending' ? 1 : 2
          matching.sort((a, b) => order(a) - order(b))
          const preferred = matching.filter((s) => s.decision !== 'rejected')
          const pool = preferred.length ? preferred : matching
          for (const s of pool) {
            if (chosen.length >= visionLimit) break
            addRef(s)
          }
        }

        if (mode === 'edit') requireValid(chosen.length >= 1)

        setImagePlan({
          prompt: args.prompt.trim(),
          mode,
          referenceSampleIds: chosen.map((s) => s.sample_id!),
          referencePaths: chosen.map((s) => s.path),
          ...(targetCategory ? { targetCategory } : {}),
          ...(targetSubcategory ? { targetSubcategory } : {}),
        })
        return {
          status: 'preview_only',
          mode,
          reference_count: chosen.length,
        }
      },
    },
    {
      name: 'propose_import_attachment',
      kind: 'propose',
      description:
        '将用户粘贴/拖入的附件图片提议导入为项目新样本（仅预览，需用户确认后写入磁盘）。',
      properties: {
        attachment_id: {
          type: 'integer',
          minimum: 1,
          maximum: Math.max(1, attachments.length),
        },
        directory: { type: 'string', enum: allowedDirs },
        filename: { type: 'string', minLength: 1, maxLength: 180 },
        title: { type: 'string', maxLength: 200 },
        category: { type: 'string', maxLength: 64 },
        subcategory: { type: 'string', maxLength: 64 },
        decision: { type: 'string', enum: states },
        note: { type: 'string', maxLength: 1000 },
      },
      required: ['attachment_id', 'directory', 'filename'],
      execute(args) {
        const att = validateAttachmentId(args.attachment_id)
        requireValid(
          typeof args.directory === 'string' &&
            allowedDirs.includes(args.directory),
        )
        requireValid(validFilename(args.filename))
        const title =
          args.title === undefined
            ? undefined
            : (requireValid(validText(args.title, 200)),
              args.title.trim() || undefined)
        const category =
          args.category === undefined
            ? undefined
            : (requireValid(validCategoryName(args.category)),
              args.category || undefined)
        const subcategory =
          args.subcategory === undefined
            ? undefined
            : (requireValid(validCategoryName(args.subcategory)),
              args.subcategory || undefined)
        if (subcategory) requireValid(Boolean(category))
        const decision =
          args.decision === undefined
            ? undefined
            : (() => {
                const found = states.find((s) => s === args.decision)
                requireValid(found)
                return found
              })()
        const note =
          args.note === undefined
            ? undefined
            : (requireValid(validText(args.note, 1000)), args.note)
        imports.push({
          uploadId: att.uploadId,
          sha256: att.sha256,
          directory: args.directory,
          filename: args.filename,
          ...(title ? { title } : {}),
          ...(category ? { category } : {}),
          ...(subcategory ? { subcategory } : {}),
          ...(decision ? { decision } : {}),
          ...(note !== undefined ? { note } : {}),
        })
        return {
          status: 'preview_only',
          attachment_id: args.attachment_id,
          directory: args.directory,
          filename: args.filename,
        }
      },
    },
    {
      name: 'propose_replace_sample',
      kind: 'propose',
      description:
        '将用户粘贴/拖入的附件图片提议替换已有样本文件（保留原路径，需用户确认后执行）。',
      properties: {
        attachment_id: {
          type: 'integer',
          minimum: 1,
          maximum: Math.max(1, attachments.length),
        },
        target_id: refIdSchema,
        reason: { type: 'string', minLength: 1, maxLength: 300 },
        category: { type: 'string', maxLength: 64 },
        subcategory: { type: 'string', maxLength: 64 },
        decision: { type: 'string', enum: states },
        note: { type: 'string', maxLength: 1000 },
      },
      required: ['attachment_id', 'target_id', 'reason'],
      execute(args) {
        const att = validateAttachmentId(args.attachment_id)
        const target = resolveRef(args.target_id)
        requireValid(target.sample_id && target.content_sha256)
        requireValid(
          validText(args.reason, 300) && args.reason.trim().length > 0,
        )
        const category =
          args.category === undefined
            ? undefined
            : (requireValid(validCategoryName(args.category)),
              args.category || undefined)
        const subcategory =
          args.subcategory === undefined
            ? undefined
            : (requireValid(validCategoryName(args.subcategory)),
              args.subcategory || undefined)
        if (subcategory) requireValid(Boolean(category || target.category))
        const decision =
          args.decision === undefined
            ? undefined
            : (() => {
                const found = states.find((s) => s === args.decision)
                requireValid(found)
                return found
              })()
        const note =
          args.note === undefined
            ? undefined
            : (requireValid(validText(args.note, 1000)), args.note)
        replacements.push({
          uploadId: att.uploadId,
          sha256: att.sha256,
          targetSampleId: target.sample_id,
          targetPath: target.path,
          targetSha256: target.content_sha256,
          reason: args.reason.trim(),
          ...(category ? { category } : {}),
          ...(subcategory ? { subcategory } : {}),
          ...(decision ? { decision } : {}),
          ...(note !== undefined ? { note } : {}),
        })
        return {
          status: 'preview_only',
          attachment_id: args.attachment_id,
          target_title: target.title.slice(0, 200),
        }
      },
    },
    {
      name: 'propose_delete',
      kind: 'propose',
      description:
        '当用户明确要求删除图片时，提议永久删除指定样本文件（仅预览，需用户在界面确认后才会执行磁盘删除并写入审计日志）。',
      properties: {
        ids: idsSchema,
        reason: { type: 'string', minLength: 1, maxLength: 200 },
      },
      execute({ ids, reason }) {
        validateIds(ids)
        requireValid(validText(reason, 200) && reason.trim().length >= 1)
        for (const key of ids) {
          sample(key)
          deletions.set(key, reason.trim())
        }
        return { status: 'preview_only', delete_targets: ids.length }
      },
    },
  ]
}
