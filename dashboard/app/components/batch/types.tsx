import { visionEdge, visionLimit, type Proposal } from '../../../shared/agent'
import type { BatchMode, BatchRequest, BatchSummary, BatchTarget } from '../../../shared/batch'
import type { CatalogScope } from '../../../shared/catalog'
import type { Change, Sample } from '../../../shared/library'
import type { ProviderState } from '../../../shared/providers'
import { resolveProtocolEndpoint } from '../../../shared/model-presets'
import type { Snapshot } from '../../sync'
import { Checkbox, SelectMenu } from '../ui'

export type BatchPanelProps = {
  open: boolean
  snapshot: Snapshot
  providers: ProviderState | null
  modelId?: string
  scope: Sample[]
  catalog?: CatalogScope
  selected: boolean
  settings: () => void
  busy: boolean
  approve: (key: Proposal, changes: Change[]) => Promise<boolean>
  onSelect: (ids: string[]) => void
  onMutated?: () => void
}

export type BatchControls = BatchPanelProps & {
  pending: boolean
  submit: (request: BatchRequest) => void
}

export const batchModes = {
  category: ['建议分类', '按主体归入人物、风景、动物或静物。'],
  subcategory: [
    '建议二级分类',
    '按人物、服装款式、姿态或场景等视觉特征给出简短二级分类。',
  ],
  filter: ['筛选图片', '找出逆光拍摄、人物轮廓清晰的画面。'],
  decision: [
    '建议采用状态',
    '建议采用主体清晰、构图完整的图片，其余保留待审核。',
  ],
  note: ['拟写备注', '用一句话概括主体与场景，作为新备注。'],
  describe: ['仅描述画面', '描述画面的构图、色调、光线和背景细节。'],
} satisfies Record<BatchMode, string[]>

export const batchStates = {
  running: '分析中',
  pausing: '本批结束后暂停',
  paused: '已暂停',
  failed: '分析中断',
  completed: '已完成',
  discarded: '已放弃',
}

export const batchMessage = (e: unknown) =>
  e instanceof Error ? e.message : '无法读取任务，请重试。'

export function isCurrentBatch(job: BatchSummary, snapshot: Snapshot) {
  return (
    job.id === snapshot.id &&
    job.fingerprint === snapshot.fingerprint &&
    job.revision === snapshot.meta.revision
  )
}

export function batchRoutes(providers: ProviderState | null) {
  return (providers?.models ?? []).flatMap((m) => {
    const provider = providers?.providers.find((p) => p.id === m.providerId)
    const effectiveVision =
      m.visionVerifiedAt ?? (m.supportsVision ? m.verifiedAt : null)
    if (!provider || !m.verifiedAt || !effectiveVision) return []
    const target: BatchTarget = {
      modelId: m.id,
      endpoint: resolveProtocolEndpoint(provider, m.protocol, m.model),
      model: m.model,
      verifiedAt: m.verifiedAt,
      visionVerifiedAt: effectiveVision,
    }
    return [{ name: provider.name + ' / ' + m.name, target }]
  })
}

export function BatchConsent({
  count,
  checked,
  change,
  resume,
}: {
  count: number
  checked: boolean
  change: (checked: boolean) => void
  resume?: boolean
}) {
  return (
    <div className="batch-consent">
      <label>
        <Checkbox
          aria-label={resume ? '允许继续发送缩略图' : '允许发送本次缩略图'}
          aria-describedby="batch-privacy"
          checked={checked}
          onChange={(e) => change(e.target.checked)}
        />
        允许{resume ? '继续' : '本次'}发送最多 {count} 张缩略图
      </label>
      <small id="batch-privacy">
        仅发送要求、编号和去除元数据的 JPEG（长边 ≤ {visionEdge}{' '}
        px）。图中文字可见，可能产生费用。
        {resume && '中断前未保存的批次可能重复计费。'}
      </small>
    </div>
  )
}

export function BatchSize({
  value,
  onChange,
}: {
  value: number
  onChange: (size: number) => void
}) {
  return (
    <div className="batch-field">
      <label>每批张数</label>
      <SelectMenu
        ariaLabel="每批张数"
        fullWidth
        align="right"
        value={String(value)}
        options={Array.from({ length: visionLimit }, (_, i) => ({
          value: String(i + 1),
          label: `${i + 1} 张`,
        }))}
        onChange={(next) => onChange(Number(next))}
      />
    </div>
  )
}
