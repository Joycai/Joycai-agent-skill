import { useEffect, useRef, useState } from 'react'
import {
  Sparkles,
  Settings2,
  Square,
  X,
  ArrowUp,
  Info,
  StickyNote,
  Tags,
  ChartNoAxesColumn,
  CheckCheck,
  RotateCcw,
  Scan,
  ScanEye,
  ImagePlus,
  ArrowRight,
  MessagesSquare,
  Layers,
  RefreshCw,
  Paperclip,
} from 'lucide-react'
import './assistant-ext.css'
import BatchPanel from './batch-panel'
import { Sample, Meta, Change, propose } from '../shared/library'
import { previewUrl } from './browser-library'

import { askAgent, live, uploadAttachment, type Snapshot } from './sync'
import type { CatalogScope } from '../shared/catalog'
import { readTargets, useAssistantRows } from './use-assistant-rows'
import type { ProviderState } from '../shared/providers'
import { resolveProtocolEndpoint } from '../shared/model-presets'
import { visionLimit, visionEdge, engines, engineEfforts, localEffortLabels, localModelPattern, type Engine, type LocalEffort, type LocalModelOption, type LocalStatus, type Artwork, type LocalMode, type RunKey, type Proposal, type Deletion, type AttachmentRef, type ImagePlan, type ImportProposal, type ReplaceProposal } from '../shared/agent'
import { AttachmentStrip } from './components/assistant/AttachmentStrip'
import { ModelMenu } from './components/assistant/ModelPicker'
import { ProposalCardRenderer } from './components/assistant/proposals/ProposalCardRenderer'
import { Matches, Ribbon, TurnHeader } from './components/assistant/TurnTimeline'
import { SegmentedControl, SelectMenu } from './components/ui'
import {
  ALLOWED_IMAGE_TYPES,
  CUSTOM_MODEL_VALUE,
  LOCAL_CLI_PREFS_KEY,
  readLocalCliPrefs,
  rejectRun,
  toolLabels,
  visualPrompts,
  type LocalCliPrefs,
  type Turn,
} from './components/assistant/types'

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
  localStatus: sharedLocalStatus,
  localStatusManaged = false,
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
  localStatus?: LocalStatus
  localStatusManaged?: boolean
}) {
  const [turns, setTurns] = useState<Turn[]>([])
  const [previewed, setPreviewed] = useState<string>()
  const [draft, setDraft] = useState('')
  const [choice, setChoice] = useState<string>()
  const [ownLocalStatus, setLocalStatus] = useState<LocalStatus>()
  const localStatus = sharedLocalStatus ?? ownLocalStatus
  const [localMode, setLocalMode] = useState<LocalMode>('organize')
  const [localPrefs, setLocalPrefs] = useState<LocalCliPrefs>({
    models: {},
    efforts: {},
  })
  const prefsLoaded = useRef(false)
  const [localModels, setLocalModels] = useState<
    Partial<Record<Engine, LocalModelOption[]>>
  >({})
  const loadedModelsKey = useRef<Partial<Record<Engine, string>>>({})
  const [localModelsLoading, setLocalModelsLoading] = useState(false)
  const [localModelsError, setLocalModelsError] = useState('')
  const [localModelsReload, setLocalModelsReload] = useState<
    Record<Engine, number>
  >({ codex: 0, agy: 0 })
  const [customModelOpen, setCustomModelOpen] = useState<
    Partial<Record<Engine, boolean>>
  >({})
  const [authorization, setAuthorization] = useState('')
  useEffect(() => {
    setLocalPrefs(readLocalCliPrefs())
    prefsLoaded.current = true
  }, [])
  useEffect(() => {
    if (!prefsLoaded.current) return
    try {
      localStorage.setItem(LOCAL_CLI_PREFS_KEY, JSON.stringify(localPrefs))
    } catch {
      /* Ignore storage quota or private mode errors. */
    }
  }, [localPrefs])
  useEffect(() => {
    if (localStatusManaged || sharedLocalStatus !== undefined || !open || !snapshot?.initialized) return
    let active = true
    live<LocalStatus>('localStatus', {})
      .then((res) => {
        if (active) setLocalStatus(res)
      })
      .catch(() => {
        if (active) setLocalStatus({})
      })
    return () => {
      active = false
    }
  }, [localStatusManaged, sharedLocalStatus, open, snapshot?.initialized])
  const local: Engine | undefined = snapshot?.initialized
    ? choice === 'local:codex'
      ? 'codex'
      : choice === 'local:agy'
        ? 'agy'
        : undefined
    : undefined
  const stamp = local && localStatus?.[local]
  const reloadCount = local ? localModelsReload[local] : 0
  useEffect(() => {
    if (!open || !snapshot?.initialized || !local || !stamp) {
      setLocalModelsLoading(false)
      setLocalModelsError('')
      return
    }
    const key = stamp + ':' + reloadCount
    if (loadedModelsKey.current[local] === key && localModels[local]) {
      setLocalModelsLoading(false)
      setLocalModelsError('')
      return
    }
    const controller = new AbortController()
    let active = true
    let started = false
    let done = false
    setLocalModelsLoading(true)
    setLocalModelsError('')
    const timer = setTimeout(() => {
      started = true
      live<{ models: LocalModelOption[] }>(
        'localModels',
        { engine: local, stamp },
        controller.signal,
      )
        .then((res) => {
          if (!active || controller.signal.aborted) return
          loadedModelsKey.current[local] = key
          setLocalModels((prev) => ({
            ...prev,
            [local]: Array.isArray(res.models) ? res.models : [],
          }))
        })
        .catch((e) => {
          if (!active || controller.signal.aborted) return
          setLocalModelsError(e instanceof Error ? e.message : '无法加载模型列表')
        })
        .finally(() => {
          done = true
          if (active && !controller.signal.aborted) setLocalModelsLoading(false)
        })
    }, 0)
    return () => {
      active = false
      clearTimeout(timer)
      if (started && !done) controller.abort()
      setLocalModelsLoading(false)
    }
  }, [open, snapshot?.initialized, local, stamp, reloadCount])
  const engineModels = local ? (localModels[local] ?? []) : []
  const localModel = local ? (localPrefs.models[local] ?? '').trim() : ''
  const localModelInvalid =
    !!local && !!localModel && !localModelPattern.test(localModel)
  const rawEffort = local ? (localPrefs.efforts[local] ?? '') : ''
  const localEffort: LocalEffort | '' =
    local && rawEffort && engineEfforts[local].includes(rawEffort)
      ? rawEffort
      : ''
  const modelInList =
    !!localModel && engineModels.some((m) => m.id === localModel)
  const showCustomModel = !!local && (!!customModelOpen[local] || (!!localModel && !modelInList))
  const selectModelValue = !local
    ? ''
    : showCustomModel
      ? CUSTOM_MODEL_VALUE
      : localModel
  const generate = !!local && localMode === 'generate'
  const editImage = !!local && localMode === 'edit'
  const media = generate || editImage
  const [consent, setConsent] = useState('')
  const [visionConsent, setVisionConsent] = useState('')
  const [attachments, setAttachments] = useState<AttachmentRef[]>([])
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState('')
  const [dragging, setDragging] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const [running, setRunning] = useState(false)
  const [batch, setBatch] = useState(false)
  const [showInfo, setShowInfo] = useState(false)
  const thread = useRef('')
  const active = useRef<{ key?: RunKey; controller: AbortController } | null>(
    null,
  )
  const conversationRef = useRef<HTMLDivElement>(null)
  const end = useRef<HTMLDivElement>(null)
  const editor = useRef<HTMLTextAreaElement>(null)
  const available = providers?.models.filter((m) => m.verifiedAt) ?? []
  const model = snapshot?.initialized
    ? available.find((m) => m.id === (choice ?? providers?.defaultModelId))
    : undefined
  const provider = providers?.providers.find((p) => p.id === model?.providerId)
  const route = model && provider
  const count = generate
    ? selected
      ? (catalog?.count ?? scope.length)
      : 0
    : (catalog?.count ?? scope.length)
  const hasAttachments = attachments.length > 0
  const attachmentKey = attachments.map((a) => a.uploadId).join(',')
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
    local && stamp && (media ? count <= visionLimit : count <= 100)
      ? JSON.stringify([
          local,
          stamp,
          localMode,
          localModel,
          localEffort,
          snapshot?.id,
          snapshot?.fingerprint,
          generate && !count ? null : (catalog ?? scope.map((s) => s.sample_id)),
          attachmentKey,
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
            attachmentKey,
          ])
        : ''
  const notes = !media && !!disclosure && disclosure === consent
  const vision =
    !media &&
    (!!local || !!effectiveVision) &&
    disclosure === visionConsent &&
    !!disclosure &&
    ((count > 0 && count <= 100) || hasAttachments)
  const scopeName = selected ? '已选样本' : '当前视图'
  const targets = useAssistantRows(
    snapshot,
    open &&
      !batch &&
      ((vision && count <= visionLimit) ||
        (media && selected && count > 0 && count <= visionLimit))
      ? catalog
      : undefined,
  )
  const preview =
    vision && count <= visionLimit && !turns.length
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
    uploading ||
    (!generate && !count && !hasAttachments) ||
    (generate && count > visionLimit) ||
    (!!(local || route) && !media && count > 100) ||
    (editImage && (!selected || count < 1 || count > visionLimit))
  const permission = JSON.stringify([disclosure, vision, notes])
  const sendDisabled =
    disabled ||
    localModelInvalid ||
    !!(
      ((vision && count <= visionLimit) || (media && count > 0)) &&
      catalog &&
      !targets.data
    ) ||
    !!(
      !local &&
      route &&
      hasAttachments &&
      (!effectiveVision || !vision)
    ) ||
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
    if (turns.length && conversationRef.current) {
      conversationRef.current.scrollTop = conversationRef.current.scrollHeight
    }
  }, [turns, previewed, open, batch])
  function stop() {
    const a = active.current
    if (!a) return
    active.current = null
    a.controller.abort()
    if (a.key) void rejectRun(a.key)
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
  function updateAt(index: number, patch: Partial<Turn>) {
    setTurns((t) =>
      t.map((turn, i) => (i === index ? { ...turn, ...patch } : turn)),
    )
  }
  async function addFiles(files: FileList | File[]) {
    if (!snapshot?.initialized || media || running || busy) return
    const valid = Array.from(files).filter((f) =>
      ALLOWED_IMAGE_TYPES.has(f.type),
    )
    if (!valid.length) {
      setUploadError('仅支持 PNG、JPEG、WebP 或 GIF 图片。')
      return
    }
    const remaining = visionLimit - attachments.length
    if (remaining <= 0) {
      setUploadError(`最多添加 ${visionLimit} 张附件图片。`)
      return
    }
    setUploadError(
      valid.length > remaining
        ? `最多添加 ${visionLimit} 张附件图片，已忽略多余文件。`
        : '',
    )
    const toUpload = valid.slice(0, remaining)
    thread.current ||= crypto.randomUUID()
    setUploading(true)
    try {
      for (const file of toUpload) {
        const ref = await uploadAttachment(snapshot.id, thread.current, file)
        setAttachments((prev) => [...prev, ref])
      }
    } catch (e) {
      setUploadError(e instanceof Error ? e.message : '图片上传失败。')
    } finally {
      setUploading(false)
    }
  }
  function removeAttachment(uploadId: string) {
    setAttachments((prev) => prev.filter((a) => a.uploadId !== uploadId))
    if (snapshot?.id && thread.current)
      void live('discardUpload', {
        uploadId,
        project: snapshot.id,
        thread: thread.current,
      }).catch(() => null)
  }
  function handlePaste(e: React.ClipboardEvent) {
    if (!snapshot?.initialized || media) return
    const items = e.clipboardData?.items
    if (!items) return
    const files: File[] = []
    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile()
        if (file) files.push(file)
      }
    }
    if (files.length) {
      e.preventDefault()
      void addFiles(files)
    }
  }
  function clear() {
    stop()
    if (snapshot?.id && thread.current) {
      for (const a of attachments) {
        void live('discardUpload', {
          uploadId: a.uploadId,
          project: snapshot.id,
          thread: thread.current,
        }).catch(() => null)
      }
    }
    setAttachments([])
    setUploadError('')
    setUploading(false)
    setDragging(false)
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
    const turnAttachments = [...attachments]
    const sentAttachments = turnAttachments.length
      ? turnAttachments.map(
          ({ uploadId, sha256, name, width, height, bytes, mime }) => ({
            uploadId,
            sha256,
            ...(name ? { name } : {}),
            ...(width ? { width } : {}),
            ...(height ? { height } : {}),
            ...(bytes ? { bytes } : {}),
            ...(mime ? { mime } : {}),
          }),
        )
      : undefined
    setAttachments([])
    setUploadError('')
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
        attachments: turnAttachments.length ? turnAttachments : undefined,
        text: '',
        changes: [],
        status: '连接中…',
        source: local
          ? engines[local] +
            (localModel ? ' · ' + localModel : '') +
            (localEffort ? ' · 强度' + localEffortLabels[localEffort] : '') +
            ' · ' +
            (generate
              ? count > 0
                ? `参考图生成 (${count})`
                : '生成图片'
              : editImage
                ? count > 1
                  ? `修改图片 (${count} 图参考)`
                  : '修改图片'
                : count +
                  ' 张' +
                  (vision
                    ? count > visionLimit
                      ? ' · 分批看图'
                      : ' · 附缩略图'
                    : '') +
                  (turnAttachments.length
                    ? ` · 附件 ${turnAttachments.length}`
                    : '') +
                  (notes ? ' · 含备注' : ''))
          : provider!.name +
            ' · ' +
            model!.name +
            ' · ' +
            count +
            ' 张' +
            (vision
              ? count > visionLimit
                ? ' · 分批视觉分析'
                : ' · 视觉分析'
              : '') +
            (turnAttachments.length
              ? ` · 附件 ${turnAttachments.length}`
              : '') +
            (notes ? ' · 含备注' : ''),
      },
    ])
    let text = ''
    let artwork: Artwork | undefined
    let proposal: Proposal | undefined
    let changes: Change[] = []
    let deletions: Deletion[] | undefined
    let imagePlan: ImagePlan | undefined
    let imports: ImportProposal[] | undefined
    let replacements: ReplaceProposal[] | undefined
    let matches: string[] | undefined
    let descriptions: string[] | undefined
    let step = ''
    try {
      const resolved =
        !(generate && !count) && catalog
          ? (targets.data ??
            (await readTargets(snapshot, catalog, controller.signal)))
          : undefined
      controller.signal.throwIfAborted()
      const samples = generate && !count ? [] : (resolved?.samples ?? scope)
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
                  ...(localModel ? { model: localModel } : {}),
                  ...(localEffort ? { effort: localEffort } : {}),
                  authorized: true as const,
                },
                sendImages:
                  vision ||
                  editImage ||
                  (generate && count > 0) ||
                  turnAttachments.length > 0,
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
          scopeType: selected ? 'selected' : 'view',
          notes,
          ...(sentAttachments ? { attachments: sentAttachments } : {}),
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
              step = toolLabels[event.name] ?? event.name
              update({ status: step + '…' })
              break
            case 'usage':
              update({ tokens: event.usage.total_tokens })
              break
            case 'proposal':
              artwork = event.artwork
              proposal = event.proposal
              changes = event.changes
              deletions = event.deletions
              imagePlan = event.imagePlan
              imports = event.imports
              replacements = event.replacements
              break
          }
        },
      )
      controller.signal.throwIfAborted()
      update({
        status: '',
        proposal,
        artwork,
        changes,
        deletions,
        imagePlan,
        imports,
        replacements,
        matches,
        descriptions,
      })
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
        <div className="assistant-modes-wrap">
          <SegmentedControl
            ariaLabel="助手模式"
            fullWidth
            value={batch ? 'batch' : 'chat'}
            options={[
              {
                value: 'chat',
                label: (
                  <>
                    <MessagesSquare size={14} /> 对话
                  </>
                ),
              },
              {
                value: 'batch',
                label: (
                  <>
                    <Layers size={14} /> 批量视觉
                  </>
                ),
                disabled: running,
              },
            ]}
            onChange={(next) => setBatch(next === 'batch')}
          />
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
      <div
        ref={conversationRef}
        className="conversation"
        hidden={batch}
        aria-live="polite"
      >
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
              <TurnHeader
                turn={turn}
                snapshot={snapshot}
                running={running}
                onRetry={(query) => setDraft(query)}
              />
              {turn.matches && !(running && i === turns.length - 1) && (
                <Matches
                  turn={turn}
                  snapshot={snapshot}
                  disabled={running || busy}
                  onSelect={onSelect}
                />
              )}
              <ProposalCardRenderer
                turn={turn}
                index={i}
                isLast={i === turns.length - 1}
                metaRevision={meta.revision}
                snapshot={snapshot}
                localStatus={localStatus}
                defaultEngine={local}
                localPrefs={localPrefs}
                busy={busy}
                running={running}
                previewed={previewed}
                onPreviewReady={(runId) => setPreviewed(runId)}
                onCancel={() => {
                  stop()
                  updateAt(i, { result: '已取消' })
                }}
                onApprove={async (effectiveChanges) => {
                  const delCount = turn.deletions?.length ?? 0
                  const importCount = turn.imports?.length ?? 0
                  const replaceCount = turn.replacements?.length ?? 0
                  const ok = turn.proposal
                    ? await approve(turn.proposal, effectiveChanges)
                    : await save(effectiveChanges)
                  if (ok) {
                    active.current = null
                    update({
                      result: turn.artwork
                        ? '已作为新样本加入项目'
                        : replaceCount
                          ? `已替换 ${replaceCount} 张样本`
                          : importCount
                            ? `已导入 ${importCount} 张图片`
                            : delCount && effectiveChanges.length
                              ? `已保存修改并永久删除 ${delCount} 张样本`
                              : delCount
                                ? `已永久删除 ${delCount} 张样本`
                                : '已保存修改',
                    })
                  } else if (turn.proposal) {
                    stop()
                    update({
                      result: '请重新载入并核对保存状态。',
                    })
                  }
                }}
                onExecutePlan={async (
                  engine,
                  engineStamp,
                  planModel,
                  planEffort,
                ) => {
                  if (!turn.proposal || !turn.imagePlan) return
                  updateAt(i, { planRunning: true })
                  try {
                    const res = await live<{
                      proposal: Proposal
                      artwork: Artwork
                      text: string
                    }>('executePlan', {
                      key: turn.proposal,
                      local: {
                        engine,
                        stamp: engineStamp,
                        mode: turn.imagePlan.mode,
                        ...(planModel ? { model: planModel } : {}),
                        ...(planEffort ? { effort: planEffort } : {}),
                        authorized: true,
                      },
                    })
                    updateAt(i, {
                      planRunning: false,
                      imagePlan: undefined,
                      proposal: res.proposal,
                      artwork: res.artwork,
                      text: res.text || turn.text,
                    })
                  } catch (e) {
                    updateAt(i, {
                      planRunning: false,
                      error: true,
                      text:
                        e instanceof Error ? e.message : '执行生图方案失败。',
                    })
                  }
                }}
              />
            </div>
          ))
        )}
        <div ref={end} />
      </div>
      <div className="assistant-dock" hidden={batch || reviewingImage}>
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
                    clear()
                    setLocalMode(m)
                  }
                }}
              />
              {!media &&
                stamp &&
                count <= 100 && (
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
                      className={
                        vision ? 'consent-chip active' : 'consent-chip'
                      }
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
                (editImage ? selected && count >= 1 && count <= visionLimit : count <= visionLimit) && (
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
            {(editImage || vision) && targets.error && (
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
        <div
          className={
            'compose' +
            (vision ? ' visual' : '') +
            (dragging ? ' dragging' : '')
          }
          onPaste={handlePaste}
          onDragOver={(e) => {
            if (!snapshot?.initialized || media) return
            if (e.dataTransfer?.types.includes('Files')) {
              e.preventDefault()
              if (!dragging) setDragging(true)
            }
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) {
              setDragging(false)
            }
          }}
          onDrop={(e) => {
            if (!snapshot?.initialized || media) return
            e.preventDefault()
            setDragging(false)
            if (e.dataTransfer?.files?.length) {
              void addFiles(e.dataTransfer.files)
            }
          }}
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
                void send(draft)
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
                    : route
                      ? model.name
                      : '本地规则'
                }
                disabled={running || busy}
                providers={providers}
                available={available}
                localStatus={localStatus}
                onSelect={(next) => {
                  clear()
                  setLocalMode('organize')
                  setShowInfo(false)
                  setChoice(next)
                }}
                onManage={settings}
              />
            ) : (
              <button type="button" className="consent-chip" onClick={settings}>
                <Settings2 size={12} />
                {available.length ? '管理模型' : '配置模型'}
              </button>
            )}
            {snapshot?.initialized && !media && (
              <button
                type="button"
                className="dock-upload-btn"
                aria-label="上传图片附件"
                title="上传图片（支持粘贴或拖拽，最多 8 张）"
                disabled={running || busy || uploading || attachments.length >= visionLimit}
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
                    onClick={settings}
                    title="去设置启用或检测视觉"
                  >
                    <ScanEye size={12} /> 视觉
                  </button>
                ) : count <= 100 || hasAttachments ? (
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
                      onChange={(e) =>
                        setVisionConsent(e.target.checked ? disclosure : '')
                      }
                    />
                    <ImagePlus size={12} />{' '}
                    {count === 0
                      ? `图 ${attachments.length}`
                      : count <= visionLimit
                        ? `图 ${count + attachments.length}`
                        : `分批看图 ${count}`}
                  </label>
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
                onClick={stop}
              >
                <Square fill="currentColor" size={11} />
              </button>
            ) : (
              <button
                className="compose-send"
                aria-label="发送"
                disabled={!draft.trim() || sendDisabled}
                onClick={() => send(draft)}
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
                {new URL(modelEndpoint).host}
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
            ) : route ? (
              <>
                发送至 <bdi>{modelEndpoint}</bdi> · <bdi>{model.model}</bdi>。
                默认可读标题、分类和采用状态，不发图片或生成提示词；备注与缩略图需逐次勾选授权。
              </>
            ) : null}
          </div>
        )}
      </div>
    </aside>
  )
}
