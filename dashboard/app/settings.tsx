import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, LoaderCircle, RadioTower, ShieldCheck, Trash2, X } from 'lucide-react'
import type { ProviderRequest, ProviderState } from '../shared/providers'
import { PROTOCOL_LABELS, resolveProtocolEndpoint } from '../shared/model-presets'
import { live } from './sync'
import { ModelForm } from './components/settings/ModelForm'
import { ProviderForm } from './components/settings/ProviderForm'
import { ProviderOverview } from './components/settings/ProviderOverview'
import { settingsHeading, type SettingsView } from './components/settings/types'
import './settings.css'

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
  const [view, setView] = useState<SettingsView>(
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
  function go(next: SettingsView) {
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
          {settingsHeading(view)}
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
          <ProviderOverview state={state} go={go} submit={submit} />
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
