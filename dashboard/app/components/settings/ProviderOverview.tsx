import { useState } from 'react'
import {
  CheckCircle2,
  CircleDashed,
  Eye,
  Image as ImageIcon,
  MessageSquare,
  Pencil,
  Plus,
  Server,
  Trash2,
} from 'lucide-react'
import type { Model, Provider, ProviderState } from '../../../shared/providers'
import { formatTokenCount, PROTOCOL_LABELS } from '../../../shared/model-presets'
import { SegmentedControl } from '../ui'
import { authLabels, type SettingsSubmit, type SettingsView } from './types'

type CategoryFilter = 'all' | 'llm' | 'image'

const qualityLabels: Record<string, string> = {
  auto: '画质 auto',
  low: '画质 low',
  medium: '画质 medium',
  high: '画质 high',
  xhigh: '画质 xhigh',
  max: '画质 max',
}

const backgroundLabels: Record<string, string> = {
  auto: '自动背景',
  opaque: '不透明背景',
  transparent: '透明背景',
}

function RowActions({
  provider,
  model,
  go,
}: {
  provider: Provider
  model?: Model
  go: (v: SettingsView) => void
}) {
  const target = model ? '模型' : '渠道'
  const name = (model ?? provider).name
  return (
    <>
      <button
        type="button"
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
        type="button"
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

function LlmModelRow({
  provider,
  model,
  active,
  go,
  submit,
}: {
  provider: Provider
  model: Model
  active: boolean
  go: (v: SettingsView) => void
  submit: SettingsSubmit
}) {
  return (
    <div className="llm-model">
      <div className="grow">
        <strong>
          {model.name}
          <span className="llm-proto-tag">
            {PROTOCOL_LABELS[model.protocol]}
          </span>
          <span
            className={
              'llm-stream-tag' + (model.streaming ? ' is-stream' : '')
            }
          >
            {model.streaming ? '流式' : '非流式'}
          </span>
          {active && <span className="llm-default">默认 LLM</span>}
        </strong>
        {model.name !== model.model && <small>{model.model}</small>}
        <small>
          {formatTokenCount(model.contextWindow)} 上下文 ·{' '}
          {formatTokenCount(model.maxTokens)} 输出
          {model.defaultEffort ? ` · effort: ${model.defaultEffort}` : ''}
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
              {new Date(model.visionVerifiedAt).toLocaleString('zh-CN')}
            </small>
          ) : model.visionVerifiedAt === 0 ? (
            <small className="llm-error" role="status">
              <CircleDashed size={13} /> 视觉检测未通过（已禁用图片发送）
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
            type="button"
            className="btn"
            onClick={() =>
              submit({
                op: 'default',
                category: 'llm',
                modelId: active ? '' : model.id,
              })
            }
          >
            {active ? '取消默认' : '设为默认'}
          </button>
        )}
        <button
          type="button"
          className="btn"
          onClick={() => go({ page: 'probe', provider, model })}
        >
          {model.verifiedAt ? '重测工具' : '检测'}
        </button>
        {model.verifiedAt && (
          <button
            type="button"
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
}

function ImageModelRow({
  provider,
  model,
  active,
  go,
  submit,
}: {
  provider: Provider
  model: Model
  active: boolean
  go: (v: SettingsView) => void
  submit: SettingsSubmit
}) {
  return (
    <div className="llm-model">
      <div className="grow">
        <strong>
          {model.name}
          <span className="llm-proto-tag">
            {PROTOCOL_LABELS[model.protocol]}
          </span>
          {active && <span className="llm-default is-image">默认生图</span>}
        </strong>
        {model.name !== model.model && <small>{model.model}</small>}
        <small>
          {model.supportsImageEdit !== false ? '支持参考图编辑' : '仅文生图'}
          {model.defaultImageResolution
            ? ` · ${model.defaultImageResolution}`
            : ''}
          {model.defaultAspectRatio ? ` · ${model.defaultAspectRatio}` : ''}
          {model.defaultImageQuality
            ? ` · ${qualityLabels[model.defaultImageQuality] ?? model.defaultImageQuality}`
            : ''}
          {model.defaultImageFormat
            ? ` · ${model.defaultImageFormat.toUpperCase()}`
            : ''}
          {model.defaultImageBackground
            ? ` · ${backgroundLabels[model.defaultImageBackground] ?? model.defaultImageBackground}`
            : ''}
          {model.defaultEffort ? ` · 思考: ${model.defaultEffort}` : ''}
        </small>
        {model.verifiedAt ? (
          <small className="llm-verified">
            <CheckCircle2 size={13} /> 连通已验证 ·{' '}
            {new Date(model.verifiedAt).toLocaleString('zh-CN')}
          </small>
        ) : (
          <small>
            <CircleDashed size={13} /> 待检测
          </small>
        )}
      </div>
      <div className="actions">
        {model.verifiedAt && (
          <button
            type="button"
            className="btn"
            onClick={() =>
              submit({
                op: 'default',
                category: 'image',
                modelId: active ? '' : model.id,
              })
            }
          >
            {active ? '取消默认' : '设为默认生图'}
          </button>
        )}
        <button
          type="button"
          className="btn"
          onClick={() => go({ page: 'probe', provider, model })}
        >
          {model.verifiedAt ? '重测生图' : '检测生图'}
        </button>
        <RowActions provider={provider} model={model} go={go} />
      </div>
    </div>
  )
}

export function ProviderOverview({
  state,
  go,
  submit,
}: {
  state: ProviderState
  go: (v: SettingsView) => void
  submit: SettingsSubmit
}) {
  const [filter, setFilter] = useState<CategoryFilter>('all')
  const llmCount = state.models.filter((m) => m.category !== 'image').length
  const imageCount = state.models.filter((m) => m.category === 'image').length

  return (
    <>
      <div className="actions llm-intro">
        <span className="grow">
          每个渠道共用域名和凭据，分别管理 LLM 对话模型与生图模型。
        </span>
        <button
          type="button"
          className="btn primary"
          onClick={() => go({ page: 'provider' })}
        >
          <Plus size={15} />
          添加渠道
        </button>
      </div>

      <div className="llm-category-filter">
        <SegmentedControl
          ariaLabel="筛选模型分类"
          size="sm"
          value={filter}
          options={[
            { value: 'all', label: `全部 (${state.models.length})` },
            { value: 'llm', label: `LLM 对话 (${llmCount})` },
            { value: 'image', label: `生图模型 (${imageCount})` },
          ]}
          onChange={setFilter}
        />
      </div>

      {state.providers.map((provider) => {
        const providerModels = state.models.filter(
          (m) => m.providerId === provider.id,
        )
        const llmModels = providerModels.filter((m) => m.category !== 'image')
        const imageModels = providerModels.filter((m) => m.category === 'image')
        const showLlm =
          (filter === 'all' || filter === 'llm') && llmModels.length > 0
        const showImage =
          (filter === 'all' || filter === 'image') && imageModels.length > 0
        const emptyFiltered =
          filter !== 'all' &&
          ((filter === 'llm' && !llmModels.length) ||
            (filter === 'image' && !imageModels.length))

        return (
          <section key={provider.id} className="llm-channel">
            <div className="actions">
              <span className="llm-mark">
                <Server size={18} />
              </span>
              <div className="grow">
                <strong>{provider.name}</strong>
                <small>
                  多协议 · {authLabels[provider.auth]}
                </small>
              </div>
              <RowActions provider={provider} go={go} />
            </div>
            <div className="llm-endpoint">{provider.baseUrl}</div>

            {showLlm && (
              <div className="llm-group">
                <div className="llm-subhead">
                  <MessageSquare size={12} />
                  <span>LLM 对话</span>
                  <em>{llmModels.length}</em>
                </div>
                {llmModels.map((model) => (
                  <LlmModelRow
                    key={model.id}
                    provider={provider}
                    model={model}
                    active={model.id === state.defaultModelId}
                    go={go}
                    submit={submit}
                  />
                ))}
              </div>
            )}

            {showImage && (
              <div className="llm-group">
                <div className="llm-subhead">
                  <ImageIcon size={12} />
                  <span>生图模型</span>
                  <em>{imageModels.length}</em>
                </div>
                {imageModels.map((model) => (
                  <ImageModelRow
                    key={model.id}
                    provider={provider}
                    model={model}
                    active={model.id === state.defaultImageModelId}
                    go={go}
                    submit={submit}
                  />
                ))}
              </div>
            )}

            {emptyFiltered && (
              <small className="llm-empty-group">
                此渠道下暂无{filter === 'image' ? '生图' : ' LLM '}模型。
              </small>
            )}

            <div className="llm-add-row">
              <button
                type="button"
                className="llm-add"
                onClick={() =>
                  go({ page: 'model', provider, initialCategory: 'llm' })
                }
              >
                <Plus size={14} />
                添加 LLM
              </button>
              <button
                type="button"
                className="llm-add"
                onClick={() =>
                  go({ page: 'model', provider, initialCategory: 'image' })
                }
              >
                <ImageIcon size={14} />
                添加生图模型
              </button>
            </div>
          </section>
        )
      })}
    </>
  )
}
