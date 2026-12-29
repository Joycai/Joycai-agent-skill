import { useEffect, useState } from 'react'
import { Check, CircleDashed, ImageOff, Minus, MoreHorizontal } from 'lucide-react'
import { type Sample, type MediaMap, type Status, labels, uncategorized } from '../shared/library'
import { previewUrl } from './browser-library'
import { Checkbox } from './components/ui'

export type ViewProps = {
  items: (Sample | undefined)[]
  loadRange?: (start: number, end: number, pinned?: number) => void
  media: MediaMap
  categories: string[]
  selected: ReadonlySet<string>
  canMutate?: boolean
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
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    setFailed(false)
  }, [url])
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
  if (url && !failed)
    return (
      <img
        className="art"
        src={url}
        loading="lazy"
        alt={s.title}
        onError={() => setFailed(true)}
      />
    )
  return (
    <span className="art missing">
      <ImageOff size={20} />
      {failed ? '加载失败' : media.has(s.path) ? '缺少原图' : '未连接原图'}
    </span>
  )
}
export const colors = [
  '#7c65f5',
  '#3b82f6',
  '#f59e0b',
  '#10b981',
  '#ec4899',
  '#84cc16',
]
export function Dot({ index }: { index: number }) {
  return (
    <i
      className="dot"
      style={{ background: colors[index % colors.length] ?? '#9ca3af' }}
    />
  )
}
export function Badge({ state }: { state: Status }) {
  const Icon =
    state === 'accepted' ? Check : state === 'rejected' ? Minus : CircleDashed
  return (
    <span className={'badge ' + state} title={labels[state]}>
      <Icon size={12} />
      {labels[state]}
    </span>
  )
}
export function SelectItem({
  s,
  p,
  variant = 'checkbox',
}: {
  s: Sample
  p: ViewProps
  variant?: 'checkbox' | 'overlay'
}) {
  const active = p.selected.has(s.path)
  if (variant === 'overlay') {
    return (
      <button
        type="button"
        className={'tick ' + (active ? 'ticked' : '')}
        aria-label={'选择 ' + s.title}
        aria-pressed={active}
        onClick={(e) => {
          e.stopPropagation()
          p.toggle(s)
        }}
      >
        {active && <Check size={13} strokeWidth={2.8} />}
      </button>
    )
  }
  return (
    <Checkbox
      aria-label={'选择 ' + s.title}
      checked={active}
      onChange={() => p.toggle(s)}
    />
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
