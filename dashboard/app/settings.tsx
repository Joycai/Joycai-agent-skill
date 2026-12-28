import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  CheckCircle2,
  CircleDashed,
  Download,
  Eye,
  LoaderCircle,
  Pencil,
  Plus,
  RadioTower,
  Server,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import type {
  FetchedModel,
  Model,
  Provider,
  ProviderRequest,
  ProviderState,
} from './providers'
import {
  CONTEXT_STOPS,
  DEFAULT_PATHS,
  EFFORT_LEVELS,
  MODEL_PRESETS,
  OUTPUT_STOPS,
  PROTOCOLS,
  PROTOCOL_LABELS,
  formatTokenCount,
  matchModelPreset,
  nearestStopIndex,
  resolveProtocolEndpoint,
  type ModelPreset,
  type Protocol,
  type ReasoningEffort,
} from './model-presets'
import { live } from './sync'
import './settings.css'

const authLabels = {
  keychain: 'macOS 钥匙串',
  env: '环境变量',
  none: '本机免鉴权',
}
type View =
  | { page: 'list' }
  | { page: 'provider'; provider?: Provider }
  | { page: 'model'; provider: Provider; model?: Model }
  | { page: 'probe'; provider: Provider; model: Model; vision?: boolean }
  | { page: 'delete'; provider: Provider; model?: Model }

function heading(view: View) {
  switch (view.page) {
    case 'list':
      return '供应商与模型'
    case 'provider':
      return view.provider ? '编辑渠道' : '添加渠道'
    case 'model':
      return view.model ? '编辑模型' : '添加模型'
    case 'probe':
      return view.vision ? '检测视觉输入' : '检测模型'
    case 'delete':
      return view.model ? '删除模型' : '删除渠道'
  }
}

type Submit = (request: ProviderRequest) => void

function ProviderForm({
  provider,
  keychain,
  submit,
}: {
  provider?: Provider
  keychain: boolean
  submit: Submit
}) {
  const [auth, setAuth] = useState<Provider['auth']>(
    provider?.auth ?? (keychain ? 'keychain' : 'env'),
  )
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? '')
  const [chatPath, setChatPath] = useState(provider?.chatPath ?? '')
  const [responsesPath, setResponsesPath] = useState(
    provider?.responsesPath ?? '',
  )
  const [geminiPath, setGeminiPath] = useState(provider?.geminiPath ?? '')
  const normalizedBase = baseUrl.trim().replace(/\/+$/, '')
  const changed =
    !!provider &&
    (normalizedBase !== provider.baseUrl ||
      (chatPath.trim() || undefined) !== provider.chatPath ||
      (responsesPath.trim() || undefined) !== provider.responsesPath ||
      (geminiPath.trim() || undefined) !== provider.geminiPath)
  const originChanged = !!provider && normalizedBase !== provider.baseUrl
  const reuseKey =
    provider?.auth === 'keychain' &&
    !originChanged &&
    (chatPath.trim() || undefined) === provider.chatPath
  return (
    <form
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault()
        const data = new FormData(e.currentTarget)
        const key = data.get('apiKey')
        submit({
          op: 'saveProvider',
          id: provider?.id,
          auth,
          baseUrl: normalizedBase,
          ...(chatPath.trim() ? { chatPath: chatPath.trim() } : {}),
          ...(responsesPath.trim()
            ? { responsesPath: responsesPath.trim() }
            : {}),
          ...(geminiPath.trim() ? { geminiPath: geminiPath.trim() } : {}),
          name: String(data.get('name')).trim(),
          ...(auth === 'env' ? { env: String(data.get('env')).trim() } : {}),
          ...(auth === 'keychain' && key ? { apiKey: String(key) } : {}),
        })
      }}
    >
      <p className="llm-info">
        <Server size={17} />
        支持 Chat Completions · Responses · Gemini 三种流式协议
      </p>
      <label>
        渠道名称
        <input
          name="name"
          defaultValue={provider?.name}
          required
          maxLength={80}
          placeholder="例如，OpenAI / Gemini / 工作室网关"
        />
      </label>
      <label>
        域名 / 基础地址
        <input
          type="url"
          name="baseUrl"
          value={baseUrl}
          onChange={(e) => setBaseUrl(e.target.value)}
          required
          maxLength={2048}
          spellCheck={false}
          placeholder="https://api.openai.com"
        />
        <small>
          只需填写域名（如 https://api.openai.com 或
          https://generativelanguage.googleapis.com）。本机回环地址可用 HTTP。
        </small>
      </label>
      <details className="llm-paths" open={Boolean(chatPath || responsesPath || geminiPath)}>
        <summary>协议路径（可选，留空使用默认值）</summary>
        <div className="llm-paths-body">
          <label>
            Chat Completions 路径
            <input
              name="chatPath"
              value={chatPath}
              onChange={(e) => setChatPath(e.target.value)}
              spellCheck={false}
              maxLength={512}
              placeholder={DEFAULT_PATHS['chat-completions']}
            />
          </label>
          <label>
            Responses 路径
            <input
              name="responsesPath"
              value={responsesPath}
              onChange={(e) => setResponsesPath(e.target.value)}
              spellCheck={false}
              maxLength={512}
              placeholder={DEFAULT_PATHS.responses}
            />
          </label>
          <label>
            Gemini 路径
            <input
              name="geminiPath"
              value={geminiPath}
              onChange={(e) => setGeminiPath(e.target.value)}
              spellCheck={false}
              maxLength={512}
              placeholder={DEFAULT_PATHS.gemini}
            />
            <small>支持使用 {'{model}'} 占位符自动替换模型 ID。</small>
          </label>
        </div>
      </details>
      <label>
        鉴权方式
        <select
          name="auth"
          value={auth}
          onChange={(e) => setAuth(e.target.value as Provider['auth'])}
        >
          {(keychain || provider?.auth === 'keychain') && (
            <option value="keychain" disabled={!keychain}>
              macOS 钥匙串
            </option>
          )}
          <option value="env">环境变量</option>
          <option value="none">本机免鉴权</option>
        </select>
      </label>
      {auth === 'keychain' && (
        <label>
          API 密钥
          <input
            key={normalizedBase + '|' + chatPath}
            name="apiKey"
            type="password"
            autoComplete="new-password"
            required={!reuseKey}
            maxLength={1024}
            placeholder={
              reuseKey ? '已保存，留空沿用原密钥' : '输入供应商提供的 API 密钥'
            }
          />
          <small>
            由本机服务写入系统钥匙串，项目和数据库中均不保存密钥明文。
          </small>
        </label>
      )}
      {auth === 'env' && (
        <label>
          环境变量名
          <input
            key={normalizedBase}
            name="env"
            defaultValue={originChanged ? '' : provider?.env}
            required
            spellCheck={false}
            maxLength={94}
            pattern="FRAMEBASE_KEY_[A-Z0-9_]{1,80}"
            title="以 FRAMEBASE_KEY_ 开头，后接大写字母、数字或下划线"
            placeholder="FRAMEBASE_KEY_STUDIO"
          />
          <small>仅填写变量名。请在启动 Framebase 的环境中设置对应密钥。</small>
        </label>
      )}
      {auth === 'none' && (
        <small>仅供 localhost、127.0.0.1 或 [::1] 上的服务使用。</small>
      )}
      {changed && (
        <p className="llm-warn">
          更换域名或路径后需重新检测模型。
          {auth === 'keychain'
            ? '如修改了 Chat Completions 地址，请重新输入密钥。'
            : originChanged && auth === 'env'
              ? '请使用新的环境变量名。'
              : ''}
        </p>
      )}
      <button className="btn primary" type="submit">
        保存渠道
      </button>
    </form>
  )
}

function TokenSlider({
  label,
  stops,
  value,
  onChange,
}: {
  label: string
  stops: readonly number[]
  value: number
  onChange: (n: number) => void
}) {
  const idx = nearestStopIndex(stops, value)
  return (
    <div className="llm-slider">
      <div className="llm-slider-head">
        <span>{label}</span>
        <strong>{formatTokenCount(value)}</strong>
      </div>
      <input
        type="range"
        min={0}
        max={stops.length - 1}
        step={1}
        value={idx}
        onChange={(e) => onChange(stops[Number(e.target.value)])}
        aria-label={label}
      />
      <div className="llm-slider-stops">
        {stops.map((stop) => (
          <button
            type="button"
            key={stop}
            className={stop === value ? 'active' : undefined}
            onClick={() => onChange(stop)}
          >
            {formatTokenCount(stop)}
          </button>
        ))}
      </div>
    </div>
  )
}

function ModelForm({
  provider,
  model,
  submit,
}: {
  provider: Provider
  model?: Model
  submit: Submit
}) {
  const [modelId, setModelId] = useState(model?.model ?? '')
  const [displayName, setDisplayName] = useState(model?.name ?? '')
  const [protocol, setProtocol] = useState<Protocol>(
    model?.protocol ?? 'chat-completions',
  )
  const [supportsVision, setSupportsVision] = useState(
    model?.supportsVision ?? false,
  )
  const [contextWindow, setContextWindow] = useState(
    model?.contextWindow ?? 262144,
  )
  const [maxTokens, setMaxTokens] = useState(model?.maxTokens ?? 16384)
  const [efforts, setEfforts] = useState<ReasoningEffort[]>(
    model?.reasoningEfforts ?? [],
  )
  const [defaultEffort, setDefaultEffort] = useState<ReasoningEffort | ''>(
    model?.defaultEffort ?? '',
  )
  const [temperature, setTemperature] = useState(
    model?.temperature !== undefined ? String(model.temperature) : '',
  )
  const [fetchStd, setFetchStd] = useState<'openai' | 'gemini'>(
    protocol === 'gemini' ? 'gemini' : 'openai',
  )
  const [fetching, setFetching] = useState(false)
  const [fetchError, setFetchError] = useState('')
  const [fetched, setFetched] = useState<FetchedModel[] | null>(null)
  const [filter, setFilter] = useState('')
  const autoApplied = useRef(Boolean(model))

  const resolvedUrl = resolveProtocolEndpoint(provider, protocol, modelId)
  const matchedPreset = useMemo(() => matchModelPreset(modelId), [modelId])

  function applyPreset(preset: ModelPreset) {
    setProtocol(preset.protocol)
    setFetchStd(preset.protocol === 'gemini' ? 'gemini' : 'openai')
    setSupportsVision(preset.supportsVision)
    setContextWindow(preset.contextWindow)
    setMaxTokens(preset.maxTokens)
    setEfforts([...preset.reasoningEfforts])
    setDefaultEffort(preset.defaultEffort)
  }

  function pickFetched(item: FetchedModel) {
    setModelId(item.id)
    setDisplayName(item.name || item.id.slice(0, 80))
    if (item.protocol) setProtocol(item.protocol)
    if (item.contextWindow) setContextWindow(item.contextWindow)
    if (item.maxTokens) setMaxTokens(item.maxTokens)
    if (typeof item.supportsVision === 'boolean')
      setSupportsVision(item.supportsVision)
    if (item.reasoningEfforts) setEfforts([...item.reasoningEfforts])
    if (item.defaultEffort) setDefaultEffort(item.defaultEffort)
    autoApplied.current = true
    setFetched(null)
  }

  function toggleEffort(level: ReasoningEffort) {
    setEfforts((prev) => {
      const has = prev.includes(level)
      const next = has
        ? prev.filter((item) => item !== level)
        : EFFORT_LEVELS.filter((l) => l === level || prev.includes(l))
      if (has && defaultEffort === level) setDefaultEffort(next[0] ?? '')
      if (!has && !defaultEffort) setDefaultEffort(level)
      return next
    })
  }

  async function loadModels() {
    if (fetching) return
    setFetching(true)
    setFetchError('')
    try {
      const data = await live<{ models: FetchedModel[] }>('providers', {
        request: {
          op: 'fetchModels',
          providerId: provider.id,
          standard: fetchStd,
        },
      })
      setFetched(data.models)
      setFilter('')
    } catch (e) {
      setFetchError(e instanceof Error ? e.message : '拉取模型失败。')
    } finally {
      setFetching(false)
    }
  }

  const visibleFetched = useMemo(() => {
    if (!fetched) return []
    const q = filter.trim().toLowerCase()
    return fetched.filter(
      (m) =>
        !q ||
        m.id.toLowerCase().includes(q) ||
        (m.name && m.name.toLowerCase().includes(q)),
    )
  }, [fetched, filter])

  return (
    <form
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault()
        const upstream = modelId.trim()
        submit({
          op: 'saveModel',
          providerId: provider.id,
          id: model?.id,
          model: upstream,
          name: displayName.trim() || upstream.slice(0, 80),
          protocol,
          supportsVision,
          contextWindow,
          maxTokens,
          reasoningEfforts: efforts,
          ...(defaultEffort ? { defaultEffort } : {}),
          ...(temperature.trim() !== ''
            ? { temperature: Number(temperature) }
            : {}),
        })
      }}
    >
      <div className="llm-info">
        <Server size={17} />
        <span>
          {provider.name}
          <small>{resolvedUrl || provider.baseUrl}</small>
        </span>
      </div>

      <div className="llm-fetch-bar">
        <select
          aria-label="拉取标准"
          value={fetchStd}
          onChange={(e) =>
            setFetchStd(e.target.value as 'openai' | 'gemini')
          }
        >
          <option value="openai">OpenAI 标准 (/v1/models)</option>
          <option value="gemini">Gemini 标准 (/v1beta/models)</option>
        </select>
        <button
          type="button"
          className="btn"
          disabled={fetching}
          onClick={() => void loadModels()}
        >
          {fetching ? <LoaderCircle size={14} /> : <Download size={14} />}
          {fetching ? '拉取中…' : '拉取模型'}
        </button>
      </div>
      {fetchError && <p className="llm-warn">{fetchError}</p>}
      {fetched && (
        <div className="llm-fetched">
          <div className="actions">
            <input
              type="search"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={`筛选 ${fetched.length} 个模型…`}
            />
            <button
              type="button"
              className="btn"
              onClick={() => setFetched(null)}
            >
              收起
            </button>
          </div>
          <div className="llm-fetched-list">
            {visibleFetched.slice(0, 120).map((item) => (
              <button
                type="button"
                key={item.id}
                onClick={() => pickFetched(item)}
              >
                <strong>{item.id}</strong>
                <span>
                  {item.name && item.name !== item.id ? `${item.name} · ` : ''}
                  {item.contextWindow
                    ? `${formatTokenCount(item.contextWindow)} 上下文`
                    : ''}
                  {item.maxTokens
                    ? ` / ${formatTokenCount(item.maxTokens)} 输出`
                    : ''}
                </span>
              </button>
            ))}
            {!visibleFetched.length && <small>无匹配模型。</small>}
          </div>
        </div>
      )}

      <div className="llm-protocol-group" role="radiogroup" aria-label="协议">
        {PROTOCOLS.map((p) => (
          <button
            type="button"
            key={p}
            role="radio"
            aria-checked={protocol === p}
            className={protocol === p ? 'active' : undefined}
            onClick={() => setProtocol(p)}
          >
            {PROTOCOL_LABELS[p]}
          </button>
        ))}
      </div>

      <label>
        模型 ID
        <input
          name="model"
          value={modelId}
          onChange={(e) => {
            const val = e.target.value
            setModelId(val)
            if (!autoApplied.current) {
              const preset = matchModelPreset(val)
              if (preset) applyPreset(preset)
            }
          }}
          required
          maxLength={200}
          spellCheck={false}
          pattern="\S+"
          title="模型 ID 中不能有空白字符"
          placeholder="例如 gpt-6-pro / gemini-4-pro / claude-opus-5"
        />
        {matchedPreset && (
          <small className="llm-preset-hint">
            <Sparkles size={12} /> 匹配预设：{matchedPreset.label}（
            <button
              type="button"
              className="link-btn"
              onClick={() => applyPreset(matchedPreset)}
            >
              套用推荐档位
            </button>
            ）
          </small>
        )}
      </label>

      <div className="llm-presets">
        <small>内置档位预设：</small>
        <div className="llm-preset-chips">
          {MODEL_PRESETS.map((preset) => (
            <button
              type="button"
              key={preset.id}
              className={
                matchedPreset?.id === preset.id ? 'chip active' : 'chip'
              }
              onClick={() => {
                if (!modelId.trim()) {
                  setModelId(preset.id)
                  if (!displayName.trim()) setDisplayName(preset.label)
                }
                applyPreset(preset)
                autoApplied.current = true
              }}
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      <label>
        显示名称
        <input
          name="name"
          value={displayName}
          onChange={(e) => setDisplayName(e.target.value)}
          maxLength={80}
          placeholder="默认使用模型 ID"
        />
      </label>

      <div className="llm-efforts">
        <small>推理 Effort 档位（勾选模型支持的档位）</small>
        <div className="llm-effort-grid">
          {EFFORT_LEVELS.map((level) => (
            <label
              key={level}
              className={
                efforts.includes(level)
                  ? 'effort-pill active'
                  : 'effort-pill'
              }
            >
              <input
                type="checkbox"
                checked={efforts.includes(level)}
                onChange={() => toggleEffort(level)}
              />
              {level}
            </label>
          ))}
        </div>
        {efforts.length > 0 && (
          <label className="llm-default-effort">
            默认发送档位
            <select
              value={defaultEffort}
              onChange={(e) =>
                setDefaultEffort(e.target.value as ReasoningEffort | '')
              }
            >
              <option value="">不发送</option>
              {efforts.map((level) => (
                <option key={level} value={level}>
                  {level}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      <label className="llm-checkbox">
        <input
          type="checkbox"
          checked={supportsVision}
          onChange={(e) => setSupportsVision(e.target.checked)}
        />
        <span>
          <Eye size={14} /> 支持图片输入（勾选后 AI 助手可直接读取图片）
        </span>
      </label>

      <TokenSlider
        label="上下文大小"
        stops={CONTEXT_STOPS}
        value={contextWindow}
        onChange={setContextWindow}
      />
      <TokenSlider
        label="最大输出大小"
        stops={OUTPUT_STOPS}
        value={maxTokens}
        onChange={setMaxTokens}
      />

      <label>
        温度（可选）
        <input
          name="temperature"
          type="number"
          step="any"
          value={temperature}
          onChange={(e) => setTemperature(e.target.value)}
          min={0}
          max={2}
          placeholder="留空不发送（推理模型建议留空）"
        />
      </label>

      <small>
        先检测流式响应与工具调用。勾选「支持图片输入」且通过工具检测后，AI
        助手即可在逐次授权下读取图片，也可再单独检测视觉色块题。
      </small>
      <button className="btn primary" type="submit">
        保存模型
      </button>
    </form>
  )
}

function RowActions({
  provider,
  model,
  go,
}: {
  provider: Provider
  model?: Model
  go: (v: View) => void
}) {
  const target = model ? '模型' : '渠道'
  const name = (model ?? provider).name
  return (
    <>
      <button
        className="icon"
        aria-label={'编辑' + target + ' ' + name}
        title={'编辑' + target}
        onClick={() =>
          go(
            model
              ? { page: 'model', provider, model }
              : { page: 'provider', provider },
          )
        }
      >
        <Pencil size={15} />
      </button>
      <button
        className="icon"
        aria-label={'删除' + target + ' ' + name}
        title={'删除' + target}
        onClick={() => go({ page: 'delete', provider, model })}
      >
        <Trash2 size={15} />
      </button>
    </>
  )
}

function Overview({
  state,
  go,
  submit,
}: {
  state: ProviderState
  go: (v: View) => void
  submit: Submit
}) {
  return (
    <>
      <div className="actions llm-intro">
        <span className="grow">
          每个渠道共用一个域名和一份凭据，模型可按需切换协议。
        </span>
        <button
          className="btn primary"
          onClick={() => go({ page: 'provider' })}
        >
          <Plus />
          添加渠道
        </button>
      </div>
      {state.providers.map((provider) => {
        const models = state.models.filter((m) => m.providerId === provider.id)
        return (
          <section key={provider.id} className="llm-channel">
            <div className="actions">
              <span className="llm-mark">
                <Server size={18} />
              </span>
              <div className="grow">
                <strong>{provider.name}</strong>
                <small>
                  三协议 · {authLabels[provider.auth]}
                </small>
              </div>
              <RowActions provider={provider} go={go} />
            </div>
            <div className="llm-endpoint">{provider.baseUrl}</div>
            {models.map((model) => {
              const active = model.id === state.defaultModelId
              return (
                <div className="llm-model" key={model.id}>
                  <div className="grow">
                    <strong>
                      {model.name}
                      <span className="llm-proto-tag">
                        {PROTOCOL_LABELS[model.protocol]}
                      </span>
                      {active && <span className="llm-default">默认</span>}
                    </strong>
                    {model.name !== model.model && <small>{model.model}</small>}
                    <small>
                      {formatTokenCount(model.contextWindow)} 上下文 ·{' '}
                      {formatTokenCount(model.maxTokens)} 输出
                      {model.defaultEffort
                        ? ` · effort: ${model.defaultEffort}`
                        : ''}
                      {model.supportsVision ? ' · 支持图片' : ''}
                    </small>
                    {model.verifiedAt ? (
                      <small className="llm-verified">
                        <CheckCircle2 size={13} /> 工具已验证 ·{' '}
                        {new Date(model.verifiedAt).toLocaleString('zh-CN')}
                      </small>
                    ) : (
                      <small>
                        <CircleDashed size={13} /> 待检测
                      </small>
                    )}
                    {model.verifiedAt &&
                      (model.visionVerifiedAt ? (
                        <small className="llm-verified">
                          <CheckCircle2 size={13} /> 视觉已验证 ·{' '}
                          {new Date(model.visionVerifiedAt).toLocaleString(
                            'zh-CN',
                          )}
                        </small>
                      ) : model.supportsVision ? (
                        <small className="llm-verified">
                          <Eye size={13} /> 已启用图片输入（可选做色块检测）
                        </small>
                      ) : (
                        <small>
                          <CircleDashed size={13} /> 视觉待检测
                        </small>
                      ))}
                  </div>
                  <div className="actions">
                    {model.verifiedAt && (
                      <button
                        className="btn"
                        onClick={() =>
                          submit({
                            op: 'default',
                            modelId: active ? '' : model.id,
                          })
                        }
                      >
                        {active ? '取消默认' : '设为默认'}
                      </button>
                    )}
                    <button
                      className="btn"
                      onClick={() => go({ page: 'probe', provider, model })}
                    >
                      {model.verifiedAt ? '重测工具' : '检测'}
                    </button>
                    {model.verifiedAt && (
                      <button
                        className="btn"
                        onClick={() =>
                          go({ page: 'probe', provider, model, vision: true })
                        }
                      >
                        {model.visionVerifiedAt ? '重测视觉' : '检测视觉'}
                      </button>
                    )}
                    <RowActions provider={provider} model={model} go={go} />
                  </div>
                </div>
              )
            })}
            <button
              className="llm-add"
              onClick={() => go({ page: 'model', provider })}
            >
              <Plus size={15} />
              添加模型
            </button>
          </section>
        )
      })}
    </>
  )
}

export default function Settings({
  state,
  onChange,
  close,
}: {
  state: ProviderState
  onChange: (s: ProviderState) => void
  close: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const probe = useRef<AbortController | null>(null)
  const [view, setView] = useState<View>(
    state.providers.length ? { page: 'list' } : { page: 'provider' },
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => {
      probe.current?.abort()
      el.close()
    }
  }, [])
  useEffect(() => {
    dialog.current?.querySelector('h2')?.focus()
    dialog.current?.scrollTo(0, 0)
  }, [view])
  function go(next: View) {
    setError('')
    setView(next)
  }
  function back() {
    if (busy) return
    if (view.page === 'list' || !state.providers.length) close()
    else go({ page: 'list' })
  }
  async function submit(request: ProviderRequest) {
    if (busy) return
    setError('')
    setBusy(true)
    const checking = request.op === 'probe' || request.op === 'probeVision'
    const controller = checking ? new AbortController() : null
    probe.current = controller
    try {
      const next = await live<ProviderState>(
        'providers',
        { request },
        controller?.signal,
      )
      onChange(next)
      if (request.op === 'saveProvider' && !request.id) {
        const added = next.providers.find(
          (p) =>
            !state.providers.some((old) => old.id === p.id) &&
            p.name === request.name,
        )
        if (added) return go({ page: 'model', provider: added })
      }
      go(next.providers.length ? { page: 'list' } : { page: 'provider' })
    } catch (e) {
      setError(
        controller?.signal.aborted
          ? '已停止检测。'
          : e instanceof Error
            ? e.message
            : '配置操作失败，请重试。',
      )
      if (request.op === 'probeVision' && !controller?.signal.aborted)
        await live<ProviderState>('providers', { request: { op: 'list' } })
          .then(onChange)
          .catch(() => {})
    } finally {
      probe.current = null
      setBusy(false)
    }
  }
  const probeEndpoint =
    view.page === 'probe'
      ? resolveProtocolEndpoint(
          view.provider,
          view.model.protocol,
          view.model.model,
        )
      : ''
  return (
    <dialog
      className="llm-settings"
      ref={dialog}
      aria-labelledby="llm-settings-title"
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault()
        back()
      }}
    >
      <div className="actions llm-head">
        {view.page !== 'list' && !!state.providers.length && (
          <button
            className="icon"
            aria-label="返回列表"
            onClick={back}
            disabled={busy}
          >
            <ArrowLeft size={17} />
          </button>
        )}
        <h2 id="llm-settings-title" tabIndex={-1}>
          {heading(view)}
        </h2>
        <span className="grow" />
        <button
          className="icon"
          aria-label="关闭设置"
          disabled={busy}
          onClick={close}
        >
          <X size={18} />
        </button>
      </div>
      <fieldset disabled={busy}>
        {state.warning && (
          <p role="alert" className="llm-warn">
            {state.warning}
          </p>
        )}
        {view.page === 'list' && (
          <Overview state={state} go={go} submit={submit} />
        )}
        {view.page === 'provider' && (
          <ProviderForm
            provider={view.provider}
            keychain={state.keychainAvailable}
            submit={submit}
          />
        )}
        {view.page === 'model' && (
          <ModelForm
            provider={view.provider}
            model={view.model}
            submit={submit}
          />
        )}
        {view.page === 'probe' && (
          <>
            <div className="llm-info">
              <RadioTower size={18} />
              <span>
                {view.provider.name} · {view.model.model} (
                {PROTOCOL_LABELS[view.model.protocol]})
                <small>POST {probeEndpoint}</small>
              </span>
            </div>
            <p>
              {view.vision
                ? '将向此渠道发送一次请求，使用本机随机生成的色块图验证模型能否识别图片。检测不包含项目数据，供应商可能收取费用。'
                : '将向此渠道发送最多两次请求，检测流式响应、工具调用和结果回传。只发送固定测试内容，不包含项目数据。供应商可能收取费用。'}
            </p>
            {view.vision ? (
              <p>通过后，仍需在助手中逐次授权发送样本预览图。</p>
            ) : (
              !state.defaultModelId && <p>验证通过后，此模型会成为默认模型。</p>
            )}
            <div className="actions llm-confirm">
              <button className="btn" onClick={back}>
                取消
              </button>
              <button
                className="btn primary"
                onClick={() =>
                  submit({
                    op: view.vision ? 'probeVision' : 'probe',
                    modelId: view.model.id,
                    endpoint: probeEndpoint,
                    model: view.model.model,
                  })
                }
              >
                <ShieldCheck />
                确认检测
              </button>
            </div>
          </>
        )}
        {view.page === 'delete' && (
          <>
            <p>
              {view.model
                ? '将从渠道「' +
                  view.provider.name +
                  '」删除模型「' +
                  view.model.name +
                  '」。'
                : '将删除渠道「' +
                  view.provider.name +
                  '」及其下的 ' +
                  state.models.filter((m) => m.providerId === view.provider.id)
                    .length +
                  ' 个模型。'}
              此操作无法撤销，项目文件不受影响。
            </p>
            <div className="actions llm-confirm">
              <button className="btn" onClick={back}>
                取消
              </button>
              <button
                className="btn llm-remove"
                onClick={() =>
                  submit(
                    view.model
                      ? { op: 'deleteModel', modelId: view.model.id }
                      : { op: 'deleteProvider', providerId: view.provider.id },
                  )
                }
              >
                <Trash2 />
                确认删除
              </button>
            </div>
          </>
        )}
      </fieldset>
      {busy && (
        <div role="status">
          <LoaderCircle size={15} />
          {view.page === 'probe' ? '正在检测模型…' : '正在更新配置…'}
          {view.page === 'probe' && (
            <button className="btn" onClick={() => probe.current?.abort()}>
              停止检测
            </button>
          )}
        </div>
      )}
      {error && <div role="alert">{error}</div>}
    </dialog>
  )
}
