import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { ChatRoute } from './protocols/types.ts'
import type { Provider, ProviderState } from '../../shared/providers.ts'
import {
  EFFORT_LEVELS,
  IMAGE_ASPECT_RATIOS,
  IMAGE_BACKGROUNDS,
  IMAGE_FORMATS,
  IMAGE_QUALITIES,
  IMAGE_RESOLUTIONS,
  resolveProtocolEndpoint,
  type ImageProtocol,
  type ModelCategory,
  type ReasoningEffort,
} from '../../shared/model-presets.ts'
import { SyncError } from '../core/errors.ts'
import { withTransaction } from '../storage/db.ts'
import { ensureProviderColumns, runMigrations } from '../storage/migrations.ts'
import {
  address,
  deriveBaseUrl,
  envName,
  normalizeCategory,
  normalizeProtocol,
  normalizeProviderRoute,
  removeKey,
  resolveProviderKey,
  secret,
  storeKey,
} from './secrets.ts'

export function schema(db: DatabaseSync) {
  runMigrations(db)
  ensureProviderColumns(db)
}

export function transaction(db: DatabaseSync, apply: () => void) {
  withTransaction(db, apply)
}

export type StoredProvider = {
  id: string
  name: string
  routeId: string
  endpoint: string
  baseUrl: string | null
  chatPath: string | null
  responsesPath: string | null
  geminiPath: string | null
  messagesPath: string | null
  imagesPath: string | null
  auth: Provider['auth']
  env: string | null
  keyRef: string | null
  version: string
  protocol: string
}

export type StoredModel = {
  id: string
  providerId: string
  name: string
  model: string
  temperature: number | null
  maxTokens: number
  verifiedAt: number | null
  visionVerifiedAt: number | null
  chosen: number
  chosenImage: number | null
  stamp: string
  category: string | null
  protocol: string | null
  streaming: number | null
  supportsVision: number
  supportsImageEdit: number | null
  defaultAspectRatio: string | null
  defaultImageQuality: string | null
  defaultImageResolution: string | null
  defaultImageFormat: string | null
  defaultImageBackground: string | null
  contextWindow: number | null
  reasoningEfforts: string | null
  defaultEffort: string | null
}

export type Request = Record<string, unknown>

export function parseEfforts(raw: string | null): ReasoningEffort[] {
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

export function state(db: DatabaseSync): ProviderState {
  const providers = db
    .prepare(
      'SELECT id,name,routeId,endpoint,baseUrl,chatPath,responsesPath,geminiPath,messagesPath,imagesPath,auth,env FROM provider_routes ORDER BY rowid',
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
    messagesPath: string | null
    imagesPath: string | null
    auth: Provider['auth']
    env: string | null
  }>
  const models = db
    .prepare(
      'SELECT id,providerId,name,model,temperature,maxTokens,verifiedAt,visionVerifiedAt,chosen,chosenImage,category,protocol,streaming,supportsVision,supportsImageEdit,defaultAspectRatio,defaultImageQuality,defaultImageResolution,defaultImageFormat,defaultImageBackground,contextWindow,reasoningEfforts,defaultEffort FROM models ORDER BY rowid',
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
      ...(row.messagesPath ? { messagesPath: row.messagesPath } : {}),
      ...(row.imagesPath ? { imagesPath: row.imagesPath } : {}),
      auth: row.auth,
      ...(row.env !== null ? { env: row.env } : {}),
    })),
    models: models.map((row) => {
      const category = normalizeCategory(row.category)
      return {
        id: row.id,
        providerId: row.providerId,
        name: row.name,
        model: row.model,
        category,
        protocol: normalizeProtocol(row.protocol, category),
        streaming: row.streaming === null ? true : Boolean(row.streaming),
        supportsVision: Boolean(row.supportsVision),
        ...(category === 'image'
          ? {
              supportsImageEdit: Boolean(row.supportsImageEdit),
              ...(row.defaultAspectRatio
                ? { defaultAspectRatio: row.defaultAspectRatio }
                : {}),
              ...(row.defaultImageQuality
                ? { defaultImageQuality: row.defaultImageQuality }
                : {}),
              ...(row.defaultImageResolution
                ? { defaultImageResolution: row.defaultImageResolution }
                : {}),
              ...(row.defaultImageFormat
                ? { defaultImageFormat: row.defaultImageFormat }
                : {}),
              ...(row.defaultImageBackground
                ? { defaultImageBackground: row.defaultImageBackground }
                : {}),
            }
          : {}),
        contextWindow: row.contextWindow ?? 262144,
        reasoningEfforts: parseEfforts(row.reasoningEfforts),
        ...(row.defaultEffort
          ? { defaultEffort: row.defaultEffort as ReasoningEffort }
          : {}),
        ...(row.temperature !== null ? { temperature: row.temperature } : {}),
        maxTokens: row.maxTokens,
        verifiedAt: row.verifiedAt,
        visionVerifiedAt: row.visionVerifiedAt,
      }
    }),
    defaultModelId:
      models.find((m) => m.chosen && normalizeCategory(m.category) === 'llm')
        ?.id ?? null,
    defaultImageModelId:
      models.find(
        (m) => m.chosenImage && normalizeCategory(m.category) === 'image',
      )?.id ?? null,
    keychainAvailable: process.platform === 'darwin',
  }
}

export function field(value: unknown, label: string, limit = 80) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.trim().length > limit ||
    /[\u0000-\u001f\u007f]/u.test(value)
  )
    throw new SyncError(label + '应为 1 到 ' + limit + ' 个字符。')
  return value.trim()
}

export function getProvider(db: DatabaseSync, id: unknown) {
  const p = db
    .prepare('SELECT * FROM provider_routes WHERE id=?')
    .get(field(id, '供应商 ID'))
  if (!p) throw new SyncError('找不到供应商，请刷新配置。', 404)
  return p as StoredProvider
}

export function getModel(db: DatabaseSync, id: unknown) {
  const m = db
    .prepare('SELECT * FROM models WHERE id=?')
    .get(field(id, '模型 ID'))
  if (!m) throw new SyncError('找不到模型，请刷新配置。', 404)
  return m as StoredModel
}

export async function saveProvider(db: DatabaseSync, req: Request) {
  const old = req.id === undefined ? undefined : getProvider(db, req.id)
  const name = field(req.name, '供应商名称')
  const {
    baseUrl,
    chatPath,
    responsesPath,
    geminiPath,
    messagesPath,
    imagesPath,
    endpoint,
    auth,
  } = normalizeProviderRoute(req)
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
    messagesPath !== (old.messagesPath ?? null) ||
    imagesPath !== (old.imagesPath ?? null) ||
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
            'UPDATE provider_routes SET name=?,endpoint=?,baseUrl=?,chatPath=?,responsesPath=?,geminiPath=?,messagesPath=?,imagesPath=?,auth=?,env=?,keyRef=?,version=? WHERE id=? AND version=?',
          )
          .run(
            name,
            endpoint,
            baseUrl,
            chatPath,
            responsesPath,
            geminiPath,
            messagesPath,
            imagesPath,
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
            'UPDATE models SET verifiedAt=NULL, visionVerifiedAt=NULL, chosen=0, chosenImage=0, stamp=lower(hex(randomblob(16))) WHERE providerId=?',
          ).run(id)
      } else {
        db.prepare(
          'INSERT INTO provider_routes(id,name,routeId,endpoint,baseUrl,chatPath,responsesPath,geminiPath,messagesPath,imagesPath,auth,env,keyRef,version) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        ).run(
          id,
          name,
          randomUUID(),
          endpoint,
          baseUrl,
          chatPath,
          responsesPath,
          geminiPath,
          messagesPath,
          imagesPath,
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

function parseEffortConfig(req: Request): {
  reasoningEfforts: ReasoningEffort[]
  defaultEffort: ReasoningEffort | undefined
} {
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
    reasoningEfforts,
    defaultEffort: defaultEffort as ReasoningEffort | undefined,
  }
}

export function parameters(req: Request) {
  const model = field(req.model, '上游模型 ID', 200)
  if (/\s/.test(model)) throw new SyncError('上游模型 ID 不能包含空白。')
  const category = normalizeCategory(req.category)
  const protocol = normalizeProtocol(req.protocol, category)
  if (category === 'image') {
    const supportsImageEdit =
      req.supportsImageEdit === undefined ? true : req.supportsImageEdit
    if (typeof supportsImageEdit !== 'boolean')
      throw new SyncError('参考图编辑开关应为布尔值。')
    const defaultAspectRatio =
      typeof req.defaultAspectRatio === 'string' &&
      req.defaultAspectRatio.trim()
        ? req.defaultAspectRatio.trim()
        : undefined
    if (
      defaultAspectRatio !== undefined &&
      !(IMAGE_ASPECT_RATIOS as readonly string[]).includes(defaultAspectRatio)
    )
      throw new SyncError('不支持的默认画幅比例。')
    const defaultImageQuality =
      typeof req.defaultImageQuality === 'string' &&
      req.defaultImageQuality.trim()
        ? req.defaultImageQuality.trim()
        : undefined
    if (
      defaultImageQuality !== undefined &&
      !(IMAGE_QUALITIES as readonly string[]).includes(defaultImageQuality)
    )
      throw new SyncError('不支持的默认画质。')
    const defaultImageResolution =
      typeof req.defaultImageResolution === 'string' &&
      req.defaultImageResolution.trim()
        ? req.defaultImageResolution.trim()
        : undefined
    if (
      defaultImageResolution !== undefined &&
      !(IMAGE_RESOLUTIONS as readonly string[]).includes(defaultImageResolution)
    )
      throw new SyncError('不支持的默认分辨率。')
    const defaultImageFormat =
      typeof req.defaultImageFormat === 'string' &&
      req.defaultImageFormat.trim()
        ? req.defaultImageFormat.trim()
        : undefined
    if (
      defaultImageFormat !== undefined &&
      !(IMAGE_FORMATS as readonly string[]).includes(defaultImageFormat)
    )
      throw new SyncError('不支持的输出格式。')
    const defaultImageBackground =
      typeof req.defaultImageBackground === 'string' &&
      req.defaultImageBackground.trim()
        ? req.defaultImageBackground.trim()
        : undefined
    if (
      defaultImageBackground !== undefined &&
      !(IMAGE_BACKGROUNDS as readonly string[]).includes(defaultImageBackground)
    )
      throw new SyncError('不支持的背景类型。')
    if (
      defaultImageBackground === 'transparent' &&
      defaultImageFormat === 'jpeg'
    )
      throw new SyncError('透明背景仅支持 PNG 或 WebP 输出格式。')
    const { reasoningEfforts, defaultEffort } = parseEffortConfig(req)
    return {
      model,
      category,
      protocol,
      streaming: false,
      supportsVision: false,
      supportsImageEdit,
      ...(defaultAspectRatio !== undefined ? { defaultAspectRatio } : {}),
      ...(defaultImageQuality !== undefined ? { defaultImageQuality } : {}),
      ...(defaultImageResolution !== undefined
        ? { defaultImageResolution }
        : {}),
      ...(defaultImageFormat !== undefined ? { defaultImageFormat } : {}),
      ...(defaultImageBackground !== undefined
        ? { defaultImageBackground }
        : {}),
      contextWindow: 0,
      reasoningEfforts,
      defaultEffort,
      maxTokens: 0,
    }
  }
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
  const streaming = req.streaming === undefined ? true : req.streaming
  if (typeof streaming !== 'boolean')
    throw new SyncError('流式传输开关应为布尔值。')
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
  const { reasoningEfforts, defaultEffort } = parseEffortConfig(req)
  return {
    model,
    category,
    protocol,
    streaming,
    supportsVision,
    supportsImageEdit: false,
    defaultAspectRatio: undefined as string | undefined,
    defaultImageQuality: undefined as string | undefined,
    defaultImageResolution: undefined as string | undefined,
    defaultImageFormat: undefined as string | undefined,
    defaultImageBackground: undefined as string | undefined,
    contextWindow,
    reasoningEfforts,
    maxTokens,
    defaultEffort,
    temperature,
  }
}

export function saveModel(db: DatabaseSync, req: Request) {
  const { id: providerId } = getProvider(db, req.providerId)
  const name = field(req.name, '模型名称')
  const {
    model,
    category,
    protocol,
    streaming,
    supportsVision,
    supportsImageEdit,
    defaultAspectRatio,
    defaultImageQuality,
    defaultImageResolution,
    defaultImageFormat,
    defaultImageBackground,
    contextWindow,
    reasoningEfforts,
    defaultEffort,
    maxTokens,
    temperature,
  } = parameters(req)
  const effortsJson = JSON.stringify(reasoningEfforts)
  if (req.id === undefined) {
    db.prepare(
      'INSERT INTO models(id,providerId,name,model,category,protocol,streaming,supportsVision,supportsImageEdit,defaultAspectRatio,defaultImageQuality,defaultImageResolution,defaultImageFormat,defaultImageBackground,contextWindow,reasoningEfforts,defaultEffort,temperature,maxTokens,stamp) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    ).run(
      randomUUID(),
      providerId,
      name,
      model,
      category,
      protocol,
      streaming ? 1 : 0,
      supportsVision ? 1 : 0,
      supportsImageEdit ? 1 : 0,
      defaultAspectRatio ?? null,
      defaultImageQuality ?? null,
      defaultImageResolution ?? null,
      defaultImageFormat ?? null,
      defaultImageBackground ?? null,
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
  const oldCategory = normalizeCategory(old.category)
  const oldProtocol = normalizeProtocol(old.protocol, oldCategory)
  const oldStreaming = old.streaming === null ? true : Boolean(old.streaming)
  const routeOrParamsSame =
    model === old.model &&
    category === oldCategory &&
    protocol === oldProtocol &&
    streaming === oldStreaming &&
    (temperature ?? null) === old.temperature &&
    maxTokens === old.maxTokens &&
    contextWindow === (old.contextWindow ?? 262144) &&
    (defaultEffort ?? null) === old.defaultEffort
  if (routeOrParamsSame) {
    db.prepare(
      'UPDATE models SET name=?, supportsVision=?, supportsImageEdit=?, defaultAspectRatio=?, defaultImageQuality=?, defaultImageResolution=?, defaultImageFormat=?, defaultImageBackground=?, reasoningEfforts=? WHERE id=?',
    ).run(
      name,
      supportsVision ? 1 : 0,
      supportsImageEdit ? 1 : 0,
      defaultAspectRatio ?? null,
      defaultImageQuality ?? null,
      defaultImageResolution ?? null,
      defaultImageFormat ?? null,
      defaultImageBackground ?? null,
      effortsJson,
      old.id,
    )
  } else {
    db.prepare(
      'UPDATE models SET name=?, model=?, category=?, protocol=?, streaming=?, supportsVision=?, supportsImageEdit=?, defaultAspectRatio=?, defaultImageQuality=?, defaultImageResolution=?, defaultImageFormat=?, defaultImageBackground=?, contextWindow=?, reasoningEfforts=?, defaultEffort=?, temperature=?, maxTokens=?, stamp=?, verifiedAt=NULL, visionVerifiedAt=NULL, chosen=0, chosenImage=0 WHERE id=?',
    ).run(
      name,
      model,
      category,
      protocol,
      streaming ? 1 : 0,
      supportsVision ? 1 : 0,
      supportsImageEdit ? 1 : 0,
      defaultAspectRatio ?? null,
      defaultImageQuality ?? null,
      defaultImageResolution ?? null,
      defaultImageFormat ?? null,
      defaultImageBackground ?? null,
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
        if (req.modelId === '') {
          const cat: ModelCategory =
            req.category === 'image' ? 'image' : 'llm'
          if (cat === 'image')
            db.prepare(
              'UPDATE models SET chosenImage=0 WHERE chosenImage=1',
            ).run()
          else db.prepare('UPDATE models SET chosen=0 WHERE chosen=1').run()
          return
        }
        const model = getModel(db, req.modelId)
        const cat = normalizeCategory(model.category)
        if (!model.verifiedAt)
          throw new SyncError(
            cat === 'image'
              ? '请先通过生图连通性检测。'
              : '请先通过工具调用检测。',
          )
        if (cat === 'image') {
          db.prepare(
            'UPDATE models SET chosenImage=0 WHERE chosenImage=1',
          ).run()
          db.prepare('UPDATE models SET chosenImage=1 WHERE id=?').run(
            model.id,
          )
        } else {
          db.prepare('UPDATE models SET chosen=0 WHERE chosen=1').run()
          db.prepare('UPDATE models SET chosen=1 WHERE id=?').run(model.id)
        }
      })
      break
    default:
      throw new SyncError('未知的配置操作。')
  }
  return { ...state(db), ...(warning ? { warning } : {}) }
}

export async function resolveModel(
  db: DatabaseSync,
  modelId: string,
  forProbe = false,
): Promise<{ route: ChatRoute; stamp: string }> {
  schema(db)
  const m = getModel(db, modelId)
  const category = normalizeCategory(m.category)
  if (category !== 'llm')
    throw new SyncError('该模型为生图模型，不能用于对话或工具调用。')
  if (!forProbe && !m.verifiedAt)
    throw new SyncError('模型尚未通过工具调用检测。')
  const p = getProvider(db, m.providerId)
  if (p.protocol !== 'chat-completions-stream')
    throw new SyncError('不支持此协议。')
  const protocol = normalizeProtocol(m.protocol, category)
  const streaming = m.streaming === null ? true : Boolean(m.streaming)
  const resolvedEndpoint = resolveProtocolEndpoint(
    {
      baseUrl: deriveBaseUrl(p),
      endpoint: p.endpoint,
      chatPath: p.chatPath ?? undefined,
      responsesPath: p.responsesPath ?? undefined,
      geminiPath: p.geminiPath ?? undefined,
      messagesPath: p.messagesPath ?? undefined,
      imagesPath: p.imagesPath ?? undefined,
    },
    protocol,
    m.model,
    { streaming },
  )
  const { endpoint, auth } = address(resolvedEndpoint, p.auth)
  const params = parameters({
    model: m.model,
    category,
    protocol,
    streaming,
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
      streaming: params.streaming,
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

export async function resolveImageModel(
  db: DatabaseSync,
  modelId: string,
  mode: 'generate' | 'edit',
  forProbe = false,
): Promise<{
  route: {
    kind: 'remote'
    modelId: string
    endpoint: string
    model: string
    protocol: ImageProtocol
    mode: 'generate' | 'edit'
    apiKey?: string
    aspectRatio?: string
    quality?: string
    resolution?: string
    outputFormat?: string
    background?: string
    reasoningEffort?: ReasoningEffort
    modelLabel: string
  }
  stamp: string
}> {
  schema(db)
  const m = getModel(db, modelId)
  const category = normalizeCategory(m.category)
  if (category !== 'image')
    throw new SyncError('该模型不是生图模型，请在设置中选择生图模型。')
  if (!forProbe && !m.verifiedAt)
    throw new SyncError('生图模型尚未通过连通性检测。')
  if (mode === 'edit' && m.supportsImageEdit === 0)
    throw new SyncError('该生图模型未启用参考图编辑。')
  const p = getProvider(db, m.providerId)
  const protocol = normalizeProtocol(m.protocol, 'image') as ImageProtocol
  const resolvedEndpoint = resolveProtocolEndpoint(
    {
      baseUrl: deriveBaseUrl(p),
      endpoint: p.endpoint,
      chatPath: p.chatPath ?? undefined,
      responsesPath: p.responsesPath ?? undefined,
      geminiPath: p.geminiPath ?? undefined,
      messagesPath: p.messagesPath ?? undefined,
      imagesPath: p.imagesPath ?? undefined,
    },
    protocol,
    m.model,
    { imageMode: mode },
  )
  const { endpoint, auth } = address(resolvedEndpoint, p.auth)
  const apiKey = auth === 'none' ? '' : await resolveProviderKey(p)
  if (getModel(db, m.id).stamp !== m.stamp)
    throw new SyncError('模型或供应商配置已变化，请重试。', 409)
  return {
    route: {
      kind: 'remote',
      modelId: m.id,
      endpoint,
      model: m.model,
      protocol,
      mode,
      ...(apiKey ? { apiKey } : {}),
      ...(m.defaultAspectRatio ? { aspectRatio: m.defaultAspectRatio } : {}),
      ...(m.defaultImageQuality ? { quality: m.defaultImageQuality } : {}),
      ...(m.defaultImageResolution
        ? { resolution: m.defaultImageResolution }
        : {}),
      ...(m.defaultImageFormat ? { outputFormat: m.defaultImageFormat } : {}),
      ...(m.defaultImageBackground
        ? { background: m.defaultImageBackground }
        : {}),
      ...(m.defaultEffort
        ? { reasoningEffort: m.defaultEffort as ReasoningEffort }
        : {}),
      modelLabel: `${p.name} · ${m.name}`,
    },
    stamp: m.stamp,
  }
}

export function markVerified(db: DatabaseSync, modelId: string, stamp: string) {
  transaction(db, () => {
    const model = db
      .prepare('SELECT category FROM models WHERE id=? AND stamp=?')
      .get(modelId, stamp) as { category: string | null } | undefined
    if (!model)
      throw new SyncError('检测期间配置已变化，请重新检测。', 409)
    const updated = db
      .prepare('UPDATE models SET verifiedAt=? WHERE id=? AND stamp=?')
      .run(Date.now(), modelId, stamp)
    if (!updated.changes)
      throw new SyncError('检测期间配置已变化，请重新检测。', 409)
    if (normalizeCategory(model.category) === 'image') {
      db.prepare(
        'UPDATE models SET chosenImage=1 WHERE id=? AND NOT EXISTS(SELECT 1 FROM models WHERE chosenImage=1)',
      ).run(modelId)
    } else {
      db.prepare(
        'UPDATE models SET chosen=1 WHERE id=? AND NOT EXISTS(SELECT 1 FROM models WHERE chosen=1)',
      ).run(modelId)
    }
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
    .run(passed ? Date.now() : 0, modelId, stamp)
  if (!updated.changes)
    throw new SyncError('检测期间配置已变化，请重新检测。', 409)
}
