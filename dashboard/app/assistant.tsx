import { useEffect, useRef, useState } from 'react'
import {
  Sparkles,
  Settings2,
  Square,
  X,
  ArrowUp,
  Tags,
  ChartNoAxesColumn,
  CheckCheck,
  RotateCcw,
  Scan,
  ScanEye,
  ImagePlus,
  ListFilter,
  Images,
  ArrowRight,
  MessagesSquare,
  Layers,
} from 'lucide-react'
import BatchPanel from './batch-panel'
import { Sample, Meta, Change, propose, labels, previewUrl } from './library'

import { askAgent, live, type Snapshot } from './sync'
import type { CatalogScope } from './catalog'
import { readTargets, useAssistantRows } from './use-assistant-rows'
import type { ProviderState } from './providers'
import { resolveProtocolEndpoint } from './model-presets'
import {
  visionLimit,
  visionEdge,
  engines,
  type Engine,
  type LocalStatus,
  type Artwork,
  type LocalMode,
  type RunKey,
  type Proposal,
} from './agent'

type Turn = {
  artwork?: Artwork
  proposal?: Proposal
  source?: string
  status?: string
  tokens?: number
  error?: boolean
  user: string
  text: string
  changes: Change[]
  rev: number
  result?: string
  previous: Map<string, Sample>
  urls?: Map<string, string | undefined>
  fingerprint?: string
  matches?: string[]
  descriptions?: string[]
}
function Ribbon() {
  return (
    <svg width="68" height="68" viewBox="0 0 80 80" fill="none" aria-hidden>
      <defs>
        <linearGradient id="front" x1="0" y1="0" x2="1" y2="1">
          <stop stopColor="#c4adff" />
          <stop offset=".48" stopColor="#7442ee" />
          <stop offset="1" stopColor="#a38eff" />
        </linearGradient>
        <linearGradient id="back" x1=".8" y1="0" x2=".2" y2="1">
          <stop stopColor="#e6bdff" />
          <stop offset=".4" stopColor="#967cff" />
          <stop offset="1" stopColor="#4947ed" />
        </linearGradient>
      </defs>
      <g transform="rotate(24 40 40)" strokeWidth="11">
        <ellipse cx="40" cy="40" rx="18" ry="30" stroke="url(#front)" />
        <ellipse cx="40" cy="40" rx="30" ry="18" stroke="url(#back)" />
        <path d="M22 40a18 30 0 0 0 18 30" stroke="url(#front)" />
      </g>
    </svg>
  )
}
const tools: Record<string, string> = {
  organize: '本机代理正在整理',
  generate: '本机代理正在生成图片',
  edit: '本机代理正在修改图片',
  list_samples: '查看样本',
  get_sample: '读取样本',
  summarize: '统计样本',
  select_samples: '筛选样本',
  propose_category: '整理分类',
  propose_note: '拟定备注',
  propose_decision: '整理采用状态',
}
const visualPrompts = [
  {
    icon: Tags,
    label: '画面分类',
    prompt:
      '请按画面中的主体与场景为样本分组，提议简洁的分类，并说明判断依据。',
  },
  {
    icon: ListFilter,
    label: '筛选人物',
    prompt:
      '请筛选出画面中以人物为主体的样本，列出匹配的图片和理由，保留原有标注。',
  },
  {
    icon: Images,
    label: '同类择优',
    prompt:
      '请将主体与构图相似的图片分组，每组推荐一张主体清楚、构图完整的图片并提议采用。请说明依据，不改动其他图片。',
  },
]

function ImagePreview({
  artwork,
  proposal,
  ready,
}: {
  ready: () => void
  artwork: Artwork
  proposal: Proposal
}) {
  const [error, setError] = useState(false)
  const url =
    '/api/sync?' +
    new URLSearchParams({
      project: proposal.id,
      artwork: proposal.runId,
      thread: proposal.thread,
      digest: proposal.digest,
    })
  return (
    <div className="art-preview">
      {error ? (
        <small role="alert">预览不可用，请重新生成。</small>
      ) : (
        <>
          <a href={url} target="_blank" rel="noreferrer" title="查看大图">
            <img
              alt={artwork.mode === 'edit' ? '修改版预览' : '生成图片预览'}
              src={url}
              width={artwork.width}
              height={artwork.height}
              onLoad={ready}
              onError={() => setError(true)}
            />
          </a>
          <div className="actions">
            <small>
              {artwork.width} × {artwork.height} ·{' '}
              {Math.ceil(artwork.bytes / 1024)} KB
            </small>
            <span className="grow" />
            <a href={url} download={'framebase-' + proposal.runId + '.png'}>
              下载 PNG
            </a>
          </div>
          <small>
            加入后将保存图片和本次指令，静态页面也会展示。新样本初始为待审核，原图保留。
          </small>
        </>
      )}
    </div>
  )
}

function Matches({
  turn,
  snapshot,
  disabled,
  onSelect,
}: {
  turn: Turn
  snapshot: Snapshot | null
  disabled: boolean
  onSelect: (ids: string[]) => void
}) {
  const ids = turn.matches
  if (!ids) return null
  if (
    !snapshot ||
    snapshot.fingerprint !== turn.fingerprint ||
    snapshot.meta.revision !== turn.rev
  )
    return <small className="match-status">项目已变化，请重新筛选。</small>
  if (!ids.length)
    return <small className="match-status">没有匹配的样本。</small>
  const samples = [...turn.previous.values()].filter(
    (s) => s.sample_id && ids.includes(s.sample_id),
  )
  return (
    <div className="matches">
      {samples.map((s) => {
        const url = turn.urls?.get(s.path)
        return (
          <div key={s.path} className="match">
            {url && (
              <img
                src={previewUrl(url)}
                alt=""
                width="42"
                height="42"
                loading="lazy"
              />
            )}
            <span title={s.path}>
              <bdi>{s.title || s.path}</bdi>
            </span>
          </div>
        )
      })}
      <button
        className="btn lit"
        disabled={disabled}
        onClick={() => onSelect(ids)}
      >
        <CheckCheck />
        选中匹配的 {ids.length} 张
      </button>
    </div>
  )
}
function reject(key: RunKey) {
  return live('cancelRun', { key }).catch(() => null)
}
function Deltas({ turn, snapshot }: { turn: Turn; snapshot: Snapshot | null }) {
  const [page, setPage] = useState(0)
  const size = 20
  const changes = turn.changes.slice(page * size, (page + 1) * size)
  const paths = changes.map((c) => c.path).filter((p) => !turn.previous.has(p))
  const details = useAssistantRows(
    snapshot,
    paths.length && snapshot?.fingerprint === turn.fingerprint
      ? { paths }
      : undefined,
  )
  const pages = Math.ceil(turn.changes.length / size)
  return (
    <>
      {pages > 1 && (
        <div className="actions">
          <button
            className="btn"
            disabled={!page}
            onClick={() => setPage(page - 1)}
          >
            上一页
          </button>
          {page + 1} / {pages}
          <button
            className="btn"
            disabled={page + 1 === pages}
            onClick={() => setPage(page + 1)}
          >
            下一页
          </button>
        </div>
      )}
      {details.loading ? (
        <small role="status">正在读取差异…</small>
      ) : details.error ? (
        <small role="alert">
          {details.error}{' '}
          <button className="retry" onClick={details.retry}>
            重试
          </button>
        </small>
      ) : (
        changes.map(({ path, patch }) => {
          const old =
            turn.previous.get(path) ??
            details.data?.samples.find((s) => s.path === path)
          return (
            <div className="change-set" key={path}>
              {old && <strong>{old.title}</strong>}
              <small>{path}</small>
              {(['category', 'decision', 'note'] as const).map((field) => {
                const value = patch[field]
                if (value === undefined) return null
                const display = (s: string) =>
                  field === 'decision'
                    ? labels[s as Sample['decision']]
                    : s || (field === 'category' ? '未分类' : '无备注')
                return (
                  <div key={field} className="delta">
                    <small>
                      {
                        { category: '分类', decision: '采用', note: '备注' }[
                          field
                        ]
                      }
                    </small>
                    {old && (
                      <>
                        <span>{display(old[field])}</span>
                        <ArrowRight size={13} />
                      </>
                    )}
                    <b>{display(value)}</b>
                  </div>
                )
              })}
            </div>
          )
        })
      )}
    </>
  )
}

export default function Assistant({
  open,
  onSelect,
  meta,
  scope,
  catalog,
  selected,
  close,
  save,
  busy,
  providers,
  snapshot,
  settings,
  approve,
}: {
  open: boolean
  onSelect: (ids: string[]) => void
  meta: Meta
  scope: Sample[]
  catalog?: CatalogScope
  selected: boolean
  close: () => void
  busy: boolean
  save: (changes: Change[]) => Promise<boolean>
  snapshot: Snapshot | null
  providers: ProviderState | null
  settings: () => void
  approve: (key: Proposal, changes: Change[]) => Promise<boolean>
}) {
  const [turns, setTurns] = useState<Turn[]>([])
  const [previewed, setPreviewed] = useState<string>()
  const [draft, setDraft] = useState('')
  const [choice, setChoice] = useState<string>()
  const [localStatus, setLocalStatus] = useState<LocalStatus>()
  const [localMode, setLocalMode] = useState<LocalMode>('organize')
  const [authorization, setAuthorization] = useState('')
  useEffect(() => {
    if (!open || !snapshot?.initialized) return
    const controller = new AbortController()
    live<LocalStatus>('localStatus', {}, controller.signal)
      .then(setLocalStatus)
      .catch(() => {
        if (!controller.signal.aborted) setLocalStatus({})
      })
    return () => controller.abort()
  }, [open, snapshot?.initialized])
  const local: Engine | undefined = snapshot?.initialized
    ? choice === 'local:codex'
      ? 'codex'
      : choice === 'local:agy'
        ? 'agy'
        : undefined
    : undefined
  const stamp = local && localStatus?.[local]
  const generate = !!local && localMode === 'generate'
  const editImage = !!local && localMode === 'edit'
  const media = generate || editImage
  const [consent, setConsent] = useState('')
  const [visionConsent, setVisionConsent] = useState('')
  const [running, setRunning] = useState(false)
  const [batch, setBatch] = useState(false)
  const thread = useRef('')
  const active = useRef<{ key?: RunKey; controller: AbortController } | null>(
    null,
  )
  const end = useRef<HTMLDivElement>(null)
  const editor = useRef<HTMLTextAreaElement>(null)
  const available = providers?.models.filter((m) => m.verifiedAt) ?? []
  const model = snapshot?.initialized
    ? available.find((m) => m.id === (choice ?? providers?.defaultModelId))
    : undefined
  const provider = providers?.providers.find((p) => p.id === model?.providerId)
  const route = model && provider
  const count = generate ? 0 : (catalog?.count ?? scope.length)
  const modelEndpoint =
    provider && model
      ? resolveProtocolEndpoint(provider, model.protocol, model.model)
      : ''
  const effectiveVision = model
    ? (model.visionVerifiedAt ?? (model.supportsVision ? model.verifiedAt : null))
    : null
  // Large selections can only run in the batch panel. Never stringify
  // thousands of paths while the user types in the conversation composer.
  const disclosure =
    local && stamp && count <= 100
      ? JSON.stringify([
          local,
          stamp,
          localMode,
          snapshot?.id,
          snapshot?.fingerprint,
          generate ? null : (catalog ?? scope.map((s) => s.sample_id)),
        ])
      : route && count <= 100
        ? JSON.stringify([
            model.id,
            model.verifiedAt,
            effectiveVision,
            model.model,
            provider.routeId,
            modelEndpoint,
            snapshot?.id,
            snapshot?.fingerprint,
            meta.revision,
            selected,
            catalog ?? scope.map((s) => s.sample_id),
          ])
        : ''
  const notes = !media && !!disclosure && disclosure === consent
  const vision =
    !media &&
    (!!local || !!effectiveVision) &&
    disclosure === visionConsent &&
    !!disclosure &&
    count > 0 &&
    count <= visionLimit
  const scopeName = selected ? '已选样本' : '当前视图'
  const targets = useAssistantRows(
    snapshot,
    open && !batch && (vision || (editImage && selected && count === 1))
      ? catalog
      : undefined,
  )
  const preview =
    vision && !turns.length
      ? (targets.data?.samples ?? (catalog ? [] : scope)).map((sample) => ({
          sample,
          url: (targets.data?.inventory ?? snapshot?.inventory)?.find(
            (item) => item.path === sample.path,
          )?.url,
        }))
      : []
  const disabled =
    busy ||
    running ||
    (!generate && !count) ||
    (!!(local || route) && count > 100) ||
    (editImage && (!selected || count !== 1))
  const permission = JSON.stringify([disclosure, vision, notes])
  const sendDisabled =
    disabled ||
    !!((vision || editImage) && catalog && !targets.data) ||
    !!(local && (!stamp || authorization !== permission))
  const last = turns.at(-1)
  const pending = last?.proposal && !last.result ? last.proposal : undefined
  const reviewingImage = !!(pending && last?.artwork)
  // Returning to an earlier selection must not restore a previous consent.
  useEffect(() => {
    setConsent('')
    setVisionConsent('')
  }, [disclosure, open, batch])
  useEffect(() => setAuthorization(''), [permission, open, batch])
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' })
  }, [turns, previewed, open, batch])
  function stop() {
    const a = active.current
    if (!a) return
    active.current = null
    a.controller.abort()
    if (a.key) void reject(a.key)
  }
  useEffect(() => {
    const cleanup = () => stop()
    window.addEventListener('pagehide', cleanup)
    return () => {
      window.removeEventListener('pagehide', cleanup)
      stop()
    }
  }, [])
  useEffect(() => {
    if (!pending) return
    function expire() {
      stop()
      update({ result: '提案已失效，请重新发送。' })
    }
    if (
      last?.rev !== meta.revision ||
      last.fingerprint !== snapshot?.fingerprint
    )
      return expire()
    const timer = setTimeout(expire, Math.max(0, pending.expires - Date.now()))
    return () => clearTimeout(timer)
  }, [
    pending,
    meta.revision,
    last?.rev,
    last?.fingerprint,
    snapshot?.fingerprint,
  ])
  function update(patch: Partial<Turn>) {
    setTurns((t) =>
      t.map((turn, i) => (i === t.length - 1 ? { ...turn, ...patch } : turn)),
    )
  }
  function clear() {
    stop()
    setTurns([])
    setConsent('')
    setVisionConsent('')
    setAuthorization('')
    thread.current = ''
  }
  function suggest(text: string) {
    if (!local) return void send(text)
    setDraft(text)
    editor.current?.focus()
  }
  async function send(input: string) {
    const query = input.trim()
    if (!query || sendDisabled) return
    stop()
    const base = {
      user: query,
      rev: meta.revision,
      fingerprint: snapshot?.fingerprint,
      previous: new Map((catalog ? [] : scope).map((s) => [s.path, s])),
    }
    setDraft('')
    if ((!local && (!model || !provider)) || !snapshot) {
      if (catalog && snapshot) {
        const controller = new AbortController()
        active.current = { controller }
        setRunning(true)
        setTurns((t) => [
          ...t,
          { ...base, text: '', status: '正在整理…', changes: [] },
        ])
        try {
          const { text, changes, previous } = await live<{
            text: string
            changes: Change[]
            previous: Sample[]
          }>(
            'propose',
            {
              id: snapshot.id,
              known: snapshot.fingerprint,
              ...catalog,
              instruction: query,
            },
            controller.signal,
          )
          controller.signal.throwIfAborted()
          update({
            status: '',
            text,
            changes,
            previous: new Map(previous.map((s) => [s.path, s])),
          })
        } catch (e) {
          update({
            status: '',
            error: true,
            text: controller.signal.aborted
              ? '已停止，未应用修改。'
              : e instanceof Error
                ? e.message
                : '无法读取样本。',
          })
        } finally {
          active.current = null
          setRunning(false)
        }
        return
      }
      setTurns((t) => [
        ...t,
        { ...base, ...propose(query, scope, meta.categories) },
      ])
      return
    }
    setAuthorization('')
    thread.current ||= crypto.randomUUID()
    const key = {
      id: snapshot.id,
      thread: thread.current,
      runId: crypto.randomUUID(),
    }
    const controller = new AbortController()
    active.current = { key, controller }
    setRunning(true)
    setConsent('')
    setVisionConsent('')
    setTurns((t) => [
      ...t,
      {
        ...base,
        text: '',
        changes: [],
        status: '连接中…',
        source: local
          ? engines[local] +
            ' · ' +
            (generate
              ? '生成图片'
              : editImage
                ? '修改图片'
                : count +
                  ' 张' +
                  (vision ? ' · 附缩略图' : '') +
                  (notes ? ' · 含备注' : ''))
          : provider!.name +
            ' · ' +
            model!.name +
            ' · ' +
            count +
            ' 张' +
            (vision ? ' · 视觉分析' : '') +
            (notes ? ' · 含备注' : ''),
      },
    ])
    let text = ''
    let artwork: Artwork | undefined
    let proposal: Proposal | undefined
    let changes: Change[] = []
    let matches: string[] | undefined
    let descriptions: string[] | undefined
    let step = ''
    try {
      const resolved =
        !generate && catalog
          ? (targets.data ??
            (await readTargets(snapshot, catalog, controller.signal)))
          : undefined
      controller.signal.throwIfAborted()
      const samples = generate ? [] : (resolved?.samples ?? scope)
      update({
        previous: new Map(samples.map((s) => [s.path, s])),
        urls: new Map(
          (resolved?.inventory ?? snapshot.inventory).map((item) => [
            item.path,
            item.url,
          ]),
        ),
      })
      await askAgent(
        {
          ...key,
          ...(local
            ? {
                local: {
                  engine: local,
                  stamp: stamp!,
                  mode: localMode,
                  authorized: true as const,
                },
                sendImages: vision || editImage,
              }
            : {
                modelId: model!.id,
                model: model!.model,
                endpoint: modelEndpoint,
                verifiedAt: model!.verifiedAt!,
                ...(vision && {
                  sendImages: true,
                  visionVerifiedAt: effectiveVision!,
                }),
              }),
          revision: meta.revision,
          fingerprint: snapshot.fingerprint,
          query,
          scope: samples.map((s) => s.sample_id!),
          notes,
        },
        controller.signal,
        (event) => {
          if (controller.signal.aborted) return
          switch (event.type) {
            case 'vision':
              update({
                status:
                  event.stage === 'prepare'
                    ? '正在本机准备 ' + event.count + ' 张缩略图…'
                    : '正在分析 ' + event.count + ' 张图片…',
              })
              break
            case 'observations':
              descriptions = event.descriptions
              break
            case 'matches':
              matches = event.ids
              break
            case 'round':
              text = ''
              update({
                text,
                status: step ? step + ' · 正在处理…' : '正在思考…',
              })
              break
            case 'text':
              text += event.text
              update({ text, status: '' })
              break
            case 'tool':
              step = tools[event.name] ?? event.name
              update({ status: step + '…' })
              break
            case 'usage':
              update({ tokens: event.usage.total_tokens })
              break
            case 'proposal':
              artwork = event.artwork
              proposal = event.proposal
              changes = event.changes
              break
          }
        },
      )
      controller.signal.throwIfAborted()
      update({ status: '', proposal, artwork, changes, matches, descriptions })
      if (!proposal) active.current = null
    } catch (e) {
      const cancelled = controller.signal.aborted
      stop()
      update({
        status: '',
        text: cancelled
          ? '已停止，未应用修改。'
          : e instanceof Error
            ? e.message
            : '请求未完成。',
        error: true,
      })
    } finally {
      setRunning(false)
    }
  }
  return (
    <aside className="assistant">
      <div className="actions chat-title">
        <Sparkles size={18} />
        <strong>AI 助手</strong>
        <span className="demo" hidden={batch}>
          {local
            ? engines[local]
            : vision
              ? '视觉分析'
              : route
                ? '已验证'
                : '本地规则'}
        </span>
        <span className="grow" />
        <button
          className="icon"
          aria-label="配置供应商与模型"
          title="供应商与模型"
          onClick={settings}
        >
          <Settings2 size={16} />
        </button>
        {!batch && turns.length > 0 && (
          <button
            className="icon"
            aria-label="新对话"
            title="新对话"
            disabled={busy || running || reviewingImage}
            onClick={clear}
          >
            <RotateCcw size={16} />
          </button>
        )}
        <button className="icon" aria-label="关闭助手" onClick={close}>
          <X size={17} />
        </button>
      </div>
      {snapshot?.initialized && (
        <div className="assistant-modes" role="group" aria-label="助手模式">
          <button aria-pressed={!batch} onClick={() => setBatch(false)}>
            <MessagesSquare size={15} /> 对话
          </button>
          <button
            disabled={running}
            aria-pressed={batch}
            onClick={() => setBatch(true)}
          >
            <Layers size={15} /> 批量视觉
          </button>
        </div>
      )}
      {snapshot?.initialized && batch && (
        <BatchPanel
          open={open}
          snapshot={snapshot}
          providers={providers}
          modelId={model?.id}
          scope={scope}
          catalog={catalog}
          selected={selected}
          settings={settings}
          busy={busy}
          approve={approve}
          onSelect={onSelect}
        />
      )}
      <div className="conversation" hidden={batch} aria-live="polite">
        {!turns.length ? (
          <div className="welcome">
            <Ribbon />
            {media ? (
              <>
                <h2>{generate ? '想生成什么画面？' : '想修改哪张图片？'}</h2>
                <p>
                  {generate
                    ? '描述主体、构图与风格，无需选择样本。'
                    : '在画廊中勾选一张图片，说明想修改和保留的细节。'}
                  <br />
                  先看预览，再决定是否加入项目。
                </p>
                <div className="suggestions">
                  <button
                    onClick={() => {
                      setDraft(
                        generate
                          ? '生成一幅清晨山谷的横幅插画，薄雾、冷色调、柔和侧光。'
                          : '保持主体和构图不变，将背景改为黄昏的海滩，匹配光影。',
                      )
                      editor.current?.focus()
                    }}
                  >
                    <ImagePlus />
                    {generate ? '试试山谷晨雾' : '试试替换背景'}
                    <ArrowRight />
                  </button>
                </div>
              </>
            ) : vision ? (
              <>
                <h2>想从画面中找什么？</h2>
                <p>
                  可以描述主体、构图或色调。
                  <br />
                  发送前可编辑下方的示例问题。
                </p>
                <div className="vision-preview" aria-label="本次将发送的图片">
                  {preview.map(({ sample, url }) =>
                    url ? (
                      <img
                        key={sample.path}
                        src={previewUrl(url)}
                        alt={sample.title}
                        title={sample.title}
                      />
                    ) : (
                      <small key={sample.path}>缺图</small>
                    ),
                  )}
                </div>
              </>
            ) : (
              <>
                <h2>想怎么整理样本？</h2>
                <p>
                  我可以帮你梳理分类、统计采用情况，
                  <br />
                  也能批量修改样本信息。
                </p>
                <div className="suggestions">
                  <button
                    disabled={disabled}
                    onClick={() => suggest('整理未分类样本')}
                  >
                    <Tags />
                    整理未分类样本
                    <ArrowRight />
                  </button>
                  <button
                    disabled={disabled}
                    onClick={() => suggest('统计样本采用情况')}
                  >
                    <ChartNoAxesColumn />
                    统计样本采用情况
                    <ArrowRight />
                  </button>
                  <button
                    disabled={disabled}
                    onClick={() =>
                      suggest(
                        '将' +
                          (selected ? '所选' : '当前范围的') +
                          '样本标为已采用',
                      )
                    }
                  >
                    <CheckCheck />
                    {selected ? '采用选中样本' : '采用当前范围的样本'}
                    <ArrowRight />
                  </button>
                </div>
              </>
            )}
          </div>
        ) : (
          turns.map((turn, i) => (
            <div key={i} className="turn">
              <div className="user">{turn.user}</div>
              {turn.source && (
                <small className="run-label">
                  {turn.source}
                  {turn.tokens ? ' · ' + turn.tokens + ' tokens' : ''}
                </small>
              )}
              <p>
                <Sparkles size={15} />
                <span className="answer">{turn.status || turn.text}</span>
              </p>
              {turn.error && (
                <button
                  className="retry"
                  disabled={running}
                  onClick={() => setDraft(turn.user)}
                >
                  放回输入框
                </button>
              )}
              {turn.descriptions && (
                <details className="observations">
                  <summary>逐图观察 · {turn.descriptions.length} 张</summary>
                  {[...turn.previous.values()].map((s, index) => {
                    const url =
                      snapshot?.fingerprint === turn.fingerprint
                        ? turn.urls?.get(s.path)
                        : undefined
                    return (
                      <div className="match" key={s.path}>
                        {url && (
                          <img
                            src={previewUrl(url)}
                            alt=""
                            width="54"
                            height="54"
                            loading="lazy"
                          />
                        )}
                        <div>
                          <strong>
                            {index + 1}. <bdi>{s.title || s.path}</bdi>
                          </strong>
                          <div dir="auto">{turn.descriptions?.[index]}</div>
                        </div>
                      </div>
                    )
                  })}
                </details>
              )}
              {turn.matches && (
                <Matches
                  turn={turn}
                  snapshot={snapshot}
                  disabled={running || busy}
                  onSelect={onSelect}
                />
              )}
              {(!!turn.changes.length || !!turn.artwork) && (
                <div className="proposal">
                  {turn.proposal && !turn.result && i === turns.length - 1 && (
                    <small className="expiry">
                      待确认 ·{' '}
                      {new Date(turn.proposal.expires).toLocaleTimeString(
                        'zh-CN',
                        {
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        },
                      )}{' '}
                      前有效
                    </small>
                  )}
                  {turn.artwork ? (
                    turn.proposal &&
                    !turn.result &&
                    i === turns.length - 1 && (
                      <ImagePreview
                        ready={() => setPreviewed(turn.proposal?.runId)}
                        artwork={turn.artwork}
                        proposal={turn.proposal}
                      />
                    )
                  ) : (
                    <Deltas turn={turn} snapshot={snapshot} />
                  )}
                  {turn.result ? (
                    <small>{turn.result}</small>
                  ) : i !== turns.length - 1 ||
                    meta.revision !== turn.rev ||
                    turn.fingerprint !== snapshot?.fingerprint ? (
                    <small>提案已失效，请重新发送。</small>
                  ) : (
                    <div className="actions">
                      <button
                        className="btn"
                        disabled={busy}
                        onClick={() => {
                          stop()
                          update({ result: '已取消' })
                        }}
                      >
                        取消
                      </button>
                      <button
                        className="btn primary"
                        disabled={
                          busy ||
                          (!!turn.artwork && previewed !== turn.proposal?.runId)
                        }
                        onClick={async () => {
                          const ok = turn.proposal
                            ? await approve(turn.proposal, turn.changes)
                            : await save(turn.changes)
                          if (ok) {
                            active.current = null
                            update({
                              result: turn.artwork
                                ? '已作为新样本加入项目'
                                : '已保存修改',
                            })
                          } else if (turn.proposal) {
                            stop()
                            update({ result: '请重新载入并核对保存状态。' })
                          }
                        }}
                      >
                        {turn.artwork
                          ? '加入项目'
                          : '确认应用 (' + turn.changes.length + ')'}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          ))
        )}
        <div ref={end} />
      </div>
      <div className="agent-route" hidden={batch || reviewingImage}>
        {snapshot?.initialized ? (
          <select
            aria-label="助手模型"
            value={local ? 'local:' + local : (model?.id ?? '')}
            disabled={running || busy}
            onChange={(e) => {
              clear()
              setLocalMode('organize')
              setChoice(e.target.value)
            }}
          >
            <option value="">本地规则 · 不联网</option>
            <optgroup label="本机代理">
              {(Object.keys(engines) as Engine[]).map((k) => (
                <option key={k} value={'local:' + k}>
                  {engines[k]} · 本机 CLI
                  {localStatus && !localStatus[k] ? '（未找到）' : ''}
                </option>
              ))}
            </optgroup>
            {available.map((m) => (
              <option key={m.id} value={m.id}>
                {providers?.providers.find((p) => p.id === m.providerId)?.name}{' '}
                / {m.name}
              </option>
            ))}
          </select>
        ) : (
          <button onClick={settings}>
            <Settings2 size={14} />
            {available.length ? '管理供应商与模型' : '配置供应商与模型'}
          </button>
        )}
        {local ? (
          <div className="disclosure">
            <div className="local-modes" role="group" aria-label="本机代理任务">
              {(['organize', 'generate', 'edit'] as const).map((m, i) => (
                <button
                  key={m}
                  aria-pressed={localMode === m}
                  disabled={busy || running}
                  onClick={() => {
                    if (m !== localMode) {
                      clear()
                      setLocalMode(m)
                    }
                  }}
                >
                  {['整理', '生成图片', '修改图片'][i]}
                </button>
              ))}
            </div>
            {!stamp ? (
              <small role="status">
                {localStatus
                  ? '未找到 ' +
                    engines[local] +
                    '。请在本机安装并登录，再重新打开助手。'
                  : '正在检查本机 CLI…'}
              </small>
            ) : editImage && (!selected || count !== 1) ? (
              <small>请先在画廊中勾选一张要修改的图片。</small>
            ) : count > 100 ? (
              <small>请将整理范围缩小至 100 张以内。</small>
            ) : (
              <>
                {editImage && targets.data && (
                  <div className="match">
                    {targets.data.inventory[0]?.url && (
                      <img
                        src={previewUrl(targets.data.inventory[0].url)}
                        alt=""
                        height="42"
                        width="42"
                      />
                    )}
                    <bdi>{targets.data.samples[0]?.title}</bdi>
                  </div>
                )}
                <small>
                  {generate
                    ? '只发送本次文字指令。'
                    : editImage
                      ? '提供去除元数据的原尺寸 PNG。'
                      : '发送标题、分类和采用状态。'}
                  使用本机 CLI 账号，可能联网和计费。
                </small>
                {!media && (
                  <>
                    <label>
                      <input
                        type="checkbox"
                        disabled={running}
                        checked={notes}
                        onChange={(e) =>
                          setConsent(e.target.checked ? disclosure : '')
                        }
                      />
                      本次附带备注
                    </label>
                    {count > 0 && count <= visionLimit && (
                      <label>
                        <input
                          type="checkbox"
                          disabled={running}
                          checked={vision}
                          onChange={(e) =>
                            setVisionConsent(e.target.checked ? disclosure : '')
                          }
                        />
                        本次附带 {count} 张缩略图（≤ {visionEdge} px）
                      </label>
                    )}
                  </>
                )}
                {(editImage || vision) && targets.error && (
                  <small role="alert">
                    {targets.error}{' '}
                    <button onClick={targets.retry}>重试</button>
                  </small>
                )}
                <label className="vision-label">
                  <input
                    type="checkbox"
                    disabled={disabled}
                    checked={authorization === permission}
                    onChange={(e) =>
                      setAuthorization(e.target.checked ? permission : '')
                    }
                  />
                  本次允许 {engines[local]}{' '}
                  {generate
                    ? '生成图片'
                    : editImage
                      ? '读取原图并改图'
                      : '处理上述数据'}
                </label>
              </>
            )}
          </div>
        ) : route ? (
          <div className="disclosure">
            <span title={modelEndpoint}>
              发送至{' '}
              <bdi>
                {vision ? modelEndpoint : new URL(modelEndpoint).host}
              </bdi>{' '}
              · <bdi>{model.model}</bdi>
            </span>
            {count > 100 ? (
              <small>对话最多选择 100 张。更多图片请切换至「批量视觉」。</small>
            ) : (
              <>
                <small>
                  可读取标题、分类和采用状态。
                  {vision ? '不发生成提示词。' : '默认不发图片或提示词。'}
                </small>
                <label>
                  <input
                    type="checkbox"
                    disabled={running}
                    checked={notes}
                    onChange={(e) =>
                      setConsent(e.target.checked ? disclosure : '')
                    }
                  />
                  本次允许读取范围内的备注
                </label>
                {!effectiveVision ? (
                  <button
                    className="vision-setup"
                    disabled={running}
                    onClick={settings}
                  >
                    <ScanEye size={15} /> 去设置检测视觉
                  </button>
                ) : count > visionLimit ? (
                  <small className="vision-limit">
                    对话看图最多 {visionLimit} 张，更多请使用「批量视觉」。
                  </small>
                ) : (
                  <>
                    <label className="vision-label">
                      <input
                        type="checkbox"
                        aria-label="本次允许发送缩略图"
                        aria-describedby="vision-privacy"
                        disabled={disabled}
                        checked={vision}
                        onChange={(e) =>
                          setVisionConsent(e.target.checked ? disclosure : '')
                        }
                      />
                      本次允许发送{scopeName}的 {count} 张缩略图
                    </label>
                    {vision && targets.loading && (
                      <small role="status">正在加载所选样本…</small>
                    )}
                    {vision && targets.error && (
                      <small role="alert">
                        {targets.error}{' '}
                        <button className="retry" onClick={targets.retry}>
                          重试
                        </button>
                      </small>
                    )}
                    <small id="vision-privacy">
                      JPEG 长边 ≤ {visionEdge}{' '}
                      px，已移除元数据。图中文字可见，视觉分析可能额外收费。
                    </small>
                    {vision && (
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
                            <Icon size={14} />
                            {label}
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        ) : available.length > 0 && !snapshot?.initialized ? (
          <small>连接本机项目并启用同步后可使用模型。</small>
        ) : null}
      </div>
      <div
        className={vision ? 'compose visual' : 'compose'}
        hidden={batch || reviewingImage}
      >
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
              void send(draft)
            }
          }}
        />
        <div className="actions">
          {vision ? <ImagePlus size={15} /> : <Scan size={15} />}
          {generate
            ? '文字生成图片'
            : editImage
              ? '修改图片 · 保留原图'
              : scopeName +
                ' · ' +
                count +
                ' 张' +
                (vision ? ' · 附缩略图' : '')}
          <span className="grow" />
          {running ? (
            <button aria-label="停止生成" onClick={stop}>
              <Square fill="currentColor" size={12} />
            </button>
          ) : (
            <button
              aria-label="发送"
              disabled={!draft.trim() || sendDisabled}
              onClick={() => send(draft)}
            >
              <ArrowUp size={18} />
            </button>
          )}
        </div>
      </div>
    </aside>
  )
}
