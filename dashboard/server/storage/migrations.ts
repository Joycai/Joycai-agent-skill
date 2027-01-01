import type { DatabaseSync } from 'node:sqlite'

export const CURRENT_SCHEMA_VERSION = 5

function hasColumn(db: DatabaseSync, table: string, column: string): boolean {
  return !!db
    .prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name=?`)
    .get(column)
}

function addMissingColumns(
  db: DatabaseSync,
  table: string,
  additions: ReadonlyArray<readonly [string, string]>,
): string[] {
  const missing = additions.filter(([name]) => !hasColumn(db, table, name))
  if (!missing.length) return []
  db.exec('BEGIN IMMEDIATE')
  try {
    const added: string[] = []
    for (const [name, definition] of missing) {
      if (!hasColumn(db, table, name)) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`)
        added.push(name)
      }
    }
    db.exec('COMMIT')
    return added
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function migrateV1(db: DatabaseSync) {
  // Core project, sample, scan, operation tables
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects(
      id TEXT PRIMARY KEY, root TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
      project_id TEXT, fingerprint TEXT, cached TEXT, stamp TEXT,
      dirty INTEGER NOT NULL DEFAULT 0, opened INTEGER NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0, pinned_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS samples(
      project TEXT REFERENCES projects(id) ON DELETE CASCADE, sample_id TEXT,
      path TEXT NOT NULL, category TEXT NOT NULL, decision TEXT NOT NULL,
      note TEXT NOT NULL, available INTEGER NOT NULL,
      PRIMARY KEY(project,sample_id), UNIQUE(project,path)
    );
    CREATE INDEX IF NOT EXISTS sample_filters ON samples(project,category,decision);
    CREATE TABLE IF NOT EXISTS project_scans(
      project TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      fingerprint TEXT NOT NULL, cache TEXT NOT NULL, has_prompts INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS operations(
      id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id),
      request TEXT NOT NULL, state TEXT NOT NULL, created INTEGER NOT NULL
    );
  `)

  // Upgrade older samples table before creating indexes / catalog
  addMissingColumns(db, 'samples', [
    ['title', "TEXT NOT NULL DEFAULT ''"],
    ['subcategory', "TEXT NOT NULL DEFAULT ''"],
    ['content_sha256', 'TEXT'],
    ['review_required', 'INTEGER NOT NULL DEFAULT 0'],
  ])

  // Catalog projection & readiness
  db.exec(`
    CREATE TABLE IF NOT EXISTS sample_catalog(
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
    );
  `)
  const addedCatalog = addMissingColumns(db, 'sample_catalog', [
    ['code', 'TEXT'],
  ])
  if (addedCatalog.includes('code')) {
    db.exec('DELETE FROM sample_catalog_ready')
  }

  // Undo log
  db.exec(`
    CREATE TABLE IF NOT EXISTS sample_undo(
      seq INTEGER PRIMARY KEY,project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      id TEXT UNIQUE NOT NULL,from_hash TEXT NOT NULL,to_hash TEXT NOT NULL,
      revision INTEGER NOT NULL,delta TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sample_undo_project ON sample_undo(project,seq);
  `)

  // Static page rebuild queue
  db.exec(`
    CREATE TABLE IF NOT EXISTS rebuild_jobs(
      project TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      fingerprint TEXT NOT NULL, revision INTEGER NOT NULL, state TEXT NOT NULL,
      first_at INTEGER NOT NULL, due INTEGER NOT NULL, attempts INTEGER NOT NULL,
      error TEXT, mode TEXT, owner TEXT, pid INTEGER, lease INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS rebuild_due ON rebuild_jobs(due) WHERE state!='ready';
  `)

  // AI agent runs & vision request log
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_runs(
      run TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id), thread TEXT NOT NULL,
      model TEXT NOT NULL, context TEXT NOT NULL, started INTEGER NOT NULL, state TEXT NOT NULL,
      question TEXT NOT NULL, answer TEXT, usage TEXT, calls TEXT, proposal TEXT, digest TEXT, expires INTEGER
    );
    CREATE TABLE IF NOT EXISTS vision_requests(
      run TEXT PRIMARY KEY REFERENCES agent_runs(run) ON DELETE CASCADE,
      verified_at INTEGER NOT NULL, image_count INTEGER NOT NULL, requested_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS agent_history ON agent_runs(project,thread,started);
    CREATE UNIQUE INDEX IF NOT EXISTS agent_busy ON agent_runs(project,thread) WHERE state='running';
  `)

  // Batch vision jobs & cache
  db.exec(`
    CREATE TABLE IF NOT EXISTS batch_jobs(
      project TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE, job TEXT UNIQUE NOT NULL,
      config TEXT NOT NULL, context TEXT NOT NULL, state TEXT NOT NULL, error TEXT,
      total INTEGER NOT NULL, done INTEGER NOT NULL, cached INTEGER NOT NULL,
      calls INTEGER NOT NULL DEFAULT 0, tokens INTEGER NOT NULL DEFAULT 0,
      owner TEXT NOT NULL, pid INTEGER NOT NULL, heartbeat INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS batch_items(
      job TEXT REFERENCES batch_jobs(job) ON DELETE CASCADE, ordinal INTEGER, sample TEXT NOT NULL,
      sha TEXT NOT NULL, PRIMARY KEY(job,ordinal)
    );
    CREATE TABLE IF NOT EXISTS batch_cache(
      project TEXT REFERENCES projects(id) ON DELETE CASCADE, context TEXT, sha TEXT,
      result TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(project,context,sha)
    );
  `)

  // Provider routes & models
  db.exec(`
    CREATE TABLE IF NOT EXISTS provider_routes (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, routeId TEXT NOT NULL UNIQUE,
      endpoint TEXT NOT NULL, auth TEXT NOT NULL, env TEXT, keyRef TEXT,
      version TEXT NOT NULL,
      protocol TEXT NOT NULL DEFAULT 'chat-completions-stream',
      baseUrl TEXT, chatPath TEXT, responsesPath TEXT, geminiPath TEXT,
      messagesPath TEXT, imagesPath TEXT
    );
    CREATE TABLE IF NOT EXISTS models (
      id TEXT PRIMARY KEY, providerId TEXT NOT NULL REFERENCES provider_routes(id) ON DELETE CASCADE,
      name TEXT NOT NULL, model TEXT NOT NULL, temperature REAL, maxTokens INTEGER NOT NULL,
      stamp TEXT NOT NULL, verifiedAt INTEGER, chosen INTEGER NOT NULL DEFAULT 0,
      visionVerifiedAt INTEGER,
      category TEXT NOT NULL DEFAULT 'llm',
      protocol TEXT NOT NULL DEFAULT 'chat-completions',
      streaming INTEGER NOT NULL DEFAULT 1,
      supportsVision INTEGER NOT NULL DEFAULT 0,
      supportsImageEdit INTEGER NOT NULL DEFAULT 0,
      defaultAspectRatio TEXT,
      defaultImageQuality TEXT,
      defaultImageResolution TEXT,
      defaultImageFormat TEXT,
      defaultImageBackground TEXT,
      chosenImage INTEGER NOT NULL DEFAULT 0,
      contextWindow INTEGER NOT NULL DEFAULT 262144,
      reasoningEfforts TEXT NOT NULL DEFAULT '[]',
      defaultEffort TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS default_model ON models(chosen) WHERE chosen=1;
    CREATE UNIQUE INDEX IF NOT EXISTS default_image_model ON models(chosenImage) WHERE chosenImage=1;
  `)
  addMissingColumns(db, 'provider_routes', [
    ['baseUrl', 'TEXT'],
    ['chatPath', 'TEXT'],
    ['responsesPath', 'TEXT'],
    ['geminiPath', 'TEXT'],
    ['messagesPath', 'TEXT'],
    ['imagesPath', 'TEXT'],
  ])
  addMissingColumns(db, 'models', [
    ['visionVerifiedAt', 'INTEGER'],
    ['category', "TEXT NOT NULL DEFAULT 'llm'"],
    ['protocol', "TEXT NOT NULL DEFAULT 'chat-completions'"],
    ['streaming', 'INTEGER NOT NULL DEFAULT 1'],
    ['supportsVision', 'INTEGER NOT NULL DEFAULT 0'],
    ['supportsImageEdit', 'INTEGER NOT NULL DEFAULT 0'],
    ['defaultAspectRatio', 'TEXT'],
    ['defaultImageQuality', 'TEXT'],
    ['defaultImageResolution', 'TEXT'],
    ['defaultImageFormat', 'TEXT'],
    ['defaultImageBackground', 'TEXT'],
    ['chosenImage', 'INTEGER NOT NULL DEFAULT 0'],
    ['contextWindow', 'INTEGER NOT NULL DEFAULT 262144'],
    ['reasoningEfforts', "TEXT NOT NULL DEFAULT '[]'"],
    ['defaultEffort', 'TEXT'],
  ])
}

export function ensureProjectColumns(db: DatabaseSync) {
  addMissingColumns(db, 'projects', [
    ['pinned', 'INTEGER NOT NULL DEFAULT 0'],
    ['pinned_at', 'INTEGER'],
  ])
}

export function ensureProviderColumns(db: DatabaseSync) {
  addMissingColumns(db, 'provider_routes', [
    ['baseUrl', 'TEXT'],
    ['chatPath', 'TEXT'],
    ['responsesPath', 'TEXT'],
    ['geminiPath', 'TEXT'],
    ['messagesPath', 'TEXT'],
    ['imagesPath', 'TEXT'],
  ])
  addMissingColumns(db, 'models', [
    ['visionVerifiedAt', 'INTEGER'],
    ['category', "TEXT NOT NULL DEFAULT 'llm'"],
    ['protocol', "TEXT NOT NULL DEFAULT 'chat-completions'"],
    ['streaming', 'INTEGER NOT NULL DEFAULT 1'],
    ['supportsVision', 'INTEGER NOT NULL DEFAULT 0'],
    ['supportsImageEdit', 'INTEGER NOT NULL DEFAULT 0'],
    ['defaultAspectRatio', 'TEXT'],
    ['defaultImageQuality', 'TEXT'],
    ['defaultImageResolution', 'TEXT'],
    ['defaultImageFormat', 'TEXT'],
    ['defaultImageBackground', 'TEXT'],
    ['chosenImage', 'INTEGER NOT NULL DEFAULT 0'],
    ['contextWindow', 'INTEGER NOT NULL DEFAULT 262144'],
    ['reasoningEfforts', "TEXT NOT NULL DEFAULT '[]'"],
    ['defaultEffort', 'TEXT'],
  ])
  db.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS default_image_model ON models(chosenImage) WHERE chosenImage=1',
  )
}

export function ensureBatchColumns(db: DatabaseSync) {
  addMissingColumns(db, 'batch_jobs', [['started_at', 'INTEGER']])
}

export function runMigrations(db: DatabaseSync) {
  const row = db.prepare('PRAGMA user_version').get() as
    | { user_version: number }
    | undefined
  const version = Number(row?.user_version ?? 0)
  if (version >= CURRENT_SCHEMA_VERSION) {
    return
  }
  // Always run idempotent v1 if schema version is 0 so pre-migration DBs
  // upgrade cleanly and non-destructively in place.
  if (version < 1) {
    migrateV1(db)
    ensureProjectColumns(db)
    ensureBatchColumns(db)
    db.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION}`)
  } else if (version < CURRENT_SCHEMA_VERSION) {
    ensureProjectColumns(db)
    ensureProviderColumns(db)
    ensureBatchColumns(db)
    db.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION}`)
  }
}
