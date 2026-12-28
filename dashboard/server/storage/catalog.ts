import type { DatabaseSync } from 'node:sqlite'
import type { CatalogCounts, CatalogQuery, CatalogRow } from '../../shared/catalog.ts'
import type { Sample, Status } from '../../shared/library.ts'
import { updateSampleIndex, type Projection } from './sample-index.ts'

// A library can have a valid pre-pagination scan, including an offline or
// read-only project. Backfill once from that projection, never from a request.
// The marker also distinguishes empty projects from incomplete migrations.
export function ensureCatalog(db: DatabaseSync, id: string, state: Projection) {
  const ready = db.prepare('SELECT 1 FROM sample_catalog_ready WHERE project=?')
  if (ready.get(id)) return
  db.exec('SAVEPOINT catalog_backfill')
  try {
    if (!ready.get(id)) {
      if (
        state.fingerprint &&
        !db
          .prepare('SELECT 1 FROM projects WHERE id=? AND fingerprint=?')
          .get(id, state.fingerprint)
      ) {
        throw Error('项目版本已变化，请重新载入。')
      }
      updateSampleIndex(db, id, state)
    }
    db.exec('RELEASE catalog_backfill')
  } catch (error) {
    db.exec('ROLLBACK TO catalog_backfill; RELEASE catalog_backfill')
    throw error
  }
}

const columns = `s.path,s.sample_id,s.title,s.category,s.subcategory,s.decision,s.note,
    s.review_required,s.content_sha256,s.available,c.source,c.model,c.code`
const joined = 'sample_catalog c JOIN samples s USING(project,sample_id)'

type Row = {
  path: string
  sample_id: string
  title: string
  category: string
  subcategory: string
  decision: Status
  note: string
  review_required: number
  content_sha256: string | null
  available: number
  source: string
  model: string | null
  code: string | null
}

function sample(row: Row): Sample {
  return {
    path: row.path,
    sample_id: row.sample_id,
    title: row.title,
    category: row.category,
    ...(row.subcategory ? { subcategory: row.subcategory } : {}),
    decision: row.decision,
    note: row.note,
    ...(row.review_required && { review_required: true }),
    ...(row.content_sha256 && { content_sha256: row.content_sha256 }),
  }
}
function unpack(row: Row): CatalogRow {
  return {
    sample: sample(row),
    source: row.source,
    ...(row.code !== null && { code: row.code }),
    ...(row.model !== null && { model: row.model }),
    available: !!row.available,
  }
}

function filter(
  id: string,
  query: CatalogQuery,
  keys?: string[],
  byId = false,
) {
  const where = ['c.project=?']
  const args = [id]
  if (query.category !== null) {
    where.push('s.category=?')
    args.push(query.category)
  }
  if (query.subcategory !== null) {
    where.push('s.subcategory=?')
    args.push(query.subcategory)
  }
  if (query.decision !== null) {
    where.push('s.decision=?')
    args.push(query.decision)
  }
  // instr preserves the original literal substring search, including % and _.
  const text = query.search.trim().toLowerCase()
  if (text) {
    where.push('instr(c.search_text,?)>0')
    args.push(text)
  }
  if (keys) {
    where.push(
      (byId ? 's.sample_id' : 's.path') +
        ' IN (SELECT value FROM json_each(?))',
    )
    args.push(JSON.stringify(keys))
  }
  // Only fixed fragments enter SQL. Position is a unique, deterministic tie
  // breaker for names/categories that compare equal under zh-CN collation.
  const order =
    query.sort === 'name'
      ? 'c.title_rank,c.position'
      : query.sort === 'category'
        ? 'c.category_rank,c.position'
        : query.sort === 'reverse'
          ? 'c.position DESC'
          : 'c.position'
  const predicate = ' WHERE ' + where.join(' AND ')
  const sort = ' ORDER BY ' + order
  return {
    predicate,
    sort,
    ordered: ' FROM ' + joined + predicate + sort,
    args,
  }
}

export function queryPage(
  db: DatabaseSync,
  id: string,
  query: CatalogQuery,
  offset: number,
  limit: number,
) {
  const { predicate, sort, args } = filter(id, query)
  // On ordinary scrolls and text searches, skip the samples join for both
  // the count and rows before the offset. Only hydrate the current page.
  const from =
    query.category === null &&
    query.subcategory === null &&
    query.decision === null
      ? 'sample_catalog c'
      : joined
  const clause = ' FROM ' + from + predicate
  const total = Number(
    db.prepare('SELECT count(*) AS n' + clause).get(...args)!.n,
  )
  const rows = db
    .prepare(
      `SELECT ${columns} FROM (
      SELECT c.project,c.sample_id ${clause}${sort} LIMIT ? OFFSET ?
    ) windowed JOIN sample_catalog c USING(project,sample_id)
    JOIN samples s USING(project,sample_id)${sort}`,
    )
    .all(...args, limit, offset) as Row[]
  return { total, rows: rows.map(unpack) }
}

export function counts(db: DatabaseSync, id: string): CatalogCounts {
  const result: CatalogCounts = {
    total: 0,
    byCategory: [],
    byDecision: { accepted: 0, pending: 0, rejected: 0 },
  }
  const categories = new Map<string, number>()
  const bySub = new Map<string, Map<string, number>>()
  const groups = db
    .prepare(
      `SELECT s.category,s.subcategory,s.decision,count(*) AS n FROM ${joined}
    WHERE c.project=? GROUP BY s.decision,s.category,s.subcategory`,
    )
    .all(id)
  for (const group of groups) {
    const n = Number(group.n)
    const category = String(group.category)
    const subcategory = String(group.subcategory)
    result.total += n
    result.byDecision[group.decision as Status] += n
    categories.set(category, (categories.get(category) ?? 0) + n)
    if (category && subcategory) {
      let subMap = bySub.get(category)
      if (!subMap) {
        subMap = new Map()
        bySub.set(category, subMap)
      }
      subMap.set(subcategory, (subMap.get(subcategory) ?? 0) + n)
    }
  }
  result.byCategory = [...categories]
  if (bySub.size) {
    result.bySubcategory = Object.fromEntries(
      [...bySub].map(([cat, subMap]) => [cat, [...subMap]]),
    )
  }
  return result
}

// Selection uses the same predicates and order as paging. Only return
// identifiers unless the caller explicitly needs sample fields.
export function queryRefs(
  db: DatabaseSync,
  id: string,
  query: CatalogQuery,
  keys?: string[],
  byId = false,
) {
  const { ordered, args } = filter(id, query, keys, byId)
  return db
    .prepare('SELECT s.path,s.sample_id' + ordered)
    .all(...args)
    .map(({ path, sample_id }) => ({
      path: String(path),
      sample_id: String(sample_id),
    }))
}

export function querySamples(
  db: DatabaseSync,
  id: string,
  query: CatalogQuery,
  paths?: string[],
): Sample[] {
  const { ordered, args } = filter(id, query, paths)
  const rows = db.prepare('SELECT ' + columns + ordered).all(...args) as Row[]
  return rows.map(sample)
}

// Bind a single JSON array to support wide selections without hitting
// SQLite's parameter limit. Preserve caller order even across page boundaries.
export function queryRows(
  db: DatabaseSync,
  id: string,
  keys: string[],
  byId = false,
): CatalogRow[] {
  const field = byId ? 's.sample_id' : 's.path'
  const rows = db
    .prepare(
      `SELECT ${columns} FROM json_each(?) k
    CROSS JOIN samples s JOIN sample_catalog c USING(project,sample_id)
    WHERE s.project=? AND ${field}=k.value ORDER BY k.key`,
    )
    .all(JSON.stringify(keys), id) as Row[]
  return rows.map(unpack)
}
