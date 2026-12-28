import { mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  localModelPattern,
  type LocalModelOption,
  type LocalRoute,
  type LocalStatus,
} from '../../../../shared/agent.ts'
import { SyncError } from '../../../core/errors.ts'
import { agyAdapter } from './agy.ts'
import { codexAdapter } from './codex.ts'
import { executable } from './process.ts'
import type { LocalEngineAdapter, LocalInvokeOptions } from './types.ts'

export type {
  ExecutableInfo,
  LocalEngineAdapter,
  LocalEngineInvokeContext,
  LocalInvokeOptions,
  LocalInvokeRoute,
} from './types.ts'

const engineAdapters = new Map<string, LocalEngineAdapter>()

export function registerLocalEngine(adapter: LocalEngineAdapter) {
  engineAdapters.set(adapter.id, adapter)
}

export function unregisterLocalEngine(id: string) {
  engineAdapters.delete(id)
}

export function getLocalEngine(id: string): LocalEngineAdapter | undefined {
  return engineAdapters.get(id)
}

export function listLocalEngines(): LocalEngineAdapter[] {
  return [...engineAdapters.values()]
}

registerLocalEngine(codexAdapter)
registerLocalEngine(agyAdapter)

export async function localStatus(): Promise<LocalStatus> {
  const result: LocalStatus = {}
  for (const adapter of engineAdapters.values()) {
    const cli = await executable(adapter.id)
    if (cli && (adapter.id === 'codex' || adapter.id === 'agy')) {
      result[adapter.id] = cli.stamp
    }
  }
  return result
}

export async function listLocalModels(
  engine: string,
  stamp: string,
  signal: AbortSignal,
): Promise<LocalModelOption[]> {
  const adapter = typeof engine === 'string' ? engineAdapters.get(engine) : undefined
  if (!adapter) throw new SyncError('不支持的本机代理。', 400)
  const cli = await executable(adapter.id)
  if (!cli || cli.stamp !== stamp)
    throw new SyncError('本机 CLI 不可用或版本已变化，请刷新后重试。', 409)
  return adapter.listModels(cli, signal)
}

export async function invokeLocal(
  route: LocalRoute,
  prompt: string,
  images: Buffer[],
  signal: AbortSignal,
  options?: LocalInvokeOptions,
) {
  const { engine, mode, model, effort } = route
  const adapter = engineAdapters.get(engine)
  if (!adapter) throw new SyncError('不支持的本机代理。', 400)
  if (
    model !== undefined &&
    (typeof model !== 'string' || !localModelPattern.test(model))
  )
    throw new SyncError('本机模型名称无效。', 400)
  if (
    effort !== undefined &&
    (typeof effort !== 'string' || !adapter.efforts.includes(effort))
  )
    throw new SyncError('该本机代理不支持所选思考强度。', 400)
  const cli = await executable(engine)
  if (!cli || cli.stamp !== route.stamp)
    throw new SyncError('本机 CLI 不可用或版本已变化，请刷新后重新授权。', 409)
  const media = mode !== 'organize'
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'framebase-run-'))
  try {
    const identity = await stat(dir)
    const mcp = !media ? options?.mcp : undefined
    mcp?.onWorkDir?.(dir)
    const files: string[] = []
    if (mode === 'organize') {
      for (const [i, data] of images.entries()) {
        const name = 'sample-' + (i + 1) + '.jpg'
        await writeFile(join(dir, name), data, { flag: 'wx', mode: 0o600 })
        files.push(name)
      }
      for (const [i, data] of (options?.attachmentImages ?? []).entries()) {
        const name = 'attachment-' + (i + 1) + '.jpg'
        await writeFile(join(dir, name), data, { flag: 'wx', mode: 0o600 })
        files.push(name)
      }
      for (const [i, data] of (options?.inspectImages ?? []).entries()) {
        const name = 'inspect-' + (i + 1) + '.jpg'
        await writeFile(join(dir, name), data, { flag: 'wx', mode: 0o600 })
        files.push(name)
      }
    } else if (mode === 'generate') {
      for (const [i, data] of images.entries()) {
        const name = 'ref-' + (i + 1) + '.png'
        await writeFile(join(dir, name), data, { flag: 'wx', mode: 0o600 })
        files.push(name)
      }
    } else {
      for (const [i, data] of images.entries()) {
        const name = i === 0 ? 'source.png' : 'ref-' + i + '.png'
        await writeFile(join(dir, name), data, { flag: 'wx', mode: 0o600 })
        files.push(name)
      }
    }
    // Keep user content out of both the shell and process argument list.
    let prefix = ''
    if (mode === 'generate' && files.length > 0) {
      prefix =
        'For the image tool use these absolute reference image paths: ' +
        JSON.stringify(files.map((name) => join(dir, name))) +
        '.\n'
    } else if (mode === 'edit' && files.length > 0) {
      prefix =
        'For the image tool use the absolute reference image path ' +
        JSON.stringify(join(dir, files[0])) +
        '.\n'
      if (files.length > 1) {
        prefix +=
          'Additional style/detail reference image paths: ' +
          JSON.stringify(files.slice(1).map((name) => join(dir, name))) +
          '.\n'
      }
    }
    const input = prefix + prompt
    const started = Date.now()
    return await adapter.invoke({
      cli,
      dir,
      identity,
      started,
      mode,
      media,
      prompt: input,
      files,
      model,
      effort,
      mcp,
      signal,
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
