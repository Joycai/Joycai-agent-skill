import childProcess from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { ChatRoute } from './chat'
import type {
  FetchedModel,
  Model,
  Provider,
  ProviderState,
} from '../app/providers'
import {
  EFFORT_LEVELS,
  PROTOCOLS,
  matchModelPreset,
  resolveProtocolEndpoint,
  type Protocol,
  type ReasoningEffort,
} from '../app/model-presets.ts'
import { SyncError } from './sync.ts'

function hasColumn(db: DatabaseSync, table: string, column: string) {
  return !!db
    .prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name=?`)
    .get(column)
}

function ensureColumn(
  db: DatabaseSync,
  table: string,
  column: string,
  definition: string,
) {
  if (!hasColumn(db, table, column))
    transaction(db, () => {
      if (!hasColumn(db, table, column))
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
    })
}

function schema(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS provider_routes (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, routeId TEXT NOT NULL UNIQUE,
      endpoint TEXT NOT NULL, auth TEXT NOT NULL, env TEXT, keyRef TEXT,
      version TEXT NOT NULL,
      protocol TEXT NOT NULL DEFAULT 'chat-completions-stream',
      baseUrl TEXT, chatPath TEXT, responsesPath TEXT, geminiPath TEXT
    );
    CREATE TABLE IF NOT EXISTS models (
      id TEXT PRIMARY KEY, providerId TEXT NOT NULL REFERENCES provider_routes(id) ON DELETE CASCADE,
      name TEXT NOT NULL, model TEXT NOT NULL, temperature REAL, maxTokens INTEGER NOT NULL,
      stamp TEXT NOT NULL, verifiedAt INTEGER, chosen INTEGER NOT NULL DEFAULT 0,
      visionVerifiedAt INTEGER,
      protocol TEXT NOT NULL DEFAULT 'chat-completions',
      supportsVision INTEGER NOT NULL DEFAULT 0,
      contextWindow INTEGER NOT NULL DEFAULT 262144,
      reasoningEfforts TEXT NOT NULL DEFAULT '[]',
      defaultEffort TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS default_model ON models(chosen) WHERE chosen=1;
  `)
  ensureColumn(db, 'models', 'visionVerifiedAt', 'INTEGER')
  ensureColumn(db, 'provider_routes', 'baseUrl', 'TEXT')
  ensureColumn(db, 'provider_routes', 'chatPath', 'TEXT')
  ensureColumn(db, 'provider_routes', 'responsesPath', 'TEXT')
  ensureColumn(db, 'provider_routes', 'geminiPath', 'TEXT')
  ensureColumn(
    db,
    'models',
    'protocol',
    "TEXT NOT NULL DEFAULT 'chat-completions'",
  )
  ensureColumn(db, 'models', 'supportsVision', 'INTEGER NOT NULL DEFAULT 0')
  ensureColumn(db, 'models', 'contextWindow', 'INTEGER NOT NULL DEFAULT 262144')
  ensureColumn(db, 'models', 'reasoningEfforts', "TEXT NOT NULL DEFAULT '[]'")
  ensureColumn(db, 'models', 'defaultEffort', 'TEXT')
}

function transaction(db: DatabaseSync, apply: () => void) {
  db.exec('BEGIN IMMEDIATE')
  try {
    apply()
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

type StoredProvider = {
  id: string
  name: string
  routeId: string
  endpoint: string
  baseUrl: string | null
  chatPath: string | null
  responsesPath: string | null
  geminiPath: string | null
  auth: Provider['auth']
  env: string | null
  keyRef: string | null
  version: string
  protocol: string
}

type StoredModel = {
  id: string
  providerId: string
  name: string
  model: string
  temperature: number | null
  maxTokens: number
  verifiedAt: number | null
  visionVerifiedAt: number | null
  chosen: number
  stamp: string
  protocol: string | null
  supportsVision: number
  contextWindow: number | null
  reasoningEfforts: string | null
  defaultEffort: string | null
}

function parseEfforts(raw: string | null): ReasoningEffort[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((v): v is ReasoningEffort =>
      (EFFORT_LEVELS as readonly string[]).includes(v),
    )
  } catch {
    return []
  }
}

function deriveBaseUrl(row: { baseUrl: string | null; endpoint: string }) {
  if (row.baseUrl) return row.baseUrl
  try {
    return new URL(row.endpoint).origin
  } catch {
    return row.endpoint
  }
}

function normalizeProtocol(value: unknown): Protocol {
  if (value === undefined || value === null || value === '')
    return 'chat-completions'
  if ((PROTOCOLS as readonly string[]).includes(String(value)))
    return value as Protocol
  throw new SyncError('不支持的协议类型。')
}

function state(db: DatabaseSync): ProviderState {
  const providers = db
    .prepare(
      'SELECT id,name,routeId,endpoint,baseUrl,chatPath,responsesPath,geminiPath,auth,env FROM provider_routes ORDER BY rowid',
    )
    .all() as Array<{
    id: string
    name: string
    routeId: string
    endpoint: string
    baseUrl: string | null
    chatPath: string | null
    responsesPath: string | null
    geminiPath: string | null
    auth: Provider['auth']
    env: string | null
  }>
  const models = db
    .prepare(
      'SELECT id,providerId,name,model,temperature,maxTokens,verifiedAt,visionVerifiedAt,chosen,protocol,supportsVision,contextWindow,reasoningEfforts,defaultEffort FROM models ORDER BY rowid',
    )
    .all() as StoredModel[]
  return {
    providers: providers.map((row) => ({
      id: row.id,
      name: row.name,
      routeId: row.routeId,
      baseUrl: deriveBaseUrl(row),
      endpoint: row.endpoint,
      ...(row.chatPath ? { chatPath: row.chatPath } : {}),
      ...(row.responsesPath ? { responsesPath: row.responsesPath } : {}),
      ...(row.geminiPath ? { geminiPath: row.geminiPath } : {}),
      auth: row.auth,
      ...(row.env !== null ? { env: row.env } : {}),
    })),
    models: models.map((row) => ({
      id: row.id,
      providerId: row.providerId,
      name: row.name,
      model: row.model,
      protocol: normalizeProtocol(row.protocol),
      supportsVision: Boolean(row.supportsVision),
      contextWindow: row.contextWindow ?? 262144,
      reasoningEfforts: parseEfforts(row.reasoningEfforts),
      ...(row.defaultEffort
        ? { defaultEffort: row.defaultEffort as ReasoningEffort }
        : {}),
      ...(row.temperature !== null ? { temperature: row.temperature } : {}),
      maxTokens: row.maxTokens,
      verifiedAt: row.verifiedAt,
      visionVerifiedAt: row.visionVerifiedAt,
    })),
    defaultModelId: models.find((m) => m.chosen)?.id ?? null,
    keychainAvailable: process.platform === 'darwin',
  }
}

function field(value: unknown, label: string, limit = 80) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.trim().length > limit ||
    /[\u0000-\u001f\u007f]/u.test(value)
  )
    throw new SyncError(label + '应为 1 到 ' + limit + ' 个字符。')
  return value.trim()
}

function getProvider(db: DatabaseSync, id: unknown) {
  const p = db
    .prepare('SELECT * FROM provider_routes WHERE id=?')
    .get(field(id, '供应商 ID'))
  if (!p) throw new SyncError('找不到供应商，请刷新配置。', 404)
  return p as StoredProvider
}
function getModel(db: DatabaseSync, id: unknown) {
  const m = db
    .prepare('SELECT * FROM models WHERE id=?')
    .get(field(id, '模型 ID'))
  if (!m) throw new SyncError('找不到模型，请刷新配置。', 404)
  return m as StoredModel
}

function normalizePath(value: unknown, label: string): string | null {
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

function assertSafeOrigin(raw: string, auth: Provider['auth']) {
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
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (!local && (auth === 'none' || url.protocol !== 'https:'))
    throw new SyncError(
      '仅本机回环地址可使用 HTTP 或免鉴权，其他地址请使用 HTTPS 并配置凭据。',
    )
  return url
}

function normalizeProviderRoute(req: Request) {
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

  if (hasBaseUrl) {
    const raw = field(req.baseUrl, '渠道域名', 2048)
    const url = assertSafeOrigin(raw, auth)
    const pathPrefix = url.pathname.replace(/\/+$/, '')
    if (pathPrefix.includes('..'))
      throw new SyncError('渠道域名路径不能包含 ..。')
    baseUrl = url.origin + pathPrefix
  } else {
    const raw = field(req.endpoint, '请求地址', 2048)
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
    },
    'chat-completions',
  )
  return { baseUrl, chatPath, responsesPath, geminiPath, endpoint, auth } as const
}

function address(endpoint: unknown, auth: unknown) {
  if (auth !== 'env' && auth !== 'keychain' && auth !== 'none')
    throw new SyncError('请选择鉴权方式。')
  const raw = field(endpoint, '请求地址', 2048)
  const url = assertSafeOrigin(raw, auth)
  if (url.pathname === '/')
    throw new SyncError(
      '请填写完整的请求地址，不能包含用户名、密码、查询参数或片段。',
    )
  return { endpoint: url.href, auth } as const
}

function envName(value: unknown) {
  if (
    typeof value !== 'string' ||
    !/^FRAMEBASE_KEY_[A-Z0-9_]{1,80}$/.test(value)
  )
    throw new SyncError(
      '环境变量名应以 FRAMEBASE_KEY_ 开头，后接 1 到 80 个大写字母、数字或下划线。',
    )
  return value
}

function secret(value: unknown) {
  if (typeof value !== 'string' || !/^[!-~]{1,1024}$/.test(value))
    throw new SyncError('密钥应为 1 到 1024 个不含空白的可打印 ASCII 字符。')
  return value
}

const service = 'Framebase'
function security(args: string[], input?: string): Promise<string> {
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
function readKey(ref: string) {
  return security(['find-generic-password', '-s', service, '-a', ref, '-w'])
}
async function removeKey(ref: string) {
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
async function storeKey(ref: string, key: string) {
  const hex = Buffer.from(key).toString('hex')
  await security(
    ['-i'],
    'add-generic-password -s ' + service + ' -a ' + ref + ' -X ' + hex + '\n',
  )
  if ((await readKey(ref)) !== key)
    throw new SyncError('钥匙串写入校验失败，请改用环境变量。')
}

type Request = Record<string, unknown>
async function saveProvider(db: DatabaseSync, req: Request) {
  const old = req.id === undefined ? undefined : getProvider(db, req.id)
  const name = field(req.name, '供应商名称')
  const { baseUrl, chatPath, responsesPath, geminiPath, endpoint, auth } =
    normalizeProviderRoute(req)
  const oldBaseUrl = old ? deriveBaseUrl(old) : null
  const env = auth === 'env' ? envName(req.env) : null
  const key = auth === 'keychain' && req.apiKey ? secret(req.apiKey) : null
  if (auth !== 'keychain' && req.apiKey)
    throw new SyncError('该鉴权方式不接收密钥。')
  const originUnchanged =
    !!old && old.endpoint === endpoint && oldBaseUrl === baseUrl
  const keyRef =
    auth === 'keychain'
      ? key
        ? randomUUID()
        : originUnchanged
          ? old.keyRef
          : null
      : null
  if (auth === 'keychain' && !keyRef)
    throw new SyncError('新增或更换地址时请重新输入密钥。')
  const changed =
    !old ||
    baseUrl !== oldBaseUrl ||
    chatPath !== (old.chatPath ?? null) ||
    responsesPath !== (old.responsesPath ?? null) ||
    geminiPath !== (old.geminiPath ?? null) ||
    endpoint !== old.endpoint ||
    auth !== old.auth ||
    env !== old.env ||
    keyRef !== old.keyRef
  const id = old?.id ?? randomUUID()
  try {
    if (key && keyRef) await storeKey(keyRef, key)
    transaction(db, () => {
      if (
        env &&
        db
          .prepare('SELECT 1 FROM provider_routes WHERE env=? AND endpoint<>?')
          .get(env, endpoint)
      )
        throw new SyncError('此环境变量已绑定其他地址，请配置新的变量名。')
      if (old) {
        const updated = db
          .prepare(
            'UPDATE provider_routes SET name=?,endpoint=?,baseUrl=?,chatPath=?,responsesPath=?,geminiPath=?,auth=?,env=?,keyRef=?,version=? WHERE id=? AND version=?',
          )
          .run(
            name,
            endpoint,
            baseUrl,
            chatPath,
            responsesPath,
            geminiPath,
            auth,
            env,
            keyRef,
            randomUUID(),
            id,
            old.version,
          )
        if (!updated.changes)
          throw new SyncError('供应商配置已变化，请刷新后重试。', 409)
        if (changed)
          db.prepare(
            'UPDATE models SET verifiedAt=NULL, visionVerifiedAt=NULL, chosen=0, stamp=lower(hex(randomblob(16))) WHERE providerId=?',
          ).run(id)
      } else {
        db.prepare(
          'INSERT INTO provider_routes(id,name,routeId,endpoint,baseUrl,chatPath,responsesPath,geminiPath,auth,env,keyRef,version) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
        ).run(
          id,
          name,
          randomUUID(),
          endpoint,
          baseUrl,
          chatPath,
          responsesPath,
          geminiPath,
          auth,
          env,
          keyRef,
          randomUUID(),
        )
      }
    })
  } catch (error) {
    if (key && keyRef) await removeKey(keyRef)
    throw error
  }
  if (old?.keyRef && old.keyRef !== keyRef) return removeKey(old.keyRef)
}

function parameters(req: Request) {
  const model = field(req.model, '上游模型 ID', 200)
  if (/\s/.test(model)) throw new SyncError('上游模型 ID 不能包含空白。')
  const { temperature, maxTokens } = req
  if (
    temperature !== undefined &&
    (typeof temperature !== 'number' || !(temperature >= 0 && temperature <= 2))
  )
    throw new SyncError('温度范围为 0 到 2，也可留空。')
  if (
    typeof maxTokens !== 'number' ||
    !Number.isInteger(maxTokens) ||
    maxTokens < 1 ||
    maxTokens > 262144
  )
    throw new SyncError('最大输出应为 1 到 262144 的整数。')
  const protocol = normalizeProtocol(req.protocol)
  const supportsVision =
    req.supportsVision === undefined ? false : req.supportsVision
  if (typeof supportsVision !== 'boolean')
    throw new SyncError('支持图片开关应为布尔值。')
  const contextWindow =
    req.contextWindow === undefined ? 262144 : req.contextWindow
  if (
    typeof contextWindow !== 'number' ||
    !Number.isInteger(contextWindow) ||
    contextWindow < 4096 ||
    contextWindow > 4194304
  )
    throw new SyncError('上下文大小应为 4096 到 4194304 的整数。')
  const rawEfforts =
    req.reasoningEfforts === undefined ? [] : req.reasoningEfforts
  if (!Array.isArray(rawEfforts))
    throw new SyncError('推理档位应为数组。')
  const seen = new Set<ReasoningEffort>()
  for (const item of rawEfforts) {
    if (!(EFFORT_LEVELS as readonly string[]).includes(String(item)))
      throw new SyncError('包含不支持的推理档位。')
    seen.add(item as ReasoningEffort)
  }
  const reasoningEfforts = EFFORT_LEVELS.filter((level) => seen.has(level))
  const defaultEffort =
    req.defaultEffort === undefined || req.defaultEffort === ''
      ? undefined
      : req.defaultEffort
  if (defaultEffort !== undefined) {
    if (!(EFFORT_LEVELS as readonly string[]).includes(String(defaultEffort)))
      throw new SyncError('默认推理档位无效。')
    if (
      reasoningEfforts.length > 0 &&
      !reasoningEfforts.includes(defaultEffort as ReasoningEffort)
    )
      throw new SyncError('默认推理档位必须在已勾选的档位中。')
  }
  return {
    model,
    protocol,
    supportsVision,
    contextWindow,
    reasoningEfforts,
    maxTokens,
    ...(defaultEffort === undefined
      ? {}
      : { defaultEffort: defaultEffort as ReasoningEffort }),
    ...(temperature === undefined ? {} : { temperature }),
  }
}

function saveModel(db: DatabaseSync, req: Request) {
  const { id: providerId } = getProvider(db, req.providerId)
  const name = field(req.name, '模型名称')
  const {
    model,
    protocol,
    supportsVision,
    contextWindow,
    reasoningEfforts,
    defaultEffort,
    maxTokens,
    temperature,
  } = parameters(req)
  const effortsJson = JSON.stringify(reasoningEfforts)
  if (req.id === undefined) {
    db.prepare(
      'INSERT INTO models(id,providerId,name,model,protocol,supportsVision,contextWindow,reasoningEfforts,defaultEffort,temperature,maxTokens,stamp) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
    ).run(
      randomUUID(),
      providerId,
      name,
      model,
      protocol,
      supportsVision ? 1 : 0,
      contextWindow,
      effortsJson,
      defaultEffort ?? null,
      temperature ?? null,
      maxTokens,
      randomUUID(),
    )
    return
  }
  const old = getModel(db, req.id)
  if (old.providerId !== providerId)
    throw new SyncError('请在目标供应商下单独添加模型。')
  const oldProtocol = normalizeProtocol(old.protocol)
  const routeOrParamsSame =
    model === old.model &&
    protocol === oldProtocol &&
    (temperature ?? null) === old.temperature &&
    maxTokens === old.maxTokens &&
    contextWindow === (old.contextWindow ?? 262144) &&
    (defaultEffort ?? null) === old.defaultEffort
  if (routeOrParamsSame) {
    db.prepare(
      'UPDATE models SET name=?, supportsVision=?, reasoningEfforts=? WHERE id=?',
    ).run(name, supportsVision ? 1 : 0, effortsJson, old.id)
  } else {
    db.prepare(
      'UPDATE models SET name=?, model=?, protocol=?, supportsVision=?, contextWindow=?, reasoningEfforts=?, defaultEffort=?, temperature=?, maxTokens=?, stamp=?, verifiedAt=NULL, visionVerifiedAt=NULL, chosen=0 WHERE id=?',
    ).run(
      name,
      model,
      protocol,
      supportsVision ? 1 : 0,
      contextWindow,
      effortsJson,
      defaultEffort ?? null,
      temperature ?? null,
      maxTokens,
      randomUUID(),
      old.id,
    )
  }
}

export async function providerAction(
  db: DatabaseSync,
  request: unknown,
): Promise<ProviderState> {
  schema(db)
  if (!request || typeof request !== 'object')
    throw new SyncError('配置请求无效。')
  const req = request as Request
  let warning
  switch (req.op) {
    case 'list':
      break
    case 'saveProvider':
      warning = await saveProvider(db, req)
      break
    case 'deleteProvider': {
      const p = getProvider(db, req.providerId)
      const result = db
        .prepare('DELETE FROM provider_routes WHERE id=? AND version=?')
        .run(p.id, p.version)
      if (!result.changes)
        throw new SyncError('供应商配置已变化，请刷新后重试。', 409)
      if (p.keyRef) warning = await removeKey(p.keyRef)
      break
    }
    case 'saveModel':
      transaction(db, () => saveModel(db, req))
      break
    case 'deleteModel':
      db.prepare('DELETE FROM models WHERE id=?').run(
        getModel(db, req.modelId).id,
      )
      break
    case 'default':
      transaction(db, () => {
        db.prepare('UPDATE models SET chosen=0 WHERE chosen=1').run()
        if (req.modelId === '') return
        const model = getModel(db, req.modelId)
        if (!model.verifiedAt) throw new SyncError('请先通过流式工具调用检测。')
        db.prepare('UPDATE models SET chosen=1 WHERE id=?').run(model.id)
      })
      break
    default:
      throw new SyncError('未知的配置操作。')
  }
  return { ...state(db), ...(warning ? { warning } : {}) }
}

async function resolveProviderKey(p: StoredProvider): Promise<string> {
  if (p.auth === 'env') {
    const value = process.env[envName(p.env)]
    if (!value)
      throw new SyncError('未找到服务端密钥，请设置环境变量并重启应用。')
    return secret(value)
  }
  if (p.auth === 'keychain') {
    return secret(await readKey(field(p.keyRef, '钥匙串引用')))
  }
  return ''
}

export async function fetchProviderModels(
  db: DatabaseSync,
  request: { providerId: string; standard: 'openai' | 'gemini' },
  client: AbortSignal,
): Promise<{ models: FetchedModel[] }> {
  schema(db)
  if (request.standard !== 'openai' && request.standard !== 'gemini')
    throw new SyncError('不支持的模型拉取标准。')
  const p = getProvider(db, request.providerId)
  const baseUrl = deriveBaseUrl(p).replace(/\/+$/, '')
  const apiKey = await resolveProviderKey(p)
  const listUrl =
    request.standard === 'openai'
      ? `${baseUrl}${baseUrl.endsWith('/v1') ? '' : '/v1'}/models`
      : `${baseUrl}${baseUrl.endsWith('/v1beta') ? '' : '/v1beta'}/models`
  const { auth } = assertSafeOrigin(listUrl, p.auth) && { auth: p.auth }
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (apiKey && auth !== 'none') {
    if (request.standard === 'openai') headers.Authorization = 'Bearer ' + apiKey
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
    payload = await res.json()
  } catch (error) {
    if (signal.aborted) throw new SyncError('拉取模型列表已取消或超时。')
    if (error instanceof SyncError) throw error
    throw new SyncError('无法连接到模型列表接口，请检查网络和域名设置。')
  }

  const byId = new Map<string, FetchedModel>()
  if (request.standard === 'openai') {
    const list = (payload as { data?: unknown })?.data
    if (!Array.isArray(list))
      throw new SyncError('上游响应不符合 OpenAI /models 标准（缺少 data 数组）。')
    for (const item of list) {
      if (!item || typeof item !== 'object') continue
      const id = (item as { id?: unknown }).id
      if (typeof id !== 'string' || !id.trim() || /\s/.test(id.trim())) continue
      const cleanId = id.trim()
      const preset = matchModelPreset(cleanId)
      byId.set(cleanId, {
        id: cleanId,
        ...(preset && {
          protocol: preset.protocol,
          contextWindow: preset.contextWindow,
          maxTokens: preset.maxTokens,
          supportsVision: preset.supportsVision,
          reasoningEfforts: [...preset.reasoningEfforts],
          defaultEffort: preset.defaultEffort,
        }),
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
        protocol: preset?.protocol ?? 'gemini',
        ...(inputLimit !== undefined || preset
          ? { contextWindow: inputLimit ?? preset!.contextWindow }
          : {}),
        ...(outputLimit !== undefined || preset
          ? { maxTokens: outputLimit ?? preset!.maxTokens }
          : {}),
        ...(preset && {
          supportsVision: preset.supportsVision,
          reasoningEfforts: [...preset.reasoningEfforts],
          defaultEffort: preset.defaultEffort,
        }),
      })
    }
  }

  return {
    models: [...byId.values()].sort((a, b) => a.id.localeCompare(b.id)),
  }
}

export async function resolveModel(
  db: DatabaseSync,
  modelId: string,
  forProbe = false,
): Promise<{ route: ChatRoute; stamp: string }> {
  schema(db)
  const m = getModel(db, modelId)
  if (!forProbe && !m.verifiedAt)
    throw new SyncError('模型尚未通过流式工具调用检测。')
  const p = getProvider(db, m.providerId)
  if (p.protocol !== 'chat-completions-stream')
    throw new SyncError('不支持此协议。')
  const protocol = normalizeProtocol(m.protocol)
  const resolvedEndpoint = resolveProtocolEndpoint(
    {
      baseUrl: deriveBaseUrl(p),
      endpoint: p.endpoint,
      chatPath: p.chatPath ?? undefined,
      responsesPath: p.responsesPath ?? undefined,
      geminiPath: p.geminiPath ?? undefined,
    },
    protocol,
    m.model,
  )
  const { endpoint, auth } = address(resolvedEndpoint, p.auth)
  const params = parameters({
    model: m.model,
    protocol,
    supportsVision: Boolean(m.supportsVision),
    contextWindow: m.contextWindow ?? 262144,
    reasoningEfforts: parseEfforts(m.reasoningEfforts),
    ...(m.defaultEffort ? { defaultEffort: m.defaultEffort } : {}),
    maxTokens: m.maxTokens,
    temperature: m.temperature ?? undefined,
  })
  const apiKey = auth === 'none' ? '' : await resolveProviderKey(p)
  if (getModel(db, m.id).stamp !== m.stamp)
    throw new SyncError('模型或供应商配置已变化，请重试。', 409)
  return {
    route: {
      endpoint,
      apiKey,
      model: params.model,
      maxTokens: params.maxTokens,
      protocol: params.protocol,
      contextWindow: params.contextWindow,
      ...(params.temperature === undefined
        ? {}
        : { temperature: params.temperature }),
      ...(params.defaultEffort === undefined
        ? {}
        : { reasoningEffort: params.defaultEffort }),
    },
    stamp: m.stamp,
  }
}

export function markVerified(db: DatabaseSync, modelId: string, stamp: string) {
  transaction(db, () => {
    const updated = db
      .prepare('UPDATE models SET verifiedAt=? WHERE id=? AND stamp=?')
      .run(Date.now(), modelId, stamp)
    if (!updated.changes)
      throw new SyncError('检测期间配置已变化，请重新检测。', 409)
    db.prepare(
      'UPDATE models SET chosen=1 WHERE id=? AND NOT EXISTS(SELECT 1 FROM models WHERE chosen=1)',
    ).run(modelId)
  })
}

export function recordVisionProbe(
  db: DatabaseSync,
  modelId: string,
  stamp: string,
  passed: boolean,
) {
  const updated = db
    .prepare(
      'UPDATE models SET visionVerifiedAt=? WHERE id=? AND stamp=? AND verifiedAt IS NOT NULL',
    )
    .run(passed ? Date.now() : null, modelId, stamp)
  if (!updated.changes)
    throw new SyncError('检测期间配置已变化，请重新检测。', 409)
}
