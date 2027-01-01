'use client'

import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  LoaderCircle,
  RadioTower,
  RefreshCw,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react'
import type { ProviderRequest, ProviderState } from '../shared/providers'
import { PROTOCOL_LABELS, resolveProtocolEndpoint } from '../shared/model-presets'
import { live } from './sync'
import { useTheme, type ThemeMode } from './theme'
import {
  Disclosure,
  SegmentedControl,
  SwitchRow,
  useSafeDialogDismiss,
} from './components/ui'
import { ModelForm } from './components/settings/ModelForm'
import { ProviderForm } from './components/settings/ProviderForm'
import { ProviderOverview } from './components/settings/ProviderOverview'
import { settingsHeading, type SettingsView } from './components/settings/types'
import './styles/settings.css'

type SettingsTab = 'appearance' | 'providers'

export default function Settings({
  state,
  loading = false,
  initialTab = 'appearance',
  onReloadProviders,
  onChange,
  close,
}: {
  state: ProviderState | null
  loading?: boolean
  initialTab?: SettingsTab
  onReloadProviders?: () => void
  onChange: (s: ProviderState) => void
  close: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const themeCardsRef = useRef<HTMLDivElement>(null)
  const probe = useRef<AbortController | null>(null)
  const [tab, setTab] = useState<SettingsTab>(initialTab)
  const [view, setView] = useState<SettingsView>(() =>
    state && state.providers.length ? { page: 'list' } : { page: 'provider' },
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const {
    mode,
    systemDark,
    reducedTransparency,
    setMode,
    setReducedTransparency,
  } = useTheme()

  useEffect(() => {
    const el = dialog.current!
    if (!el.open) el.showModal()
    return () => {
      probe.current?.abort()
      if (el.open) el.close()
    }
  }, [])

  const hadProviders = useRef(Boolean(state?.providers.length))
  useEffect(() => {
    const hasProviders = Boolean(state?.providers.length)
    if (!hadProviders.current && hasProviders) {
      setView((cur) =>
        cur.page === 'provider' && !cur.provider ? { page: 'list' } : cur,
      )
    }
    hadProviders.current = hasProviders
  }, [state?.providers.length])

  useEffect(() => {
    const el = dialog.current
    if (!el) return
    el.querySelector('h2')?.focus()
    el.scrollTo(0, 0)
    el.querySelector<HTMLElement>('.sheet-body')?.scrollTo(0, 0)
  }, [view])

  function go(next: SettingsView) {
    setError('')
    setView(next)
  }

  function back() {
    if (busy) return
    if (tab === 'appearance' || view.page === 'list' || !state?.providers.length) {
      close()
    } else {
      go({ page: 'list' })
    }
  }

  useSafeDialogDismiss(dialog, back, !busy)

  async function submit(request: ProviderRequest) {
    if (busy) return
    setError('')
    setBusy(true)
    const checking =
      request.op === 'probe' ||
      request.op === 'probeVision' ||
      request.op === 'probeImage'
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
            !(state?.providers ?? []).some((old) => old.id === p.id) &&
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
          view.model.category === 'image'
            ? { imageMode: 'generate' }
            : { streaming: view.model.streaming },
        )
      : ''

  const showTabs =
    tab === 'appearance' || view.page === 'list' || !state?.providers.length

  const themeCards: { id: ThemeMode; label: string; kind: string }[] = [
    { id: 'light', label: '浅色', kind: 'light' },
    { id: 'dark', label: '深色', kind: 'dark' },
    {
      id: 'auto',
      label: `自动（当前${systemDark ? '深色' : '浅色'}）`,
      kind: 'auto',
    },
  ]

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
      <div className="sheet-head llm-head">
        {tab === 'providers' &&
          view.page !== 'list' &&
          !!state?.providers.length && (
            <button
              type="button"
              className="icon"
              aria-label="返回列表"
              onClick={back}
              disabled={busy}
            >
              <ArrowLeft size={16} />
            </button>
          )}
        <h2 id="llm-settings-title" tabIndex={-1}>
          {showTabs ? '设置' : settingsHeading(view)}
        </h2>
        <span className="grow" />
        {showTabs && (
          <SegmentedControl
            ariaLabel="设置分区"
            size="sm"
            value={tab}
            options={[
              { value: 'appearance', label: '外观与显示' },
              { value: 'providers', label: '供应商与模型' },
            ]}
            onChange={(next) => {
              setError('')
              setTab(next)
            }}
          />
        )}
        <button
          type="button"
          className="icon"
          aria-label="关闭设置"
          disabled={busy}
          onClick={close}
        >
          <X size={17} />
        </button>
      </div>

      {tab === 'appearance' ? (
        <div className="sheet-body settings-appearance">
          <div className="settings-section">
            <span className="settings-label">主题模式</span>
            <div
              ref={themeCardsRef}
              className="theme-cards"
              role="radiogroup"
              aria-label="主题模式"
              onKeyDown={(e) => {
                if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
                e.preventDefault()
                const order = themeCards.map((c) => c.id)
                const idx = order.indexOf(mode)
                const dir = e.key === 'ArrowRight' ? 1 : -1
                const nextIdx = (idx + dir + order.length) % order.length
                setMode(order[nextIdx])
                themeCardsRef.current
                  ?.querySelectorAll<HTMLButtonElement>('[role="radio"]')
                  [nextIdx]?.focus()
              }}
            >
              {themeCards.map((card) => {
                const active = mode === card.id
                return (
                  <button
                    key={card.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    tabIndex={active ? 0 : -1}
                    className={'theme-card' + (active ? ' active' : '')}
                    onClick={() => setMode(card.id)}
                  >
                    <div className={'theme-mini ' + card.kind} aria-hidden="true">
                      <div className="m-rail">
                        <i />
                        <i />
                        <i />
                      </div>
                      <div className="m-main">
                        <i />
                        <i />
                        <i />
                        <i />
                      </div>
                    </div>
                    <span>{card.label}</span>
                  </button>
                )
              })}
            </div>
          </div>

          <SwitchRow
            title="减弱透明效果"
            description="使用实色材质替代毛玻璃模糊，提升弱光或低对比度环境下的可读性"
            checked={reducedTransparency}
            onChange={setReducedTransparency}
          />

          <Disclosure summary="主题防闪烁与无障碍说明">
            <p>
              使用 <code>color-scheme: light dark</code> 与同步内联脚本在首帧前恢复主题偏好，配合{' '}
              <code>light-dark()</code> 与系统媒体查询回退，避免白屏闪烁。同时自动响应系统的{' '}
              <code>prefers-reduced-motion</code>、<code>prefers-reduced-transparency</code> 与{' '}
              <code>prefers-contrast</code> 设置。
            </p>
          </Disclosure>
        </div>
      ) : !state ? (
        <div className="sheet-body settings-empty">
          {loading ? (
            <p role="status" className="settings-loading">
              <LoaderCircle size={16} className="spin" /> 正在读取供应商配置…
            </p>
          ) : (
            <>
              <p>未能读取供应商配置，请检查本机服务状态后重试。</p>
              {onReloadProviders && (
                <button
                  type="button"
                  className="btn"
                  onClick={onReloadProviders}
                >
                  <RefreshCw size={14} /> 重试读取
                </button>
              )}
            </>
          )}
        </div>
      ) : (
        <div className="sheet-body">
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
              initialCategory={view.initialCategory}
              submit={submit}
            />
          )}
          {view.page === 'probe' && (
            <>
              <div className="llm-info">
                <RadioTower size={18} />
                <span>
                  {view.provider.name} · {view.model.model} (
                  {PROTOCOL_LABELS[view.model.protocol]}
                  {view.model.category !== 'image'
                    ? view.model.streaming
                      ? ' · 流式'
                      : ' · 非流式'
                    : ''}
                  )
                  <small>
                    POST {probeEndpoint}
                    {view.model.protocol === 'gemini' && view.model.streaming
                      ? '?alt=sse'
                      : ''}
                  </small>
                </span>
              </div>
              <p>
                {view.model.category === 'image'
                  ? '将向此生图渠道发送一次极简文生图请求（绘制白底蓝色方块），以验证地址、凭据和图片解码链路。供应商可能收取少量费用。'
                  : view.vision
                    ? '将向此渠道发送一次请求，使用本机随机生成的色块图验证模型能否识别图片。检测不包含项目数据，供应商可能收取费用。'
                    : view.model.streaming
                      ? '将向此渠道发送最多两次流式请求，检测流式响应、工具调用和结果回传。只发送固定测试内容，不包含项目数据。供应商可能收取费用。'
                      : '将向此渠道发送最多两次非流式请求，检测完整 JSON 响应、工具调用和结果回传。只发送固定测试内容，不包含项目数据。供应商可能收取费用。'}
              </p>
              {view.model.category === 'image' ? (
                !state.defaultImageModelId && (
                  <p>验证通过后，此模型会成为默认生图模型。</p>
                )
              ) : view.vision ? (
                <p>通过后，仍需在助手中逐次授权发送样本预览图。</p>
              ) : (
                !state.defaultModelId && (
                  <p>验证通过后，此模型会成为默认 LLM 模型。</p>
                )
              )}
              <div className="actions llm-confirm">
                <button type="button" className="btn" onClick={back}>
                  取消
                </button>
                <button
                  type="button"
                  className="btn primary"
                  onClick={() =>
                    submit({
                      op:
                        view.model.category === 'image'
                          ? 'probeImage'
                          : view.vision
                            ? 'probeVision'
                            : 'probe',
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
                <button type="button" className="btn" onClick={back}>
                  取消
                </button>
                <button
                  type="button"
                  className="btn danger-solid"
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
        </div>
      )}
      {busy && (
        <div role="status" className="llm-status-bar">
          <LoaderCircle size={15} className="spin" />
          {view.page === 'probe' ? '正在检测模型…' : '正在更新配置…'}
          {view.page === 'probe' && (
            <button
              type="button"
              className="btn sm"
              onClick={() => probe.current?.abort()}
            >
              停止检测
            </button>
          )}
        </div>
      )}
      {error && (
        <div role="alert" className="llm-status-bar is-error">
          {error}
        </div>
      )}
    </dialog>
  )
}
