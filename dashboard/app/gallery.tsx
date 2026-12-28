import { useVirtualRows } from './use-virtual-rows'
import {
  Art,
  AssetCode,
  Badge,
  Category,
  EditItem,
  SelectItem,
  ViewProps,
} from './shared'

export default function Gallery(p: ViewProps) {
  const { ref, start, end, style } = useVirtualRows(p.items.length, p.loadRange)
  return (
    <div
      ref={ref}
      style={style}
      role="list"
      className="gallery"
      data-selecting={p.selected.size > 0 || undefined}
    >
      {Array.from(p.items.slice(start, end), (s, i) =>
        s ? (
          <article
            key={s.path}
            data-index={start + i}
            role="listitem"
            aria-posinset={start + i + 1}
            aria-setsize={p.items.length}
            className={p.selected.has(s.path) ? 'chosen' : ''}
          >
            <div className="cover">
              <button
                className="picture"
                onClick={() => (p.selected.size ? p.toggle(s) : p.edit(s))}
              >
                <Art compact sample={s} media={p.media} />
              </button>
              <SelectItem p={p} s={s} variant="overlay" />
            </div>
            <div className="caption">
              <button onClick={() => p.edit(s)}>
                <AssetCode sample={s} media={p.media} />
                {s.title}
              </button>
              <EditItem p={p} s={s} />
            </div>
            <div className="subcaption">
              <Category p={p} s={s} />
              <Badge state={s.decision} />
            </div>
          </article>
        ) : (
          <article key={start + i} className="card-placeholder" aria-hidden>
            <div className="cover" />
            <div className="caption" />
            <div className="subcaption" />
          </article>
        ),
      )}
    </div>
  )
}
