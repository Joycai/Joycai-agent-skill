// Only launch known local tools. Neither the HTTP request nor an agent
// response can specify an executable, cwd, environment, or command flags.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import {
  access,
  mkdir,
  mkdtemp,
  open,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import {
  engines,
  engineEfforts,
  codexModelPresets,
  localModelPattern,
  type Engine,
  type LocalModelOption,
  type LocalStatus,
  type LocalRoute,
} from '../app/agent.ts'
import { SyncError } from './sync-error.ts'

const limit = 32 * 1024 * 1024

async function executable(engine: Engine) {
  const configured = process.env['FRAMEBASE_' + engine.toUpperCase() + '_BIN']
  const files = configured
    ? [configured]
    : [
        ...(process.env.PATH ?? '').split(delimiter).filter(isAbsolute),
        join(homedir(), '.local', 'bin'),
      ].map((dir) =>
        join(dir, engine + (process.platform === 'win32' ? '.exe' : '')),
      )
  for (const path of files) {
    if (!isAbsolute(path)) continue
    try {
      const file = await realpath(path)
      await access(file, constants.X_OK)
      const info = await stat(file, { bigint: true })
      if (!info.isFile()) continue
      const stamp = createHash('sha256')
        .update([engine, file, info.ino, info.size, info.ctimeNs].join('\n'))
        .digest('hex')
      return { file, stamp }
    } catch {
      /* Not installed in this directory. */
    }
  }
}
export async function localStatus() {
  const result: LocalStatus = {}
  for (const key of Object.keys(engines) as Engine[]) {
    const cli = await executable(key)
    if (cli) result[key] = cli.stamp
  }
  return result
}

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

export async function listLocalModels(
  engine: Engine,
  stamp: string,
  signal: AbortSignal,
): Promise<LocalModelOption[]> {
  if (typeof engine !== 'string' || !Object.hasOwn(engines, engine))
    throw new SyncError('不支持的本机代理。', 400)
  const cli = await executable(engine)
  if (!cli || cli.stamp !== stamp)
    throw new SyncError('本机 CLI 不可用或版本已变化，请刷新后重试。', 409)
  if (engine === 'codex') return [...codexModelPresets]
  const output = await run(
    cli.file,
    ['models'],
    await realpath(tmpdir()),
    '',
    AbortSignal.any([signal, AbortSignal.timeout(20000)]),
  )
  return parseAgyModels(output)
}

function environment() {
  const env: NodeJS.ProcessEnv = { NODE_ENV: process.env.NODE_ENV }
  for (const key of [
    'PATH',
    'HOME',
    'USER',
    'LOGNAME',
    'LANG',
    'LC_ALL',
    'TMPDIR',
    'TEMP',
    'TMP',
    'SYSTEMROOT',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'XDG_CONFIG_HOME',
    'XDG_DATA_HOME',
    'XDG_CACHE_HOME',
    'CODEX_HOME',
    'HTTPS_PROXY',
    'HTTP_PROXY',
    'NO_PROXY',
    'ALL_PROXY',
    'SSL_CERT_FILE',
  ]) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return env
}

function run(
  file: string,
  args: string[],
  cwd: string,
  input: string,
  signal: AbortSignal,
  extraEnv?: Record<string, string>,
) {
  signal.throwIfAborted()
  return new Promise<string>((resolve, reject) => {
    const group = process.platform !== 'win32'
    const child = spawn(file, args, {
      cwd,
      env: extraEnv ? { ...environment(), ...extraEnv } : environment(),
      detached: group,
      windowsHide: true,
      stdio: 'pipe',
    })
    const chunks: Buffer[] = []
    let size = 0
    let killed = false
    function kill() {
      killed = true
      if (!child.pid) return
      try {
        if (group) process.kill(-child.pid, 'SIGKILL')
        else child.kill('SIGKILL')
      } catch {
        /* Exited before cancellation. */
      }
    }
    signal.addEventListener('abort', kill, { once: true })
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    child.stderr.resume() // never relay CLI logs or credential failures verbatim
    child.stdout.on('data', (part: Buffer) => {
      size += part.length
      if (size > 512 * 1024) kill()
      else chunks.push(part)
    })
    child.on('error', () =>
      reject(new SyncError('无法启动本机 CLI，请检查安装和执行权限。')),
    )
    child.on('close', (code) => {
      signal.removeEventListener('abort', kill)
      if (killed || code !== 0)
        reject(
          new SyncError(
            killed
              ? '请求已停止或输出超限。'
              : '本机 CLI 执行失败，请检查版本、登录状态、沙箱权限和额度。',
          ),
        )
      else resolve(Buffer.concat(chunks).toString('utf8').trim())
    })
  })
}

async function verifyDirectory(
  dir: string,
  identity: { dev: number; ino: number },
) {
  try {
    const current = await stat(dir)
    if (
      current.dev === identity.dev &&
      current.ino === identity.ino &&
      (await realpath(dir)) === dir
    )
      return
  } catch {
    // Missing or inaccessible directories must not trigger artifact fallback.
  }
  throw new SyncError('图片输出目录已变化。')
}

// Never dereference agent-provided URLs or absolute paths. Only accept a
// bounded, single-link regular file inside the verified output directory.
async function readOutput(
  dir: string,
  identity: { dev: number; ino: number },
  name = 'result.png',
  since = 0,
) {
  await verifyDirectory(dir, identity)
  const file = await open(
    join(dir, name),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    const info = await file.stat()
    await verifyDirectory(dir, identity)
    if (info.ctimeMs < since || info.mtimeMs < since)
      throw new SyncError('图片不属于本次调用，无法导入。')
    if (!info.isFile() || info.nlink !== 1 || !info.size || info.size > limit)
      throw new SyncError('结果必须是 32 MiB 以内的独立图片。')
    const buffer = Buffer.alloc(info.size)
    for (let pos = 0; pos < buffer.length;) {
      const { bytesRead } = await file.read(
        buffer,
        pos,
        buffer.length - pos,
        pos,
      )
      if (!bytesRead) throw new SyncError('图片返回不完整。')
      pos += bytesRead
    }
    return buffer
  } finally {
    await file.close()
  }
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
  // agy may make multiple attempts. A final basename may only select among
  // this run's own entries. Never use response text as a filesystem path.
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

export async function invokeLocal(
  route: LocalRoute,
  prompt: string,
  images: Buffer[],
  signal: AbortSignal,
  options?: {
    attachmentImages?: Buffer[]
    inspectImages?: Buffer[]
    mcp?: { url: string; token: string; onWorkDir?: (dir: string) => void }
  },
) {
  const { engine, mode, model, effort } = route
  if (
    model !== undefined &&
    (typeof model !== 'string' || !localModelPattern.test(model))
  )
    throw new SyncError('本机模型名称无效。', 400)
  if (
    effort !== undefined &&
    (typeof effort !== 'string' || !engineEfforts[engine].includes(effort))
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
    const codex = engine === 'codex'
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
    if (!codex) {
      await writeFile(join(dir, 'request.txt'), input, {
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
    }
    const args = codex
      ? [
          'exec',
          '--ephemeral',
          '--skip-git-repo-check',
          ...(!media ? ['--ignore-user-config'] : []),
          '--no-subagents',
          '--web-search',
          'disabled',
          '--sandbox',
          media ? 'workspace-write' : 'read-only',
          media ? '--enable' : '--disable',
          'image_generation',
          ...(mcp
            ? [
                '-c',
                'mcp_servers.framebase.url=' + JSON.stringify(mcp.url),
                '-c',
                'mcp_servers.framebase.bearer_token_env_var="FRAMEBASE_MCP_TOKEN"',
              ]
            : []),
          ...(model ? ['--model', model] : []),
          ...(effort ? ['--effort', effort] : []),
          ...files.flatMap((name) => ['--image', join(dir, name)]),
          '-',
        ]
      : [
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
    const started = Date.now()
    const extraEnv =
      codex && mcp ? { FRAMEBASE_MCP_TOKEN: mcp.token } : undefined
    const text = await run(
      cli.file,
      args,
      dir,
      codex ? input : '',
      signal,
      extraEnv,
    )
    signal.throwIfAborted()
    if (!media) return { text }
    // A cancelled agy task may have written an intermediate result.png.
    const response = codex ? undefined : agyResponse(text)
    const output = await readOutput(dir, identity).catch(async (error) => {
      if (error instanceof SyncError) throw error
      if (response && error?.code === 'ENOENT') {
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
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
