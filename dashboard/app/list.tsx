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
export default function List(p: ViewProps) {
  const { ref, start, end, style } = useVirtualRows(p.items.length, p.loadRange)
  return (
    <div className="rows">
      <div className="row head">
        <span />
        <span>样本名称</span>
        <span>分类</span>
        <span>采用状态</span>
      </div>
      <div ref={ref} style={style} role="list">
        {Array.from(p.items.slice(start, end), (s, i) =>
          s ? (
            <div
              className={'row ' + (p.selected.has(s.path) ? 'marked' : '')}
              key={s.path}
              data-index={start + i}
              role="listitem"
              aria-posinset={start + i + 1}
              aria-setsize={p.items.length}
            >
              <SelectItem p={p} s={s} />
              <button className="file" onClick={() => p.edit(s)}>
                <Art compact sample={s} media={p.media} />
                <span>
                  <AssetCode sample={s} media={p.media} />
                  {s.title}
                  <small>{s.note || s.path}</small>
                </span>
              </button>
              <Category p={p} s={s} />
              <Badge state={s.decision} />
              <EditItem p={p} s={s} />
            </div>
          ) : (
            <div key={start + i} className="row" aria-hidden>
              <span />
              <div className="file">
                <span className="art page-placeholder" />
                <span />
              </div>
            </div>
          ),
        )}
      </div>
    </div>
  )
}
