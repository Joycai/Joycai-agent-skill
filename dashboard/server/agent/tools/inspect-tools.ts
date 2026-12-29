import { visionLimit } from '../../../shared/agent.ts'
import type { Sample } from '../../../shared/library.ts'
import { SyncError } from '../../core/errors.ts'
import { requireValid, validText } from './ref-table.ts'
import type { ImageInspectRequest, RefTable, ToolDefinition } from './types.ts'

export function createInspectTool(
  refs: RefTable,
  stageInspect: (req: ImageInspectRequest) => void,
): ToolDefinition {
  const { resolveRef, refFor, refIdSchema } = refs

  return {
    name: 'inspect_images',
    kind: 'inspect',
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
    enabled: (ctx) => Boolean(ctx.allowInspectImages),
    execute({ ids, focus }, ctx) {
      requireValid(
        Array.isArray(ids) && ids.length >= 1 && ids.length <= visionLimit,
      )
      const resolved: Sample[] = []
      const refIds: string[] = []
      const seen = new Set<string>()
      for (const rawRef of ids) {
        const s = resolveRef(rawRef)
        requireValid(s.sample_id && s.content_sha256)
        const ref = refFor(s)
        if (!ref.in_scope && ctx.allowProjectRefs === false)
          throw new SyncError('未授权查看本次范围之外的项目参考图，未生成提案。')
        if (seen.has(s.sample_id))
          throw new SyncError('助手返回了越界目标或无效工具参数，未生成提案。')
        seen.add(s.sample_id)
        resolved.push(s)
        refIds.push(ref.ref_id)
      }
      let cleanFocus: string | undefined
      if (focus !== undefined) {
        requireValid(validText(focus, 300))
        cleanFocus = focus.trim() || undefined
      }
      const req: ImageInspectRequest = {
        samples: resolved,
        refIds,
        focus: cleanFocus,
      }
      if (ctx.inspectImages) {
        return ctx.inspectImages(req)
      }
      stageInspect(req)
      return {
        status: 'pending_inspection',
        count: resolved.length,
      }
    },
  }
}
