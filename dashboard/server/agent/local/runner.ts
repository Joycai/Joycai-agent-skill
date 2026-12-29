import type { DatabaseSync } from 'node:sqlite'
import {
  engineEfforts,
  engines,
  localModelPattern,
  visionLimit,
  type AgentEvent,
  type LocalRoute,
  type RunInput,
} from '../../../shared/agent.ts'
import type { Sample } from '../../../shared/library.ts'
import { SyncError } from '../../core/errors.ts'
import {
  discardImage,
  keepImage,
  pendingImage,
} from '../../media/backends/local-cli-backend.ts'
import { resolveImageBackend } from '../../media/backends/registry.ts'
import { getUpload } from '../../uploads.ts'
import { prepareVisionImages, thumbnailBuffer } from '../../vision-images.ts'
import { organizeInstructions } from '../prompts.ts'
import { collectContext, type ContextProvider } from '../context.ts'
import {
  createToolRegistry,
  type ToolContext,
  type ToolRegistry,
  type ToolSource,
} from '../tools/registry.ts'
import { invokeLocal } from './engines/registry.ts'
import { startLocalMcpServer } from './mcp-server.ts'

export { discardImage, keepImage, pendingImage }

export function validateLocal(input: RunInput) {
  const { local, scope, sendImages, notes, attachments } = input
  const attCount = attachments?.length ?? 0
  if (
    !local ||
    !Array.isArray(scope) ||
    typeof local.engine !== 'string' ||
    !Object.hasOwn(engines, local.engine) ||
    local.authorized !== true ||
    typeof local.stamp !== 'string' ||
    !/^[a-f0-9]{64}$/.test(local.stamp) ||
    !['organize', 'generate', 'edit'].includes(local.mode) ||
    input.modelId !== undefined ||
    input.endpoint !== undefined ||
    input.model !== undefined ||
    input.verifiedAt !== undefined ||
    input.visionVerifiedAt !== undefined ||
    (sendImages !== undefined && typeof sendImages !== 'boolean')
  )
    throw new SyncError('请重新选择本机代理并确认本次授权。')
  if (
    local.model !== undefined &&
    (typeof local.model !== 'string' || !localModelPattern.test(local.model))
  )
    throw new SyncError('本机模型名称无效。')
  if (
    local.effort !== undefined &&
    (typeof local.effort !== 'string' ||
      !engineEfforts[local.engine].includes(local.effort))
  )
    throw new SyncError('该本机代理不支持所选思考强度。')
  if (local.mode === 'generate') {
    if (notes || scope.length > visionLimit)
      throw new SyncError('生成图片最多引用 ' + visionLimit + ' 张参考图。')
    if (scope.length > 0 && sendImages !== true)
      throw new SyncError('使用参考图生成图片需要明确授权图片发送。')
    if (scope.length === 0 && sendImages === true)
      throw new SyncError('生成图片仅接受文字指令。')
  }
  if (
    local.mode === 'edit' &&
    (scope.length < 1 ||
      scope.length > visionLimit ||
      notes ||
      sendImages !== true)
  )
    throw new SyncError('修改图片需要明确授权 1 至 ' + visionLimit + ' 张图片。')
  if (local.mode === 'organize') {
    if (attCount > visionLimit)
      throw new SyncError('附件图片数量不能超过 ' + visionLimit + ' 张。')
  }
  return local
}

function decodeFallback(text: string, registry: ToolRegistry) {
  let result
  try {
    result = JSON.parse(
      text.replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gi, ''),
    )
  } catch {
    throw new SyncError('本机助手未返回完整的 JSON 答复，没有应用修改。')
  }
  if (
    typeof result?.answer !== 'string' ||
    !result.answer.trim() ||
    result.answer.length > 12000 ||
    !Array.isArray(result.calls) ||
    result.calls.length > 32 ||
    (result.continue !== undefined && typeof result.continue !== 'boolean')
  )
    throw new SyncError('本机助手答复格式不正确或超限。')
  const calls: { name: string; id: string }[] = []
  const toolResults: { name: string; result: unknown }[] = []
  let inspectCount = 0
  for (const call of result.calls) {
    if (typeof call?.name !== 'string' || !registry.has(call.name))
      throw new SyncError('本机助手提出了不支持的操作。')
    if (registry.kindOf(call.name) === 'inspect') {
      inspectCount++
      if (inspectCount > 1)
        throw new SyncError('单轮只能调用一次 inspect_images。')
    }
    const output = registry.execute(call.name, JSON.stringify(call.args ?? {}))
    calls.push({ name: call.name, id: 'local-' + calls.length })
    if (registry.isReadOnly(call.name)) {
      toolResults.push({ name: call.name, result: JSON.parse(output) })
    }
  }
  const inspectRequest = registry.consumeInspect()
  const shouldContinue =
    Boolean(inspectRequest) ||
    result.continue === true ||
    (calls.length > 0 && calls.every((c) => registry.isReadOnly(c.name)))
  return {
    text: result.answer as string,
    calls,
    toolResults,
    inspectRequest,
    shouldContinue,
  }
}

function unwrapAnswer(text: string) {
  const cleaned = text.trim()
  if (!cleaned) return '已完成处理，请核对提案。'
  try {
    const parsed = JSON.parse(
      cleaned.replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gi, ''),
    )
    if (typeof parsed?.answer === 'string' && parsed.answer.trim()) {
      return parsed.answer.trim().slice(0, 12000)
    }
  } catch {
    // Plain text response from native MCP agent loop.
  }
  return cleaned.slice(0, 12000)
}

function tryParseFallbackJson(text: string) {
  try {
    const parsed = JSON.parse(
      text.replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gi, ''),
    )
    if (
      typeof parsed?.answer === 'string' &&
      parsed.answer.trim() &&
      Array.isArray(parsed.calls)
    ) {
      return true
    }
  } catch {
    // Not a fallback JSON tool envelope.
  }
  return false
}

export async function localTurn(
  db: DatabaseSync,
  route: LocalRoute,
  input: RunInput,
  scope: Sample[],
  signal: AbortSignal,
  history: unknown[],
  context?: ToolContext,
  emit?: (event: AgentEvent) => void,
  extensions?: {
    toolSources?: readonly ToolSource[]
    contextProviders?: readonly ContextProvider[]
  },
) {
  const { mode } = route
  const { query, id, thread } = input
  const registry = createToolRegistry(scope, input.notes, {
    ...context,
    allowInspectImages: mode === 'organize' && input.sendImages === true,
    allowProjectRefs: input.allowProjectRefs === true,
  })
  if (extensions?.toolSources?.length) {
    await registry.applySources(extensions.toolSources)
  }
  const extraContext = extensions?.contextProviders?.length
    ? await collectContext(extensions.contextProviders, {
        projectId: id,
        meta: context?.meta,
        scope,
        mode: 'local',
      })
    : []
  if (mode === 'organize') {
    const categoriesTree = JSON.parse(registry.execute('list_categories', '{}'))
    const samplesList = JSON.parse(registry.execute('list_samples', '{}'))
    const attachmentsMeta = (input.attachments ?? []).map((a, i) => ({
      id: i + 1,
      name: a.name || 'attachment-' + (i + 1),
      ...(a.width ? { width: a.width } : {}),
      ...(a.height ? { height: a.height } : {}),
    }))
    const upfrontSamples =
      input.sendImages === true && scope.length > 0 && scope.length <= visionLimit
    const upfrontImages = upfrontSamples
      ? (await prepareVisionImages(db, id, scope, signal)).map((url) =>
          Buffer.from(url.split(',')[1], 'base64'),
        )
      : []
    const attachmentImages: Buffer[] = []
    for (const att of input.attachments ?? []) {
      const stored = getUpload(id, thread, att.uploadId, att.sha256)
      const url = await thumbnailBuffer(stored.buffer, signal)
      attachmentImages.push(Buffer.from(url.split(',')[1], 'base64'))
    }

    const maxLocalRounds = 14
    const maxVisionBatches = 14
    const maxInspected = 100
    let visionBatches = 0
    let inspectedTotal = upfrontSamples ? scope.length : 0
    let pendingInspect:
      | { samples: Sample[]; refIds: string[]; focus?: string }
      | undefined
    const transcript: {
      round: number
      answer: string
      tool_results?: { name: string; result: unknown }[]
      inspected_refs?: string[]
    }[] = []
    const allCalls: { name: string; id: string }[] = []
    let lastText = ''

    const mcp = await startLocalMcpServer({
      db,
      projectId: id,
      registry,
      signal,
      emit,
      maxVisionBatches,
      maxInspectedImages: maxInspected,
    })
    try {
      for (let round = 1; round <= maxLocalRounds; round++) {
        signal.throwIfAborted()
        if (round > 1) emit?.({ type: 'round', round })

        let inspectImages: Buffer[] = []
        let inspectBatchMeta:
          | {
              file: string
              ref_id: string
              title: string
              category: string
              subcategory?: string
            }[]
          | undefined
        let inspectFocus: string | undefined
        if (pendingInspect) {
          if (
            visionBatches >= maxVisionBatches ||
            inspectedTotal + pendingInspect.samples.length > maxInspected
          )
            throw new SyncError('本次看图批次或总张数已达上限，请缩小范围后重试。')
          emit?.({
            type: 'vision',
            stage: 'prepare',
            count: pendingInspect.samples.length,
          })
          const urls = await prepareVisionImages(
            db,
            id,
            pendingInspect.samples,
            signal,
          )
          inspectImages = urls.map((url) =>
            Buffer.from(url.split(',')[1], 'base64'),
          )
          emit?.({
            type: 'vision',
            stage: 'analyze',
            count: pendingInspect.samples.length,
          })
          inspectBatchMeta = pendingInspect.samples.map((s, idx) => ({
            file: 'inspect-' + (idx + 1) + '.jpg',
            ref_id: pendingInspect!.refIds[idx],
            title: s.title.slice(0, 200),
            category: s.category,
            ...(s.subcategory ? { subcategory: s.subcategory } : {}),
          }))
          inspectFocus = pendingInspect.focus
          visionBatches++
          inspectedTotal += pendingInspect.samples.length
          pendingInspect = undefined
        }

        const visualHints: string[] = []
        if (extraContext.length) {
          for (const frag of extraContext) visualHints.push(frag.content)
        }
        if (round === 1 && upfrontSamples) {
          visualHints.push(
            `请依次查看 sample-1.jpg 至 sample-${scope.length}.jpg，图片与样本序号一一对应。`,
          )
        } else if (round === 1 && input.sendImages && scope.length > visionLimit) {
          visualHints.push(
            `已授权分批看图（共 ${scope.length} 张，单次最多查看 ${visionLimit} 张）。请先调用 inspect_images 查看各分类的代表参考图（可结合 search_samples 查找），再分批调用 inspect_images 查看待整理样本并提交提案，最后输出简短中文总结。`,
          )
        } else if (!input.sendImages) {
          visualHints.push('没有提供样本图片，不可声称看过样本画面。')
        }
        if (round === 1 && attachmentsMeta.length) {
          visualHints.push(
            `用户附加了 ${attachmentsMeta.length} 张图片：attachment-1.jpg 至 attachment-${attachmentsMeta.length}.jpg，编号与 attachments.id 一一对应。`,
          )
        }
        if (inspectBatchMeta?.length) {
          visualHints.push(
            `本轮已在当前目录提供 inspect-1.jpg 至 inspect-${inspectBatchMeta.length}.jpg，与 inspect_batch 一一对应，请直接查看画面${inspectFocus ? '（关注：' + inspectFocus + '）' : ''}。`,
          )
        }

        const payload: Record<string, unknown> = {
          query,
          history,
          round,
          categories: categoriesTree,
          samples: samplesList,
          ...(round === 1 && attachmentsMeta.length
            ? { attachments: attachmentsMeta }
            : {}),
          ...(inspectBatchMeta?.length
            ? { inspect_batch: inspectBatchMeta }
            : {}),
          ...(transcript.length ? { transcript } : {}),
          staged_changes_count: registry.changes().length,
        }
        let prompt =
          organizeInstructions +
          visualHints.join('') +
          '\n' +
          JSON.stringify(payload)
        while (Buffer.byteLength(prompt) > 128000 && transcript.length > 1) {
          transcript.shift()
          prompt =
            organizeInstructions +
            visualHints.join('') +
            '\n' +
            JSON.stringify({ ...payload, transcript })
        }
        if (Buffer.byteLength(prompt) > 128000)
          throw new SyncError('内容过长，请缩小范围再试。')

        const { text } = await invokeLocal(
          route,
          prompt,
          round === 1 ? upfrontImages : [],
          signal,
          {
            ...(round === 1 && attachmentImages.length
              ? { attachmentImages }
              : {}),
            ...(inspectImages.length ? { inspectImages } : {}),
            ...(round === 1
              ? {
                  mcp: {
                    url: mcp.url,
                    token: mcp.token,
                    onWorkDir: mcp.setWorkDir,
                  },
                }
              : {}),
          },
        )
        // Native MCP Agent Loop ran inside this single CLI process.
        if (round === 1 && mcp.calls.length > 0) {
          return {
            text: unwrapAnswer(text),
            calls: mcp.calls,
            registry,
          }
        }
        // Pure plain-text Q&A (no MCP calls and not a legacy JSON envelope).
        if (round === 1 && !tryParseFallbackJson(text)) {
          return {
            text: text.trim().slice(0, 12000) || '已完成处理。',
            calls: [],
            registry,
          }
        }
        // Legacy JSON fallback loop (used when CLI didn't mount MCP).
        const reply = decodeFallback(text, registry)
        lastText = reply.text
        for (const c of reply.calls) {
          const callId = `local-r${round}-${allCalls.length}`
          allCalls.push({ name: c.name, id: callId })
          emit?.({ type: 'tool', name: c.name, callId })
        }
        if (!reply.shouldContinue) {
          return { text: reply.text, calls: allCalls, registry }
        }
        transcript.push({
          round,
          answer: reply.text.slice(0, 1500),
          ...(reply.toolResults.length ? { tool_results: reply.toolResults } : {}),
          ...(inspectBatchMeta?.length
            ? { inspected_refs: inspectBatchMeta.map((m) => m.ref_id) }
            : {}),
        })
        pendingInspect = reply.inspectRequest
      }

      const hasStaged = !!(
        registry.changes().length ||
        registry.deletions().length ||
        registry.matches() ||
        registry.imagePlan() ||
        registry.imports().length ||
        registry.replacements().length
      )
      if (hasStaged) {
        return {
          text: lastText + '\n（已达本机代理轮次上限，以上为目前已累积的提案。）',
          calls: allCalls,
          registry,
        }
      }
      throw new SyncError('本机助手达到轮次上限，请缩小范围或分步提问。')
    } finally {
      await mcp.close()
    }
  }

  const backend = resolveImageBackend({
    db,
    projectId: id,
    route,
    samples: scope,
    prompt: query,
    signal,
  })
  const { artwork, png } = await backend.generate({
    db,
    projectId: id,
    route,
    samples: scope,
    prompt: query,
    signal,
  })
  return {
    registry,
    artwork,
    png,
    calls: [],
    text:
      mode === 'edit'
        ? '已生成修改版，原图保持不变。'
        : '图片已生成，请预览后确认是否加入项目。',
  }
}

export async function executeImagePlan(
  db: DatabaseSync,
  route: LocalRoute,
  projectId: string,
  planSamples: Sample[],
  promptText: string,
  signal: AbortSignal,
  targetCategory?: string,
  targetSubcategory?: string,
) {
  const backend = resolveImageBackend({
    db,
    projectId,
    route,
    samples: planSamples,
    prompt: promptText,
    signal,
    targetCategory,
    targetSubcategory,
  })
  return backend.generate({
    db,
    projectId,
    route,
    samples: planSamples,
    prompt: promptText,
    signal,
    targetCategory,
    targetSubcategory,
  })
}
