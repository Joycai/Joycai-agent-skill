'use client'

import { Download, Trash2 } from 'lucide-react'
import {
  getSubcategories,
  labels,
  states,
  uncategorized,
  type Change,
  type Media,
  type MediaMap,
  type Meta,
  type Patch,
  type Project,
  type Sample,
  type Status,
} from '../../../shared/library'
import { Art, AssetCode } from '../../shared'
import {
  ComboInput,
  Disclosure,
  HoldConfirmButton,
  SelectMenu,
} from '../ui'
import type { Snapshot } from '../../sync'

export const UNCHANGED_CATEGORY = '\0__unchanged__'

export type SampleModalKind = 'edit' | 'export' | 'delete'

export type SampleModalsProps = {
  modal: SampleModalKind | string | null
  meta: Meta
  project: Project
  snapshot: Snapshot | null
  media: MediaMap
  busy: boolean
  readOnly: boolean
  isDemo: boolean
  conflict: boolean
  one?: Sample
  info?: Media
  editing: string[]
  selected: string[]
  editCategory: string
  editSubcategory: string
  editDecision: string
  deleteReason: string
  onEditCategoryChange: (next: string) => void
  onEditSubcategoryChange: (next: string) => void
  onEditDecisionChange: (next: string) => void
  onDeleteReasonChange: (next: string) => void
  onSaveSamples: (changes: Change[]) => void | Promise<unknown>
  onRefreshConflict: () => void | Promise<unknown>
  onExport: () => void | Promise<unknown>
  onDeleteSelection: (reason: string) => void | Promise<unknown>
  onTell: (message: string) => void
  onClose: () => void
}

export function SampleModals({
  modal,
  meta,
  project,
  snapshot,
  media,
  busy,
  readOnly,
  isDemo,
  conflict,
  one,
  info,
  editing,
  selected,
  editCategory,
  editSubcategory,
  editDecision,
  deleteReason,
  onEditCategoryChange,
  onEditSubcategoryChange,
  onEditDecisionChange,
  onDeleteReasonChange,
  onSaveSamples,
  onRefreshConflict,
  onExport,
  onDeleteSelection,
  onTell,
  onClose,
}: SampleModalsProps) {
  return (
    <>
      {modal === 'edit' && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const data = new FormData(e.currentTarget)
            const patch: Patch = {}
            const hasCategory = editCategory !== UNCHANGED_CATEGORY
            if (hasCategory) patch.category = editCategory
            const nextSub =
              editCategory && hasCategory ? editSubcategory.trim() : ''
            if (data.get('decision'))
              patch.decision = data.get('decision') as Status
            if (one) {
              const note = String(data.get('note'))
              const categoryChanged =
                hasCategory && editCategory !== one.category
              if (note !== one.note) patch.note = note
              if (patch.category === one.category) delete patch.category
              if (patch.decision === one.decision) delete patch.decision
              if (categoryChanged || nextSub !== (one.subcategory ?? ''))
                patch.subcategory = nextSub
            } else if (editCategory && hasCategory && nextSub) {
              patch.subcategory = nextSub
            }
            if (!Object.keys(patch).length) {
              if (one) onClose()
              onTell(one ? '未发生修改' : '请选择要修改的字段')
              return
            }
            void onSaveSamples(editing.map((path) => ({ path, patch })))
          }}
        >
          {one && (
            <>
              <Art
                sample={one}
                media={info && snapshot ? new Map([[one.path, info]]) : media}
              />
              <strong>{one.title}</strong>
              {one.review_required && <p>原图内容已变化，请重新审核。</p>}
              <small>
                <AssetCode
                  sample={one}
                  media={info && snapshot ? new Map([[one.path, info]]) : media}
                />
                {one.path}
              </small>
              <Disclosure summary="来源与提示词">
                <p>
                  {info?.source || (isDemo ? '示例项目' : '未连接原图')} ·{' '}
                  {info?.model || '模型未记录'}
                </p>
                <p>{info?.prompt || '未记录提示词'}</p>
              </Disclosure>
            </>
          )}
          <div className="fields">
            <div className="form-field">
              <label>样本分类</label>
              <SelectMenu
                name="category"
                ariaLabel="样本分类"
                fullWidth
                align="left"
                value={editCategory}
                options={[
                  ...(!one ? [{ value: UNCHANGED_CATEGORY, label: '保持不变' }] : []),
                  ...[...meta.categories, ''].map((c) => ({
                    value: c,
                    label: c || uncategorized,
                  })),
                ]}
                onChange={(next) => {
                  onEditCategoryChange(next)
                  if (!next || next === UNCHANGED_CATEGORY)
                    onEditSubcategoryChange('')
                  else if (
                    one &&
                    next !== one.category &&
                    editSubcategory === (one.subcategory ?? '')
                  )
                    onEditSubcategoryChange('')
                }}
              />
            </div>
            <div className="form-field">
              <label>采用状态</label>
              <SelectMenu
                name="decision"
                ariaLabel="采用状态"
                fullWidth
                align="right"
                value={editDecision}
                options={[
                  ...(!one ? [{ value: '', label: '保持不变' }] : []),
                  ...states.map((s) => ({
                    value: s,
                    label: labels[s],
                  })),
                ]}
                onChange={onEditDecisionChange}
              />
            </div>
          </div>
          <div className="form-field">
            <label>二级分类（可选）</label>
            <ComboInput
              name="subcategory"
              ariaLabel="二级分类"
              maxLength={28}
              disabled={!editCategory || editCategory === UNCHANGED_CATEGORY}
              value={editSubcategory}
              onChange={onEditSubcategoryChange}
              suggestions={
                editCategory && editCategory !== UNCHANGED_CATEGORY
                  ? getSubcategories(meta, editCategory)
                  : []
              }
              placeholder={
                !editCategory || editCategory === UNCHANGED_CATEGORY
                  ? '请先选择一级分类'
                  : '输入或选择二级分类…'
              }
            />
          </div>
          {one && (
            <label>
              备注
              <textarea
                className="ui-textarea"
                name="note"
                defaultValue={one.note}
                placeholder="记录筛选理由…"
              />
            </label>
          )}
          {conflict && (
            <div className="notice live-notice">
              项目已变化，修改未提交。请先复制需要保留的内容。
              <button type="button" onClick={() => void onRefreshConflict()}>
                放弃编辑并载入
              </button>
            </div>
          )}
          <button className="btn primary wide" disabled={busy || readOnly}>
            {readOnly
              ? '当前只读'
              : snapshot
                ? '保存并同步'
                : '保存到本机草稿'}
          </button>
        </form>
      )}
      {modal === 'export' && (
        <>
          <p>
            将「{project.title}」的{' '}
            {snapshot?.recordCount ?? meta.samples.length}{' '}
            条样本记录、分类、采用状态与备注下载为 meta.json。
          </p>
          <p>
            {snapshot
              ? '下载当前记录的副本，不改动项目。'
              : '离线草稿不会写回目录。如需双向同步，请连接本机项目。'}
          </p>
          <button className="btn primary wide" onClick={() => void onExport()}>
            <Download />
            下载 meta.json
          </button>
        </>
      )}
      {modal === 'delete' && (
        <form onSubmit={(e) => e.preventDefault()}>
          <p>
            将永久删除以下 <strong>{selected.length}</strong> 张原图文件。
            此操作无法通过撤销恢复，删除记录将写入{' '}
            <code>.studio/delete-audit.json</code>。
          </p>
          <ul className="delete-list">
            {selected.slice(0, 8).map((path) => (
              <li key={path}>{path}</li>
            ))}
            {selected.length > 8 && (
              <li>…及其他 {selected.length - 8} 张文件</li>
            )}
          </ul>
          <label>
            删除原因
            <input
              value={deleteReason}
              onChange={(e) => onDeleteReasonChange(e.target.value)}
              required
              maxLength={300}
              placeholder="填写删除原因"
            />
          </label>
          <div className="actions">
            <span className="grow" />
            <button
              type="button"
              className="btn"
              disabled={busy}
              data-autofocus
              onClick={onClose}
            >
              取消
            </button>
            <HoldConfirmButton
              disabled={busy || !deleteReason.trim()}
              holdingLabel="按住确认删除…"
              onConfirm={() => void onDeleteSelection(deleteReason)}
            >
              <Trash2 size={15} />
              按住永久删除
            </HoldConfirmButton>
          </div>
        </form>
      )}
    </>
  )
}
