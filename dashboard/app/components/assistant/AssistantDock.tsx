import type { Dispatch, SetStateAction } from 'react'
import {
  ArrowUp,
  ImagePlus,
  Info,
  Paperclip,
  RefreshCw,
  Scan,
  ScanEye,
  Settings2,
  Square,
  StickyNote,
} from 'lucide-react'
import { previewUrl } from '../../browser-library'
import type { Snapshot } from '../../sync'
import type { Model, ProviderState } from '../../../shared/providers'
import type { CatalogPage } from '../../../shared/catalog'
import {
  engineEfforts,
  engines,
  localEffortLabels,
  visionEdge,
  visionLimit,
  type AttachmentRef,
  type Engine,
  type LocalEffort,
  type LocalMode,
  type LocalModelOption,
  type LocalStatus,
} from '../../../shared/agent'
import { AttachmentStrip } from './AttachmentStrip'
import { ModelMenu } from './ModelPicker'
import { SegmentedControl, SelectMenu } from '../ui'
import { CUSTOM_MODEL_VALUE, visualPrompts, type LocalCliPrefs } from './types'

export function AssistantDock({
  batch,
  reviewingImage,
  snapshot,
  local,
  localStatus,
  localMode,
  onLocalModeChange,
  stamp,
  count,
  selected,
  media,
  generate,
  editImage,
  vision,
  notes,
  hasAttachments,
  attachments,
  uploading,
  uploadError,
  dragging,
  fileInput,
  addFiles,
  removeAttachment,
  handlePaste,
  handleDragOver,
  handleDragLeave,
  handleDrop,
  disclosure,
  setConsent,
  setVisionConsent,
  allowProjectRefs,
  setAllowProjectRefs,
  permission,
  authorization,
  setAuthorization,
  targets,
  localPrefs,
  setLocalPrefs,
  engineModels,
  localModel,
  localModelInvalid,
  localEffort,
  showCustomModel,
  selectModelValue,
  setCustomModelOpen,
  localModelsLoading,
  localModelsError,
  setLocalModelsReload,
  busy,
  running,
  disabled,
  sendDisabled,
  route,
  model,
  available,
  providers,
  modelEndpoint,
  effectiveVision,
  scopeName,
  showInfo,
  setShowInfo,
  draft,
  setDraft,
  editor,
  onSend,
  onStop,
  onClear,
  onChoiceSelect,
  onSettings,
}: {
  batch: boolean
  reviewingImage: boolean
  snapshot: Snapshot | null
  local?: Engine
  localStatus?: LocalStatus
  localMode: LocalMode
  onLocalModeChange: (mode: LocalMode) => void
  stamp?: string
  count: number
  selected: boolean
  media: boolean
  generate: boolean
  editImage: boolean
  vision: boolean
  notes: boolean
  hasAttachments: boolean
  attachments: AttachmentRef[]
  uploading: boolean
  uploadError: string
  dragging: boolean
  fileInput: { current: HTMLInputElement | null }
  addFiles: (files: FileList | File[]) => Promise<void>
  removeAttachment: (uploadId: string) => void
  handlePaste: (e: React.ClipboardEvent) => void
  handleDragOver: (e: React.DragEvent<HTMLDivElement>) => void
  handleDragLeave: (e: React.DragEvent<HTMLDivElement>) => void
  handleDrop: (e: React.DragEvent<HTMLDivElement>) => void
  disclosure: string
  setConsent: (value: string) => void
  setVisionConsent: (value: string) => void
  allowProjectRefs: boolean
  setAllowProjectRefs: (value: boolean) => void
  permission: string
  authorization: string
  setAuthorization: (value: string) => void
  targets: {
    data?: CatalogPage
    loading: boolean
    error?: string
    retry: () => void
  }
  localPrefs: LocalCliPrefs
  setLocalPrefs: Dispatch<SetStateAction<LocalCliPrefs>>
  engineModels: LocalModelOption[]
  localModel: string
  localModelInvalid: boolean
  localEffort: LocalEffort | ''
  showCustomModel: boolean
  selectModelValue: string
  setCustomModelOpen: Dispatch<SetStateAction<Partial<Record<Engine, boolean>>>>
  localModelsLoading: boolean
  localModelsError: string
  setLocalModelsReload: Dispatch<SetStateAction<Record<Engine, number>>>
  busy: boolean
  running: boolean
  disabled: boolean
  sendDisabled: boolean
  route: boolean
  model?: Model
  available: Model[]
  providers: ProviderState | null
  modelEndpoint: string
  effectiveVision: number | null
  scopeName: string
  showInfo: boolean
  setShowInfo: Dispatch<SetStateAction<boolean>>
  draft: string
  setDraft: (value: string) => void
  editor: { current: HTMLTextAreaElement | null }
  onSend: (input: string) => void
  onStop: () => void
  onClear: () => void
  onChoiceSelect: (next: string | undefined) => void
  onSettings: () => void
}) {
  return (
    <div className="assistant-dock" hidden={batch || reviewingImage}>
      <div className="assistant-dock-meta">
      {local && (
        <div className="dock-strip">
          <div className="dock-local-head">
            <SegmentedControl
              ariaLabel="本机代理任务"
              size="sm"
              disabled={busy || running}
              value={localMode}
              options={[
                { value: 'organize', label: '整理' },
                { value: 'generate', label: '生图' },
                { value: 'edit', label: '改图' },
              ]}
              onChange={(m) => {
                if (m !== localMode) {
                  onClear()
                  onLocalModeChange(m)
                }
              }}
            />
            {!media && stamp && count <= 100 && (
              <div className="dock-chips">
                <label
                  className={notes ? 'consent-chip active' : 'consent-chip'}
                >
                  <input
                    type="checkbox"
                    disabled={running}
                    checked={notes}
                    onChange={(e) =>
                      setConsent(e.target.checked ? disclosure : '')
                    }
                  />
                  <StickyNote size={11} /> 备注
                </label>
                {((count > 0 && count <= 100) || hasAttachments) && (
                  <label
                    className={vision ? 'consent-chip active' : 'consent-chip'}
                    title={
                      count > visionLimit
                        ? `将允许代理按需分批查看缩略图（每批 ≤ ${visionLimit} 张，含分类参考图），自动多轮完成`
                        : '本次允许发送缩略图'
                    }
                  >
                    <input
                      type="checkbox"
                      disabled={running}
                      checked={vision}
                      onChange={(e) =>
                        setVisionConsent(e.target.checked ? disclosure : '')
                      }
                    />
                    <ImagePlus size={11} />{' '}
                    {count === 0
                      ? `附件 ${attachments.length}`
                      : count <= visionLimit
                        ? `图片 ${count + attachments.length}`
                        : `分批 ${count}`}
                  </label>
                )}
                <label
                  className={
                    authorization === permission
                      ? 'consent-chip active'
                      : 'consent-chip'
                  }
                >
                  <input
                    type="checkbox"
                    disabled={disabled}
                    checked={authorization === permission}
                    onChange={(e) =>
                      setAuthorization(e.target.checked ? permission : '')
                    }
                  />
                  允许
                </label>
              </div>
            )}
            {media &&
              stamp &&
              (editImage
                ? selected && count >= 1 && count <= visionLimit
                : count <= visionLimit) && (
                <div className="dock-chips">
                  <label
                    className={
                      authorization === permission
                        ? 'consent-chip active'
                        : 'consent-chip'
                    }
                  >
                    <input
                      type="checkbox"
                      disabled={disabled}
                      checked={authorization === permission}
                      onChange={(e) =>
                        setAuthorization(e.target.checked ? permission : '')
                      }
                    />
                    允许执行
                  </label>
                </div>
              )}
          </div>
          {media &&
            count > 0 &&
            count <= visionLimit &&
            targets.data?.inventory &&
            targets.data.inventory.length > 0 && (
              <div className="plan-refs dock-edit-refs" aria-label="参考图">
                {targets.data.inventory.slice(0, visionLimit).map((item, idx) =>
                  item.url ? (
                    <img
                      key={item.path}
                      src={previewUrl(item.url)}
                      alt=""
                      height="26"
                      width="26"
                      title={
                        editImage && idx === 0
                          ? '主图：' + item.path
                          : '参考图：' + item.path
                      }
                    />
                  ) : null,
                )}
              </div>
            )}
          {stamp && (
            <div className="local-controls">
              <div className="local-control-field">
                <SelectMenu
                  size="sm"
                  fullWidth
                  align="left"
                  placement="up"
                  ariaLabel={engines[local] + ' 模型'}
                  disabled={busy || running}
                  value={selectModelValue}
                  options={[
                    { value: '', label: 'CLI 默认模型' },
                    ...engineModels.map((m) => ({
                      value: m.id,
                      label: m.label,
                    })),
                    { value: CUSTOM_MODEL_VALUE, label: '自定义模型…' },
                  ]}
                  onChange={(val) => {
                    if (val === CUSTOM_MODEL_VALUE) {
                      setCustomModelOpen((p) => ({ ...p, [local]: true }))
                    } else {
                      setCustomModelOpen((p) => ({ ...p, [local]: false }))
                      setLocalPrefs((p) => ({
                        ...p,
                        models: { ...p.models, [local]: val },
                      }))
                    }
                  }}
                />
                {local === 'agy' && (
                  <button
                    type="button"
                    className="local-refresh"
                    aria-label="刷新 agy 模型列表"
                    title="刷新 agy 模型列表"
                    disabled={busy || running || localModelsLoading}
                    onClick={() =>
                      setLocalModelsReload((prev) => ({
                        ...prev,
                        [local]: prev[local] + 1,
                      }))
                    }
                  >
                    <RefreshCw
                      size={12}
                      className={localModelsLoading ? 'spin' : undefined}
                    />
                  </button>
                )}
              </div>
              <SelectMenu
                className="local-effort"
                size="sm"
                align="right"
                placement="up"
                ariaLabel="思考强度"
                disabled={busy || running}
                value={localEffort}
                options={[
                  { value: '', label: '强度：默认' },
                  ...engineEfforts[local].map((level) => ({
                    value: level,
                    label: '强度：' + localEffortLabels[level],
                  })),
                ]}
                onChange={(val) =>
                  setLocalPrefs((p) => ({
                    ...p,
                    efforts: {
                      ...p.efforts,
                      [local]: val as LocalEffort | '',
                    },
                  }))
                }
              />
            </div>
          )}
          {stamp && showCustomModel && (
            <input
              type="text"
              className="ui-input sm"
              aria-label="自定义模型 ID"
              placeholder="输入模型 ID（如 gpt-5.4）"
              disabled={busy || running}
              value={localPrefs.models[local] ?? ''}
              onChange={(e) =>
                setLocalPrefs((p) => ({
                  ...p,
                  models: { ...p.models, [local]: e.target.value },
                }))
              }
            />
          )}
          {stamp && localModelInvalid && (
            <small className="dock-warn" role="alert">
              模型 ID 仅支持字母、数字及 . _ : / -，且不能以 - 开头。
            </small>
          )}
          {stamp && local === 'agy' && localModelsError && (
            <small className="dock-warn" role="status">
              无法获取模型列表：{localModelsError}
            </small>
          )}
          {!stamp ? (
            <small role="status">
              {localStatus
                ? '未找到 ' +
                  engines[local] +
                  '，请在本机安装并登录后重开助手。'
                : '正在检查本机 CLI…'}
            </small>
          ) : editImage && (!selected || count < 1 || count > visionLimit) ? (
            <small>
              请先在画廊勾选 1–{visionLimit} 张图片（第 1 张为主图，其余为参考图）。
            </small>
          ) : generate && count > visionLimit ? (
            <small>参考图最多选择 {visionLimit} 张。</small>
          ) : !media && count > 100 ? (
            <small>请将整理范围缩小至 100 张以内。</small>
          ) : null}
          {(editImage || vision || (generate && count > 0)) && targets.error && (
            <small role="alert">
              {targets.error}{' '}
              <button className="retry" onClick={targets.retry}>
                重试
              </button>
            </small>
          )}
        </div>
      )}
      {!local && route && vision && (
        <div className="dock-strip">
          {targets.loading && (
            <small role="status">正在加载所选样本…</small>
          )}
          {targets.error && (
            <small role="alert">
              {targets.error}{' '}
              <button className="retry" onClick={targets.retry}>
                重试
              </button>
            </small>
          )}
          <small id="vision-privacy">
            JPEG ≤ {visionEdge}px，已移除元数据，可能额外收费。
            {count > visionLimit
              ? `超过 ${visionLimit} 张时由助手按需分批查看（每批 ≤ ${visionLimit} 张，含分类参考图），自动多轮完成。`
              : ''}
          </small>
          <div className="vision-prompts">
            {visualPrompts.map(({ icon: Icon, label, prompt }) => (
              <button
                key={label}
                title={prompt}
                onClick={() => {
                  setDraft(prompt)
                  editor.current?.focus()
                }}
              >
                <Icon size={13} />
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
      {!local && route && count > 100 && (
        <small className="dock-warn">
          对话最多选择 100 张，更多请切换至「批量视觉」。
        </small>
      )}
      {!local && !route && available.length > 0 && !snapshot?.initialized && (
        <small className="dock-warn">
          连接本机项目并启用同步后可使用模型。
        </small>
      )}
      </div>
      <div
        className={
          'compose' + (vision ? ' visual' : '') + (dragging ? ' dragging' : '')
        }
        onPaste={handlePaste}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        <AttachmentStrip
          attachments={attachments}
          uploading={uploading}
          uploadError={uploadError}
          running={running}
          onRemove={removeAttachment}
        />
        <input
          ref={fileInput}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files?.length) void addFiles(e.target.files)
            e.target.value = ''
          }}
        />
        <textarea
          ref={editor}
          aria-label="向 AI 助手提问"
          maxLength={4000}
          placeholder={
            generate
              ? '描述要生成的图片…'
              : editImage
                ? '描述要修改的细节…'
                : vision
                  ? '例如，请筛选出逆光的人像…'
                  : '描述你想做的调整…'
          }
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (
              e.key === 'Enter' &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault()
              void onSend(draft)
            }
          }}
        />
        <div className="compose-bar">
          {snapshot?.initialized ? (
            <ModelMenu
              value={local ? 'local:' + local : (model?.id ?? '')}
              label={
                local
                  ? engines[local] + ' · CLI'
                  : route && model
                    ? model.name
                    : '本地规则'
              }
              disabled={running || busy}
              providers={providers}
              available={available}
              localStatus={localStatus}
              onSelect={onChoiceSelect}
              onManage={onSettings}
            />
          ) : (
            <button type="button" className="consent-chip" onClick={onSettings}>
              <Settings2 size={12} />
              {available.length ? '管理模型' : '配置模型'}
            </button>
          )}
          {snapshot?.initialized && !media && (local || route) && (
            <button
              type="button"
              className="dock-upload-btn"
              aria-label="上传图片附件"
              title="上传图片（支持粘贴或拖拽，最多 8 张）"
              disabled={
                running || busy || uploading || attachments.length >= visionLimit
              }
              onClick={() => fileInput.current?.click()}
            >
              <Paperclip size={14} />
            </button>
          )}
          {!local && route && count <= 100 && (
            <>
              <label
                className={notes ? 'consent-chip active' : 'consent-chip'}
                title="本次允许读取范围内的备注"
              >
                <input
                  type="checkbox"
                  disabled={running}
                  checked={notes}
                  onChange={(e) =>
                    setConsent(e.target.checked ? disclosure : '')
                  }
                />
                <StickyNote size={12} /> 备注
              </label>
              {!effectiveVision ? (
                <button
                  type="button"
                  className="consent-chip"
                  disabled={running}
                  onClick={onSettings}
                  title="去设置启用或检测视觉"
                >
                  <ScanEye size={12} /> 视觉
                </button>
              ) : count <= 100 || hasAttachments ? (
                <>
                  <label
                    className={vision ? 'consent-chip active' : 'consent-chip'}
                    title={
                      count > visionLimit
                        ? `本次允许助手按需分批查看缩略图（每批 ≤ ${visionLimit} 张，含分类参考图），自动多轮完成`
                        : hasAttachments
                          ? '本次允许发送附件与缩略图'
                          : '本次允许发送' + scopeName + '的 ' + count + ' 张缩略图'
                    }
                  >
                    <input
                      type="checkbox"
                      aria-label="本次允许发送缩略图"
                      aria-describedby={vision ? 'vision-privacy' : undefined}
                      disabled={disabled}
                      checked={vision}
                      onChange={(e) => {
                        const next = e.target.checked
                        setVisionConsent(next ? disclosure : '')
                        if (!next) setAllowProjectRefs(false)
                      }}
                    />
                    <ImagePlus size={12} />{' '}
                    {count === 0
                      ? `图 ${attachments.length}`
                      : count <= visionLimit
                        ? `图 ${count + attachments.length}`
                        : `分批看图 ${count}`}
                  </label>
                  {vision && (
                    <label
                      className={
                        allowProjectRefs ? 'consent-chip active' : 'consent-chip'
                      }
                      title="允许 AI 通过检索查阅本次范围之外的同项目分类参考图"
                    >
                      <input
                        type="checkbox"
                        aria-label="允许查阅范围外分类参考图"
                        disabled={disabled}
                        checked={allowProjectRefs}
                        onChange={(e) => setAllowProjectRefs(e.target.checked)}
                      />
                      <ScanEye size={12} /> 含参考图
                    </label>
                  )}
                </>
              ) : (
                <span
                  className="consent-chip disabled"
                  title="对话最多选择 100 张，更多请用批量视觉"
                >
                  <ImagePlus size={12} /> ≤100
                </span>
              )}
            </>
          )}
          <span className="grow" />
          {running ? (
            <button
              className="compose-send"
              aria-label="停止生成"
              onClick={onStop}
            >
              <Square fill="currentColor" size={11} />
            </button>
          ) : (
            <button
              className="compose-send"
              aria-label="发送"
              disabled={!draft.trim() || sendDisabled}
              onClick={() => onSend(draft)}
            >
              <ArrowUp size={16} />
            </button>
          )}
        </div>
      </div>
      <div className="dock-meta">
        <span className="dock-scope">
          {vision ? <ImagePlus size={12} /> : <Scan size={12} />}
          {generate
            ? '文字生成图片'
            : editImage
              ? '改图 · 保留原图'
              : scopeName + ' ' + count + ' 张'}
        </span>
        {!local && route && (
          <>
            <span className="dock-host" title={modelEndpoint}>
              {(() => {
                try {
                  return new URL(modelEndpoint).host
                } catch {
                  return modelEndpoint
                }
              })()}
            </span>
            <button
              type="button"
              className={showInfo ? 'dock-info-btn active' : 'dock-info-btn'}
              aria-label="数据范围与隐私说明"
              aria-expanded={showInfo}
              onClick={() => setShowInfo((x) => !x)}
            >
              <Info size={12} />
            </button>
          </>
        )}
        {local && (
          <button
            type="button"
            className={showInfo ? 'dock-info-btn active' : 'dock-info-btn'}
            aria-label="本机代理说明"
            aria-expanded={showInfo}
            onClick={() => setShowInfo((x) => !x)}
          >
            <Info size={12} />
          </button>
        )}
      </div>
      {showInfo && (
        <div className="dock-info">
          {local ? (
            <>
              {generate
                ? '只发送本次文字指令或已勾选的参考图。'
                : editImage
                  ? '提供去除元数据的原尺寸 PNG。'
                  : '发送标题、分类和采用状态，勾选后附带备注或缩略图（超过 ' +
                    visionLimit +
                    ' 张时按需分批查看，自动多轮完成）。'}
              使用本机 {engines[local]} CLI 账号
              {localModel ? ` · 模型 ${localModel}` : ''}
              {localEffort ? ` · 思考强度 ${localEffortLabels[localEffort]}` : ''}
              ，可能联网和计费。
            </>
          ) : route && model ? (
            <>
              发送至 <bdi>{modelEndpoint}</bdi> · <bdi>{model.model}</bdi>。
              默认可读标题、分类和采用状态，不发图片或生成提示词；备注与缩略图需逐次勾选授权。
            </>
          ) : null}
        </div>
      )}
    </div>
  )
}
