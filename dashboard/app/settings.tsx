import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  CheckCircle2,
  CircleDashed,
  LoaderCircle,
  Pencil,
  Plus,
  RadioTower,
  Server,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react'
import type {
  Provider,
  Model,
  ProviderState,
  ProviderRequest,
} from './providers'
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
  const [endpoint, setEndpoint] = useState(provider?.endpoint ?? '')
  const changed = !!provider && endpoint.trim() !== provider.endpoint
  const reuseKey = provider?.auth === 'keychain' && !changed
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
          endpoint: endpoint.trim(),
          name: String(data.get('name')).trim(),
          ...(auth === 'env' ? { env: String(data.get('env')).trim() } : {}),
          ...(auth === 'keychain' && key ? { apiKey: String(key) } : {}),
        })
      }}
    >
      <p className="llm-info">
        <Server size={17} />
        OpenAI 兼容 · Chat Completions · 流式
      </p>
      <label>
        渠道名称
        <input
          name="name"
          defaultValue={provider?.name}
          required
          maxLength={80}
          placeholder="例如，工作室网关"
        />
      </label>
      <label>
        完整请求地址
        <input
          type="url"
          name="endpoint"
          value={endpoint}
          onChange={(e) => setEndpoint(e.target.value)}
          required
          maxLength={2048}
          spellCheck={false}
          placeholder="https://api.example.com/v1/chat/completions"
        />
        <small>
          请填写可信的 HTTPS 地址，包含完整路径。本机回环地址也可用 HTTP。
        </small>
      </label>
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
            key={endpoint}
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
            key={endpoint}
            name="env"
            defaultValue={changed ? '' : provider?.env}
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
          更换地址后需重新检测模型。
          {auth === 'keychain'
            ? '请重新输入密钥。'
            : auth === 'env' && '请使用新的环境变量名。'}
        </p>
      )}
      <button className="btn primary" type="submit">
        保存渠道
      </button>
    </form>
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
  return (
    <form
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault()
        const data = new FormData(e.currentTarget)
        const upstream = String(data.get('model')).trim()
        submit({
          op: 'saveModel',
          providerId: provider.id,
          id: model?.id,
          model: upstream,
          name: String(data.get('name')).trim() || upstream.slice(0, 80),
          maxTokens: Number(data.get('maxTokens')),
          ...(data.get('temperature')
            ? { temperature: Number(data.get('temperature')) }
            : {}),
        })
      }}
    >
      <div className="llm-info">
        <Server size={17} />
        <span>
          {provider.name}
          <small>{provider.endpoint}</small>
        </span>
      </div>
      <label>
        模型 ID
        <input
          name="model"
          defaultValue={model?.model}
          required
          maxLength={200}
          spellCheck={false}
          pattern="\S+"
          title="模型 ID 中不能有空白字符"
          placeholder="填写供应商提供的模型 ID"
        />
      </label>
      <label>
        显示名称
        <input
          name="name"
          defaultValue={model?.name}
          maxLength={80}
          placeholder="默认使用模型 ID"
        />
      </label>
      <div className="fields">
        <label>
          最大输出 Token
          <input
            name="maxTokens"
            type="number"
            defaultValue={model?.maxTokens ?? 2048}
            min={1}
            max={32768}
            required
          />
        </label>
        <label>
          温度
          <input
            name="temperature"
            type="number"
            step="any"
            defaultValue={model?.temperature}
            min={0}
            max={2}
            placeholder="留空不发送"
          />
        </label>
      </div>
      <small>
        参数仅用于当前线路。先检测流式响应与工具调用。如需分析图片，可再单独检测视觉输入。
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
        <span className="grow">每个渠道共用一份凭据和一个请求地址。</span>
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
                  Chat Completions · 流式 · {authLabels[provider.auth]}
                </small>
              </div>
              <RowActions provider={provider} go={go} />
            </div>
            <div className="llm-endpoint">{provider.endpoint}</div>
            {models.map((model) => {
              const active = model.id === state.defaultModelId
              return (
                <div className="llm-model" key={model.id}>
                  <div className="grow">
                    <strong>{model.name}</strong>
                    {active && <span className="llm-default">默认</span>}
                    {model.name !== model.model && <small>{model.model}</small>}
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
      // An incorrect visual answer revokes the previous capability.
      if (request.op === 'probeVision' && !controller?.signal.aborted)
        await live<ProviderState>('providers', { request: { op: 'list' } })
          .then(onChange)
          .catch(() => {})
    } finally {
      probe.current = null
      setBusy(false)
    }
  }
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
                {view.provider.name} · {view.model.model}
                <small>POST {view.provider.endpoint}</small>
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
                    endpoint: view.provider.endpoint,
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
