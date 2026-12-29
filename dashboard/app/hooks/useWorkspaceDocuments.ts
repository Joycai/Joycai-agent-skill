'use client'

import { useEffect, useRef, useState } from 'react'
import {
  applyDocumentCategoryOpInMemory,
  buildDocumentCategoryItems,
  extractMarkdownExcerpt,
  extractMarkdownTitle,
  resolveDocumentRelativePath,
  sortWorkspaceDocuments,
  type DocumentCategoryItem,
  type DocumentCategoryOp,
  type DocumentOrigin,
  type WorkspaceDocument,
} from '../../shared/documents'
import type { AiTaskRecord } from '../../shared/tasks'
import type { MediaMap } from '../../shared/library'
import { demoDocuments } from '../browser-library'
import { live, SyncConflict, type Snapshot } from '../sync'
import type { AiIndexTarget } from '../components/documents/DocumentsView'

export type SaveDocumentResult =
  | { ok: true; mtimeMs?: number }
  | { ok: false; conflict?: boolean; message: string }

export type UseWorkspaceDocumentsOptions = {
  projectId: string
  snapshot: Snapshot | null
  readOnly: boolean
  draftMedia: MediaMap
  tell: (message: string) => void
  report: (err: unknown) => void
}

export function revokeDocImageUrls(urls: Map<string, string>) {
  for (const url of urls.values()) URL.revokeObjectURL(url)
}

export function useWorkspaceDocuments({
  projectId,
  snapshot,
  readOnly,
  draftMedia,
  tell,
  report,
}: UseWorkspaceDocumentsOptions) {
  const [documents, setDocuments] = useState<WorkspaceDocument[]>(() =>
    demoDocuments(),
  )
  const [documentCategories, setDocumentCategories] = useState<
    DocumentCategoryItem[]
  >(() => buildDocumentCategoryItems(demoDocuments()))
  const [customDocCategories, setCustomDocCategories] = useState<string[]>([])
  const [documentsLoading, setDocumentsLoading] = useState(false)
  const [documentsError, setDocumentsError] = useState('')
  const [selectedDocPath, setSelectedDocPath] = useState<string | null>(null)
  const [loadingDocPath, setLoadingDocPath] = useState<string | null>(null)
  const [docImageUrls, setDocImageUrls] = useState<Map<string, string>>(
    () => new Map(),
  )
  const docsRequestRef = useRef(0)
  const docLoadReqRef = useRef(0)
  const activeProjectIdRef = useRef(projectId)
  const loadedProjectIdRef = useRef<string | null>(null)
  activeProjectIdRef.current = projectId

  useEffect(
    () => () => {
      revokeDocImageUrls(docImageUrls)
    },
    [docImageUrls],
  )

  function applyDocState(next: {
    documents: WorkspaceDocument[]
    categories: DocumentCategoryItem[]
  }) {
    setDocuments(next.documents)
    setDocumentCategories(next.categories)
    setSelectedDocPath((prev) =>
      prev && next.documents.some((d) => d.path === prev)
        ? prev
        : (next.documents[0]?.path ?? null),
    )
  }

  function resetDocumentsForSwitch(options?: { offline?: boolean }) {
    docLoadReqRef.current++
    docsRequestRef.current++
    loadedProjectIdRef.current = null
    setDocumentsLoading(false)
    setDocumentsError('')
    setLoadingDocPath(null)
    setDocImageUrls(new Map())
    if (options?.offline) {
      setDocuments([])
      setDocumentCategories(buildDocumentCategoryItems([]))
      setSelectedDocPath(null)
    }
  }

  function applyOfflineDocuments(next: {
    documents: WorkspaceDocument[]
    categories: DocumentCategoryItem[]
    customCategories: string[]
    docImages: Map<string, string>
  }) {
    docsRequestRef.current++
    docLoadReqRef.current++
    setDocumentsLoading(false)
    setLoadingDocPath(null)
    setDocuments(next.documents)
    setDocumentCategories(next.categories)
    setCustomDocCategories(next.customCategories)
    setDocImageUrls(next.docImages)
    setSelectedDocPath(next.documents[0]?.path ?? null)
  }

  async function refreshDocuments(targetProjectId: string) {
    const reqId = ++docsRequestRef.current
    setDocumentsLoading(true)
    setDocumentsError('')
    try {
      const res = await live<{
        documents: WorkspaceDocument[]
        categories?: DocumentCategoryItem[]
      }>('documents', {
        id: targetProjectId,
      })
      if (
        docsRequestRef.current !== reqId ||
        activeProjectIdRef.current !== targetProjectId
      )
        return
      loadedProjectIdRef.current = targetProjectId
      const nextDocs = res.documents ?? []
      applyDocState({
        documents: nextDocs,
        categories: res.categories ?? buildDocumentCategoryItems(nextDocs),
      })
    } catch (e) {
      if (
        docsRequestRef.current === reqId &&
        activeProjectIdRef.current === targetProjectId
      ) {
        setDocumentsError(
          e instanceof Error ? e.message : '读取工作区文档失败。',
        )
        if (loadedProjectIdRef.current !== targetProjectId) {
          setDocuments([])
          setDocumentCategories(buildDocumentCategoryItems([]))
        }
      }
    } finally {
      if (docsRequestRef.current === reqId) setDocumentsLoading(false)
    }
  }

  async function saveDocument(
    docPath: string,
    content: string,
    expectedMtimeMs?: number,
  ): Promise<SaveDocumentResult> {
    if (snapshot && snapshot.initialized && !readOnly) {
      const targetProjectId = projectId
      try {
        const res = await live<{
          state: {
            documents: WorkspaceDocument[]
            categories: DocumentCategoryItem[]
          }
        }>('saveDocument', {
          id: targetProjectId,
          path: docPath,
          content,
          ...(expectedMtimeMs !== undefined && { expectedMtimeMs }),
        })
        if (activeProjectIdRef.current !== targetProjectId) {
          return { ok: true }
        }
        docsRequestRef.current++
        docLoadReqRef.current++
        setDocumentsLoading(false)
        setLoadingDocPath(null)
        applyDocState(res.state)
        const savedMtime = res.state.documents.find(
          (d) => d.path === docPath,
        )?.mtimeMs
        tell('文档已保存')
        return { ok: true, mtimeMs: savedMtime }
      } catch (e) {
        return {
          ok: false,
          conflict: e instanceof SyncConflict,
          message: e instanceof Error ? e.message : '保存文档失败。',
        }
      }
    }
    const nextDocs = documents.map((d) =>
      d.path === docPath
        ? {
            ...d,
            content,
            bytes: new TextEncoder().encode(content).byteLength,
            title: extractMarkdownTitle(content, d.path),
            excerpt: extractMarkdownExcerpt(content),
            ...(d.origin === 'index' && { indexStale: false }),
          }
        : d,
    )
    applyDocState({
      documents: nextDocs,
      categories: buildDocumentCategoryItems(nextDocs, customDocCategories),
    })
    tell('已保存到示例预览（连接本机项目可写回磁盘）')
    return { ok: true }
  }

  async function updateDocumentMeta(
    docPath: string,
    patch: { origin?: DocumentOrigin; category?: string },
  ): Promise<boolean> {
    if (snapshot && snapshot.initialized && !readOnly) {
      const targetProjectId = projectId
      try {
        const res = await live<{
          documents: WorkspaceDocument[]
          categories: DocumentCategoryItem[]
        }>('updateDocumentMeta', {
          id: targetProjectId,
          path: docPath,
          ...patch,
        })
        if (activeProjectIdRef.current !== targetProjectId) return true
        docsRequestRef.current++
        docLoadReqRef.current++
        setDocumentsLoading(false)
        setLoadingDocPath(null)
        applyDocState(res)
        tell('已更新文档属性')
        return true
      } catch (e) {
        report(e)
        return false
      }
    }
    const nextDocs = sortWorkspaceDocuments(
      documents.map((d) =>
        d.path === docPath
          ? {
              ...d,
              ...(patch.origin !== undefined && { origin: patch.origin }),
              ...(patch.category !== undefined && { category: patch.category }),
            }
          : d,
      ),
    )
    applyDocState({
      documents: nextDocs,
      categories: buildDocumentCategoryItems(nextDocs, customDocCategories),
    })
    tell('已更新文档属性（示例预览）')
    return true
  }

  async function mutateDocumentCategory(
    op: DocumentCategoryOp,
  ): Promise<boolean> {
    if (snapshot && snapshot.initialized && !readOnly) {
      const targetProjectId = projectId
      try {
        const res = await live<{
          documents: WorkspaceDocument[]
          categories: DocumentCategoryItem[]
        }>('documentCategoryOp', {
          id: targetProjectId,
          op,
        })
        if (activeProjectIdRef.current !== targetProjectId) return true
        docsRequestRef.current++
        docLoadReqRef.current++
        setDocumentsLoading(false)
        setLoadingDocPath(null)
        applyDocState(res)
        tell(
          op.type === 'create'
            ? '已新建文档分类'
            : op.type === 'rename'
              ? '已重命名文档分类'
              : '已删除文档分类',
        )
        return true
      } catch (e) {
        report(e)
        return false
      }
    }
    try {
      const next = applyDocumentCategoryOpInMemory(
        documents,
        customDocCategories,
        op,
      )
      setCustomDocCategories(next.customCategories)
      applyDocState({
        documents: next.documents,
        categories: next.categories,
      })
      tell(
        op.type === 'create'
          ? '已新建文档分类（示例预览）'
          : op.type === 'rename'
            ? '已重命名文档分类（示例预览）'
            : '已删除文档分类（示例预览）',
      )
      return true
    } catch (e) {
      report(e)
      return false
    }
  }

  async function startReferenceIndexUpdate(
    docPath: string,
    target: AiIndexTarget,
  ): Promise<AiTaskRecord> {
    if (!snapshot?.initialized) {
      throw new Error('请先连接并启用本机项目同步。')
    }
    const payload =
      target.kind === 'local'
        ? {
            id: projectId,
            path: docPath,
            local: {
              engine: target.engine,
              stamp: target.stamp,
              ...(target.model ? { model: target.model } : {}),
              ...(target.effort ? { effort: target.effort } : {}),
              authorized: true,
            },
          }
        : {
            id: projectId,
            path: docPath,
            modelId: target.modelId,
            model: target.model,
            endpoint: target.endpoint,
            verifiedAt: target.verifiedAt,
          }
    const res = await live<{ task: AiTaskRecord }>('startIndexUpdate', payload)
    return res.task
  }

  async function selectDocument(
    docPath: string,
  ): Promise<{ content: string; mtimeMs: number } | null> {
    if (!snapshot || snapshot.offline) return null
    const reqId = ++docLoadReqRef.current
    const targetProjectId = projectId
    setLoadingDocPath(docPath)
    try {
      const full = await live<{
        path: string
        content: string
        bytes: number
        mtimeMs: number
      }>('document', { id: targetProjectId, path: docPath })
      if (
        docLoadReqRef.current !== reqId ||
        activeProjectIdRef.current !== targetProjectId
      )
        return null
      setDocuments((list) =>
        list.map((d) =>
          d.path === full.path
            ? {
                ...d,
                content: full.content,
                bytes: full.bytes,
                mtimeMs: full.mtimeMs,
                truncated: false,
              }
            : d,
        ),
      )
      return { content: full.content, mtimeMs: full.mtimeMs }
    } catch (e) {
      if (
        docLoadReqRef.current === reqId &&
        activeProjectIdRef.current === targetProjectId
      ) {
        report(e)
        throw e
      }
      return null
    } finally {
      if (docLoadReqRef.current === reqId) {
        setLoadingDocPath((prev) => (prev === docPath ? null : prev))
      }
    }
  }

  function resolveDocImageUrl(docPath: string, href: string): string | null {
    const resolved = resolveDocumentRelativePath(docPath, href)
    if (!resolved) return null
    if (snapshot) {
      return (
        '/api/projects?' +
        new URLSearchParams({
          project: projectId,
          docImage: resolved,
          v: snapshot.fingerprint,
        })
      )
    }
    return docImageUrls.get(resolved) ?? draftMedia.get(resolved)?.url ?? null
  }

  return {
    documents,
    setDocuments,
    documentCategories,
    setDocumentCategories,
    customDocCategories,
    setCustomDocCategories,
    documentsLoading,
    documentsError,
    setDocumentsLoading,
    selectedDocPath,
    setSelectedDocPath,
    loadingDocPath,
    setLoadingDocPath,
    docImageUrls,
    setDocImageUrls,
    docsRequestRef,
    docLoadReqRef,
    refreshDocuments,
    selectDocument,
    saveDocument,
    updateDocumentMeta,
    mutateDocumentCategory,
    startReferenceIndexUpdate,
    resolveDocImageUrl,
    resetDocumentsForSwitch,
    applyOfflineDocuments,
    revokeDocImageUrls,
  }
}
