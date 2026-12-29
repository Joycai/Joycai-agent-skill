'use client'

import { Trash2 } from 'lucide-react'
import {
  getSubcategories,
  uncategorized,
  type CategoryOp,
  type Meta,
} from '../../../shared/library'

export type CategoryModalKind =
  | 'category'
  | 'rename-category'
  | 'delete-category'
  | 'add-subcategory'
  | 'rename-subcategory'
  | 'delete-subcategory'

export type CategoryModalsProps = {
  modal: CategoryModalKind | string | null
  meta: Meta
  busy: boolean
  categoryTarget: string
  subCategoryTarget: {
    category: string
    name?: string
  }
  byCategory: Map<string, number>
  bySubcategory: Map<string, Map<string, number>>
  onTell: (message: string) => void
  onCommitCategory: (name: string) => void | Promise<unknown>
  onCreateSubcategory: (parentCategory: string, name: string) => void | Promise<unknown>
  onMutateCategory: (op: CategoryOp) => void | Promise<unknown>
  onClose: () => void
}

export function CategoryModals({
  modal,
  meta,
  busy,
  categoryTarget,
  subCategoryTarget,
  byCategory,
  bySubcategory,
  onTell,
  onCommitCategory,
  onCreateSubcategory,
  onMutateCategory,
  onClose,
}: CategoryModalsProps) {
  return (
    <>
      {modal === 'category' && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const name = String(new FormData(e.currentTarget).get('name')).trim()
            if (
              !name ||
              name === uncategorized ||
              meta.categories.includes(name)
            )
              return onTell('请填写不重复的分类名')
            void onCommitCategory(name)
          }}
        >
          <label>
            分类名称
            <input
              required
              name="name"
              maxLength={28}
              placeholder="例如：服装设定"
              data-autofocus
            />
          </label>
          <button className="btn primary wide" disabled={busy}>
            创建分类
          </button>
        </form>
      )}
      {modal === 'rename-category' && (
        <form
          key={categoryTarget}
          onSubmit={(e) => {
            e.preventDefault()
            const name = String(new FormData(e.currentTarget).get('name')).trim()
            if (
              !name ||
              name === uncategorized ||
              name === categoryTarget ||
              meta.categories.includes(name)
            )
              return onTell('请填写不重复且不同于原名的分类名')
            void onMutateCategory({
              type: 'rename',
              from: categoryTarget,
              to: name,
            })
          }}
        >
          <label>
            分类名称
            <input
              required
              name="name"
              maxLength={28}
              defaultValue={categoryTarget}
              data-autofocus
            />
          </label>
          <div className="actions">
            <span className="grow" />
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={onClose}
            >
              取消
            </button>
            <button className="btn primary" disabled={busy}>
              保存名称
            </button>
          </div>
        </form>
      )}
      {modal === 'delete-category' && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void onMutateCategory({ type: 'delete', name: categoryTarget })
          }}
        >
          <p>
            确定删除分类 <strong>「{categoryTarget}」</strong> 吗？该分类下共{' '}
            <strong>{byCategory.get(categoryTarget) ?? 0}</strong>{' '}
            张样本将移至「{uncategorized}」，磁盘原图不会被删除，操作支持撤销。
          </p>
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
            <button className="btn danger-solid" disabled={busy}>
              <Trash2 size={15} />
              确认删除分类
            </button>
          </div>
        </form>
      )}
      {modal === 'add-subcategory' && (
        <form
          key={subCategoryTarget.category}
          onSubmit={(e) => {
            e.preventDefault()
            const name = String(new FormData(e.currentTarget).get('name')).trim()
            const existing = getSubcategories(
              meta,
              subCategoryTarget.category,
            )
            if (!name || name === uncategorized || existing.includes(name))
              return onTell('请填写不重复的二级分类名')
            void onCreateSubcategory(subCategoryTarget.category, name)
          }}
        >
          <p>
            所属分类：<strong>{subCategoryTarget.category}</strong>
          </p>
          <label>
            二级分类名称
            <input
              required
              name="name"
              maxLength={28}
              placeholder="例如：正面站姿"
              data-autofocus
            />
          </label>
          <button className="btn primary wide" disabled={busy}>
            创建二级分类
          </button>
        </form>
      )}
      {modal === 'rename-subcategory' && (
        <form
          key={subCategoryTarget.category + '/' + subCategoryTarget.name}
          onSubmit={(e) => {
            e.preventDefault()
            const name = String(new FormData(e.currentTarget).get('name')).trim()
            const existing = getSubcategories(
              meta,
              subCategoryTarget.category,
            )
            if (
              !name ||
              name === uncategorized ||
              name === subCategoryTarget.name ||
              existing.includes(name)
            )
              return onTell('请填写不重复且不同于原名的二级分类名')
            void onMutateCategory({
              type: 'rename_sub',
              category: subCategoryTarget.category,
              from: subCategoryTarget.name ?? '',
              to: name,
            })
          }}
        >
          <p>
            所属分类：<strong>{subCategoryTarget.category}</strong>
          </p>
          <label>
            二级分类名称
            <input
              required
              name="name"
              maxLength={28}
              defaultValue={subCategoryTarget.name}
              data-autofocus
            />
          </label>
          <div className="actions">
            <span className="grow" />
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={onClose}
            >
              取消
            </button>
            <button className="btn primary" disabled={busy}>
              保存名称
            </button>
          </div>
        </form>
      )}
      {modal === 'delete-subcategory' && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void onMutateCategory({
              type: 'delete_sub',
              category: subCategoryTarget.category,
              name: subCategoryTarget.name ?? '',
            })
          }}
        >
          <p>
            确定删除二级分类{' '}
            <strong>
              「{subCategoryTarget.category} / {subCategoryTarget.name}」
            </strong>{' '}
            吗？该二级分类下共{' '}
            <strong>
              {bySubcategory
                .get(subCategoryTarget.category)
                ?.get(subCategoryTarget.name ?? '') ?? 0}
            </strong>{' '}
            张样本将保留在「{subCategoryTarget.category}」下并清空二级分类，操作支持撤销。
          </p>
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
            <button className="btn danger-solid" disabled={busy}>
              <Trash2 size={15} />
              确认删除二级分类
            </button>
          </div>
        </form>
      )}
    </>
  )
}
