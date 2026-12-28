import {
  Check,
  Minus,
  CircleDashed,
  ImageOff,
  MoreHorizontal,
  Square,
  SquareCheck,
} from 'lucide-react'
import { type Sample, type MediaMap, type Status, labels, uncategorized } from '../shared/library'
import { previewUrl } from './browser-library'

export type ViewProps = {
  items: (Sample | undefined)[]
  loadRange?: (start: number, end: number, pinned?: number) => void
  media: MediaMap
  categories: string[]
  selected: ReadonlySet<string>
  toggle: (s: Sample) => void
  edit: (s: Sample) => void
  decide: (s: Sample, d: Status) => void
}
export function Art({
  sample: s,
  media,
  compact,
}: {
  sample: Sample
  media: MediaMap
  compact?: boolean
}) {
  const original = media.get(s.path)?.url
  const url = compact && original ? previewUrl(original) : original
  if (s.tile != null)
    return (
      <span
        role="img"
        aria-label={s.title}
        className="art tile"
        style={{
          backgroundPosition: `${((s.tile % 4) * 100) / 3}% ${(Math.floor(s.tile / 4) * 100) / 3}%`,
        }}
      />
    )
  if (url) return <img className="art" src={url} loading="lazy" alt={s.title} />
  return (
    <span className="art missing">
      <ImageOff size={20} />
      {media.has(s.path) ? '缺少原图' : '未连接原图'}
    </span>
  )
}
export const colors = [
  '#9175eb',
  '#4399ea',
  '#ef9f4a',
  '#23ad94',
  '#f1769a',
  '#8c9370',
]
export function Dot({ index }: { index: number }) {
  return (
    <i
      className="dot"
      style={{ background: colors[index % colors.length] ?? '#b1b6c2' }}
    />
  )
}
export function Badge({ state }: { state: Status }) {
  const Icon =
    state === 'accepted' ? Check : state === 'rejected' ? Minus : CircleDashed
  return (
    <span className={'badge ' + state} title={labels[state]}>
      <Icon size={13} />
      {labels[state]}
    </span>
  )
}
export function SelectItem({ s, p }: { s: Sample; p: ViewProps }) {
  const active = p.selected.has(s.path)
  return (
    <button
      className={'tick ' + (active ? 'ticked' : '')}
      aria-label={'选择 ' + s.title}
      aria-pressed={active}
      onClick={() => p.toggle(s)}
    >
      {active ? <SquareCheck size={19} /> : <Square size={19} />}
    </button>
  )
}
export function EditItem({ s, p }: { s: Sample; p: ViewProps }) {
  return (
    <button
      className="icon more"
      aria-label={'编辑 ' + s.title}
      onClick={() => p.edit(s)}
    >
      <MoreHorizontal size={17} />
    </button>
  )
}
export function Category({ s, p }: { s: Sample; p: ViewProps }) {
  return (
    <span className="category">
      <Dot index={p.categories.indexOf(s.category)} />
      {s.category || uncategorized}
    </span>
  )
}
export function AssetCode({
  sample,
  media,
}: {
  sample: Sample
  media: MediaMap
}) {
  const code = media.get(sample.path)?.code
  if (!code) return null
  return (
    <span className="asset-id" title="样本编号">
      {code}
    </span>
  )
}
