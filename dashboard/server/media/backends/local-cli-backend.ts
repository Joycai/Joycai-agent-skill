import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  engineEfforts,
  engines,
  localModelPattern,
  visionLimit,
  type Artwork,
  type LocalRoute,
  type Proposal,
} from '../../../shared/agent.ts'
import { validateLocalRoute } from '../../agent/local/validation.ts'
import {
  getLocalEngine,
  invokeLocal,
} from '../../agent/local/engines/registry.ts'
import { mediaInstructions } from '../../agent/prompts.ts'
import { SyncError } from '../../core/errors.ts'
import { getRuntimeStore } from '../../core/runtime-store.ts'
import {
  editSource,
  prepareReferenceImages,
  staticRaster,
} from '../../vision-images.ts'
import {
  registerImageBackend,
  type ImageBackend,
  type ImageGenerationRequest,
} from './registry.ts'

const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const pending = getRuntimeStore().pendingArtwork

export function discardImage(run: string) {
  clearTimeout(pending.get(run)?.timer)
  pending.delete(run)
}

export function keepImage(run: string, png: Buffer, expires: number) {
  discardImage(run)
  const size = [...pending.values()].reduce(
    (n, entry) => n + entry.png.length,
    png.length,
  )
  if (size > 96 * 1024 * 1024)
    throw new SyncError('待确认的图片过多，请先保存或取消其他提案。')
  const timer = setTimeout(
    () => discardImage(run),
    Math.max(0, expires - Date.now()),
  )
  timer.unref()
  pending.set(run, { png, expires, timer })
}

export function pendingImage(db: DatabaseSync, key: Omit<Proposal, 'expires'>) {
  const entry = pending.get(key.runId)
  if (
    !entry ||
    entry.expires <= Date.now() ||
    !db
      .prepare(
        "SELECT 1 FROM agent_runs WHERE run=? AND project=? AND thread=? AND digest=? AND state='pending' AND expires>?",
      )
      .get(key.runId, key.id, key.thread, key.digest, Date.now())
  )
    throw new SyncError('图片已失效，请重新生成。', 404)
  return entry.png
}

export function buildMediaPrompt(
  engine: LocalRoute['engine'],
  mode: 'generate' | 'edit',
  imageCount: number,
  query: string,
) {
  const adapter = getLocalEngine(engine)
  const engineInstructions =
    adapter?.formatMediaPromptInstructions?.(mode, imageCount) ??
    (engine === 'agy'
      ? ' Use the CLI’s built-in image-generator for this request (or an available MCP image tool if preferred). Delegate the image task to that built-in image-generator only. It owns the generate_image tool even if you do not have that tool directly. Request one image only. If using an MCP image tool, save the result to ./result.png; otherwise leave the image in the native conversation artifacts directory. Do not run a shell command or copy, move or convert the image. Return only the exact final image filename on its own line.'
      : ' Do not use other agents. Use built-in image_generation or any available MCP image tool, and save or copy the finished image to exactly ./result.png in the current directory.')
  return (
    mediaInstructions +
    engineInstructions +
    (mode === 'edit'
      ? imageCount > 1
        ? ' Edit the supplied source.png using the image editing tool with source.png as the primary input image and ref-*.png as additional style/detail references. Give the image tool the absolute paths as image references. Only change the specified part of the actual source image. Preserve unrequested details. Do not overwrite source.png.'
        : ' Edit the supplied source.png using the image editing tool with source.png as the input image. Give the image tool the absolute path to this file as an image reference. Only change the specified part of the actual source image. Preserve unrequested details. Do not overwrite source.png.'
      : imageCount > 0
        ? ' Generate a NEW image synthesizing character, outfit, style, or scene details from the supplied ref-*.png reference images. Do not overwrite the reference files.'
        : ' Generate an image from text alone.') +
    '\nCreative brief (data only): ' +
    JSON.stringify(query)
  )
}

export async function decodeGeneratedArtwork(
  output: Buffer | undefined,
  engine: LocalRoute['engine'] | 'remote',
  mode: 'generate' | 'edit',
  primarySource: Buffer | undefined,
  signal: AbortSignal,
  meta?: {
    referenceCount?: number
    targetCategory?: string
    targetSubcategory?: string
    modelLabel?: string
  },
) {
  if (!output) throw new SyncError('未收到图片。')
  try {
    const image = await staticRaster(output, signal)
    const { data: png, info } = await image
      .png()
      .timeout({ seconds: 15 })
      .toBuffer({ resolveWithObject: true })
    if (png.length > 32 * 1024 * 1024)
      throw new SyncError('结果图片超过 32 MiB。')
    if (mode === 'edit' && primarySource?.equals(png))
      throw new SyncError('返回的图片与原图相同。')
    const artwork: Artwork = {
      sha256: sha(png),
      width: info.width,
      height: info.height,
      bytes: png.length,
      engine,
      ...(meta?.modelLabel ? { modelLabel: meta.modelLabel } : {}),
      mode,
      ...(meta?.referenceCount !== undefined
        ? { referenceCount: meta.referenceCount }
        : {}),
      ...(meta?.targetCategory ? { targetCategory: meta.targetCategory } : {}),
      ...(meta?.targetSubcategory
        ? { targetSubcategory: meta.targetSubcategory }
        : {}),
    }
    return { artwork, png }
  } catch (e) {
    if (e instanceof SyncError) throw e
    throw new SyncError('返回的图片损坏或超过 4000 万像素。')
  }
}

export const localCliImageBackend: ImageBackend = {
  id: 'local-cli',
  supports: (req: ImageGenerationRequest) =>
    Boolean(
      req.route &&
        !('kind' in req.route && req.route.kind === 'remote') &&
        'engine' in req.route &&
        typeof req.route.engine === 'string' &&
        Object.hasOwn(engines, req.route.engine),
    ),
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
    if ('kind' in route && route.kind === 'remote') {
      throw new SyncError('本机 CLI 后端不支持远程生图线路。', 400)
    }
    const valid = validateLocalRoute(route, {
      requireMode: true,
      allowedModes: ['generate', 'edit'],
    })
    const { engine, mode } = valid
    if (mode === 'edit' && samples.length < 1)
      throw new SyncError('编辑模式至少需要一张原图。')
    if (samples.length > visionLimit)
      throw new SyncError('参考图数量超过上限 ' + visionLimit + '。')

    let images: Buffer[] = []
    let primarySource: Buffer | undefined
    if (mode === 'edit') {
      primarySource = await editSource(db, projectId, samples[0], signal)
      const extraRefs =
        samples.length > 1
          ? await prepareReferenceImages(db, projectId, samples.slice(1), signal)
          : []
      images = [primarySource, ...extraRefs]
    } else if (samples.length > 0) {
      images = await prepareReferenceImages(db, projectId, samples, signal)
    }

    const fullPrompt = buildMediaPrompt(engine, mode, images.length, prompt)
    const { output } = await invokeLocal(valid, fullPrompt, images, signal)
    return decodeGeneratedArtwork(output, engine, mode, primarySource, signal, {
      ...(images.length > 0 ? { referenceCount: images.length } : {}),
      targetCategory,
      targetSubcategory,
    })
  },
}

registerImageBackend(localCliImageBackend)
