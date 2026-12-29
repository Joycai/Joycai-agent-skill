import { useEffect, useRef, useState } from 'react'
import {
  Tags,
  ChartNoAxesColumn,
  CheckCheck,
  ImagePlus,
  ArrowRight,
} from 'lucide-react'
import BatchPanel from './batch-panel'
import { Sample, Meta, Change, propose } from '../shared/library'
import { previewUrl } from './browser-library'

import { askAgent, live, type Snapshot } from './sync'
import type { CatalogScope } from '../shared/catalog'
import { readTargets, useAssistantRows } from './use-assistant-rows'
import type { ProviderState } from '../shared/providers'
import { resolveProtocolEndpoint } from '../shared/model-presets'
import {
  visionLimit,
  engines,
  localEffortLabels,
  type LocalStatus,
  type Artwork,
  type LocalMode,
  type RunKey,
  type Proposal,
  type Deletion,
  type ImagePlan,
  type ImportProposal,
  type ReplaceProposal,
} from '../shared/agent'
import { AssistantDock } from './components/assistant/AssistantDock'
import { AssistantHeader } from './components/assistant/AssistantHeader'
import { ProposalCardRenderer } from './components/assistant/proposals/ProposalCardRenderer'
import { Matches, Ribbon, TurnHeader } from './components/assistant/TurnTimeline'
import { rejectRun, toolLabels, type Turn } from './components/assistant/types'
import { useAssistantAttachments } from './hooks/useAssistantAttachments'
import { useLocalCliModels } from './hooks/useLocalCliModels'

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
  const [localMode, setLocalMode] = useState<LocalMode>('organize')
  const [authorization, setAuthorization] = useState('')
  const [consent, setConsent] = useState('')
  const [visionConsent, setVisionConsent] = useState('')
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

  const {
    local,
    localStatus,
    localPrefs,
    setLocalPrefs,
    localModelsLoading,
    localModelsError,
    setLocalModelsReload,
    setCustomModelOpen,
    stamp,
    engineModels,
    localModel,
    localModelInvalid,
    localEffort,
    showCustomModel,
    selectModelValue,
  } = useLocalCliModels({
    open,
    initialized: !!snapshot?.initialized,
    choice,
    sharedLocalStatus,
    localStatusManaged,
  })

  const generate = !!local && localMode === 'generate'
  const editImage = !!local && localMode === 'edit'
  const media = generate || editImage

  const {
    attachments,
    uploading,
    uploadError,
    dragging,
    fileInput,
    addFiles,
    removeAttachment,
    handlePaste,
    handleDragOver,
    handleDragLeave,
    handleDrop,
    clearAttachments,
    resetAttachments,
  } = useAssistantAttachments({
    snapshot,
    thread,
    media,
    running,
    busy,
  })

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
  function clear() {
    stop()
    clearAttachments()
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
    resetAttachments()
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
      <AssistantHeader
        batch={batch}
        onBatchChange={setBatch}
        initialized={!!snapshot?.initialized}
        local={local}
        vision={vision}
        hasRoute={!!route}
        hasTurns={turns.length > 0}
        busy={busy}
        running={running}
        reviewingImage={reviewingImage}
        onClear={clear}
        onClose={close}
      />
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
      <AssistantDock
        batch={batch}
        reviewingImage={reviewingImage}
        snapshot={snapshot}
        local={local}
        localStatus={localStatus}
        localMode={localMode}
        onLocalModeChange={setLocalMode}
        stamp={stamp}
        count={count}
        selected={selected}
        media={media}
        generate={generate}
        editImage={editImage}
        vision={vision}
        notes={notes}
        hasAttachments={hasAttachments}
        attachments={attachments}
        uploading={uploading}
        uploadError={uploadError}
        dragging={dragging}
        fileInput={fileInput}
        addFiles={addFiles}
        removeAttachment={removeAttachment}
        handlePaste={handlePaste}
        handleDragOver={handleDragOver}
        handleDragLeave={handleDragLeave}
        handleDrop={handleDrop}
        disclosure={disclosure}
        setConsent={setConsent}
        setVisionConsent={setVisionConsent}
        permission={permission}
        authorization={authorization}
        setAuthorization={setAuthorization}
        targets={targets}
        localPrefs={localPrefs}
        setLocalPrefs={setLocalPrefs}
        engineModels={engineModels}
        localModel={localModel}
        localModelInvalid={localModelInvalid}
        localEffort={localEffort}
        showCustomModel={showCustomModel}
        selectModelValue={selectModelValue}
        setCustomModelOpen={setCustomModelOpen}
        localModelsLoading={localModelsLoading}
        localModelsError={localModelsError}
        setLocalModelsReload={setLocalModelsReload}
        busy={busy}
        running={running}
        disabled={disabled}
        sendDisabled={sendDisabled}
        route={Boolean(route)}
        model={model}
        available={available}
        providers={providers}
        modelEndpoint={modelEndpoint}
        effectiveVision={effectiveVision}
        scopeName={scopeName}
        showInfo={showInfo}
        setShowInfo={setShowInfo}
        draft={draft}
        setDraft={setDraft}
        editor={editor}
        onSend={send}
        onStop={stop}
        onClear={clear}
        onChoiceSelect={(next) => {
          clear()
          setLocalMode('organize')
          setShowInfo(false)
          setChoice(next)
        }}
        onSettings={settings}
      />
    </aside>
  )
}
