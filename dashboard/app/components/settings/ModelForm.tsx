import { useId, useMemo, useRef, useState } from 'react'
import {
  Download,
  Eye,
  Image as ImageIcon,
  LoaderCircle,
  Radio,
  Server,
  Sparkles,
} from 'lucide-react'
import type {
  FetchedModel,
  Model,
  ModelCategory,
  Provider,
} from '../../../shared/providers'
import {
  CONTEXT_STOPS,
  EFFORT_LEVELS,
  IMAGE_PROTOCOLS,
  LLM_PROTOCOLS,
  MODEL_PRESETS,
  OUTPUT_STOPS,
  PROTOCOL_LABELS,
  formatEndpointPreview,
  formatTokenCount,
  getImageCapabilities,
  isImageProtocol,
  matchModelPreset,
  type ImageProtocol,
  type ModelPreset,
  type Protocol,
  type ReasoningEffort,
} from '../../../shared/model-presets'
import { live } from '../../sync'
import {
  RangeSlider,
  SearchField,
  SegmentedControl,
  SelectMenu,
  SwitchRow,
} from '../ui'
import type { SettingsSubmit } from './types'

type FetchStandard = 'openai' | 'gemini' | 'anthropic'

const aspectLabels: Record<string, string> = {
  '': '自动',
  '1:1': '1:1（方图）',
  '3:4': '3:4（竖图）',
  '4:3': '4:3（横图）',
  '16:9': '16:9（宽屏）',
  '9:16': '9:16（竖屏）',
  '2:3': '2:3（竖版）',
  '3:2': '3:2（横版）',
  '21:9': '21:9（超宽）',
  '1:4': '1:4（长竖）',
  '4:1': '4:1（长横）',
  '1:8': '1:8（极竖）',
  '8:1': '8:1（极横）',
}

const qualityLabels: Record<string, string> = {
  '': '模型默认',
  auto: 'auto（自动）',
  low: 'low（低）',
  medium: 'medium（中）',
  high: 'high（高）',
  xhigh: 'xhigh（超高）',
  max: 'max（极致）',
}

const resolutionLabels: Record<string, string> = {
  '': '模型默认',
  auto: 'auto（自动）',
  '0.5K': '0.5K',
  '1K': '1K',
  '2K': '2K',
  '4K': '4K',
  '8K': '8K',
  '1024x1024': '1024×1024（方图）',
  '1024x1536': '1024×1536（竖图）',
  '1536x1024': '1536×1024（横图）',
  '1536x864': '1536×864（宽屏）',
  '864x1536': '864×1536（竖屏）',
  '2048x2048': '2048×2048（高清方图）',
}

const formatLabels: Record<string, string> = {
  '': '模型默认',
  png: 'PNG',
  jpeg: 'JPEG',
  webp: 'WebP',
}

const backgroundLabels: Record<string, string> = {
  '': '模型默认',
  auto: 'auto（自动）',
  opaque: 'opaque（不透明）',
  transparent: 'transparent（透明背景）',
}

function protocolToFetchStandard(protocol: Protocol): FetchStandard {
  if (protocol === 'gemini' || protocol === 'gemini-image') return 'gemini'
  if (protocol === 'anthropic-messages') return 'anthropic'
  return 'openai'
}

export function ModelForm({
  provider,
  model,
  initialCategory = 'llm',
  submit,
}: {
  provider: Provider
  model?: Model
  initialCategory?: ModelCategory
  submit: SettingsSubmit
}) {
  const [category, setCategory] = useState<ModelCategory>(
    model?.category ?? initialCategory,
  )
  const [modelId, setModelId] = useState(model?.model ?? '')
  const [displayName, setDisplayName] = useState(model?.name ?? '')
  const [protocol, setProtocol] = useState<Protocol>(
    model?.protocol ??
      (initialCategory === 'image' ? 'openai-images' : 'chat-completions'),
  )
  const [streaming, setStreaming] = useState<boolean>(model?.streaming ?? true)
  const [supportsVision, setSupportsVision] = useState(
    model?.supportsVision ?? false,
  )
  const [supportsImageEdit, setSupportsImageEdit] = useState(
    model?.supportsImageEdit ?? true,
  )
  const [defaultAspectRatio, setDefaultAspectRatio] = useState(
    model?.defaultAspectRatio ?? '',
  )
  const [defaultImageQuality, setDefaultImageQuality] = useState(
    model?.defaultImageQuality ?? '',
  )
  const [defaultImageResolution, setDefaultImageResolution] = useState(
    model?.defaultImageResolution ?? '',
  )
  const [defaultImageFormat, setDefaultImageFormat] = useState(
    model?.defaultImageFormat ?? '',
  )
  const [defaultImageBackground, setDefaultImageBackground] = useState(
    model?.defaultImageBackground ?? '',
  )
  const [contextWindow, setContextWindow] = useState(
    model?.contextWindow && model.contextWindow >= 4096
      ? model.contextWindow
      : 262144,
  )
  const [maxTokens, setMaxTokens] = useState(
    model?.maxTokens && model.maxTokens >= 1 ? model.maxTokens : 16384,
  )
  const [efforts, setEfforts] = useState<ReasoningEffort[]>(
    model?.reasoningEfforts ?? [],
  )
  const [defaultEffort, setDefaultEffort] = useState<ReasoningEffort | ''>(
    model?.defaultEffort ?? '',
  )
  const [temperature, setTemperature] = useState(
    model?.temperature !== undefined ? String(model.temperature) : '',
  )
  const [fetchStd, setFetchStd] = useState<FetchStandard>(() =>
    protocolToFetchStandard(
      model?.protocol ??
        (initialCategory === 'image' ? 'openai-images' : 'chat-completions'),
    ),
  )
  const [fetching, setFetching] = useState(false)
  const [fetchError, setFetchError] = useState('')
  const [fetched, setFetched] = useState<FetchedModel[] | null>(null)
  const [filter, setFilter] = useState('')
  const fetchSeqRef = useRef(0)
  const autoApplied = useRef(Boolean(model))
  const modelIdInput = useId()

  const isImage = category === 'image'
  const resolvedUrl = formatEndpointPreview(
    provider,
    protocol,
    modelId,
    isImage ? false : streaming,
  )
  const categoryPresets = useMemo(
    () => MODEL_PRESETS.filter((p) => p.category === category),
    [category],
  )
  const matchedPreset = useMemo(
    () => matchModelPreset(modelId, category),
    [modelId, category],
  )
  const imageCaps = useMemo(
    () =>
      isImage
        ? getImageCapabilities(protocol as ImageProtocol, matchedPreset)
        : null,
    [isImage, protocol, matchedPreset],
  )
  const imageEffortPool = useMemo(
    () =>
      isImage &&
      matchedPreset?.category === 'image' &&
      matchedPreset.reasoningEfforts.length > 0
        ? matchedPreset.reasoningEfforts
        : EFFORT_LEVELS,
    [isImage, matchedPreset],
  )

  function handleCategoryChange(next: ModelCategory) {
    if (next === category) return
    setCategory(next)
    const nextProto: Protocol =
      next === 'image'
        ? isImageProtocol(protocol)
          ? protocol
          : 'openai-images'
        : isImageProtocol(protocol)
          ? 'chat-completions'
          : protocol
    setProtocol(nextProto)
    setFetchStd(protocolToFetchStandard(nextProto))
    autoApplied.current = false
  }

  function applyPreset(preset: ModelPreset) {
    setCategory(preset.category)
    setProtocol(preset.protocol)
    setFetchStd(protocolToFetchStandard(preset.protocol))
    if (preset.category === 'image') {
      setSupportsImageEdit(preset.supportsImageEdit ?? true)
      setDefaultAspectRatio(preset.defaultAspectRatio ?? '')
      setDefaultImageQuality(preset.defaultImageQuality ?? '')
      setDefaultImageResolution(preset.defaultImageResolution ?? '')
      setDefaultImageFormat(preset.defaultImageFormat ?? '')
      setDefaultImageBackground(preset.defaultImageBackground ?? '')
      setEfforts([...preset.reasoningEfforts])
      setDefaultEffort(preset.defaultEffort ?? '')
    } else {
      if (preset.streaming !== undefined) setStreaming(preset.streaming)
      setSupportsVision(preset.supportsVision)
      if (preset.contextWindow > 0) setContextWindow(preset.contextWindow)
      if (preset.maxTokens > 0) setMaxTokens(preset.maxTokens)
      setEfforts([...preset.reasoningEfforts])
      setDefaultEffort(preset.defaultEffort ?? '')
    }
  }

  function pickFetched(item: FetchedModel) {
    const nextCategory: ModelCategory = item.category ?? category
    const nextProtocol =
      item.protocol ??
      (nextCategory === 'image'
        ? fetchStd === 'gemini'
          ? 'gemini-image'
          : 'openai-images'
        : fetchStd === 'gemini'
          ? 'gemini'
          : fetchStd === 'anthropic'
            ? 'anthropic-messages'
            : 'chat-completions')
    setCategory(nextCategory)
    setModelId(item.id)
    setDisplayName(item.name || item.id.slice(0, 80))
    setProtocol(nextProtocol)
    if (nextCategory === 'image') {
      setSupportsImageEdit(item.supportsImageEdit ?? true)
      setDefaultAspectRatio(item.defaultAspectRatio ?? '')
      setDefaultImageQuality(item.defaultImageQuality ?? '')
      setDefaultImageResolution(item.defaultImageResolution ?? '')
      setDefaultImageFormat(item.defaultImageFormat ?? '')
      setDefaultImageBackground(item.defaultImageBackground ?? '')
      setEfforts(item.reasoningEfforts ? [...item.reasoningEfforts] : [])
      setDefaultEffort(item.defaultEffort ?? item.reasoningEfforts?.[0] ?? '')
    } else {
      if (item.streaming !== undefined) setStreaming(item.streaming)
      setContextWindow(item.contextWindow ?? 262144)
      setMaxTokens(item.maxTokens ?? 16384)
      setSupportsVision(Boolean(item.supportsVision))
      setEfforts(item.reasoningEfforts ? [...item.reasoningEfforts] : [])
      setDefaultEffort(item.defaultEffort ?? item.reasoningEfforts?.[0] ?? '')
    }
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
    const seq = ++fetchSeqRef.current
    const std = fetchStd
    setFetching(true)
    setFetchError('')
    try {
      const data = await live<{ models: FetchedModel[] }>('providers', {
        request: {
          op: 'fetchModels',
          providerId: provider.id,
          standard: std,
        },
      })
      if (seq !== fetchSeqRef.current) return
      setFetched(data.models)
      setFilter('')
    } catch (e) {
      if (seq === fetchSeqRef.current) {
        setFetchError(e instanceof Error ? e.message : '拉取模型失败。')
      }
    } finally {
      if (seq === fetchSeqRef.current) setFetching(false)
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
          category,
          protocol,
          ...(isImage
            ? {
                streaming: false,
                supportsImageEdit,
                ...(defaultAspectRatio ? { defaultAspectRatio } : {}),
                ...(defaultImageQuality ? { defaultImageQuality } : {}),
                ...(defaultImageResolution ? { defaultImageResolution } : {}),
                ...(defaultImageFormat ? { defaultImageFormat } : {}),
                ...(defaultImageBackground ? { defaultImageBackground } : {}),
                reasoningEfforts: efforts,
                ...(defaultEffort ? { defaultEffort } : {}),
                maxTokens: 0,
              }
            : {
                streaming,
                supportsVision,
                contextWindow,
                maxTokens,
                reasoningEfforts: efforts,
                ...(defaultEffort ? { defaultEffort } : {}),
                ...(temperature.trim() !== ''
                  ? { temperature: Number(temperature) }
                  : {}),
              }),
        })
      }}
    >
      <div className="llm-info">
        <Server size={17} />
        <span>
          {provider.name}
          <small className="llm-endpoint-live">
            POST {resolvedUrl || provider.baseUrl}
          </small>
        </span>
      </div>

      {!model && (
        <div className="llm-protocol-group">
          <SegmentedControl
            ariaLabel="模型分类"
            fullWidth
            value={category}
            options={[
              { value: 'llm', label: 'LLM 对话模型' },
              { value: 'image', label: '生图模型' },
            ]}
            onChange={handleCategoryChange}
          />
        </div>
      )}

      <div className="llm-fetch-bar">
        <SelectMenu
          ariaLabel="拉取标准"
          fullWidth
          align="left"
          disabled={fetching}
          value={fetchStd}
          options={[
            { value: 'openai', label: 'OpenAI 标准 (/v1/models)' },
            { value: 'gemini', label: 'Gemini 标准 (/v1beta/models)' },
            { value: 'anthropic', label: 'Claude 标准 (/v1/models)' },
          ]}
          onChange={(next) => {
            fetchSeqRef.current++
            setFetched(null)
            setFetchError('')
            setFetchStd(next as FetchStandard)
          }}
        />
        <button
          type="button"
          className="btn"
          disabled={fetching}
          onClick={() => void loadModels()}
        >
          {fetching ? (
            <LoaderCircle size={14} className="spin" />
          ) : (
            <Download size={14} />
          )}
          {fetching ? '拉取中…' : '拉取模型'}
        </button>
      </div>
      {fetchError && <p className="llm-warn">{fetchError}</p>}
      {fetched && (
        <div className="llm-fetched">
          <div
            className="actions"
            onKeyDown={(e) => {
              if (
                e.key === 'Enter' &&
                (e.target as HTMLElement).tagName === 'INPUT'
              ) {
                e.preventDefault()
              }
            }}
          >
            <SearchField
              className="grow"
              value={filter}
              onChange={setFilter}
              ariaLabel="筛选拉取到的模型"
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
                  {item.category === 'image' ? '生图 · ' : ''}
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

      <div className="llm-protocol-group">
        <SegmentedControl
          ariaLabel="协议"
          fullWidth
          value={protocol}
          options={(isImage ? IMAGE_PROTOCOLS : LLM_PROTOCOLS).map((p) => ({
            value: p,
            label: PROTOCOL_LABELS[p],
          }))}
          onChange={(next) => {
            setProtocol(next)
            setFetchStd(protocolToFetchStandard(next))
          }}
        />
      </div>

      <div className="llm-field">
        <label htmlFor={modelIdInput}>模型 ID</label>
        <input
          id={modelIdInput}
          className="ui-input"
          name="model"
          value={modelId}
          onChange={(e) => {
            const val = e.target.value
            setModelId(val)
            if (!autoApplied.current) {
              const preset = matchModelPreset(val, category)
              if (preset) applyPreset(preset)
            }
          }}
          required
          maxLength={200}
          spellCheck={false}
          pattern="\S+"
          title="模型 ID 中不能有空白字符"
          placeholder={
            isImage
              ? '例如 gemini-nano-banana-3 / gpt-image-2.6-sunburst'
              : '例如 gpt-6.3-astra / gemini-4-carbon / claude-opus-5-6'
          }
        />
        {matchedPreset && (
          <small className="llm-preset-hint">
            <Sparkles size={12} /> 匹配预设：{matchedPreset.label}（
            <button
              type="button"
              className="link-btn"
              onClick={() => applyPreset(matchedPreset)}
            >
              套用推荐配置
            </button>
            ）
          </small>
        )}
      </div>

      <div className="llm-presets">
        <small>{isImage ? '生图模型预设：' : '内置档位预设：'}</small>
        <div className="llm-preset-chips">
          {categoryPresets.map((preset) => (
            <button
              type="button"
              key={preset.id}
              className={
                matchedPreset?.id === preset.id ? 'chip active' : 'chip'
              }
              onClick={() => {
                const trimmed = modelId.trim()
                const isPrevPresetId = MODEL_PRESETS.some(
                  (p) => p.id === trimmed,
                )
                const nameTrimmed = displayName.trim()
                const isPrevPresetLabel = MODEL_PRESETS.some(
                  (p) => p.label === nameTrimmed,
                )
                if (!model && (!trimmed || isPrevPresetId)) {
                  setModelId(preset.id)
                  if (!nameTrimmed || isPrevPresetLabel) {
                    setDisplayName(preset.label)
                  }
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
          className="ui-input"
          name="name"
          value={displayName}
          onChange={(e) => setDisplayName(e.target.value)}
          maxLength={80}
          placeholder="默认使用模型 ID"
        />
      </label>

      {isImage && imageCaps ? (
        <div className="llm-switch-group">
          <SwitchRow
            icon={<ImageIcon size={15} />}
            title="支持参考图编辑"
            description="开启后可用于基于原图/参考图的改图任务"
            checked={supportsImageEdit}
            onChange={setSupportsImageEdit}
          />
          {matchedPreset && (
            <small className="llm-preset-caps">
              {matchedPreset.label} 支持：
              {imageCaps.resolutions.length > 0
                ? `分辨率 ${imageCaps.resolutions.join('/')}`
                : ''}
              {imageCaps.qualities.length > 0
                ? `${imageCaps.resolutions.length > 0 ? ' · ' : ''}质量 ${imageCaps.qualities.join('/')}`
                : ''}
              {imageCaps.formats.length > 0
                ? ` · 格式 ${imageCaps.formats.map((f) => f.toUpperCase()).join('/')}`
                : ''}
              {imageCaps.backgrounds.length > 0
                ? ` · 背景 ${imageCaps.backgrounds.join('/')}`
                : ''}
              {imageCaps.supportsThinking
                ? ` · 思考 ${matchedPreset.reasoningEfforts.join('/')}`
                : ''}
            </small>
          )}
          <div className="llm-image-opts">
            {imageCaps.qualities.length > 0 && (
              <div className="llm-field">
                <label>默认画质</label>
                <SelectMenu
                  ariaLabel="默认画质"
                  fullWidth
                  align="left"
                  value={defaultImageQuality}
                  options={['', ...imageCaps.qualities].map((q) => ({
                    value: q,
                    label: qualityLabels[q] ?? q,
                  }))}
                  onChange={setDefaultImageQuality}
                />
              </div>
            )}
            {imageCaps.resolutions.length > 0 && (
              <div className="llm-field">
                <label>默认分辨率 / 尺寸</label>
                <SelectMenu
                  ariaLabel="默认分辨率"
                  fullWidth
                  align="left"
                  value={defaultImageResolution}
                  options={['', ...imageCaps.resolutions].map((r) => ({
                    value: r,
                    label: resolutionLabels[r] ?? r,
                  }))}
                  onChange={setDefaultImageResolution}
                />
              </div>
            )}
            {imageCaps.aspectRatios.length > 0 && (
              <div className="llm-field">
                <label>默认画幅比例</label>
                <SelectMenu
                  ariaLabel="默认画幅比例"
                  fullWidth
                  align="left"
                  value={defaultAspectRatio}
                  options={imageCaps.aspectRatios.map((r) => ({
                    value: r,
                    label: aspectLabels[r] ?? r,
                  }))}
                  onChange={setDefaultAspectRatio}
                />
              </div>
            )}
            <div className="llm-field">
              <label>输出格式</label>
              <SelectMenu
                ariaLabel="输出格式"
                fullWidth
                align="left"
                value={defaultImageFormat}
                options={['', ...imageCaps.formats].map((f) => ({
                  value: f,
                  label: formatLabels[f] ?? f.toUpperCase(),
                }))}
                onChange={(next) => {
                  setDefaultImageFormat(next)
                  if (next === 'jpeg' && defaultImageBackground === 'transparent') {
                    setDefaultImageBackground('opaque')
                  }
                }}
              />
            </div>
            {imageCaps.backgrounds.length > 0 && (
              <div className="llm-field">
                <label>背景类型</label>
                <SelectMenu
                  ariaLabel="背景类型"
                  fullWidth
                  align="left"
                  value={defaultImageBackground}
                  options={['', ...imageCaps.backgrounds].map((b) => ({
                    value: b,
                    label: backgroundLabels[b] ?? b,
                  }))}
                  onChange={(next) => {
                    setDefaultImageBackground(next)
                    if (next === 'transparent' && defaultImageFormat === 'jpeg') {
                      setDefaultImageFormat('png')
                    }
                  }}
                />
              </div>
            )}
          </div>
          {defaultImageBackground === 'transparent' && (
            <small>透明背景仅支持 PNG 或 WebP 输出格式，已自动避免 JPEG。</small>
          )}
          {imageCaps.supportsThinking && (
            <div className="llm-efforts">
              <small>思考强度（点击选择生图模型支持的档位）</small>
              <div className="llm-effort-grid">
                {imageEffortPool.map((level) => {
                  const active = efforts.includes(level)
                  return (
                    <button
                      type="button"
                      key={level}
                      aria-pressed={active}
                      className={active ? 'effort-pill active' : 'effort-pill'}
                      onClick={() => toggleEffort(level)}
                    >
                      {level}
                    </button>
                  )
                })}
              </div>
              {efforts.length > 0 && (
                <div className="llm-default-effort">
                  <label>默认思考强度</label>
                  <SelectMenu
                    ariaLabel="默认思考强度"
                    fullWidth
                    align="left"
                    value={defaultEffort}
                    options={[
                      { value: '', label: '不发送' },
                      ...efforts.map((level) => ({ value: level, label: level })),
                    ]}
                    onChange={(next) =>
                      setDefaultEffort(next as ReasoningEffort | '')
                    }
                  />
                </div>
              )}
            </div>
          )}
          <small>
            保存后可通过「检测生图」发一次极简测试请求验证连通性，通过后即可在生图方案中选用或设为默认生图模型。
          </small>
        </div>
      ) : (
        <>
          <div className="llm-switch-group">
            <SwitchRow
              icon={<Radio size={15} />}
              title="流式传输"
              description="开启后使用 SSE 实时返回；关闭后使用完整 JSON 响应（Gemini 自动切换至 :generateContent）"
              checked={streaming}
              onChange={setStreaming}
            />
            <SwitchRow
              icon={<Eye size={15} />}
              title="支持图片输入"
              description="开启后 AI 助手可在逐次授权下读取缩略图"
              checked={supportsVision}
              onChange={setSupportsVision}
            />
          </div>

          <div className="llm-efforts">
            <small>推理 Effort 档位（点击选择模型支持的档位）</small>
            <div className="llm-effort-grid">
              {EFFORT_LEVELS.map((level) => {
                const active = efforts.includes(level)
                return (
                  <button
                    type="button"
                    key={level}
                    aria-pressed={active}
                    className={active ? 'effort-pill active' : 'effort-pill'}
                    onClick={() => toggleEffort(level)}
                  >
                    {level}
                  </button>
                )
              })}
            </div>
            {efforts.length > 0 && (
              <div className="llm-default-effort">
                <label>默认发送档位</label>
                <SelectMenu
                  ariaLabel="默认发送档位"
                  fullWidth
                  align="left"
                  value={defaultEffort}
                  options={[
                    { value: '', label: '不发送' },
                    ...efforts.map((level) => ({ value: level, label: level })),
                  ]}
                  onChange={(next) =>
                    setDefaultEffort(next as ReasoningEffort | '')
                  }
                />
              </div>
            )}
          </div>

          <RangeSlider
            label="上下文大小"
            stops={CONTEXT_STOPS}
            value={contextWindow}
            formatValue={formatTokenCount}
            onChange={setContextWindow}
          />
          <RangeSlider
            label="最大输出大小"
            stops={OUTPUT_STOPS}
            value={maxTokens}
            formatValue={formatTokenCount}
            onChange={setMaxTokens}
          />

          <label>
            温度（可选）
            <input
              className="ui-input"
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
            保存后请先检测响应与工具调用。修改流式传输开关、协议或模型参数后需重新检测。
          </small>
        </>
      )}

      <button className="btn primary" type="submit">
        保存模型
      </button>
    </form>
  )
}
