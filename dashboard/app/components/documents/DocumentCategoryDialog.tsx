'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { Check, Lock, Pencil, Plus, Trash2, X } from 'lucide-react'
import {
  isSystemDocumentCategory,
  validateDocumentCategoryName,
  type DocumentCategoryItem,
  type DocumentCategoryOp,
} from '../../../shared/documents'
import { useSafeDialogDismiss, type ConfirmOptions } from '../ui'

export function DocumentCategoryDialog({
  open,
  categories,
  busy,
  onClose,
  onMutate,
  onConfirm,
  onNotify,
}: {
  open: boolean
  categories: DocumentCategoryItem[]
  busy: boolean
  onClose: () => void
  onMutate: (op: DocumentCategoryOp) => Promise<boolean>
  onConfirm: (options: ConfirmOptions) => Promise<boolean>
  onNotify: (msg: string) => void
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const [newName, setNewName] = useState('')
  const [editingName, setEditingName] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    const el = dialogRef.current
    if (!el) return
    if (open) {
      setError('')
      if (!el.open) el.showModal()
      el.querySelector<HTMLElement>('[data-autofocus]')?.focus()
    } else if (el.open) {
      el.close()
      setNewName('')
      setEditingName(null)
      setRenameDraft('')
      setError('')
    }
  }, [open])

  useSafeDialogDismiss(dialogRef, onClose, open && !submitting)

  const customItems = categories.filter((c) => !c.system)
  const systemItems = categories.filter((c) => c.system)
  const disabled = busy || submitting

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault()
    if (disabled) return
    const name = validateDocumentCategoryName(newName)
    if (!name) {
      setError('分类名称需为 1–40 个有效字符')
      return
    }
    if (isSystemDocumentCategory(name)) {
      setError('该名称为系统兜底分类，不可重复创建')
      return
    }
    if (categories.some((c) => c.name === name)) {
      setError('分类名称已存在')
      return
    }
    setError('')
    setSubmitting(true)
    try {
      const ok = await onMutate({ type: 'create', name })
      if (ok) {
        setNewName('')
        setError('')
      }
    } finally {
      setSubmitting(false)
    }
  }

  async function handleRenameSubmit(from: string) {
    if (disabled) return
    const to = validateDocumentCategoryName(renameDraft)
    if (!to) {
      setError('分类名称需为 1–40 个有效字符')
      return
    }
    if (to === from) {
      setEditingName(null)
      setError('')
      return
    }
    if (isSystemDocumentCategory(to)) {
      setError('目标名称不能与系统兜底分类重名')
      return
    }
    if (categories.some((c) => c.name === to)) {
      setError('目标分类名称已存在')
      return
    }
    setError('')
    setSubmitting(true)
    try {
      const ok = await onMutate({ type: 'rename', from, to })
      if (ok) {
        setEditingName(null)
        setRenameDraft('')
        setError('')
      }
    } finally {
      setSubmitting(false)
    }
  }

  async function handleDelete(item: DocumentCategoryItem) {
    if (disabled || item.system) return
    if (item.count > 0) {
      const confirmed = await onConfirm({
        title: `删除分类「${item.name}」`,
        message: `该分类下有 ${item.count} 篇文档，删除后将自动归入对应的系统兜底分类（未分类 / 参考索引 / 任务文档 / 工作区说明），文档文件不会被删除。`,
        confirmLabel: '确认删除',
        danger: true,
      })
      if (!confirmed) return
    }
    setSubmitting(true)
    try {
      const ok = await onMutate({ type: 'delete', name: item.name })
      if (ok && editingName === item.name) {
        setEditingName(null)
        setRenameDraft('')
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="doc-cat-dialog"
      aria-labelledby={open ? titleId : undefined}
      onCancel={(e) => {
        if (submitting) {
          e.preventDefault()
          return
        }
        if (editingName !== null) {
          e.preventDefault()
          setEditingName(null)
          setError('')
          return
        }
        onClose()
      }}
    >
      {open && (
        <>
          <div className="sheet-head">
            <h2 id={titleId}>管理文档分类</h2>
            <span className="grow" />
            <button
              type="button"
              className="icon"
              aria-label="关闭"
              disabled={submitting}
              onClick={onClose}
            >
              <X size={18} />
            </button>
          </div>
          <div className="dialog-body">

          <form className="doc-cat-create" onSubmit={(e) => void handleCreate(e)}>
            <input
              type="text"
              className="ui-input sm"
              data-autofocus
              maxLength={40}
              placeholder="输入新分类名称（如：服装设定）"
              aria-label="新文档分类名称"
              disabled={disabled}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
            />
            <button
              type="submit"
              className="btn sm primary"
              disabled={disabled || !newName.trim()}
            >
              <Plus size={14} />
              新建
            </button>
          </form>

          {error && (
            <p className="field-error" role="alert" style={{ margin: '6px 0 0', fontSize: '0.75rem', color: 'var(--danger)' }}>
              {error}
            </p>
          )}

          <section className="doc-cat-section" aria-label="自定义分类">
            <h3>自定义分类 ({customItems.length})</h3>
            {!customItems.length ? (
              <p className="doc-cat-empty">
                暂无自定义分类。创建后可为 Markdown 文档灵活归类。
              </p>
            ) : (
              <ul className="doc-cat-list">
                {customItems.map((item) => {
                  const isEditing = editingName === item.name
                  return (
                    <li key={item.name} className="doc-cat-row">
                      {isEditing ? (
                        <form
                          className="doc-cat-rename-form"
                          onSubmit={(e) => {
                            e.preventDefault()
                            void handleRenameSubmit(item.name)
                          }}
                        >
                          <input
                            type="text"
                            className="ui-input sm"
                            maxLength={40}
                            autoFocus
                            disabled={disabled}
                            aria-label={`重命名 ${item.name}`}
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') {
                                e.preventDefault()
                                e.stopPropagation()
                                setEditingName(null)
                                setError('')
                              }
                            }}
                          />
                          <button
                            type="submit"
                            className="icon doc-cat-act"
                            aria-label="保存名称"
                            title="保存名称"
                            disabled={disabled || !renameDraft.trim()}
                          >
                            <Check size={14} />
                          </button>
                          <button
                            type="button"
                            className="icon doc-cat-act"
                            aria-label="取消重命名"
                            title="取消"
                            disabled={disabled}
                            onClick={() => setEditingName(null)}
                          >
                            <X size={14} />
                          </button>
                        </form>
                      ) : (
                        <>
                          <span className="doc-cat-name">{item.name}</span>
                          <span className="doc-cat-count">{item.count} 篇</span>
                          <button
                            type="button"
                            className="icon doc-cat-act"
                            aria-label={`重命名分类 ${item.name}`}
                            title="重命名"
                            disabled={disabled}
                            onClick={() => {
                              setEditingName(item.name)
                              setRenameDraft(item.name)
                            }}
                          >
                            <Pencil size={13} />
                          </button>
                          <button
                            type="button"
                            className="icon doc-cat-act danger"
                            aria-label={`删除分类 ${item.name}`}
                            title="删除"
                            disabled={disabled}
                            onClick={() => void handleDelete(item)}
                          >
                            <Trash2 size={13} />
                          </button>
                        </>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </section>

          <section className="doc-cat-section" aria-label="系统兜底分类">
            <h3>系统兜底分类</h3>
            <ul className="doc-cat-list">
              {systemItems.map((item) => (
                <li key={item.name} className="doc-cat-row is-system">
                  <Lock size={12} className="doc-cat-lock" aria-hidden="true" />
                  <span className="doc-cat-name">{item.name}</span>
                  <span className="doc-cat-count">{item.count} 篇</span>
                  <span className="doc-cat-system-pill">系统保留</span>
                </li>
              ))}
            </ul>
            <p className="doc-cat-hint">
              系统兜底分类不可重命名或删除；删除自定义分类后，受影响文档会自动回退到对应类型兜底分类。
            </p>
          </section>
          </div>
        </>
      )}
    </dialog>
  )
}
