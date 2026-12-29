import {
  CheckCircle2,
  CircleDashed,
  Eye,
  Pencil,
  Plus,
  Server,
  Trash2,
} from 'lucide-react'
import type { Model, Provider, ProviderState } from '../../../shared/providers'
import { formatTokenCount, PROTOCOL_LABELS } from '../../../shared/model-presets'
import { authLabels, type SettingsSubmit, type SettingsView } from './types'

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

export function ProviderOverview({
  state,
  go,
  submit,
}: {
  state: ProviderState
  go: (v: SettingsView) => void
  submit: SettingsSubmit
}) {
  return (
    <>
      <div className="actions llm-intro">
        <span className="grow">
          每个渠道共用一个域名和一份凭据，模型可按需切换协议。
        </span>
        <button className="btn primary" onClick={() => go({ page: 'provider' })}>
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
                <small>三协议 · {authLabels[provider.auth]}</small>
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
