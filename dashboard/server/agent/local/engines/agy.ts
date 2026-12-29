import { mkdir, readdir, realpath, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  engineEfforts,
  localModelPattern,
  type LocalModelOption,
} from '../../../../shared/agent.ts'
import { SyncError } from '../../../core/errors.ts'
import { readOutput, runProcess, verifyDirectory } from './process.ts'
import type { ExecutableInfo, LocalEngineAdapter, LocalEngineInvokeContext } from './types.ts'

function parseAgyModels(output: string): LocalModelOption[] {
  const seen = new Set<string>()
  const models: LocalModelOption[] = []
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim()
    const tab = line.indexOf('\t')
    if (tab <= 0) continue
    const id = line.slice(0, tab).trim()
    const label = line.slice(tab + 1).trim()
    if (!localModelPattern.test(id) || seen.has(id)) continue
    seen.add(id)
    models.push({ id, label: label || id })
  }
  return models
}

// agy 1.6 writes JPEG files directly into its own conversation. Determine
// the conversation from CLI metadata only, never from the assistant reply.
function agyResponse(text: string) {
  let response
  try {
    response = JSON.parse(text)
  } catch {
    throw new SyncError('agy 没有返回 JSON 会话信息，请核对 CLI 版本。')
  }
  if (response?.status !== 'SUCCESS')
    throw new SyncError('agy 未成功完成本次图片任务。')
  return response as { conversation_id?: unknown; response?: unknown }
}

async function agyOutput(
  response: ReturnType<typeof agyResponse>,
  started: number,
) {
  const session = response.conversation_id
  if (
    typeof session !== 'string' ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(session)
  )
    throw new SyncError('agy 未返回本次会话标识。')
  const folder = join(
    await realpath(homedir()),
    '.gemini',
    'antigravity-cli',
    'brain',
    session,
  )
  const info = await stat(folder)
  if (
    !info.isDirectory() ||
    info.birthtimeMs < started ||
    (await realpath(folder)) !== folder
  )
    throw new SyncError('agy 会话目录与本次请求不符。')
  const names = (await readdir(folder)).filter((name) =>
    /^[a-zA-Z0-9_-]+[.](png|jpe?g|webp)$/i.test(name),
  )
  if (!names.length)
    throw new SyncError(
      'agy 会话已结束，但未生成图片。请检查内置 image-generator 是否可用以及图片额度。',
    )
  const lastLine =
    typeof response.response === 'string'
      ? response.response.trim().split(/\r?\n/).at(-1)
      : undefined
  const chosen =
    names.length === 1 ? names[0] : names.find((name) => name === lastLine)
  if (!chosen)
    throw new SyncError('本次 agy 会话返回多张图片，无法确认最终版本。')
  return readOutput(folder, info, chosen, started)
}

export const agyAdapter: LocalEngineAdapter = {
  id: 'agy',
  label: 'agy',
  efforts: engineEfforts.agy,
  supportsImageGeneration: true,
  formatMediaPromptInstructions: () =>
    ' Use the CLI’s built-in image-generator for this request (or an available MCP image tool if preferred). Delegate the image task to that built-in image-generator only. It owns the generate_image tool even if you do not have that tool directly. Request one image only. If using an MCP image tool, save the result to ./result.png; otherwise leave the image in the native conversation artifacts directory. Do not run a shell command or copy, move or convert the image. Return only the exact final image filename on its own line.',
  async listModels(cli: ExecutableInfo, signal: AbortSignal) {
    const output = await runProcess(
      cli.file,
      ['models'],
      await realpath(tmpdir()),
      '',
      AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    )
    return parseAgyModels(output)
  },
  async invoke(ctx: LocalEngineInvokeContext) {
    const { cli, dir, identity, started, media, prompt, model, effort, mcp, signal } = ctx
    await writeFile(join(dir, 'request.txt'), prompt, {
      flag: 'wx',
      mode: 0o600,
    })
    if (mcp) {
      const pluginDir = join(dir, '.agents', 'plugins', 'framebase')
      await mkdir(pluginDir, { recursive: true, mode: 0o700 })
      await writeFile(
        join(pluginDir, 'plugin.json'),
        JSON.stringify({ name: 'framebase' }),
        { flag: 'wx', mode: 0o600 },
      )
      await writeFile(
        join(pluginDir, 'mcp_config.json'),
        JSON.stringify({
          mcpServers: {
            framebase: {
              url: mcp.url,
              serverUrl: mcp.url,
              headers: {
                Authorization: 'Bearer ' + mcp.token,
              },
            },
          },
        }),
        { flag: 'wx', mode: 0o600 },
      )
    }
    const args = [
      '--sandbox',
      '--no-server',
      '--disable-slash-commands',
      '--mode',
      media ? 'accept-edits' : 'plan',
      '--output-format',
      media ? 'json' : 'text',
      ...(model ? ['--model', model] : []),
      ...(effort ? ['--effort', effort] : []),
      '--print',
      'Read request.txt in the current working directory and complete only that Framebase request. Return only the requested final response.',
    ]
    const text = await runProcess(cli.file, args, dir, '', signal)
    signal.throwIfAborted()
    if (!media) return { text }
    const response = agyResponse(text)
    const output = await readOutput(dir, identity).catch(async (error) => {
      if (error instanceof SyncError) throw error
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
        await verifyDirectory(dir, identity)
        try {
          return await agyOutput(response, started)
        } catch (e) {
          if (e instanceof SyncError) throw e
          throw new SyncError(
            '未收到 agy 的有效图片，请检查登录、图片工具和会话目录。',
          )
        }
      }
      throw new SyncError(
        '未收到有效的 result.png。请检查本机代理是否支持生图或改图，并允许将结果保存到临时工作区。',
      )
    })
    return { text, output }
  },
}
