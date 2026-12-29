import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { Meta, Sample } from '../../shared/library.ts'

export type Projection = {
  fingerprint?: string
  initialized: boolean
  meta: Meta
  inventory: {
    path: string
    code?: string
    exists: boolean
    archived: boolean
    deleted: boolean
    source?: string
    model?: string
  }[]
}

// read-only previews have provisional UUIDs. Only the path is stable until
// initialization gives the project its persistent sample IDs.
export function mediaId(state: { initialized: boolean }, sample: Sample) {
  return state.initialized && sample.sample_id
    ? sample.sample_id
    : createHash('sha256').update(sample.path).digest('hex')
}

const additions = [
  ['title', "TEXT NOT NULL DEFAULT ''"],
  ['subcategory', "TEXT NOT NULL DEFAULT ''"],
  ['content_sha256', 'TEXT'],
  ['review_required', 'INTEGER NOT NULL DEFAULT 0'],
] as const

// Keep the original primary key, unique path constraint and filter index.
// Only the first connection to an older library needs to take a write lock.
export function ensureSampleIndex(db: DatabaseSync) {
  const missing = () => {
    const columns = new Set(
      db
        .prepare('PRAGMA table_info(samples)')
        .all()
        .map((col) => col.name),
    )
    return additions.filter(([name]) => !columns.has(name))
  }
  let migrated = false
  if (missing().length) {
    db.exec('BEGIN IMMEDIATE')
    try {
      // Another connection may have migrated the table while we were waiting.
      const pending = missing()
      for (const [name, definition] of pending)
        db.exec(`ALTER TABLE samples ADD COLUMN ${name} ${definition}`)
      migrated = pending.length > 0
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  // Active and available differ: a registered missing image remains visible.
  // Keep presentation order separate from the durable sample annotations.
  db.exec(`CREATE TABLE IF NOT EXISTS sample_catalog(
    project TEXT NOT NULL, sample_id TEXT NOT NULL, position INTEGER NOT NULL,
    source TEXT NOT NULL, model TEXT, code TEXT, search_text TEXT NOT NULL,
    title_rank INTEGER NOT NULL, category_rank INTEGER NOT NULL,
    PRIMARY KEY(project,sample_id),
    FOREIGN KEY(project,sample_id) REFERENCES samples(project,sample_id) ON DELETE CASCADE
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS catalog_position ON sample_catalog(project,position);
  CREATE INDEX IF NOT EXISTS catalog_name ON sample_catalog(project,title_rank,position);
  CREATE INDEX IF NOT EXISTS catalog_category ON sample_catalog(project,category_rank,position);
  CREATE INDEX IF NOT EXISTS sample_decisions ON samples(project,decision,category,sample_id);
  CREATE TABLE IF NOT EXISTS sample_catalog_ready(
    project TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE
  );`)
  if (migrated) {
    db.exec('DELETE FROM sample_catalog_ready')
  }
  const hasCode = () =>
    db
      .prepare(
        "SELECT 1 FROM pragma_table_info('sample_catalog') WHERE name='code'",
      )
      .get()
  if (!hasCode()) {
    db.exec('BEGIN IMMEDIATE')
    try {
      if (!hasCode()) {
        db.exec('ALTER TABLE sample_catalog ADD COLUMN code TEXT')
        db.exec('DELETE FROM sample_catalog_ready')
      }
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
}

const { compare } = new Intl.Collator('zh-CN')
// SQLite has no built-in Chinese collation. Persist sparse ranks so reading
// any page is an indexed SQL ORDER BY, including for equivalent labels.
// Leave gaps to avoid rewriting all later titles when one name is inserted.
function ranks(labels: Set<string>, known: Map<string, number>) {
  const values = [...labels]
  if (values.every((v) => known.has(v))) return known
  values.sort(compare)
  const gap = 1 << 24
  let lower = 0
  for (let start = 0; start < values.length;) {
    let end = start
    while (end < values.length && !known.has(values[end])) end++
    const slots = end - start + 1
    const upper = known.get(values[end]) ?? lower + slots * gap
    const step = Math.floor((upper - lower) / slots)
    if (step < 1 || !Number.isSafeInteger(upper)) {
      // Exhausted gap or ICU ordering change. Rebalance only this sort key.
      values.forEach((v, i) => known.set(v, (i + 1) * gap))
      break
    }
    for (let i = start; i < end; i++) {
      known.set(values[i], lower + (i - start + 1) * step)
    }
    start = end + 1
    lower = upper
  }
  for (let i = 1; i < values.length; i++) {
    if (compare(values[i - 1], values[i]) === 0)
      known.set(values[i], known.get(values[i - 1])!)
  }
  return known
}

// The caller's transaction commits these changes with the project snapshot.
// Compare the entire projection once, then bind SQL only for changed rows.
export function updateSampleIndex(
  db: DatabaseSync,
  id: string,
  state: Projection,
) {
  const inventory = new Map(state.inventory.map((item) => [item.path, item]))
  const paths = new Set<string>()
  const incoming = new Map<string, Sample>()
  const titles = new Set<string>()
  const categories = new Set<string>()
  for (const sample of state.meta.samples) {
    const key = mediaId(state, sample)
    if (incoming.has(key) || paths.has(sample.path))
      throw new Error('样本 ID 或路径重复，未更新索引。')
    incoming.set(key, sample)
    paths.add(sample.path)
    const item = inventory.get(sample.path)
    if (item && !item.archived && !item.deleted) {
      titles.add(sample.title)
      categories.add(sample.category)
    }
  }

  const previous = db
    .prepare(
      `SELECT s.*,c.position,c.source,c.model,c.code,c.title_rank,c.category_rank
    FROM samples s LEFT JOIN sample_catalog c USING(project,sample_id)
    WHERE s.project=?`,
    )
    .all(id)
  const remove = db.prepare(
    'DELETE FROM samples WHERE project=? AND sample_id=?',
  )
  const changes = { inserted: 0, updated: 0, deleted: 0 }
  const kept = new Map<string, (typeof previous)[number]>()
  const titleRanks = new Map<string, number>()
  const categoryRanks = new Map<string, number>()
  for (const row of previous) {
    if (row.position !== null) {
      titleRanks.set(String(row.title), Number(row.title_rank))
      categoryRanks.set(String(row.category), Number(row.category_rank))
    }
    const key = String(row.sample_id)
    const sample = incoming.get(key)
    // Free occupied paths before inserts or updates. Swaps and identity
    // changes only replace the colliding rows. Simple renames update in place.
    if (!sample || (sample.path !== row.path && paths.has(String(row.path)))) {
      changes.deleted += Number(remove.run(id, key).changes)
    } else {
      kept.set(key, row)
    }
  }
  ranks(titles, titleRanks)
  ranks(categories, categoryRanks)
  const hide = db.prepare(
    'DELETE FROM sample_catalog WHERE project=? AND sample_id=?',
  )
  const show = db.prepare(`INSERT INTO sample_catalog
    (project,sample_id,position,source,model,code,search_text,title_rank,category_rank)
    VALUES(?,?,?,?,?,?,?,?,?)
    ON CONFLICT(project,sample_id) DO UPDATE SET position=excluded.position,
    source=excluded.source,model=excluded.model,code=excluded.code,search_text=excluded.search_text,
    title_rank=excluded.title_rank,category_rank=excluded.category_rank`)

  const insert = db.prepare(`INSERT INTO samples
    (path,title,category,subcategory,decision,note,available,content_sha256,review_required,project,sample_id)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
  const update = db.prepare(`UPDATE samples
    SET path=?,title=?,category=?,subcategory=?,decision=?,note=?,available=?,content_sha256=?,review_required=?
    WHERE project=? AND sample_id=?`)
  let position = 0
  for (const [key, sample] of incoming) {
    const item = inventory.get(sample.path)
    const available = Number(!!item?.exists && !item.archived && !item.deleted)
    // Missing samples retain their historical digest in meta only.
    const digest = item?.exists ? (sample.content_sha256 ?? null) : null
    const review = Number(sample.review_required ?? false)
    const subcategory = sample.subcategory ?? ''
    const old = kept.get(key)
    const sameText =
      old &&
      old.path === sample.path &&
      old.title === sample.title &&
      old.category === sample.category &&
      old.subcategory === subcategory &&
      old.note === sample.note
    if (!(
      sameText &&
      old.decision === sample.decision &&
      old.available === available &&
      old.content_sha256 === digest &&
      old.review_required === review
    )) {
      const result = (old ? update : insert).run(
        sample.path,
        sample.title,
        sample.category,
        subcategory,
        sample.decision,
        sample.note,
        available,
        digest,
        review,
        id,
        key,
      )
      changes[old ? 'updated' : 'inserted'] += Number(result.changes)
    }
    const ordinal = position++
    if (!item || item.archived || item.deleted) {
      if (old?.position != null) hide.run(id, key)
      continue
    }
    const source = item.source ?? ''
    const model = item.model ?? null
    const code = item.code ?? null
    const titleRank = titleRanks.get(sample.title)!
    const categoryRank = categoryRanks.get(sample.category)!
    if (
      sameText &&
      old.position === ordinal &&
      old.source === source &&
      old.model === model &&
      old.code === code &&
      old.title_rank === titleRank &&
      old.category_rank === categoryRank
    )
      continue
    const text = [
      code ?? '',
      sample.title,
      sample.path,
      sample.category,
      subcategory,
      sample.note,
    ]
      .join(' ')
      .toLowerCase()
    show.run(
      id,
      key,
      ordinal,
      source,
      model,
      code,
      text,
      titleRank,
      categoryRank,
    )
  }
  db.prepare(
    'INSERT OR IGNORE INTO sample_catalog_ready(project) VALUES(?)',
  ).run(id)
  return changes
}
