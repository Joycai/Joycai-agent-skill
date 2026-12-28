import { visionLimit } from '../app/agent.ts'
import type {
  AttachmentRef,
  Deletion,
  ImagePlan,
  ImportProposal,
  ReplaceProposal,
} from '../app/agent'
import {
  states,
  type Sample,
  type Patch,
  type Change,
  type Meta,
} from '../app/library.ts'
import { SyncError } from './sync.ts'

type Args = Record<string, unknown>
type Field = keyof Patch
type Tool = {
  description: string
  properties: Args
  required?: string[]
  execute: (args: Args) => unknown
}
export type ToolContext = {
  meta?: Meta
  active?: Sample[]
  scanRoots?: string[]
  attachments?: AttachmentRef[]
  allowInspectImages?: boolean
}

const CONTROL_CHARS =
  /[\x00-\x08\x0B\x0C\x0E-\x1F\u202a-\u202e\u2066-\u2069]/u
const IMAGE_EXT = /\.(?:png|jpe?g|webp|gif)$/i

function requireValid(ok: unknown): asserts ok {
  if (!ok) throw new SyncError('助手返回了越界目标或无效工具参数，未生成提案。')
}

function validText(value: unknown, maxLen: number): value is string {
  return (
    typeof value === 'string' &&
    value.length <= maxLen &&
    !CONTROL_CHARS.test(value) &&
    value.isWellFormed()
  )
}

function validCategoryName(value: unknown): value is string {
  return (
    validText(value, 64) &&
    value.trim() === value &&
    value !== '未分类' &&
    !/[\t\r\n]/.test(value)
  )
}

function validFilename(value: unknown): value is string {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim())
    return false
  if (value.length > 180 || CONTROL_CHARS.test(value) || !value.isWellFormed())
    return false
  if (value === '.' || value === '..' || /[/\\:\0]/.test(value)) return false
  return IMAGE_EXT.test(value)
}

// Only ordinals scoped to this run (or session-local p1..pM refs from
// search_samples) cross the provider boundary. Never spread raw project
// paths or sample_id UUIDs into the model context.
export function toolRegistry(
  scope: Sample[],
  notes: boolean,
  context?: ToolContext,
) {
  const changes = new Map<number, Patch>()
  const deletions = new Map<number, string>()
  const imports: ImportProposal[] = []
  const replacements: ReplaceProposal[] = []
  let imagePlan: ImagePlan | undefined
  let pendingInspect:
    | { samples: Sample[]; refIds: string[]; focus?: string }
    | undefined
  let matches: string[] | undefined

  const activeSamples = context?.active ?? scope
  const attachments = context?.attachments ?? []
  const rawRoots =
    context?.scanRoots?.filter(
      (d) => d !== '.' && !/^(?:\.studio|dashboard)$/i.test(d),
    ) ?? ['references', 'inputs', 'tasks', 'retained']
  const allowedDirs = rawRoots.length
    ? rawRoots
    : ['references', 'inputs', 'tasks', 'retained']

  const scopeBySampleId = new Map<string, number>()
  scope.forEach((s, i) => {
    if (s.sample_id) scopeBySampleId.set(s.sample_id, i + 1)
  })
  const projectRefs = new Map<string, Sample>()
  const bySampleId = new Map<string, string>()

  function refFor(s: Sample): { ref_id: string; in_scope: boolean } {
    if (s.sample_id && scopeBySampleId.has(s.sample_id)) {
      return { ref_id: String(scopeBySampleId.get(s.sample_id)!), in_scope: true }
    }
    const key = s.sample_id || s.path
    let ref = bySampleId.get(key)
    if (!ref) {
      ref = 'p' + (projectRefs.size + 1)
      projectRefs.set(ref, s)
      bySampleId.set(key, ref)
    }
    return { ref_id: ref, in_scope: false }
  }

  function resolveRef(ref: unknown): Sample {
    if (typeof ref === 'number') {
      requireValid(Number.isInteger(ref) && ref >= 1 && ref <= scope.length)
      return scope[ref - 1]
    }
    if (typeof ref === 'string') {
      if (/^[1-9]\d*$/.test(ref)) {
        const n = Number(ref)
        requireValid(n >= 1 && n <= scope.length)
        return scope[n - 1]
      }
      if (/^p[1-9]\d*$/.test(ref)) {
        const found = projectRefs.get(ref)
        requireValid(found)
        return found
      }
    }
    throw new SyncError('助手返回了越界目标或无效工具参数，未生成提案。')
  }

  const idSchema = { type: 'integer', minimum: 1, maximum: Math.max(1, scope.length) }
  const refIdSchema = {
    anyOf: [
      { type: 'integer', minimum: 1, maximum: Math.max(1, scope.length) },
      { type: 'string', pattern: '^(?:[1-9]\\d*|p[1-9]\\d*)$' },
    ],
  }
  const idsSchema = {
    type: 'array',
    items: idSchema,
    minItems: 1,
    maxItems: Math.max(1, scope.length),
    uniqueItems: true,
  }

  const summary = {
    total: scope.length,
    uncategorized: scope.filter((s) => !s.category).length,
    ...Object.fromEntries(
      states.map((value) => [
        value,
        scope.filter((s) => s.decision === value).length,
      ]),
    ),
  }

  function sample(key: unknown) {
    requireValid(
      typeof key === 'number' &&
        Number.isInteger(key) &&
        key >= 1 &&
        key <= scope.length,
    )
    return scope[key - 1]
  }
  function read(key: number) {
    const s = sample(key)
    return {
      id: key,
      title: s.title.slice(0, 200),
      category: s.category,
      ...(s.subcategory ? { subcategory: s.subcategory } : {}),
      decision: s.decision,
      ...(notes ? { note: s.note.slice(0, 1000) } : {}),
    }
  }
  function validateIds(ids: unknown): asserts ids is number[] {
    requireValid(
      scope.length >= 1 &&
        Array.isArray(ids) &&
        ids.length >= 1 &&
        ids.length <= scope.length &&
        new Set(ids).size === ids.length,
    )
  }
  function validateAttachmentId(attachmentId: unknown): AttachmentRef {
    requireValid(
      typeof attachmentId === 'number' &&
        Number.isInteger(attachmentId) &&
        attachmentId >= 1 &&
        attachmentId <= attachments.length,
    )
    return attachments[attachmentId - 1]
  }

  function propose(field: Field, description: string, schema: Args): Tool {
    return {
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

  const registry = new Map<string, Tool>([
    [
      'summarize',
      {
        description: '统计本次范围内的采用和未分类数量。',
        properties: {},
        execute: () => summary,
      },
    ],
    [
      'list_samples',
      {
        description: '列出本次范围内所有样本，id 是本次序号。',
        properties: {},
        execute: () => scope.map((_, i) => read(i + 1)),
      },
    ],
    [
      'get_sample',
      {
        description: '查询一条样本。',
        properties: { id: idSchema },
        execute: (args) => read(args.id as number),
      },
    ],
    [
      'list_categories',
      {
        description: '列出整个项目的所有分类、二级分类及样本数量（包含空分类）。',
        properties: {},
        execute: () => {
          const catCounts = new Map<string, number>()
          const subCounts = new Map<string, Map<string, number>>()
          let uncategorized = 0
          for (const c of context?.meta?.categories ?? []) {
            catCounts.set(c, 0)
            subCounts.set(c, new Map())
          }
          for (const [cat, subs] of Object.entries(
            context?.meta?.subcategories ?? {},
          )) {
            if (!catCounts.has(cat)) catCounts.set(cat, 0)
            let sm = subCounts.get(cat)
            if (!sm) {
              sm = new Map()
              subCounts.set(cat, sm)
            }
            for (const sub of subs) sm.set(sub, 0)
          }
          for (const s of activeSamples) {
            if (!s.category) {
              uncategorized++
              continue
            }
            catCounts.set(s.category, (catCounts.get(s.category) ?? 0) + 1)
            let sm = subCounts.get(s.category)
            if (!sm) {
              sm = new Map()
              subCounts.set(s.category, sm)
            }
            if (s.subcategory) {
              sm.set(s.subcategory, (sm.get(s.subcategory) ?? 0) + 1)
            }
          }
          return {
            categories: Array.from(catCounts, ([name, count]) => ({
              name,
              count,
              subcategories: Array.from(
                subCounts.get(name) ?? new Map<string, number>(),
                ([subName, subCount]) => ({ name: subName, count: subCount }),
              ),
            })),
            uncategorized,
          }
        },
      },
    ],
    [
      'search_samples',
      {
        description:
          '在全项目活跃样本中按标题、分类、二级分类、备注或采用状态检索。返回会话内 ref_id（当前范围内为数字字符串，范围外为 p1..pM）。',
        properties: {
          query: { type: 'string', maxLength: 200 },
          category: { type: 'string', maxLength: 64 },
          subcategory: { type: 'string', maxLength: 64 },
          decision: { type: 'string', enum: states },
          limit: { type: 'integer', minimum: 1, maximum: 50 },
        },
        required: [],
        execute(args) {
          const q =
            args.query === undefined ? '' : (requireValid(validText(args.query, 200)), args.query.trim().toLowerCase())
          const cat =
            args.category === undefined
              ? undefined
              : (requireValid(validText(args.category, 64)), args.category.trim())
          const sub =
            args.subcategory === undefined
              ? undefined
              : (requireValid(validText(args.subcategory, 64)), args.subcategory.trim())
          const decision =
            args.decision === undefined
              ? undefined
              : (requireValid(states.some((s) => s === args.decision)),
                args.decision)
          const limit =
            args.limit === undefined
              ? 20
              : (requireValid(
                  typeof args.limit === 'number' &&
                    Number.isInteger(args.limit) &&
                    args.limit >= 1 &&
                    args.limit <= 50,
                ),
                args.limit)
          const out = []
          for (const s of activeSamples) {
            if (cat !== undefined && s.category !== cat) continue
            if (sub !== undefined && (s.subcategory ?? '') !== sub) continue
            if (decision !== undefined && s.decision !== decision) continue
            if (q) {
              const hay = [
                s.title,
                s.category,
                s.subcategory ?? '',
                notes ? s.note : '',
              ]
                .join('\n')
                .toLowerCase()
              if (!hay.includes(q)) continue
            }
            const ref = refFor(s)
            out.push({
              ref_id: ref.ref_id,
              in_scope: ref.in_scope,
              title: s.title.slice(0, 200),
              category: s.category,
              subcategory: s.subcategory ?? '',
              decision: s.decision,
              has_image: Boolean(s.content_sha256),
            })
            if (out.length >= limit) break
          }
          return out
        },
      },
    ],
    [
      'select_samples',
      {
        description:
          '返回筛选结果供用户选中，不修改样本。一次提交全部匹配序号，无匹配时传空数组。',
        properties: {
          ids: {
            type: 'array',
            items: idSchema,
            maxItems: Math.max(0, scope.length),
            uniqueItems: true,
          },
        },
        execute({ ids }) {
          requireValid(
            matches === undefined &&
              Array.isArray(ids) &&
              ids.length <= scope.length &&
              new Set(ids).size === ids.length,
          )
          matches = ids.map((key) => {
            const { sample_id } = sample(key)
            requireValid(sample_id)
            return sample_id
          })
          return { status: 'preview_only', count: matches.length }
        },
      },
    ],
    [
      'propose_category',
      {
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
            }
            if (Object.keys(next).length) changes.set(key, next)
          }
          return { status: 'preview_only', targets: ids.length }
        },
      },
    ],
    [
      'propose_subcategory',
      {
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
            requireValid(
              !('subcategory' in patch) || patch.subcategory === value,
            )
            if ((original.subcategory ?? '') !== value)
              changes.set(key, { ...patch, subcategory: value })
          }
          return { status: 'preview_only', targets: ids.length }
        },
      },
    ],
    [
      'propose_decision',
      propose('decision', '为指定样本提议采用状态。', { enum: states }),
    ],
    [
      'propose_note',
      propose('note', '提议替换指定样本的备注，空字符串表示清空。', {
        maxLength: 1000,
      }),
    ],
    [
      'propose_generate_image',
      {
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

          imagePlan = {
            prompt: args.prompt.trim(),
            mode,
            referenceSampleIds: chosen.map((s) => s.sample_id!),
            referencePaths: chosen.map((s) => s.path),
            ...(targetCategory ? { targetCategory } : {}),
            ...(targetSubcategory ? { targetSubcategory } : {}),
          }
          return {
            status: 'preview_only',
            mode,
            reference_count: chosen.length,
          }
        },
      },
    ],
    [
      'propose_import_attachment',
      {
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
    ],
    [
      'propose_replace_sample',
      {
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
          if (subcategory)
            requireValid(Boolean(category || target.category))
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
    ],
    [
      'propose_delete',
      {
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
    ],
  ])

  if (context?.allowInspectImages) {
    registry.set('inspect_images', {
      description:
        '按需查看 1 至 8 张样本的缩略图画面。可传入本次范围内的序号（1..N）或通过 search_samples 查到的全项目参考图编号（p1..pM）。超过 8 张图片时请分批调用，先看各分类参考图，再分批查看待整理样本。',
      properties: {
        ids: {
          type: 'array',
          items: refIdSchema,
          minItems: 1,
          maxItems: visionLimit,
          uniqueItems: true,
        },
        focus: { type: 'string', maxLength: 300 },
      },
      required: ['ids'],
      execute({ ids, focus }) {
        requireValid(
          Array.isArray(ids) && ids.length >= 1 && ids.length <= visionLimit,
        )
        const resolved: Sample[] = []
        const refIds: string[] = []
        const seen = new Set<string>()
        for (const rawRef of ids) {
          const s = resolveRef(rawRef)
          requireValid(s.sample_id && s.content_sha256)
          if (seen.has(s.sample_id))
            throw new SyncError('助手返回了越界目标或无效工具参数，未生成提案。')
          seen.add(s.sample_id)
          resolved.push(s)
          refIds.push(refFor(s).ref_id)
        }
        let cleanFocus: string | undefined
        if (focus !== undefined) {
          requireValid(validText(focus, 300))
          cleanFocus = focus.trim() || undefined
        }
        pendingInspect = { samples: resolved, refIds, focus: cleanFocus }
        return {
          status: 'pending_inspection',
          count: resolved.length,
        }
      },
    })
  }

  return {
    summary,
    definitions: Array.from(registry, ([name, t]) => ({
      type: 'function',
      function: {
        name,
        description: t.description,
        parameters: {
          type: 'object',
          properties: t.properties,
          required: t.required ?? Object.keys(t.properties),
          additionalProperties: false,
        },
      },
    })),
    execute(name: string, raw: string) {
      const tool = registry.get(name)
      requireValid(tool)
      let args: unknown
      try {
        args = JSON.parse(raw)
      } catch {
        throw new SyncError('工具参数不完整，未生成提案。')
      }
      requireValid(args && typeof args === 'object' && !Array.isArray(args))
      const obj = args as Args
      const required = tool.required ?? Object.keys(tool.properties)
      requireValid(
        required.every((k) => Object.hasOwn(obj, k)) &&
          Object.keys(obj).every((k) => Object.hasOwn(tool.properties, k)),
      )
      return JSON.stringify(tool.execute(obj))
    },
    matches: () => matches,
    changes: (): Change[] =>
      Array.from(changes, ([key, patch]) => ({
        path: sample(key).path,
        patch,
      })),
    deletions: (): Deletion[] =>
      Array.from(deletions, ([key, reason]) => ({
        path: sample(key).path,
        reason,
      })),
    imagePlan: () => imagePlan,
    imports: () => imports,
    replacements: () => replacements,
    consumeInspect: () => {
      const next = pendingInspect
      pendingInspect = undefined
      return next
    },
  }
}
