import childProcess from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { ChatRoute } from './chat'
import type { Model, Provider, ProviderState } from '../app/providers'
import { SyncError } from './sync.ts'

// One custom Chat Completions route per provider. Independent deployments
// (including two deployments of the same upstream model) never share evidence.
function schema(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS provider_routes (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, routeId TEXT NOT NULL UNIQUE,
      endpoint TEXT NOT NULL, auth TEXT NOT NULL, env TEXT, keyRef TEXT,
      version TEXT NOT NULL,
      protocol TEXT NOT NULL DEFAULT 'chat-completions-stream'
    );
    CREATE TABLE IF NOT EXISTS models (
      id TEXT PRIMARY KEY, providerId TEXT NOT NULL REFERENCES provider_routes(id) ON DELETE CASCADE,
      name TEXT NOT NULL, model TEXT NOT NULL, temperature REAL, maxTokens INTEGER NOT NULL,
      stamp TEXT NOT NULL, verifiedAt INTEGER, chosen INTEGER NOT NULL DEFAULT 0,
      visionVerifiedAt INTEGER
    );
    CREATE UNIQUE INDEX IF NOT EXISTS default_model ON models(chosen) WHERE chosen=1;
  `)
  // Legacy text-only verifications never count as evidence of image input.
  const hasVision = () =>
    db
      .prepare(
        "SELECT 1 FROM pragma_table_info('models') WHERE name='visionVerifiedAt'",
      )
      .get()
  if (!hasVision())
    transaction(db, () => {
      if (!hasVision())
        db.exec('ALTER TABLE models ADD COLUMN visionVerifiedAt INTEGER')
    })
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

type StoredProvider = Omit<Provider, 'env'> & {
  env: string | null
  keyRef: string | null
  version: string
  protocol: string
}
type StoredModel = Omit<Model, 'temperature'> & {
  temperature: number | null
  chosen: number
  stamp: string
}

function state(db: DatabaseSync): ProviderState {
  const providers = db
    .prepare(
      'SELECT id,name,routeId,endpoint,auth,env FROM provider_routes ORDER BY rowid',
    )
    .all()
  const models = db
    .prepare(
      'SELECT id,providerId,name,model,temperature,maxTokens,verifiedAt,visionVerifiedAt,chosen FROM models ORDER BY rowid',
    )
    .all()
  return {
    providers: providers.map(
      ({ env, ...rest }) =>
        (env === null ? rest : { ...rest, env }) as Provider,
    ),
    models: models.map(
      ({ chosen, temperature, ...rest }) =>
        (temperature === null ? rest : { ...rest, temperature }) as Model,
    ),
    defaultModelId:
      (models.find((m) => m.chosen)?.id as string | undefined) ?? null,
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

function address(endpoint: unknown, auth: unknown) {
  if (auth !== 'env' && auth !== 'keychain' && auth !== 'none')
    throw new SyncError('请选择鉴权方式。')
  const raw = field(endpoint, '请求地址', 2048)
  const url = URL.parse(raw)
  if (
    !url ||
    !/^https?:\/\/[^/]/i.test(raw) ||
    /[?#\\\s]/.test(raw) ||
    url.username ||
    url.password ||
    url.pathname === '/'
  )
    throw new SyncError(
      '请填写完整的请求地址，不能包含用户名、密码、查询参数或片段。',
    )
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (!local && (auth === 'none' || url.protocol !== 'https:'))
    throw new SyncError(
      '仅本机回环地址可使用 HTTP 或免鉴权，其他地址请使用 HTTPS 并配置凭据。',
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
        // Never forward an OS error, stderr, command or key to logs / browser.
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
  // Only generated UUIDs and hex enter the interactive command parser.
  // The secret never appears in argv. Read back before publishing the reference.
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
  const { endpoint, auth } = address(req.endpoint, req.auth)
  const env = auth === 'env' ? envName(req.env) : null
  const key = auth === 'keychain' && req.apiKey ? secret(req.apiKey) : null
  if (auth !== 'keychain' && req.apiKey)
    throw new SyncError('该鉴权方式不接收密钥。')
  const keyRef =
    auth === 'keychain'
      ? key
        ? randomUUID()
        : old?.endpoint === endpoint
          ? old.keyRef
          : null
      : null
  if (auth === 'keychain' && !keyRef)
    throw new SyncError('新增或更换地址时请重新输入密钥。')
  const changed =
    !old ||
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
        // A concurrent edit during a Keychain prompt must not reattach a
        // replaced credential or mark a different route as verified.
        const updated = db
          .prepare(
            'UPDATE provider_routes SET name=?,endpoint=?,auth=?,env=?,keyRef=?,version=? WHERE id=? AND version=?',
          )
          .run(name, endpoint, auth, env, keyRef, randomUUID(), id, old.version)
        if (!updated.changes)
          throw new SyncError('供应商配置已变化，请刷新后重试。', 409)
        if (changed)
          db.prepare(
            'UPDATE models SET verifiedAt=NULL, visionVerifiedAt=NULL, chosen=0, stamp=lower(hex(randomblob(16))) WHERE providerId=?',
          ).run(id)
      } else {
        db.prepare(
          'INSERT INTO provider_routes(id,name,routeId,endpoint,auth,env,keyRef,version) VALUES(?,?,?,?,?,?,?,?)',
        ).run(id, name, randomUUID(), endpoint, auth, env, keyRef, randomUUID())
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
    maxTokens > 32768
  )
    throw new SyncError('最大输出应为 1 到 32768 的整数。')
  return {
    model,
    maxTokens,
    ...(temperature === undefined ? {} : { temperature }),
  }
}

function saveModel(db: DatabaseSync, req: Request) {
  const { id: providerId } = getProvider(db, req.providerId)
  const name = field(req.name, '模型名称')
  const { model, maxTokens, temperature } = parameters(req)
  if (req.id === undefined) {
    db.prepare(
      'INSERT INTO models(id,providerId,name,model,temperature,maxTokens,stamp) VALUES(?,?,?,?,?,?,?)',
    ).run(
      randomUUID(),
      providerId,
      name,
      model,
      temperature ?? null,
      maxTokens,
      randomUUID(),
    )
    return
  }
  const old = getModel(db, req.id)
  if (old.providerId !== providerId)
    throw new SyncError('请在目标供应商下单独添加模型。')
  if (
    model === old.model &&
    (temperature ?? null) === old.temperature &&
    maxTokens === old.maxTokens
  ) {
    db.prepare('UPDATE models SET name=? WHERE id=?').run(name, old.id)
  } else {
    db.prepare(
      'UPDATE models SET name=?, model=?,temperature=?,maxTokens=?,stamp=?,verifiedAt=NULL,visionVerifiedAt=NULL,chosen=0 WHERE id=?',
    ).run(name, model, temperature ?? null, maxTokens, randomUUID(), old.id)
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
  const { endpoint, auth } = address(p.endpoint, p.auth)
  const params = parameters({ ...m, temperature: m.temperature ?? undefined })
  let apiKey = ''
  if (auth === 'env') {
    const value = process.env[envName(p.env)]
    if (!value)
      throw new SyncError('未找到服务端密钥，请设置环境变量并重启应用。')
    apiKey = secret(value)
  } else if (auth === 'keychain') {
    apiKey = secret(await readKey(field(p.keyRef, '钥匙串引用')))
  }
  if (getModel(db, m.id).stamp !== m.stamp)
    throw new SyncError('模型或供应商配置已变化，请重试。', 409)
  return { route: { endpoint, apiKey, ...params }, stamp: m.stamp }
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
