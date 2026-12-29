import { useEffect, useRef, useState } from 'react'
import { Images, Play, Settings2 } from 'lucide-react'
import { batchLimit, type BatchMode, type BatchTarget } from '../../../shared/batch'
import { live } from '../../sync'
import { SelectMenu } from '../ui'
import {
  BatchConsent,
  batchMessage,
  batchModes,
  batchRoutes,
  BatchSize,
  type BatchControls,
} from './types'

export function BatchSetup({
  scope,
  catalog,
  selected,
  snapshot,
  modelId,
  providers,
  open,
  settings,
  busy,
  pending,
  submit,
}: BatchControls) {
  const [choice, setChoice] = useState(modelId)
  const [mode, setMode] = useState<BatchMode>('category')
  const [batchSize, setBatchSize] = useState(4)
  const [query, setQuery] = useState(batchModes.category[1])
  const [consent, setConsent] = useState('')
  const [resolving, setResolving] = useState(false)
  const [error, setError] = useState('')
  const active = useRef<AbortController | null>(null)
  const available = batchRoutes(providers)
  const target =
    available.find((r) => r.target.modelId === choice)?.target ??
    available[0]?.target
  const ids = catalog ? [] : scope.map((s) => s.sample_id!)
  const disclosure = JSON.stringify([
    target,
    snapshot.id,
    snapshot.fingerprint,
    snapshot.meta.revision,
    selected,
    catalog ?? ids,
    mode,
    query,
    batchSize,
  ])
  useEffect(() => {
    setConsent('')
    setError('')
    setResolving(false)
    return () => {
      active.current?.abort()
    }
  }, [disclosure, open])
  const count = catalog?.count ?? ids.length
  const valid = count > 0 && count <= batchLimit && ids.every(Boolean)
  async function start(target: BatchTarget) {
    if (
      !valid ||
      !open ||
      busy ||
      pending ||
      resolving ||
      consent !== disclosure
    )
      return
    setConsent('')
    setError('')
    const controller = new AbortController()
    active.current = controller
    setResolving(true)
    try {
      const refs = catalog
        ? await live<{ path: string; sample_id: string }[]>(
            'refs',
            {
              id: snapshot.id,
              known: snapshot.fingerprint,
              ...catalog,
            },
            controller.signal,
          )
        : null
      controller.signal.throwIfAborted()
      const samples = refs ? refs.map((r) => r.sample_id) : ids
      if (
        samples.length !== count ||
        !samples.every(Boolean) ||
        new Set(samples).size !== count
      )
        throw Error('任务范围已变化，请重新同步后再试。')
      const activeCategory = catalog?.query?.category ?? snapshot.query?.category
      const knownCategories = snapshot.meta.categories
      const knownSubcategories = snapshot.meta.subcategories
      submit({
        op: 'start',
        id: snapshot.id,
        ...target,
        sendImages: true,
        revision: snapshot.meta.revision,
        fingerprint: snapshot.fingerprint,
        scope: samples,
        query: query.trim(),
        mode,
        batchSize,
        ...(knownCategories?.length ? { knownCategories } : {}),
        ...(knownSubcategories ? { knownSubcategories } : {}),
        ...(mode === 'subcategory' &&
          activeCategory && {
            parentCategory: activeCategory,
          }),
      })
    } catch (e) {
      if (!controller.signal.aborted) setError(batchMessage(e))
    } finally {
      if (!controller.signal.aborted) setResolving(false)
    }
  }
  return (
    <div className="batch-stack">
      <div className="batch-scope">
        <Images size={18} />
        <strong>
          {selected ? '已选样本' : '当前视图'} · {count} 张
        </strong>
        {valid && <small>最多 {Math.ceil(count / batchSize)} 批</small>}
      </div>
      {!valid && (
        <small role="alert">请选择 1 至 {batchLimit} 张已同步样本。</small>
      )}
      {!target ? (
        <>
          <p>批量分析需要同时通过工具和视觉检测的模型。</p>
          <button className="btn lit" onClick={settings}>
            <Settings2 /> 配置与检测模型
          </button>
        </>
      ) : (
        <fieldset disabled={pending || resolving} className="batch-stack">
          <div className="batch-field">
            <label>视觉模型</label>
            <SelectMenu
              ariaLabel="视觉模型"
              fullWidth
              align="left"
              value={target.modelId}
              options={available.map(({ target: t, name }) => ({
                value: t.modelId,
                label: name,
              }))}
              onChange={(next) => setChoice(next)}
            />
          </div>
          <small className="batch-endpoint">
            发送至 <bdi>{target.endpoint}</bdi> · <bdi>{target.model}</bdi>
          </small>
          <div className="batch-options">
            <div className="batch-field">
              <label>任务类型</label>
              <SelectMenu
                ariaLabel="任务类型"
                fullWidth
                align="left"
                value={mode}
                options={Object.entries(batchModes).map(([key, [title]]) => ({
                  value: key,
                  label: title,
                }))}
                onChange={(next) => {
                  const value = next as BatchMode
                  if (query === batchModes[mode][1] || !query.trim())
                    setQuery(batchModes[value][1])
                  setMode(value)
                }}
              />
            </div>
            <BatchSize value={batchSize} onChange={setBatchSize} />
          </div>
          <label>
            整理要求
            <textarea
              className="ui-textarea"
              rows={3}
              maxLength={2000}
              placeholder={batchModes[mode][1]}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          {(mode === 'category' || mode === 'subcategory') && (
            <small>
              将自动附带项目已有分类作为优先参考，避免重复创建同义分类。
            </small>
          )}
          <small>
            每张图独立判断。结果缓存在本机
            SQLite。同一项目、模型配置和任务要求下，内容相同的图片可复用结果。关闭面板后仍会处理，修改需确认。
          </small>
          {valid && (
            <BatchConsent
              count={count}
              checked={consent === disclosure}
              change={(ok) => setConsent(ok ? disclosure : '')}
            />
          )}
          {error && <small role="alert">{error}</small>}
          <button
            className="btn primary"
            disabled={busy || !valid || !query.trim() || consent !== disclosure}
            onClick={() => void start(target)}
          >
            <Play />{' '}
            {resolving ? '正在核对范围…' : pending ? '正在启动…' : '开始分析'}
          </button>
        </fieldset>
      )}
    </div>
  )
}
