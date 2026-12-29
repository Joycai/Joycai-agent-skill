'use client'

import { useEffect, useMemo, useState } from 'react'
import {
  CheckCircle2,
  CircleAlert,
  FolderPlus,
  Loader2,
  Settings2,
  Sparkles,
  Square,
  Wrench,
  X,
} from 'lucide-react'
import type { LocalStatus } from '../../../shared/agent'
import type { ProviderState } from '../../../shared/providers'
import { formatDuration, type AiTaskRecord } from '../../../shared/tasks'
import type {
  WorkspaceDirectorySummary,
  WorkspaceInitPlannedFile,
  WorkspaceInitReason,
  WorkspaceInitTaskResult,
} from '../../../shared/workspace-init'
import {
  buildAiIndexTargets,
  resolveSelectedAiTarget,
  withLocalCliPrefs,
  type AiIndexTarget,
} from '../../lib/ai-targets'
import type { RepairReport } from '../../sync'
import { SelectMenu } from '../ui'

export type RepairTarget = {
  repairToken?: string
  repairId?: string
  targetKey?: string
  folder?: string
  error: string
  needsInit?: boolean
  initReason?: WorkspaceInitReason
  workspaceSummary?: WorkspaceDirectorySummary
}

const FILE_ACTION_LABELS: Record<WorkspaceInitPlannedFile['action'], string> = {
  create: '创建',
  update: '更新',
  backup_and_update: '备份并更新',
  preserve: '保留',
}

export function WorkspaceRecoveryCard({
  repairTarget,
  repairReport,
  providers,
  localStatus,
  initTask,
  initTaskDetail,
  initPreviewError,
  busy,
  initStarting,
  initApplying,
  onDiagnoseRepair,
  onApplyRepair,
  onStartAiInit,
  onApplyAiInit,
  onCancelAiInit,
  onDismissAiInit,
  onRetryInitPreview,
  onTemplateInit,
  onOpenAiSettings,
  onClearRepair,
}: {
  repairTarget: RepairTarget
  repairReport: RepairReport | null
  providers: ProviderState | null
  localStatus: LocalStatus | undefined
  initTask: AiTaskRecord | null
  initTaskDetail: AiTaskRecord | null
  initPreviewError?: string
  busy: boolean
  initStarting: boolean
  initApplying: boolean
  onDiagnoseRepair: () => void
  onApplyRepair: () => void
  onStartAiInit: (target: AiIndexTarget) => void
  onApplyAiInit: (taskId: string, planDigest: string) => void
  onCancelAiInit: (taskId: string) => void
  onDismissAiInit: (taskId: string) => void
  onRetryInitPreview?: () => void
  onTemplateInit: () => void
  onOpenAiSettings: () => void
  onClearRepair: () => void
}) {
  const aiTargets = useMemo(
    () => buildAiIndexTargets(providers, localStatus),
    [providers, localStatus],
  )
  const [aiTargetId, setAiTargetId] = useState('')
  const selectedAiTarget = useMemo(
    () =>
      resolveSelectedAiTarget(
        aiTargets,
        aiTargetId,
        providers?.defaultModelId,
      ),
    [aiTargets, aiTargetId, providers?.defaultModelId],
  )

  const targetMatches =
    !initTask ||
    (repairTarget.targetKey && initTask.targetKey
      ? initTask.targetKey === repairTarget.targetKey
      : repairTarget.repairId && initTask.repairId
        ? initTask.repairId === repairTarget.repairId
        : true)
  const scopedTask = targetMatches ? initTask : null
  const running = scopedTask?.status === 'running'
  const readyForReview = scopedTask?.status === 'needs_review'
  const failed = scopedTask?.status === 'failed'
  const hasRepairCredentials = Boolean(
    repairTarget.repairId || repairTarget.repairToken,
  )
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!running) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [running])

  const previewResult =
    initTaskDetail?.kind === 'workspace_init' &&
    initTaskDetail.taskId === scopedTask?.taskId &&
    (!repairTarget.targetKey ||
      !initTaskDetail.targetKey ||
      initTaskDetail.targetKey === repairTarget.targetKey) &&
    initTaskDetail.result &&
    'preview' in initTaskDetail.result
      ? (initTaskDetail.result as WorkspaceInitTaskResult)
      : null
  const preview = previewResult?.preview

  const summary = repairTarget.workspaceSummary
  const showAiControlsForBroken =
    !repairTarget.needsInit &&
    repairReport &&
    (!repairReport.can_apply || repairReport.unfixable.length > 0)

  const disabled = busy || initStarting || initApplying

  function renderAiActionControls(primaryLabel: string, templateLabel: string) {
    return (
      <div className="recovery-ai-panel">
        <div className="recovery-ai-row">
          {aiTargets.length > 0 ? (
            <SelectMenu
              size="sm"
              align="left"
              ariaLabel="选择初始化工作区的 AI 引擎"
              disabled={disabled}
              value={selectedAiTarget?.id ?? ''}
              options={aiTargets.map((t) => ({ value: t.id, label: t.label }))}
              onChange={setAiTargetId}
            />
          ) : (
            <button
              type="button"
              className="btn sm ghost"
              disabled={disabled}
              onClick={onOpenAiSettings}
            >
              <Settings2 size={13} />
              配置 AI 模型或本机 CLI
            </button>
          )}
        </div>
        <div className="repair-actions">
          {!hasRepairCredentials && (
            <small className="repair-heading">
              未注册目录的临时修复凭证已过期，请重新选择该目录后再启动或使用模板初始化。
            </small>
          )}
          {selectedAiTarget && (
            <button
              type="button"
              className="btn primary"
              disabled={disabled || !hasRepairCredentials}
              onClick={() => onStartAiInit(withLocalCliPrefs(selectedAiTarget))}
            >
              <Sparkles size={14} />
              {initStarting ? '启动中…' : primaryLabel}
            </button>
          )}
          <button
            type="button"
            className={selectedAiTarget ? 'btn' : 'btn primary'}
            disabled={disabled || !hasRepairCredentials}
            onClick={onTemplateInit}
          >
            <FolderPlus size={14} />
            {templateLabel}
          </button>
          <button
            type="button"
            className="btn ghost"
            disabled={disabled}
            onClick={onClearRepair}
          >
            取消
          </button>
        </div>
      </div>
    )
  }

  return (
    <div
      className={
        'repair-card recovery-card' +
        (running ? ' is-running' : readyForReview ? ' is-review' : '')
      }
    >
      <div className="recovery-head">
        <strong>
          {repairTarget.needsInit ? '需要初始化工作区' : '项目校验失败'}
          {repairTarget.folder ? `：${repairTarget.folder}` : ''}
        </strong>
        {summary && (
          <span className="recovery-stats">
            {summary.imageCount} 张图片 · {summary.markdownCount} 份文档
          </span>
        )}
      </div>

      <p className="repair-error">{repairTarget.error}</p>

      {summary && (
        <div className="recovery-summary">
          {summary.missingFiles.length > 0 && (
            <div className="recovery-chip-group">
              <span className="recovery-chip-label">缺失文件</span>
              <div className="recovery-chips">
                {summary.missingFiles.map((file) => (
                  <span key={file} className="recovery-chip is-missing">
                    {file}
                  </span>
                ))}
              </div>
            </div>
          )}
          {summary.existingDirs.length > 0 && (
            <div className="recovery-chip-group">
              <span className="recovery-chip-label">已检测目录</span>
              <div className="recovery-chips">
                {summary.existingDirs.map((dir) => (
                  <span key={dir} className="recovery-chip">
                    {dir}/
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {running && scopedTask && (
        <div className="recovery-progress">
          <div className="recovery-progress-row">
            <Loader2 size={14} className="task-spin" />
            <span className="recovery-progress-stage">
              {scopedTask.progress.stage}
            </span>
            <span className="recovery-progress-time">
              {formatDuration(now - scopedTask.startedAt)}
            </span>
          </div>
          <div className="task-bar indeterminate">
            <div className="task-bar-fill" />
          </div>
          <div className="recovery-progress-foot">
            <span>
              {scopedTask.canCancel === false
                ? '正在写入工作区文件，完成后将自动打开项目'
                : '后台运行中，关闭弹窗或切换页面不会中断'}
            </span>
            <button
              type="button"
              className="btn ghost sm"
              disabled={scopedTask.canCancel === false || initApplying}
              onClick={() => onCancelAiInit(scopedTask.taskId)}
            >
              <Square size={11} fill="currentColor" />
              {scopedTask.canCancel === false ? '写入中…' : '停止'}
            </button>
          </div>
        </div>
      )}

      {!running && readyForReview && scopedTask && (
        <div className="recovery-preview">
          {!preview ? (
            <div className="recovery-progress-row">
              {initPreviewError ? (
                <>
                  <CircleAlert size={14} className="task-ic-err" />
                  <span>{initPreviewError}</span>
                  {onRetryInitPreview && (
                    <button
                      type="button"
                      className="btn ghost sm"
                      onClick={onRetryInitPreview}
                    >
                      重试
                    </button>
                  )}
                </>
              ) : (
                <>
                  <Loader2 size={14} className="task-spin" />
                  <span>正在读取初始化预览…</span>
                </>
              )}
            </div>
          ) : (
            <>
              <div className="recovery-preview-head">
                <CheckCircle2 size={15} className="task-ic-ok" />
                <span>{preview.summary}</span>
              </div>
              <div className="recovery-preview-meta">
                <span>引擎：{preview.engineLabel}</span>
                <span>项目名：{preview.title}</span>
                <span>
                  参考 {preview.referenceCount} · 任务 {preview.taskCount} · 保留{' '}
                  {preview.retainedCount}
                  {preview.categoryCount > 0
                    ? ` · 初始分类 ${preview.categoryCount}`
                    : ''}
                </span>
              </div>
              {preview.scanRoots.length > 0 && (
                <div className="recovery-chip-group">
                  <span className="recovery-chip-label">扫描目录</span>
                  <div className="recovery-chips">
                    {preview.scanRoots.map((dir) => (
                      <span key={dir} className="recovery-chip">
                        {dir}/
                      </span>
                    ))}
                  </div>
                </div>
              )}
              <small className="repair-heading">
                将执行以下文件变更（已有 .studio 文件会先备份到 .studio/backups/，原图与已有文档不会被覆盖）：
              </small>
              <ul className="repair-list recovery-file-list">
                {preview.files.map((f) => (
                  <li key={f.path} className="recovery-file-item">
                    <div className="recovery-file-top">
                      <strong>{f.path}</strong>
                      <span className={`recovery-action-badge is-${f.action}`}>
                        {FILE_ACTION_LABELS[f.action]}
                      </span>
                    </div>
                    <span>{f.description}</span>
                  </li>
                ))}
              </ul>
              {preview.notes && preview.notes.length > 0 && (
                <ul className="recovery-notes">
                  {preview.notes.map((n, idx) => (
                    <li key={idx}>{n}</li>
                  ))}
                </ul>
              )}
              <div className="repair-actions">
                <button
                  type="button"
                  className="btn primary"
                  disabled={disabled}
                  onClick={() =>
                    onApplyAiInit(scopedTask.taskId, preview.planDigest)
                  }
                >
                  <Sparkles size={14} />
                  {initApplying ? '写入并打开中…' : '确认写入并打开项目'}
                </button>
                <button
                  type="button"
                  className="btn ghost"
                  disabled={disabled}
                  onClick={() => onDismissAiInit(scopedTask.taskId)}
                >
                  <X size={13} />
                  放弃方案
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {!running && !readyForReview && failed && scopedTask && (
        <div className="recovery-failed">
          <div className="recovery-failed-row">
            <CircleAlert size={14} className="task-ic-err" />
            <span>上次 AI 初始化失败：{scopedTask.error || '未知错误'}</span>
          </div>
          {renderAiActionControls('重试 AI 初始化', '基础模板初始化')}
        </div>
      )}

      {!running && !readyForReview && !failed && repairTarget.needsInit && (
        <>
          <p className="recovery-hint">
            可调用已接入的 AI 按照 Skill 规范自动生成工作区登记表与索引（先预览、确认后再写入），或直接用基础模板快速初始化。
          </p>
          {renderAiActionControls('使用 AI 按 Skill 初始化', '基础模板初始化')}
        </>
      )}

      {!running && !readyForReview && !failed && !repairTarget.needsInit && (
        <>
          {!repairReport && (
            <div className="repair-actions">
              <button
                type="button"
                className="btn primary"
                disabled={disabled}
                onClick={onDiagnoseRepair}
              >
                <Wrench size={14} />
                诊断并查看修复方案
              </button>
              <button
                type="button"
                className="btn"
                disabled={disabled}
                onClick={onClearRepair}
              >
                取消
              </button>
            </div>
          )}
          {repairReport && (
            <>
              {repairReport.actions.length > 0 && (
                <>
                  <small className="repair-heading">
                    将执行以下修复（修改前自动备份到 .studio/backups/）：
                  </small>
                  <ul className="repair-list">
                    {repairReport.actions.map((act, i) => (
                      <li key={`${act.code}-${act.file}-${i}`}>
                        <strong>{act.summary}</strong>
                        <span>
                          {act.file} · {act.detail}
                        </span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {repairReport.unfixable.length > 0 && (
                <div className="repair-unfixable">
                  <small className="repair-heading">
                    以下问题需要手工处理或交由 AI 按 Skill 修复：
                  </small>
                  <ul className="repair-list">
                    {repairReport.unfixable.map((issue, i) => (
                      <li key={`${issue.file}-${i}`}>
                        <strong>{issue.file}</strong>
                        <span>{issue.message}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {repairReport.valid && repairReport.actions.length === 0 && (
                <p className="repair-error">
                  未发现结构异常，请尝试重新连接该目录。
                </p>
              )}
              {repairReport.can_apply && repairReport.actions.length > 0 && (
                <div className="repair-actions">
                  <button
                    type="button"
                    className="btn primary"
                    disabled={disabled}
                    onClick={onApplyRepair}
                  >
                    备份并应用修复
                  </button>
                  {!showAiControlsForBroken && (
                    <button
                      type="button"
                      className="btn"
                      disabled={disabled}
                      onClick={onClearRepair}
                    >
                      取消
                    </button>
                  )}
                </div>
              )}
              {showAiControlsForBroken && (
                <div className="recovery-fallback-divider">
                  <small className="repair-heading">
                    内置规则无法完全修复，可调用 AI 按 Skill 规范重建登记表（原文件自动备份）：
                  </small>
                  {renderAiActionControls(
                    '使用 AI 按 Skill 修复并初始化',
                    '基础模板重建配置',
                  )}
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  )
}
