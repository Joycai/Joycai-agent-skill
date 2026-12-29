import { useId, useMemo, useRef, useState } from 'react'
import { Download, Eye, LoaderCircle, Server, Sparkles } from 'lucide-react'
import type { FetchedModel, Model, Provider } from '../../../shared/providers'
import {
  CONTEXT_STOPS,
  EFFORT_LEVELS,
  MODEL_PRESETS,
  OUTPUT_STOPS,
  PROTOCOLS,
  PROTOCOL_LABELS,
  formatTokenCount,
  matchModelPreset,
  resolveProtocolEndpoint,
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

export function ModelForm({
  provider,
  model,
  submit,
}: {
  provider: Provider
  model?: Model
  submit: SettingsSubmit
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
  const fetchSeqRef = useRef(0)
  const autoApplied = useRef(Boolean(model))
  const modelIdInput = useId()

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
    const nextProtocol = item.protocol ?? (fetchStd === 'gemini' ? 'gemini' : 'chat-completions')
    setModelId(item.id)
    setDisplayName(item.name || item.id.slice(0, 80))
    setProtocol(nextProtocol)
    setContextWindow(item.contextWindow ?? 128000)
    setMaxTokens(item.maxTokens ?? 4096)
    setSupportsVision(Boolean(item.supportsVision))
    setEfforts(item.reasoningEfforts ? [...item.reasoningEfforts] : [])
    setDefaultEffort(item.defaultEffort ?? item.reasoningEfforts?.[0] ?? '')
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
        <SelectMenu
          ariaLabel="拉取标准"
          fullWidth
          align="left"
          disabled={fetching}
          value={fetchStd}
          options={[
            { value: 'openai', label: 'OpenAI 标准 (/v1/models)' },
            { value: 'gemini', label: 'Gemini 标准 (/v1beta/models)' },
          ]}
          onChange={(next) => {
            fetchSeqRef.current++
            setFetched(null)
            setFetchError('')
            setFetchStd(next as 'openai' | 'gemini')
          }}
        />
        <button
          type="button"
          className="btn"
          disabled={fetching}
          onClick={() => void loadModels()}
        >
          {fetching ? <LoaderCircle size={14} className="spin" /> : <Download size={14} />}
          {fetching ? '拉取中…' : '拉取模型'}
        </button>
      </div>
      {fetchError && <p className="llm-warn">{fetchError}</p>}
      {fetched && (
        <div className="llm-fetched">
          <div
            className="actions"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') {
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
          options={PROTOCOLS.map((p) => ({
            value: p,
            label: PROTOCOL_LABELS[p],
          }))}
          onChange={setProtocol}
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
      </div>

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
          className="ui-input"
          name="name"
          value={displayName}
          onChange={(e) => setDisplayName(e.target.value)}
          maxLength={80}
          placeholder="默认使用模型 ID"
        />
      </label>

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

      <SwitchRow
        icon={<Eye size={15} />}
        title="支持图片输入"
        description="开启后 AI 助手可在逐次授权下读取缩略图"
        checked={supportsVision}
        onChange={setSupportsVision}
      />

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
        先检测流式响应与工具调用。勾选「支持图片输入」且通过工具检测后，AI
        助手即可在逐次授权下读取图片，也可再单独检测视觉色块题。
      </small>
      <button className="btn primary" type="submit">
        保存模型
      </button>
    </form>
  )
}
