import { useId, useState } from 'react'
import { Server } from 'lucide-react'
import type { Provider } from '../../../shared/providers'
import { DEFAULT_PATHS } from '../../../shared/model-presets'
import { Disclosure, PasswordField, SelectMenu } from '../ui'
import type { SettingsSubmit } from './types'

export function ProviderForm({
  provider,
  keychain,
  submit,
}: {
  provider?: Provider
  keychain: boolean
  submit: SettingsSubmit
}) {
  const [auth, setAuth] = useState<Provider['auth']>(
    provider?.auth ?? (keychain ? 'keychain' : 'env'),
  )
  const apiKeyId = useId()
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? '')
  const [chatPath, setChatPath] = useState(provider?.chatPath ?? '')
  const [responsesPath, setResponsesPath] = useState(
    provider?.responsesPath ?? '',
  )
  const [geminiPath, setGeminiPath] = useState(provider?.geminiPath ?? '')
  const [messagesPath, setMessagesPath] = useState(provider?.messagesPath ?? '')
  const [imagesPath, setImagesPath] = useState(provider?.imagesPath ?? '')
  const normalizedBase = baseUrl.trim().replace(/\/+$/, '')
  const changed =
    !!provider &&
    (normalizedBase !== provider.baseUrl ||
      (chatPath.trim() || undefined) !== provider.chatPath ||
      (responsesPath.trim() || undefined) !== provider.responsesPath ||
      (geminiPath.trim() || undefined) !== provider.geminiPath ||
      (messagesPath.trim() || undefined) !== provider.messagesPath ||
      (imagesPath.trim() || undefined) !== provider.imagesPath)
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
          ...(messagesPath.trim() ? { messagesPath: messagesPath.trim() } : {}),
          ...(imagesPath.trim() ? { imagesPath: imagesPath.trim() } : {}),
          name: String(data.get('name')).trim(),
          ...(auth === 'env' ? { env: String(data.get('env')).trim() } : {}),
          ...(auth === 'keychain' && key ? { apiKey: String(key) } : {}),
        })
      }}
    >
      <p className="llm-info">
        <Server size={17} />
        支持 Chat Completions · Responses · Gemini · Claude Messages 及 OpenAI /
        Gemini 生图
      </p>
      <label>
        渠道名称
        <input
          className="ui-input"
          name="name"
          defaultValue={provider?.name}
          required
          maxLength={80}
          placeholder="例如，Google / OpenAI / Anthropic / 工作室网关"
        />
      </label>
      <label>
        域名 / 基础地址
        <input
          className="ui-input"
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
          只需填写域名（如 https://api.openai.com、https://api.anthropic.com 或
          https://generativelanguage.googleapis.com）。本机回环地址可用 HTTP。
        </small>
      </label>
      <Disclosure
        className="llm-paths"
        defaultOpen={Boolean(
          provider?.chatPath ||
            provider?.responsesPath ||
            provider?.geminiPath ||
            provider?.messagesPath ||
            provider?.imagesPath,
        )}
        summary="协议路径（可选，留空使用默认值）"
      >
        <div className="llm-paths-body">
          <div className="llm-path-section">LLM 协议路径</div>
          <label>
            Chat Completions 路径
            <input
              className="ui-input"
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
              className="ui-input"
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
              className="ui-input"
              name="geminiPath"
              value={geminiPath}
              onChange={(e) => setGeminiPath(e.target.value)}
              spellCheck={false}
              maxLength={512}
              placeholder={DEFAULT_PATHS.gemini}
            />
            <small>
              支持 {'{model}'} 占位符。模型开启流式传输时自动切换为{' '}
              <code>:streamGenerateContent?alt=sse</code>，关闭时使用{' '}
              <code>:generateContent</code>。
            </small>
          </label>
          <label>
            Claude Messages 路径
            <input
              className="ui-input"
              name="messagesPath"
              value={messagesPath}
              onChange={(e) => setMessagesPath(e.target.value)}
              spellCheck={false}
              maxLength={512}
              placeholder={DEFAULT_PATHS['anthropic-messages']}
            />
          </label>
          <div className="llm-path-section">生图协议路径</div>
          <label>
            OpenAI Images 路径
            <input
              className="ui-input"
              name="imagesPath"
              value={imagesPath}
              onChange={(e) => setImagesPath(e.target.value)}
              spellCheck={false}
              maxLength={512}
              placeholder={DEFAULT_PATHS['openai-images']}
            />
            <small>
              参考图编辑自动映射至 <code>/edits</code>；Gemini 生图（Nano
              Banana）复用上方 Gemini 路径。
            </small>
          </label>
        </div>
      </Disclosure>
      <div className="llm-field">
        <label>鉴权方式</label>
        <SelectMenu
          name="auth"
          ariaLabel="鉴权方式"
          fullWidth
          align="left"
          value={auth}
          options={[
            ...(keychain || provider?.auth === 'keychain'
              ? [
                  {
                    value: 'keychain',
                    label: 'macOS 钥匙串',
                    disabled: !keychain,
                  },
                ]
              : []),
            { value: 'env', label: '环境变量' },
            { value: 'none', label: '本机免鉴权' },
          ]}
          onChange={(next) => setAuth(next as Provider['auth'])}
        />
      </div>
      {auth === 'keychain' && (
        <div className="llm-field">
          <label htmlFor={apiKeyId}>API 密钥</label>
          <PasswordField
            id={apiKeyId}
            key={normalizedBase + '|' + chatPath}
            name="apiKey"
            autoComplete="new-password"
            showLabel="显示密钥"
            hideLabel="隐藏密钥"
            required={!reuseKey}
            maxLength={1024}
            placeholder={
              reuseKey ? '已保存，留空沿用原密钥' : '输入供应商提供的 API 密钥'
            }
          />
          <small>
            由本机服务写入系统钥匙串，项目和数据库中均不保存密钥明文。
          </small>
        </div>
      )}
      {auth === 'env' && (
        <label>
          环境变量名
          <input
            className="ui-input"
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
