import type { DatabaseSync } from 'node:sqlite'
import type { FetchedModel } from '../../shared/providers.ts'
import { matchModelPreset } from '../../shared/model-presets.ts'
import { SyncError } from '../core/errors.ts'
import {
  assertSafeOrigin,
  deriveBaseUrl,
  resolveProviderKey,
} from './secrets.ts'
import { getProvider, schema } from './store.ts'

export async function fetchProviderModels(
  db: DatabaseSync,
  request: { providerId: string; standard: 'openai' | 'gemini' | 'anthropic' },
  client: AbortSignal,
): Promise<{ models: FetchedModel[] }> {
  schema(db)
  if (
    request.standard !== 'openai' &&
    request.standard !== 'gemini' &&
    request.standard !== 'anthropic'
  )
    throw new SyncError('不支持的模型拉取标准。')
  const p = getProvider(db, request.providerId)
  const baseUrl = deriveBaseUrl(p).replace(/\/+$/, '')
  const apiKey = await resolveProviderKey(p)
  const listUrl =
    request.standard === 'gemini'
      ? `${baseUrl}${baseUrl.endsWith('/v1beta') ? '' : '/v1beta'}/models`
      : `${baseUrl}${baseUrl.endsWith('/v1') ? '' : '/v1'}/models`
  const { auth } = assertSafeOrigin(listUrl, p.auth) && { auth: p.auth }
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (request.standard === 'anthropic') {
    headers['anthropic-version'] = '2023-06-01'
  }
  if (apiKey && auth !== 'none') {
    if (request.standard === 'openai')
      headers.Authorization = 'Bearer ' + apiKey
    else if (request.standard === 'anthropic') headers['x-api-key'] = apiKey
    else headers['x-goog-api-key'] = apiKey
  }
  const signal = AbortSignal.any([client, AbortSignal.timeout(20000)])
  let payload: unknown
  try {
    const res = await fetch(listUrl, {
      method: 'GET',
      cache: 'no-store',
      redirect: 'error',
      signal,
      headers,
    })
    if (!res.ok) {
      await res.body?.cancel().catch(() => {})
      throw new SyncError(
        `拉取模型列表失败（HTTP ${res.status}），请检查域名、凭据与协议标准。`,
      )
    }
    const maxBytes = 2 * 1024 * 1024
    if (!res.body) {
      payload = await res.json()
    } else {
      const reader = res.body.getReader()
      const chunks: Uint8Array[] = []
      let total = 0
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          total += value.byteLength
          if (total > maxBytes) {
            await reader.cancel().catch(() => {})
            throw new SyncError('模型列表响应超过 2 MiB 限制。')
          }
          chunks.push(value)
        }
      } finally {
        try {
          reader.releaseLock()
        } catch {
          // ignore if locked by pending cancel
        }
      }
      const decoder = new TextDecoder()
      const text = chunks.map((c) => decoder.decode(c, { stream: true })).join('') + decoder.decode()
      payload = JSON.parse(text)
    }
  } catch (error) {
    if (signal.aborted) throw new SyncError('拉取模型列表已取消或超时。')
    if (error instanceof SyncError) throw error
    throw new SyncError('无法连接到模型列表接口，请检查网络和域名设置。')
  }

  const byId = new Map<string, FetchedModel>()
  if (request.standard === 'openai' || request.standard === 'anthropic') {
    const list = (payload as { data?: unknown })?.data
    if (!Array.isArray(list))
      throw new SyncError(
        request.standard === 'anthropic'
          ? '上游响应不符合 Claude /models 标准（缺少 data 数组）。'
          : '上游响应不符合 OpenAI /models 标准（缺少 data 数组）。',
      )
    for (const item of list) {
      if (!item || typeof item !== 'object') continue
      const row = item as { id?: unknown; display_name?: unknown }
      const id = row.id
      if (typeof id !== 'string' || !id.trim() || /\s/.test(id.trim())) continue
      const cleanId = id.trim()
      const preset = matchModelPreset(cleanId)
      const displayName =
        typeof row.display_name === 'string' && row.display_name.trim()
          ? row.display_name.trim().slice(0, 80)
          : undefined
      byId.set(cleanId, {
        id: cleanId,
        ...(displayName ? { name: displayName } : {}),
        ...(preset
          ? {
              category: preset.category,
              protocol: preset.protocol,
              ...(preset.streaming !== undefined
                ? { streaming: preset.streaming }
                : {}),
              ...(preset.supportsImageEdit !== undefined
                ? { supportsImageEdit: preset.supportsImageEdit }
                : {}),
              ...(preset.defaultAspectRatio
                ? { defaultAspectRatio: preset.defaultAspectRatio }
                : {}),
              ...(preset.defaultImageQuality
                ? { defaultImageQuality: preset.defaultImageQuality }
                : {}),
              ...(preset.defaultImageResolution
                ? { defaultImageResolution: preset.defaultImageResolution }
                : {}),
              ...(preset.defaultImageFormat
                ? { defaultImageFormat: preset.defaultImageFormat }
                : {}),
              ...(preset.defaultImageBackground
                ? { defaultImageBackground: preset.defaultImageBackground }
                : {}),
              contextWindow: preset.contextWindow,
              maxTokens: preset.maxTokens,
              supportsVision: preset.supportsVision,
              reasoningEfforts: [...preset.reasoningEfforts],
              ...(preset.defaultEffort
                ? { defaultEffort: preset.defaultEffort }
                : {}),
            }
          : request.standard === 'anthropic'
            ? { category: 'llm' as const, protocol: 'anthropic-messages' as const }
            : {}),
      })
    }
  } else {
    const list = (payload as { models?: unknown })?.models
    if (!Array.isArray(list))
      throw new SyncError('上游响应不符合 Gemini /models 标准（缺少 models 数组）。')
    for (const item of list) {
      if (!item || typeof item !== 'object') continue
      const row = item as {
        name?: unknown
        displayName?: unknown
        inputTokenLimit?: unknown
        outputTokenLimit?: unknown
      }
      if (typeof row.name !== 'string' || !row.name.trim()) continue
      const cleanId = row.name.trim().replace(/^models\//, '')
      if (!cleanId || /\s/.test(cleanId)) continue
      const preset = matchModelPreset(cleanId)
      const inputLimit =
        typeof row.inputTokenLimit === 'number' &&
        Number.isInteger(row.inputTokenLimit) &&
        row.inputTokenLimit >= 4096
          ? Math.min(row.inputTokenLimit, 4194304)
          : undefined
      const outputLimit =
        typeof row.outputTokenLimit === 'number' &&
        Number.isInteger(row.outputTokenLimit) &&
        row.outputTokenLimit >= 1
          ? Math.min(row.outputTokenLimit, 262144)
          : undefined
      byId.set(cleanId, {
        id: cleanId,
        ...(typeof row.displayName === 'string' &&
          row.displayName.trim() && { name: row.displayName.trim().slice(0, 80) }),
        category: preset?.category ?? 'llm',
        protocol: preset?.protocol ?? 'gemini',
        ...(preset?.streaming !== undefined
          ? { streaming: preset.streaming }
          : {}),
        ...(preset?.supportsImageEdit !== undefined
          ? { supportsImageEdit: preset.supportsImageEdit }
          : {}),
        ...(preset?.defaultAspectRatio
          ? { defaultAspectRatio: preset.defaultAspectRatio }
          : {}),
        ...(preset?.defaultImageQuality
          ? { defaultImageQuality: preset.defaultImageQuality }
          : {}),
        ...(preset?.defaultImageResolution
          ? { defaultImageResolution: preset.defaultImageResolution }
          : {}),
        ...(preset?.defaultImageFormat
          ? { defaultImageFormat: preset.defaultImageFormat }
          : {}),
        ...(preset?.defaultImageBackground
          ? { defaultImageBackground: preset.defaultImageBackground }
          : {}),
        ...(inputLimit !== undefined || preset
          ? { contextWindow: inputLimit ?? preset!.contextWindow }
          : {}),
        ...(outputLimit !== undefined || preset
          ? { maxTokens: outputLimit ?? preset!.maxTokens }
          : {}),
        ...(preset && {
          supportsVision: preset.supportsVision,
          reasoningEfforts: [...preset.reasoningEfforts],
          ...(preset.defaultEffort
            ? { defaultEffort: preset.defaultEffort }
            : {}),
        }),
      })
    }
  }

  return {
    models: [...byId.values()].sort((a, b) => a.id.localeCompare(b.id)),
  }
}
