import type { DatabaseSync } from 'node:sqlite'
import { defaultQuery, pageSize, type CatalogPage, type CatalogRow, type CatalogQuery } from '../../shared/catalog.ts'
import { propose, states, type Meta } from '../../shared/library.ts'
import {
  counts,
  queryPage,
  queryRefs,
  queryRows,
  querySamples,
} from './catalog.ts'
import { SyncError } from '../core/errors.ts'

function invalid(): never {
  throw new SyncError('请检查筛选条件、样本范围和分页参数。', 400)
}
export function parseQuery(input: unknown): CatalogQuery {
  if (input === undefined) return defaultQuery
  if (!input || typeof input !== 'object' || Array.isArray(input))
    return invalid()
  const q = { ...defaultQuery, ...input } as CatalogQuery
  if (
    typeof q.search !== 'string' ||
    q.search.length > 2048 ||
    (q.category !== null && typeof q.category !== 'string') ||
    (q.subcategory !== null && typeof q.subcategory !== 'string') ||
    (q.decision !== null && !states.includes(q.decision)) ||
    !['default', 'name', 'category', 'reverse'].includes(q.sort) ||
    Object.keys(q).some((k) => !Object.hasOwn(defaultQuery, k))
  )
    return invalid()
  return q
}

function keys(list: unknown, max = 100000): string[] {
  if (
    !Array.isArray(list) ||
    !list.length ||
    list.length > max ||
    list.some((k) => typeof k !== 'string' || !k) ||
    new Set(list).size !== list.length
  )
    return invalid()
  return list
}

// Page rows and count must come from the same committed revision, including
// when a different process is writing while a user scrolls or changes filters.
function read<T>(db: DatabaseSync, id: string, known: string, fn: () => T) {
  db.exec('BEGIN')
  try {
    const project = db
      .prepare('SELECT fingerprint FROM projects WHERE id=?')
      .get(id)
    if (!project) throw new SyncError('请先连接项目。', 404)
    if (!known || project.fingerprint !== known)
      throw new SyncError('样本列表已变更，请重新同步。', 409)
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

export type PromptLookup = (
  id: string,
  known: string,
  path: string,
) => string | undefined
function page(
  id: string,
  known: string,
  offline: boolean,
  prompt: PromptLookup,
  offset: number,
  { total, rows }: { total: number; rows: CatalogRow[] },
): CatalogPage {
  return {
    total,
    offset,
    samples: rows.map((r) => r.sample),
    inventory: rows.map(({ sample, code, source, model, available }) => ({
      path: sample.path,
      ...(code && { code }),
      source,
      model,
      prompt: offline ? undefined : prompt(id, known, sample.path),
      url:
        available && !offline
          ? '/api/sync?' +
            new URLSearchParams({
              project: id,
              sample: sample.sample_id!,
              v: sample.content_sha256 || known,
            })
          : undefined,
    })),
  }
}

export function firstPage(
  db: DatabaseSync,
  id: string,
  known: string,
  query: CatalogQuery,
  offline: boolean,
  prompt: PromptLookup,
) {
  return read(db, id, known, () => ({
    query,
    counts: counts(db, id),
    page: page(
      id,
      known,
      offline,
      prompt,
      0,
      queryPage(db, id, query, 0, pageSize),
    ),
  }))
}

export function browse(
  db: DatabaseSync,
  params: Record<string, unknown>,
  prompt: PromptLookup,
) {
  const {
    id,
    known,
    action,
    paths,
    ids,
    instruction,
    offset = 0,
    limit = pageSize,
  } = params
  if (
    typeof id !== 'string' ||
    typeof known !== 'string' ||
    (paths !== undefined && ids !== undefined)
  )
    return invalid()
  const query = parseQuery(params.query)
  const offline = params.offline === true
  return read(db, id, known, () => {
    const details = (rows: CatalogRow[]) =>
      page(id, known, offline, prompt, 0, { total: rows.length, rows })
    switch (action) {
      case 'page': {
        if (
          typeof offset !== 'number' ||
          !Number.isSafeInteger(offset) ||
          offset < 0 ||
          typeof limit !== 'number' ||
          !Number.isInteger(limit) ||
          limit < 1 ||
          limit > 128
        )
          return invalid()
        return page(
          id,
          known,
          offline,
          prompt,
          offset,
          queryPage(db, id, query, offset, limit),
        )
      }
      case 'rows': {
        const list = keys(ids === undefined ? paths : ids, 100)
        const rows = queryRows(db, id, list, ids !== undefined)
        if (rows.length !== list.length)
          throw new SyncError('部分样本已不可用，请重新同步。', 409)
        return details(rows)
      }
      case 'refs':
        return queryRefs(
          db,
          id,
          query,
          paths === undefined && ids === undefined
            ? undefined
            : keys(ids === undefined ? paths : ids),
          ids !== undefined,
        )
      case 'scope': {
        if (ids !== undefined) return invalid()
        if (paths === undefined) {
          const result = queryPage(db, id, query, 0, 100)
          if (result.total > 100) return invalid()
          return page(id, known, offline, prompt, 0, result)
        }
        const list = keys(paths, 100)
        const matched = queryRefs(db, id, query, list)
        if (matched.length !== list.length)
          throw new SyncError('选择范围已变化，请重新选择。', 409)
        return details(
          queryRows(
            db,
            id,
            matched.map((r) => r.path),
          ),
        )
      }
      case 'propose': {
        if (
          typeof instruction !== 'string' ||
          !instruction.trim() ||
          instruction.length > 8000 ||
          ids !== undefined
        )
          return invalid()
        const list = paths === undefined ? undefined : keys(paths)
        const samples = querySamples(db, id, query, list)
        if (list && list.length !== samples.length)
          throw new SyncError('选择范围已变化。', 409)
        const categories = db
          .prepare(
            "SELECT json_extract(cached,'$.meta.categories') AS cats FROM projects WHERE id=?",
          )
          .get(id)!.cats
        const result = propose(
          instruction,
          samples,
          JSON.parse(String(categories)),
        )
        const changed = new Set(result.changes.slice(0, 100).map((c) => c.path))
        return {
          ...result,
          previous: samples.filter((s) => changed.has(s.path)),
        }
      }
      case 'warnings': {
        if (
          typeof offset !== 'number' ||
          !Number.isSafeInteger(offset) ||
          offset < 0
        )
          return invalid()
        return db
          .prepare(
            `SELECT w.value FROM projects p, json_each(p.cached,'$.warnings') w
          WHERE p.id=? ORDER BY w.key LIMIT 50 OFFSET ?`,
          )
          .all(id, offset)
          .map((r) => String(r.value))
      }
      case 'export': {
        const saved = db
          .prepare('SELECT cached FROM projects WHERE id=?')
          .get(id)
        return (JSON.parse(String(saved!.cached)) as { meta: Meta }).meta
      }
      default:
        return invalid()
    }
  })
}
