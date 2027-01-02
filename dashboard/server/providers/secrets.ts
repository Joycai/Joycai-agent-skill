import childProcess from 'node:child_process'
import type { Provider } from '../../shared/providers.ts'
import {
  IMAGE_PROTOCOLS,
  LLM_PROTOCOLS,
  MODEL_CATEGORIES,
  PROTOCOLS,
  resolveProtocolEndpoint,
  type ModelCategory,
  type Protocol,
} from '../../shared/model-presets.ts'
import { SyncError } from '../core/errors.ts'

function requireField(value: unknown, label: string, limit = 80) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.trim().length > limit ||
    /[\u0000-\u001f\u007f]/u.test(value)
  )
    throw new SyncError(label + '应为 1 到 ' + limit + ' 个字符。')
  return value.trim()
}

export function deriveBaseUrl(row: { baseUrl: string | null; endpoint: string }) {
  if (row.baseUrl) return row.baseUrl
  try {
    return new URL(row.endpoint).origin
  } catch {
    return row.endpoint
  }
}

export function normalizeCategory(value: unknown): ModelCategory {
  if (value === undefined || value === null || value === '') return 'llm'
  if ((MODEL_CATEGORIES as readonly string[]).includes(String(value)))
    return value as ModelCategory
  throw new SyncError('不支持的模型分类。')
}

export function normalizeProtocol(
  value: unknown,
  category?: ModelCategory,
): Protocol {
  const defaultProto: Protocol =
    category === 'image' ? 'openai-images' : 'chat-completions'
  if (value === undefined || value === null || value === '') return defaultProto
  const proto = String(value)
  if (!(PROTOCOLS as readonly string[]).includes(proto))
    throw new SyncError('不支持的协议类型。')
  if (category === 'llm' && !(LLM_PROTOCOLS as readonly string[]).includes(proto))
    throw new SyncError('LLM 对话模型只能使用 LLM 协议。')
  if (
    category === 'image' &&
    !(IMAGE_PROTOCOLS as readonly string[]).includes(proto)
  )
    throw new SyncError('生图模型只能使用生图协议。')
  return proto as Protocol
}

export function normalizePath(value: unknown, label: string): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw new SyncError(label + '格式不正确。')
  const trimmed = value.trim()
  if (!trimmed) return null
  if (
    trimmed.length > 512 ||
    !trimmed.startsWith('/') ||
    /[?#\\\s]/.test(trimmed) ||
    trimmed.includes('..') ||
    /[\u0000-\u001f\u007f]/u.test(trimmed)
  )
    throw new SyncError(
      label + '必须以 / 开头，且不能包含查询参数、片段、反斜杠、空白或 ..。',
    )
  return trimmed
}

export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase()
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1'
}

export function isBlockedPrivateHost(hostname: string): boolean {
  const clean = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (isLoopbackHost(clean)) return false
  if (clean.includes(':')) {
    if (
      /^fe[89ab][0-9a-f]:/.test(clean) ||
      clean.startsWith('fc') ||
      clean.startsWith('fd') ||
      clean.startsWith('::ffff:') ||
      clean === '::'
    ) {
      return true
    }
  }
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(clean)
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])]
    if (a === 0 || a === 10 || a === 127) return true
    if (a === 100 && b >= 64 && b <= 127) return true
    if (a === 169 && b === 254) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
  }
  return false
}

export function assertSafeOrigin(raw: string, auth: Provider['auth']) {
  const url = URL.parse(raw)
  if (
    !url ||
    !/^https?:\/\/[^/]/i.test(raw) ||
    /[?#\\\s]/.test(raw) ||
    url.username ||
    url.password
  )
    throw new SyncError(
      '请填写有效的域名或基础地址，不能包含用户名、密码、查询参数或片段。',
    )
  if (isBlockedPrivateHost(url.hostname))
    throw new SyncError('不允许连接内网或链路本地地址，请使用公网 HTTPS 或本机回环地址。')
  const local = isLoopbackHost(url.hostname)
  if (!local && (auth === 'none' || url.protocol !== 'https:'))
    throw new SyncError(
      '仅本机回环地址可使用 HTTP 或免鉴权，其他地址请使用 HTTPS 并配置凭据。',
    )
  return url
}

export function normalizeProviderRoute(req: Record<string, unknown>) {
  const auth = req.auth
  if (auth !== 'env' && auth !== 'keychain' && auth !== 'none')
    throw new SyncError('请选择鉴权方式。')

  const hasBaseUrl =
    typeof req.baseUrl === 'string' && req.baseUrl.trim().length > 0
  let baseUrl: string
  let chatPath: string | null = normalizePath(req.chatPath, 'Chat Completions 路径')
  const responsesPath: string | null = normalizePath(
    req.responsesPath,
    'Responses 路径',
  )
  const geminiPath: string | null = normalizePath(req.geminiPath, 'Gemini 路径')
  const messagesPath: string | null = normalizePath(
    req.messagesPath,
    'Claude Messages 路径',
  )
  const imagesPath: string | null = normalizePath(
    req.imagesPath,
    'OpenAI Images 路径',
  )

  if (hasBaseUrl) {
    const raw = requireField(req.baseUrl, '渠道域名', 2048)
    const url = assertSafeOrigin(raw, auth)
    const pathPrefix = url.pathname.replace(/\/+$/, '')
    if (pathPrefix.includes('..'))
      throw new SyncError('渠道域名路径不能包含 ..。')
    baseUrl = url.origin + pathPrefix
  } else {
    const raw = requireField(req.endpoint, '请求地址', 2048)
    const url = assertSafeOrigin(raw, auth)
    if (url.pathname === '/')
      throw new SyncError(
        '请填写完整的请求地址，不能包含用户名、密码、查询参数或片段。',
      )
    baseUrl = url.origin
    chatPath = chatPath ?? url.pathname
  }

  const endpoint = resolveProtocolEndpoint(
    {
      baseUrl,
      chatPath: chatPath ?? undefined,
      responsesPath: responsesPath ?? undefined,
      geminiPath: geminiPath ?? undefined,
      messagesPath: messagesPath ?? undefined,
      imagesPath: imagesPath ?? undefined,
    },
    'chat-completions',
  )
  return {
    baseUrl,
    chatPath,
    responsesPath,
    geminiPath,
    messagesPath,
    imagesPath,
    endpoint,
    auth,
  } as const
}

export function address(endpoint: unknown, auth: unknown) {
  if (auth !== 'env' && auth !== 'keychain' && auth !== 'none')
    throw new SyncError('请选择鉴权方式。')
  const raw = requireField(endpoint, '请求地址', 2048)
  const url = assertSafeOrigin(raw, auth)
  if (url.pathname === '/')
    throw new SyncError(
      '请填写完整的请求地址，不能包含用户名、密码、查询参数或片段。',
    )
  return { endpoint: url.href, auth } as const
}

export function envName(value: unknown) {
  if (
    typeof value !== 'string' ||
    !/^FRAMEBASE_KEY_[A-Z0-9_]{1,80}$/.test(value)
  )
    throw new SyncError(
      '环境变量名应以 FRAMEBASE_KEY_ 开头，后接 1 到 80 个大写字母、数字或下划线。',
    )
  return value
}

export function secret(value: unknown) {
  if (typeof value !== 'string' || !/^[!-~]{1,1024}$/.test(value))
    throw new SyncError('密钥应为 1 到 1024 个不含空白的可打印 ASCII 字符。')
  return value
}

const service = 'Framebase'

export function security(args: string[], input?: string): Promise<string> {
  if (process.platform !== 'darwin')
    throw new SyncError('当前系统不支持 macOS 钥匙串，请使用环境变量。')
  return new Promise((resolve, reject) => {
    const child = childProcess.execFile(
      '/usr/bin/security',
      args,
      {
        timeout: 30000,
        maxBuffer: 16384,
        encoding: 'utf8',
        env: {
          NODE_ENV: process.env.NODE_ENV,
          HOME: process.env.HOME,
          PATH: '/usr/bin:/bin',
        },
      },
      (err, out) => {
        if (err)
          reject(
            new SyncError(
              '无法访问 macOS 钥匙串，请检查访问权限或使用环境变量。',
              503,
            ),
          )
        else resolve(out.trimEnd())
      },
    )
    child.stdin?.on('error', () => {})
    child.stdin?.end(input)
  })
}

export function readKey(ref: string) {
  return security(['find-generic-password', '-s', service, '-a', ref, '-w'])
}

export async function removeKey(ref: string) {
  try {
    await security(['delete-generic-password', '-s', service, '-a', ref])
  } catch {
    return (
      '设置已保存，旧凭据未能清除。请在钥匙串访问中检查 Framebase 账户 ' +
      ref +
      '。'
    )
  }
}

export async function storeKey(ref: string, key: string) {
  const hex = Buffer.from(key).toString('hex')
  await security(
    ['-i'],
    'add-generic-password -s ' + service + ' -a ' + ref + ' -X ' + hex + '\n',
  )
  if ((await readKey(ref)) !== key)
    throw new SyncError('钥匙串写入校验失败，请改用环境变量。')
}

export async function resolveProviderKey(p: {
  auth: Provider['auth']
  env: string | null
  keyRef: string | null
}): Promise<string> {
  if (p.auth === 'env') {
    const value = process.env[envName(p.env)]
    if (!value)
      throw new SyncError('未找到服务端密钥，请设置环境变量并重启应用。')
    return secret(value)
  }
  if (p.auth === 'keychain') {
    return secret(await readKey(requireField(p.keyRef, '钥匙串引用')))
  }
  return ''
}
