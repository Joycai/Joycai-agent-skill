import { Fragment, type ReactNode } from 'react'
import type {
  Artwork,
  Engine,
  LocalStatus,
  Proposal,
} from '../../../../shared/agent'
import type { Change } from '../../../../shared/library'
import type { Model, ProviderState } from '../../../../shared/providers'
import type { Snapshot } from '../../../sync'
import type { LocalCliPrefs, Turn } from '../types'
import { HoldConfirmButton } from '../../ui'
import { ArtworkPreviewCard } from './ArtworkPreviewCard'
import {
  ImagePlanCard,
  type ImagePlanExecutionTarget,
} from './ImagePlanCard'
import {
  DeleteProposalCard,
  ImportProposalCards,
  MetadataDeltas,
  ReplaceProposalCards,
} from './MetadataProposalCard'

export type ProposalCardContext = {
  turn: Turn
  index: number
  isLast: boolean
  effectiveChanges: Change[]
  snapshot: Snapshot | null
  localStatus?: LocalStatus
  defaultEngine?: Engine
  providers?: ProviderState | null
  availableImageModels?: Model[]
  localPrefs: LocalCliPrefs
  busy: boolean
  running: boolean
  expired: boolean
  previewed?: string
  onPreviewReady: (runId?: string) => void
  onCancel: () => void
  onCancelPlan?: () => void
  onExecutePlan: (target: ImagePlanExecutionTarget) => Promise<void>
}

export type ProposalCardEntry = {
  id: string
  render: (ctx: ProposalCardContext) => ReactNode
}

// Pluggable UI registry: register new proposal section renderers here
// instead of editing the timeline JSX.
const sectionRegistry: ProposalCardEntry[] = [
  {
    id: 'imports',
    render: ({ turn }) =>
      turn.imports?.length ? <ImportProposalCards turn={turn} /> : null,
  },
  {
    id: 'replacements',
    render: ({ turn, snapshot }) =>
      turn.replacements?.length ? (
        <ReplaceProposalCards turn={turn} snapshot={snapshot} />
      ) : null,
  },
  {
    id: 'metadata',
    render: ({ turn, effectiveChanges, snapshot }) =>
      effectiveChanges.length ? (
        <MetadataDeltas
          turn={{ ...turn, changes: effectiveChanges }}
          snapshot={snapshot}
        />
      ) : null,
  },
  {
    id: 'deletions',
    render: ({ turn }) =>
      turn.deletions?.length ? <DeleteProposalCard turn={turn} /> : null,
  },
]

export function registerProposalCard(entry: ProposalCardEntry) {
  const idx = sectionRegistry.findIndex((item) => item.id === entry.id)
  if (idx >= 0) sectionRegistry[idx] = entry
  else sectionRegistry.push(entry)
}

export function unregisterProposalCard(id: string) {
  const idx = sectionRegistry.findIndex((item) => item.id === id)
  if (idx >= 0) sectionRegistry.splice(idx, 1)
}

export function ProposalCardRenderer({
  turn,
  index,
  isLast,
  metaRevision,
  snapshot,
  localStatus,
  defaultEngine,
  providers,
  availableImageModels,
  localPrefs,
  busy,
  running,
  previewed,
  onPreviewReady,
  onCancel,
  onCancelPlan,
  onApprove,
  onExecutePlan,
}: {
  turn: Turn
  index: number
  isLast: boolean
  metaRevision: number
  snapshot: Snapshot | null
  localStatus?: LocalStatus
  defaultEngine?: Engine
  providers?: ProviderState | null
  availableImageModels?: Model[]
  localPrefs: LocalCliPrefs
  busy: boolean
  running: boolean
  previewed?: string
  onPreviewReady: (runId?: string) => void
  onCancel: () => void
  onCancelPlan?: () => void
  onApprove: (effectiveChanges: Change[]) => Promise<void>
  onExecutePlan: (target: ImagePlanExecutionTarget) => Promise<void>
}) {
  const delPaths = new Set((turn.deletions ?? []).map((d) => d.path))
  const effectiveChanges = delPaths.size
    ? turn.changes.filter((c) => !delPaths.has(c.path))
    : turn.changes
  const delCount = turn.deletions?.length ?? 0
  const importCount = turn.imports?.length ?? 0
  const replaceCount = turn.replacements?.length ?? 0
  const expired =
    !isLast ||
    metaRevision !== turn.rev ||
    turn.fingerprint !== snapshot?.fingerprint

  const ctx: ProposalCardContext = {
    turn,
    index,
    isLast,
    effectiveChanges,
    snapshot,
    localStatus,
    defaultEngine,
    providers,
    availableImageModels,
    localPrefs,
    busy,
    running,
    expired,
    previewed,
    onPreviewReady,
    onCancel,
    onCancelPlan,
    onExecutePlan,
  }

  const renderedSections = sectionRegistry
    .map((entry) => ({ id: entry.id, node: entry.render(ctx) }))
    .filter(
      (item) =>
        item.node !== null && item.node !== undefined && item.node !== false,
    )

  const hasProposalContent = !!(
    turn.imagePlan ||
    turn.artwork ||
    renderedSections.length
  )
  if (running && isLast) return null
  if (!hasProposalContent) return null

  const approveLabel = turn.artwork
    ? delCount
      ? `加入项目并永久删除 (${delCount})`
      : '加入项目'
    : replaceCount
      ? replaceCount > 1
        ? `确认替换 (${replaceCount})`
        : '确认替换'
      : importCount
        ? importCount > 1
          ? `确认导入 (${importCount})`
          : '确认导入'
        : delCount && effectiveChanges.length
          ? `确认应用并删除 (${effectiveChanges.length} + ${delCount})`
          : delCount
            ? `确认永久删除 (${delCount})`
            : '确认应用 (' + effectiveChanges.length + ')'

  return (
    <div className="proposal">
      {turn.proposal && !turn.result && isLast && (
        <small className="expiry">
          待确认 ·{' '}
          {new Date(turn.proposal.expires).toLocaleTimeString('zh-CN', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          })}{' '}
          前有效
        </small>
      )}
      {turn.imagePlan ? (
        <>
          <ImagePlanCard
            plan={turn.imagePlan}
            turn={turn}
            snapshot={snapshot}
            localStatus={localStatus}
            defaultEngine={defaultEngine}
            providers={providers}
            availableImageModels={availableImageModels}
            localPrefs={localPrefs}
            disabled={busy || running}
            expired={expired}
            onCancel={onCancel}
            onCancelPlan={onCancelPlan}
            onExecute={onExecutePlan}
          />
          {renderedSections.map((entry) => (
            <Fragment key={entry.id}>{entry.node}</Fragment>
          ))}
        </>
      ) : turn.artwork ? (
        <>
          {turn.proposal && !turn.result && isLast && (
            <ArtworkPreviewCard
              ready={() => onPreviewReady(turn.proposal?.runId)}
              artwork={turn.artwork}
              proposal={turn.proposal}
            />
          )}
          {renderedSections.map((entry) => (
            <Fragment key={entry.id}>{entry.node}</Fragment>
          ))}
        </>
      ) : (
        renderedSections.map((entry) => (
          <Fragment key={entry.id}>{entry.node}</Fragment>
        ))
      )}
      {turn.imagePlan ? null : turn.result ? (
        <small>{turn.result}</small>
      ) : expired ? (
        <small>提案已失效，请重新发送。</small>
      ) : (
        <div className="actions">
          <button className="btn" disabled={busy} onClick={onCancel}>
            取消
          </button>
          {delCount ? (
            <HoldConfirmButton
              disabled={
                busy || (!!turn.artwork && previewed !== turn.proposal?.runId)
              }
              holdingLabel="按住确认删除…"
              onConfirm={() => void onApprove(effectiveChanges)}
            >
              按住{approveLabel}
            </HoldConfirmButton>
          ) : (
            <button
              className="btn primary"
              disabled={
                busy || (!!turn.artwork && previewed !== turn.proposal?.runId)
              }
              onClick={() => void onApprove(effectiveChanges)}
            >
              {approveLabel}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

export type { Artwork, Proposal }
