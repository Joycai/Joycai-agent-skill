import { SyncError } from '../../core/errors.ts'
import { geminiThinkingConfig } from '../../providers/protocols/gemini.ts'
import { isBlockedPrivateHost, isLoopbackHost } from '../../providers/secrets.ts'
import {
  editSource,
  prepareReferenceImages,
} from '../../vision-images.ts'
import { decodeGeneratedArtwork } from './local-cli-backend.ts'
import {
  registerImageBackend,
  type ImageBackend,
  type ImageGenerationRequest,
} from './registry.ts'
import type { RemoteImageRoute } from './types.ts'

const MAX_RESPONSE_BYTES = 48 * 1024 * 1024

function aspectRatioToOpenAiSize(ratio?: string): string | undefined {
  switch (ratio) {
    case '1:1':
      return '1024x1024'
    case '3:4':
    case '9:16':
      return '1024x1536'
    case '4:3':
    case '16:9':
      return '1536x1024'
    default:
      return undefined
  }
}

function resolveOpenAiSize(
  resolution?: string,
  aspectRatio?: string,
): string | undefined {
  if (resolution) {
    const trimmed = resolution.trim()
    if (trimmed === 'auto' || /^\d+x\d+$/i.test(trimmed)) return trimmed
  }
  return aspectRatioToOpenAiSize(aspectRatio)
}

function assertSafeEndpoint(
  raw: string,
  options: { allowLoopback?: boolean } = {},
): URL {
  const allowLoopback = options.allowLoopback !== false
  const url = URL.parse(raw)
  if (!url) throw new SyncError('生图接口地址无效。')
  const local = isLoopbackHost(url.hostname)
  if (local && !allowLoopback) {
    throw new SyncError('不允许从远程生图响应下载本机回环地址。')
  }
  if (
    isBlockedPrivateHost(url.hostname) ||
    !(url.protocol === 'https:' || (allowLoopback && local && url.protocol === 'http:')) ||
    url.username ||
    url.password ||
    url.hash
  ) {
    throw new SyncError(
      allowLoopback
        ? '请使用公网 HTTPS 或本机 HTTP 生图地址。'
        : '生图结果下载仅允许公网 HTTPS 地址。',
    )
  }
  return url
}

async function readBoundedBytes(
  res: Response,
  signal: AbortSignal,
): Promise<Buffer> {
  if (!res.body) {
    const ab = await res.arrayBuffer()
    if (ab.byteLength > MAX_RESPONSE_BYTES)
      throw new SyncError('生图响应超过 48 MiB 限制。')
    return Buffer.from(ab)
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => {})
        throw new SyncError('生图响应超过 48 MiB 限制。')
      }
      chunks.push(value)
    }
  } finally {
    try {
      reader.releaseLock()
    } catch {
      // ignore releaseLock race
    }
  }
  return Buffer.concat(chunks)
}

async function generateOpenAiImage(
  route: RemoteImageRoute,
  prompt: string,
  images: Buffer[],
  signal: AbortSignal,
): Promise<Buffer> {
  const url = assertSafeEndpoint(route.endpoint)
  const useEdit = route.mode === 'edit' || images.length > 0
  if (useEdit && url.pathname.endsWith('/generations')) {
    url.pathname =
      url.pathname.slice(0, -'/generations'.length) + '/edits'
  }
  const size = resolveOpenAiSize(route.resolution, route.aspectRatio)
  const outputFormat =
    route.background === 'transparent' && route.outputFormat === 'jpeg'
      ? 'png'
      : route.outputFormat
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(route.apiKey ? { Authorization: 'Bearer ' + route.apiKey } : {}),
  }

  let res: Response
  if (useEdit) {
    const form = new FormData()
    form.set('model', route.model)
    form.set('prompt', prompt)
    if (size) form.set('size', size)
    if (route.quality) form.set('quality', route.quality)
    if (outputFormat) form.set('output_format', outputFormat)
    if (route.background) form.set('background', route.background)
    if (images.length === 1) {
      form.set(
        'image',
        new Blob([new Uint8Array(images[0])], { type: 'image/png' }),
        'source.png',
      )
    } else {
      images.forEach((buf, idx) => {
        form.append(
          'image[]',
          new Blob([new Uint8Array(buf)], { type: 'image/png' }),
          idx === 0 ? 'source.png' : `ref-${idx}.png`,
        )
      })
    }
    res = await fetch(url, {
      method: 'POST',
      cache: 'no-store',
      redirect: 'error',
      signal,
      headers,
      body: form,
    })
  } else {
    headers['Content-Type'] = 'application/json'
    res = await fetch(url, {
      method: 'POST',
      cache: 'no-store',
      redirect: 'error',
      signal,
      headers,
      body: JSON.stringify({
        model: route.model,
        prompt,
        ...(size ? { size } : {}),
        ...(route.quality ? { quality: route.quality } : {}),
        ...(outputFormat ? { output_format: outputFormat } : {}),
        ...(route.background ? { background: route.background } : {}),
      }),
    })
  }

  if (!res.ok) {
    await res.body?.cancel().catch(() => {})
    throw new SyncError(`生图请求失败（HTTP ${res.status}），请检查模型、凭据与额度。`)
  }
  const raw = await readBoundedBytes(res, signal)
  let payload: Record<string, unknown>
  try {
    payload = JSON.parse(raw.toString('utf8')) as Record<string, unknown>
  } catch {
    throw new SyncError('生图接口返回的数据格式不正确。')
  }
  if (payload.error != null) {
    throw new SyncError('供应商返回业务错误，请检查生图模型、凭据与额度。')
  }
  const data = payload.data
  if (!Array.isArray(data) || !data.length) {
    throw new SyncError('生图接口未返回图片数据。')
  }
  const first = data[0] as { b64_json?: unknown; url?: unknown }
  if (typeof first.b64_json === 'string' && first.b64_json.trim()) {
    return Buffer.from(first.b64_json, 'base64')
  }
  if (typeof first.url === 'string' && first.url.trim()) {
    const endpointIsLoopback = isLoopbackHost(url.hostname)
    const imgUrl = assertSafeEndpoint(first.url.trim(), {
      allowLoopback: endpointIsLoopback,
    })
    const imgRes = await fetch(imgUrl, {
      method: 'GET',
      cache: 'no-store',
      redirect: 'error',
      signal,
    })
    if (!imgRes.ok) {
      await imgRes.body?.cancel().catch(() => {})
      throw new SyncError(`下载生成图片失败（HTTP ${imgRes.status}）。`)
    }
    return readBoundedBytes(imgRes, signal)
  }
  throw new SyncError('生图响应中缺少 b64_json 或 url。')
}

async function generateGeminiImage(
  route: RemoteImageRoute,
  prompt: string,
  images: Buffer[],
  signal: AbortSignal,
): Promise<Buffer> {
  const url = assertSafeEndpoint(route.endpoint)
  if (url.pathname.endsWith(':streamGenerateContent')) {
    url.pathname =
      url.pathname.slice(0, -':streamGenerateContent'.length) +
      ':generateContent'
  }
  url.searchParams.delete('alt')

  const parts: Array<Record<string, unknown>> = images.map((buf) => ({
    inlineData: {
      mimeType: 'image/png',
      data: buf.toString('base64'),
    },
  }))
  const effectivePrompt =
    route.background === 'transparent'
      ? `${prompt}\nGenerate the subject on a transparent background (RGBA alpha channel).`
      : prompt
  parts.push({ text: effectivePrompt })

  const imageConfig: Record<string, string> = {}
  if (route.aspectRatio) imageConfig.aspectRatio = route.aspectRatio
  if (route.resolution && route.resolution !== 'auto') {
    imageConfig.imageSize = route.resolution
  }
  const effectiveFormat =
    route.background === 'transparent' &&
    (!route.outputFormat || route.outputFormat === 'jpeg')
      ? 'png'
      : route.outputFormat
  if (effectiveFormat) {
    imageConfig.outputMimeType = `image/${effectiveFormat}`
  }
  const thinkingConfig = geminiThinkingConfig(route.reasoningEffort)

  const res = await fetch(url, {
    method: 'POST',
    cache: 'no-store',
    redirect: 'error',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(route.apiKey ? { 'x-goog-api-key': route.apiKey } : {}),
    },
    body: JSON.stringify({
      contents: [{ role: 'user', parts }],
      generationConfig: {
        responseModalities: ['IMAGE', 'TEXT'],
        ...(Object.keys(imageConfig).length ? { imageConfig } : {}),
        ...(thinkingConfig ? { thinkingConfig } : {}),
      },
    }),
  })
  if (!res.ok) {
    await res.body?.cancel().catch(() => {})
    throw new SyncError(`Gemini 生图请求失败（HTTP ${res.status}），请检查模型、凭据与额度。`)
  }
  const raw = await readBoundedBytes(res, signal)
  let payload: Record<string, unknown>
  try {
    payload = JSON.parse(raw.toString('utf8')) as Record<string, unknown>
  } catch {
    throw new SyncError('Gemini 生图接口返回的数据格式不正确。')
  }
  if (payload.error != null) {
    throw new SyncError('供应商返回业务错误，请检查 Gemini 生图模型与额度。')
  }
  const candidates = payload.candidates
  if (!Array.isArray(candidates) || !candidates.length) {
    throw new SyncError('Gemini 生图未返回候选结果。')
  }
  const content = (candidates[0] as { content?: { parts?: unknown } })?.content
  const outParts = Array.isArray(content?.parts) ? content.parts : []
  for (const part of outParts) {
    if (!part || typeof part !== 'object') continue
    const rec = part as {
      inlineData?: { data?: unknown }
      inline_data?: { data?: unknown }
    }
    const b64 = rec.inlineData?.data ?? rec.inline_data?.data
    if (typeof b64 === 'string' && b64.trim()) {
      return Buffer.from(b64, 'base64')
    }
  }
  throw new SyncError('Gemini 响应中未包含生成的图片数据。')
}

export const remoteImageBackend: ImageBackend = {
  id: 'remote-image',
  supports: (req: ImageGenerationRequest) =>
    Boolean(req.route && 'kind' in req.route && req.route.kind === 'remote'),
  async generate(req: ImageGenerationRequest) {
    const {
      db,
      projectId,
      route,
      samples,
      prompt,
      signal,
      targetCategory,
      targetSubcategory,
    } = req
    if (!('kind' in route) || route.kind !== 'remote') {
      throw new SyncError('远程生图后端仅支持远程生图线路。', 400)
    }
    let images: Buffer[] = []
    let primarySource: Buffer | undefined
    if (route.mode === 'edit' && samples.length > 0) {
      primarySource = await editSource(db, projectId, samples[0], signal)
      const extraRefs =
        samples.length > 1
          ? await prepareReferenceImages(db, projectId, samples.slice(1), signal)
          : []
      images = [primarySource, ...extraRefs]
    } else if (samples.length > 0) {
      images = await prepareReferenceImages(db, projectId, samples, signal)
    }
    const output =
      route.protocol === 'gemini-image'
        ? await generateGeminiImage(route, prompt, images, signal)
        : await generateOpenAiImage(route, prompt, images, signal)
    return decodeGeneratedArtwork(output, 'remote', route.mode, primarySource, signal, {
      ...(images.length > 0 ? { referenceCount: images.length } : {}),
      targetCategory,
      targetSubcategory,
      ...(route.modelLabel ? { modelLabel: route.modelLabel } : {}),
    })
  },
}

registerImageBackend(remoteImageBackend)
