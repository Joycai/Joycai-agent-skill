import { execFile } from 'node:child_process'
import { lstat, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { SyncError } from '../core/errors.ts'
import type { CategoryOp, Change, Meta } from '../../shared/library.ts'

export type Item = {
  path: string
  code?: string
  source: string
  exists: boolean
  archived: boolean
  deleted: boolean
  model?: string
  prompt?: string
}

export type State = {
  title: string
  meta: Meta
  inventory: Item[]
  fingerprint: string
  initialized: boolean
  needs_sync: boolean
  needs_build: boolean
  warnings?: string[]
  buildError?: string
}

export type Row = {
  id: string
  root: string
  project_id: string | null
  fingerprint: string | null
  dirty: number
  stamp: string | null
}

export type ImageImport = {
  run: string
  engine: 'agy' | 'codex' | 'remote'
  mode?: 'generate' | 'edit'
  source?: string
  sources?: string[]
  prompt: string
  png: string
  sha256: string
  category?: string
  subcategory?: string
}

export type FileImport = {
  directory: string
  filename: string
  bytes: string
  sha256: string
  title?: string
  category?: string
  subcategory?: string
  decision?: 'pending' | 'accepted' | 'rejected'
  note?: string
}

export type FileReplacement = {
  path: string
  expected_target_sha256: string
  bytes: string
  sha256: string
  reason: string
  category?: string
  subcategory?: string
  decision?: 'pending' | 'accepted' | 'rejected'
  note?: string
}

export type Mutation = {
  operation_id: string
  base_revision: number
  fingerprint: string
  changes: Change[]
  categories: string[]
  subcategories?: Record<string, string[]>
  category_op?: CategoryOp
}

export type Scan = { cache: object; hashed: number; reused: number }

export type Metrics = {
  quick: boolean
  hashed: number
  reused: number
  inserted: number
  updated: number
  deleted: number
}

export const metrics = (): Metrics => ({
  quick: false,
  hashed: 0,
  reused: 0,
  inserted: 0,
  updated: 0,
  deleted: 0,
})

export type Snapshot = {
  state: State
  cache: object
  unchanged: boolean
  incremental?: boolean
}

export function resolvePluginsDir(): string {
  return process.env.FRAMEBASE_PLUGINS_DIR
    ? resolve(process.env.FRAMEBASE_PLUGINS_DIR)
    : resolve(process.cwd(), '../plugins')
}

export function getSkillPath(): string {
  return join(
    resolvePluginsDir(),
    'reference-image-studio/skills/reference-image-dashboard/scripts/dashboard.py',
  )
}

export const SKILL_EXIT_CONFLICT = 3

export function runSkillCli(args: string[], input?: string): Promise<string> {
  return run(
    process.env.FRAMEBASE_PYTHON || 'python3',
    ['-I', '-B', '-X', 'utf8', getSkillPath(), ...args],
    input,
  )
}

export function parseSkillJson<T = Record<string, unknown>>(
  raw: string,
  context = 'Skill CLI',
): T {
  try {
    return JSON.parse(raw) as T
  } catch {
    throw new SyncError(`${context} 返回了无法解析的数据。`, 502, undefined, 'UPSTREAM_ERROR')
  }
}

export const skill = getSkillPath()

export function run(
  program: string,
  args: string[],
  input?: string,
): Promise<string> {
  return new Promise((accept, reject) => {
    const env = { ...process.env }
    for (const name of Object.keys(env))
      if (name.toUpperCase().startsWith('FRAMEBASE_KEY_')) delete env[name]
    const child = execFile(
      program,
      args,
      {
        encoding: 'utf8',
        windowsHide: true,
        env,
        timeout: 180000,
        maxBuffer: 64 * 1024 * 1024,
      },
      (error, out, stderr) => {
        if (!error) return accept(out)
        if (error.code === SKILL_EXIT_CONFLICT)
          return reject(
            new SyncError(
              '项目已在其他窗口或 Skill 中更新，请重新载入后核对修改。',
              409,
              undefined,
              'VERSION_CONFLICT',
            ),
          )
        const detail = stderr.trim().split('\n').pop()?.slice(0, 400)
        reject(
          new SyncError(
            error.code === 'ENOENT'
              ? '找不到 ' + program + '，请检查本机环境。'
              : detail || '命令中断或超时，请重新同步检查磁盘状态。',
            error.code === 'ENOENT' ? 503 : 422,
          ),
        )
      },
    )
    child.stdin?.on('error', () => {})
    child.stdin?.end(input)
  })
}

async function chooseDirectoryViaDesktop(
  pickerUrl: string,
  pickerToken: string,
): Promise<string> {
  let parsed: URL
  try {
    parsed = new URL(pickerUrl)
  } catch {
    throw new SyncError('桌面目录选择器地址无效。', 503)
  }
  if (parsed.protocol !== 'http:' || parsed.hostname !== '127.0.0.1' || !parsed.port) {
    throw new SyncError('桌面目录选择器仅允许本机回环地址。', 503)
  }
  let res: Response
  try {
    res = await fetch(parsed.href, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${pickerToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ prompt: '选择 Reference Image Studio 项目根目录' }),
      signal: AbortSignal.timeout(300_000),
    })
  } catch {
    throw new SyncError('无法打开桌面目录选择器。', 503)
  }
  if (!res.ok) {
    throw new SyncError('无法打开桌面目录选择器。', 503)
  }
  let data: { canceled?: boolean; path?: string }
  try {
    data = (await res.json()) as { canceled?: boolean; path?: string }
  } catch {
    throw new SyncError('桌面目录选择器返回格式无效。', 503)
  }
  if (data.canceled || typeof data.path !== 'string' || !data.path) {
    throw new SyncError('未选择项目目录。', 400)
  }
  if (!isAbsolute(data.path)) {
    throw new SyncError('未选择项目目录。', 400)
  }
  return data.path
}

export async function chooseDirectory() {
  const pickerUrl = process.env.FRAMEBASE_PICKER_URL
  const pickerToken = process.env.FRAMEBASE_PICKER_TOKEN
  if (pickerUrl && pickerToken) {
    return chooseDirectoryViaDesktop(pickerUrl, pickerToken)
  }
  try {
    const result =
      process.platform === 'darwin'
        ? await run('/usr/bin/osascript', [
            '-e',
            'POSIX path of (choose folder with prompt "选择 Reference Image Studio 项目根目录")',
          ])
        : process.platform === 'win32'
          ? await run('powershell.exe', [
              '-NoProfile',
              '-STA',
              '-Command',
              "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Add-Type -AssemblyName System.Windows.Forms; $picker=New-Object System.Windows.Forms.FolderBrowserDialog; if($picker.ShowDialog() -eq 'OK'){$picker.SelectedPath}",
            ])
          : await run('zenity', ['--file-selection', '--directory'])
    const path = result.replace(/\r?\n$/, '')
    if (path && isAbsolute(path)) return path
  } catch (err) {
    if (err instanceof SyncError && err.status === 503)
      throw new SyncError(
        '没有可用的系统目录选择器，请在 dashboard 目录运行 pnpm connect "项目路径"。',
        503,
      )
  }
  throw new SyncError('未选择项目目录。', 400)
}

export async function verify(root: string) {
  // Never follow a replacement root or a symlink to a different .studio.
  if ((await realpath(root)) !== root)
    throw new SyncError('项目目录已被替换，请重新连接。', 409)
  for (const name of ['.studio', '.studio/project.json']) {
    if ((await lstat(join(root, name))).isSymbolicLink())
      throw new SyncError('项目登记入口不能是符号链接。')
  }
  if (!(await stat(join(root, '.studio/project.json'))).isFile())
    throw new SyncError('缺少项目登记表。', 422, undefined, 'MISSING_MANIFEST')
}

export async function cli(
  root: string,
  action: 'inspect' | 'build' | 'meta-apply' | 'meta-init',
  stats: Metrics,
  options: {
    prior?: { cache: object; state?: State }
    scope?: string[]
    mutation?: Mutation
    undo?: boolean
    expected?: string
    artwork?: ImageImport
    file_import?: FileImport
    replacement?: FileReplacement
  } = {},
): Promise<Snapshot> {
  await verify(root)
  const { prior, scope, mutation, expected } = options
  const quick = action !== 'meta-init' && !!prior?.state
  const output = await runSkillCli(
    [
      action,
      root,
      '--json',
      '--scan-json',
      ...(expected ? ['--expected-fingerprint', expected] : []),
    ],
    JSON.stringify({
      cache: prior?.cache,
      quick,
      scope,
      mutation,
      undo: options.undo,
      artwork: options.artwork,
      file_import: options.file_import,
      replacement: options.replacement,
    }),
  )
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const result = parseSkillJson<any>(output, `Skill ${action}`)
  if (
    action === 'inspect' &&
    result?.unchanged === true &&
    quick &&
    prior?.state
  ) {
    stats.quick = true
    stats.reused =
      scope?.length ??
      prior.state.inventory.filter((item) => item.exists).length
    return { state: prior.state, cache: prior.cache, unchanged: true }
  }
  const scan: Scan = result?.scan
  if (
    action === 'build' &&
    result?.incremental === true &&
    scan?.cache &&
    prior?.state &&
    expected === prior.state.fingerprint &&
    result.fingerprint === expected
  ) {
    return {
      state: { ...prior.state, needs_build: false },
      cache: scan.cache,
      unchanged: false,
      incremental: true,
    }
  }
  if (
    action === 'meta-apply' &&
    result?.patched === true &&
    prior?.state &&
    result.meta?.project_id === prior.state.meta.project_id
  ) {
    result.inventory = prior.state.inventory
    result.title = prior.state.title
    delete result.patched
  }
  if (
    !result?.meta ||
    !Array.isArray(result.inventory) ||
    !result.fingerprint ||
    !scan?.cache
  )
    throw new SyncError('Skill 接口版本不兼容。')
  delete result.scan
  if (action === 'inspect') {
    stats.hashed = scan.hashed
    stats.reused = scan.reused
  }
  return { state: result, cache: scan.cache, unchanged: false }
}

export async function runDeleteCli(
  root: string,
  paths: string[],
  reason: string,
) {
  await verify(root)
  await run(
    process.env.FRAMEBASE_PYTHON || 'python3',
    ['-I', '-B', '-X', 'utf8', getSkillPath(), 'delete', root, '--json', '--stdin-json'],
    JSON.stringify({
      paths,
      reason,
      include_protected: true,
    }),
  )
}
