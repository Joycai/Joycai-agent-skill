// Trusted local bridge. Paths enter only via the native picker or local CLI.
import { execFile } from 'node:child_process'
import { randomUUID, createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { constants, mkdirSync, watch, type FSWatcher } from 'node:fs'
import { realpath, stat, readFile, lstat, open } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import * as queue from './rebuild.ts'
import { preview } from './preview.ts'
import {
  ensureSampleIndex,
  updateSampleIndex,
  mediaId,
} from './sample-index.ts'
import type { Meta, Change, CategoryOp, Sample } from '../app/library'

import { SyncError } from './sync-error.ts'
import { firstPage } from './browse.ts'
import { ensureCatalog } from './catalog.ts'
import { checkpoint, saveUndo, ensureUndo } from './undo.ts'
import type { CatalogQuery } from '../app/catalog'
export { SyncError }
type Item = {
  path: string
  code?: string
  source: string
  exists: boolean
  archived: boolean
  deleted: boolean
  model?: string
  prompt?: string
}
type State = {
  title: string
  meta: Meta
  inventory: Item[]
  fingerprint: string
  initialized: boolean
  needs_sync: boolean
  needs_build: boolean
  warnings?: string[]
  buildError?: string
}
type Row = {
  id: string
  root: string
  project_id: string | null
  fingerprint: string | null
  dirty: number
  stamp: string | null
}
export type ImageImport = {
  run: string
  engine: 'agy' | 'codex'
  mode?: 'generate' | 'edit'
  source?: string
  sources?: string[]
  prompt: string
  png: string
  sha256: string
  category?: string
  subcategory?: string
}
export type FileImport = {
  directory: string
  filename: string
  bytes: string
  sha256: string
  title?: string
  category?: string
  subcategory?: string
  decision?: 'pending' | 'accepted' | 'rejected'
  note?: string
}
export type FileReplacement = {
  path: string
  expected_target_sha256: string
  bytes: string
  sha256: string
  reason: string
  category?: string
  subcategory?: string
  decision?: 'pending' | 'accepted' | 'rejected'
  note?: string
}
export type { CategoryOp }
type Mutation = {
  operation_id: string
  base_revision: number
  fingerprint: string
  changes: Change[]
  categories: string[]
  subcategories?: Record<string, string[]>
  category_op?: CategoryOp
}
const skill = resolve(
  process.cwd(),
  '../plugins/reference-image-studio/skills/reference-image-dashboard/scripts/dashboard.py',
)

export function connect() {
  const dir = process.env.FRAMEBASE_DATA_DIR || join(process.cwd(), '.local')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(dir, 'library.sqlite'))
  db.exec(`
    PRAGMA busy_timeout=5000;
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS projects(
      id TEXT PRIMARY KEY, root TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
      project_id TEXT, fingerprint TEXT, cached TEXT, stamp TEXT,
      dirty INTEGER NOT NULL DEFAULT 0, opened INTEGER NOT NULL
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
  ensureSampleIndex(db)
  ensureUndo(db)
  queue.ensureRebuildQueue(db)
  return db
}

function run(program: string, args: string[], input?: string): Promise<string> {
  return new Promise((accept, reject) => {
    const env = { ...process.env }
    for (const name of Object.keys(env))
      if (name.toUpperCase().startsWith('FRAMEBASE_KEY_')) delete env[name]
    const child = execFile(
      program,
      args,
      {
        encoding: 'utf8',
        windowsHide: true,
        env,
        timeout: 180000,
        maxBuffer: 64 * 1024 * 1024,
      },
      (error, out, stderr) => {
        if (!error) return accept(out)
        if (error.code === 3)
          return reject(
            new SyncError(
              '项目已在其他窗口或 Skill 中更新，请重新载入后核对修改。',
              409,
            ),
          )
        const detail = stderr.trim().split('\n').pop()?.slice(0, 400)
        reject(
          new SyncError(
            error.code === 'ENOENT'
              ? '找不到 ' + program + '，请检查本机环境。'
              : detail || '命令中断或超时，请重新同步检查磁盘状态。',
            error.code === 'ENOENT' ? 503 : 422,
          ),
        )
      },
    )
    child.stdin?.on('error', () => {})
    child.stdin?.end(input)
  })
}

export async function chooseDirectory() {
  try {
    const result =
      process.platform === 'darwin'
        ? await run('/usr/bin/osascript', [
            '-e',
            'POSIX path of (choose folder with prompt "选择 Reference Image Studio 项目根目录")',
          ])
        : process.platform === 'win32'
          ? await run('powershell.exe', [
              '-NoProfile',
              '-STA',
              '-Command',
              "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Add-Type -AssemblyName System.Windows.Forms; $picker=New-Object System.Windows.Forms.FolderBrowserDialog; if($picker.ShowDialog() -eq 'OK'){$picker.SelectedPath}",
            ])
          : await run('zenity', ['--file-selection', '--directory'])
    const path = result.replace(/\r?\n$/, '')
    if (path && isAbsolute(path)) return path
  } catch (err) {
    if (err instanceof SyncError && err.status === 503)
      throw new SyncError(
        '没有可用的系统目录选择器，请在 dashboard 目录运行 pnpm connect "项目路径"。',
        503,
      )
  }
  throw new SyncError('未选择项目目录。', 400)
}

async function verify(root: string) {
  // Never follow a replacement root or a symlink to a different .studio.
  if ((await realpath(root)) !== root)
    throw new SyncError('项目目录已被替换，请重新连接。', 409)
  for (const name of ['.studio', '.studio/project.json']) {
    if ((await lstat(join(root, name))).isSymbolicLink())
      throw new SyncError('项目登记入口不能是符号链接。')
  }
  if (!(await stat(join(root, '.studio/project.json'))).isFile())
    throw new SyncError('缺少项目登记表。')
}

// The bridge accepts only signatures from this instance's local library.
// Never accept cache data from a browser request or a project file.
type Scan = { cache: object; hashed: number; reused: number }
type Metrics = {
  quick: boolean
  hashed: number
  reused: number
  inserted: number
  updated: number
  deleted: number
}
const metrics = (): Metrics => ({
  quick: false,
  hashed: 0,
  reused: 0,
  inserted: 0,
  updated: 0,
  deleted: 0,
})
type Snapshot = {
  state: State
  cache: object
  unchanged: boolean
  incremental?: boolean
}

// Keep prompts out of SQLite, including after a quick hit. When the server
// restarts, a project with prompts needs one incremental inspection to restore
// them for review. Analysis never needs them.
// Concurrent tabs can page through different projects without evicting one
// another's provenance. Retain at most the size of the recent-project list.
const projectPrompts = new Map<
  string,
  { fingerprint: string; prompts: Map<string, string> }
>()

function get(db: DatabaseSync, id: string): Row {
  const row = db
    .prepare(
      'SELECT id,root,project_id,fingerprint,dirty,stamp FROM projects WHERE id=?',
    )
    .get(id)
  if (!row) throw new SyncError('项目未授权，请重新选择目录。', 404)
  return row as Row
}
function stored(db: DatabaseSync, row: Row): State | undefined {
  const raw = db
    .prepare('SELECT cached FROM projects WHERE id=? AND fingerprint=?')
    .get(row.id, row.fingerprint)?.cached
  if (typeof raw !== 'string') return
  try {
    const state: State = JSON.parse(raw)
    if (
      state?.fingerprint === row.fingerprint &&
      Array.isArray(state.inventory) &&
      Array.isArray(state.meta?.samples) &&
      (!row.project_id || state.meta.project_id === row.project_id)
    ) {
      // Build status changes independently of a potentially large projection.
      if (state.initialized) state.needs_build = !!row.dirty
      delete state.buildError
      return state
    }
  } catch {
    /* Rebuild a damaged projection from the project. */
  }
}
function priorScan(db: DatabaseSync, row: Row, analysis = false) {
  const saved = db
    .prepare(
      'SELECT cache,has_prompts FROM project_scans WHERE project=? AND fingerprint=?',
    )
    .get(row.id, row.fingerprint)
  if (!saved) return
  let cache: object
  try {
    cache = JSON.parse(String(saved.cache))
  } catch {
    return
  }
  const state = stored(db, row)
  if (state && saved.has_prompts && !analysis) {
    const recent = projectPrompts.get(row.id)
    if (recent?.fingerprint !== state.fingerprint) return { cache }
    for (const item of state.inventory)
      item.prompt = recent.prompts.get(item.path)
  }
  return { cache, state }
}
async function cli(
  root: string,
  action: 'inspect' | 'build' | 'meta-apply' | 'meta-init',
  stats: Metrics,
  options: {
    prior?: { cache: object; state?: State }
    scope?: string[]
    mutation?: Mutation
    undo?: boolean
    expected?: string
    artwork?: ImageImport
    file_import?: FileImport
    replacement?: FileReplacement
  } = {},
): Promise<Snapshot> {
  await verify(root)
  const { prior, scope, mutation, expected } = options
  const quick = action !== 'meta-init' && !!prior?.state
  const output = await run(
    process.env.FRAMEBASE_PYTHON || 'python3',
    [
      '-I',
      '-B',
      '-X',
      'utf8',
      skill,
      action,
      root,
      '--json',
      '--scan-json',
      ...(expected ? ['--expected-fingerprint', expected] : []),
    ],
    JSON.stringify({
      cache: prior?.cache,
      quick,
      scope,
      mutation,
      undo: options.undo,
      artwork: options.artwork,
      file_import: options.file_import,
      replacement: options.replacement,
    }),
  )
  const result = JSON.parse(output)
  if (
    action === 'inspect' &&
    result?.unchanged === true &&
    quick &&
    prior?.state
  ) {
    stats.quick = true
    stats.reused =
      scope?.length ??
      prior.state.inventory.filter((item) => item.exists).length
    return { state: prior.state, cache: prior.cache, unchanged: true }
  }
  const scan: Scan = result?.scan
  if (
    action === 'build' &&
    result?.incremental === true &&
    scan?.cache &&
    prior?.state &&
    expected === prior.state.fingerprint &&
    result.fingerprint === expected
  ) {
    return {
      state: { ...prior.state, needs_build: false },
      cache: scan.cache,
      unchanged: false,
      incremental: true,
    }
  }
  if (
    action === 'meta-apply' &&
    result?.patched === true &&
    prior?.state &&
    result.meta?.project_id === prior.state.meta.project_id
  ) {
    result.inventory = prior.state.inventory
    result.title = prior.state.title
    delete result.patched
  }
  if (
    !result?.meta ||
    !Array.isArray(result.inventory) ||
    !result.fingerprint ||
    !scan?.cache
  )
    throw new SyncError('Skill 接口版本不兼容。')
  delete result.scan
  if (action === 'inspect') {
    stats.hashed = scan.hashed
    stats.reused = scan.reused
  }
  return { state: result, cache: scan.cache, unchanged: false }
}

export function recents(db: DatabaseSync) {
  return db
    .prepare(
      'SELECT id,title,root AS folder,opened FROM projects ORDER BY opened DESC LIMIT 10',
    )
    .all()
}

export async function register(db: DatabaseSync, path: string) {
  const root = await realpath(resolve(path))
  const prior = db.prepare('SELECT id FROM projects WHERE root=?').get(root)
  const row = prior && get(db, String(prior.id))
  const stats = metrics()
  const loaded = await cli(root, 'inspect', stats, {
    prior: row ? priorScan(db, row) : undefined,
  })
  const { state } = loaded
  if (
    row?.project_id &&
    (!state.initialized || state.meta.project_id !== row.project_id)
  )
    throw new SyncError(
      '此路径已指向不同项目，先核对 .studio/meta.json 与备份。',
      409,
    )
  const id = row?.id ?? 'sync:' + randomUUID()
  db.prepare(
    'INSERT OR IGNORE INTO projects(id,root,title,opened,project_id) VALUES(?,?,?,?,?)',
  ).run(
    id,
    root,
    state.title,
    Date.now(),
    state.initialized ? state.meta.project_id : null,
  )
  const actual = db.prepare('SELECT id FROM projects WHERE root=?').get(root)!
  const registered = get(db, String(actual.id))
  if (
    registered.project_id &&
    (!state.initialized || state.meta.project_id !== registered.project_id)
  )
    throw staleBatch()
  // The CAS baseline must predate inspection. Another process may have
  // registered and edited this root while our first scan was running.
  if (!loaded.unchanged)
    index(
      db,
      row ?? { ...registered, fingerprint: null },
      loaded,
      '',
      true,
      stats,
      true,
    )
  else
    db.prepare('UPDATE projects SET opened=? WHERE id=?').run(
      Date.now(),
      registered.id,
    )
  return registered.id
}

// Directory notifications are hints. A periodic signature pass also catches
// missed notifications. Always check dependencies on open and before use.
type Monitor = {
  handle: FSWatcher
  changed: boolean
  checked: number
  timer: NodeJS.Timeout
}
const monitors = new Map<string, Monitor>()
function observe(root: string) {
  let m = monitors.get(root)
  if (!m) {
    try {
      const handle = watch(
        root,
        { recursive: true, persistent: false },
        (_, name) => {
          if (
            !name ||
            !/^(dashboard[/\\]thumbnails|\.studio[/\\]backups)[/\\]/.test(name)
          )
            monitor.changed = true
        },
      )
      function stop() {
        handle.close()
        monitors.delete(root)
        clearTimeout(monitor.timer)
      }
      const monitor: Monitor = {
        handle,
        changed: true,
        checked: 0,
        timer: setTimeout(stop, 60000).unref(),
      }
      handle.on('error', stop)
      monitors.set(root, monitor)
      m = monitor
    } catch {
      return null
    }
  }
  m.timer.refresh()
  return m
}
async function stamp(root: string) {
  return (
    await Promise.all(
      [
        '.studio/project.json',
        '.studio/meta.json',
        '.studio/categories.json',
        '.studio/dashboard-build.json',
        'dashboard/index.html',
      ].map(async (name) => {
        try {
          const s = await stat(join(root, name), { bigint: true })
          return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join('-')
        } catch {
          return '-'
        }
      }),
    )
  ).join(':')
}

function index(
  db: DatabaseSync,
  row: Row,
  loaded: Snapshot,
  signature: string,
  opened: boolean,
  stats: Metrics,
  registering = false,
  entry?: ReturnType<typeof checkpoint>,
) {
  const { state, cache } = loaded
  const meta = state.meta
  const dirty = state.initialized && (state.needs_build || state.needs_sync)
  const prompts = new Map<string, string>()
  const projected = JSON.stringify({
    ...state,
    inventory: state.inventory.map(({ prompt, ...item }) => {
      if (prompt !== undefined) prompts.set(item.path, prompt)
      return item
    }),
  })
  db.exec('BEGIN IMMEDIATE')
  try {
    const current = get(db, row.id)
    if (
      current.fingerprint !== row.fingerprint &&
      current.fingerprint !== state.fingerprint
    )
      throw new SyncError('项目已在另一窗口更新，请重新同步。', 409)
    // A background publish may have completed while this read was in flight.
    if (
      row.dirty &&
      !current.dirty &&
      dirty &&
      current.fingerprint === state.fingerprint
    ) {
      db.exec('COMMIT')
      state.needs_build = false
      return
    }
    db.prepare(
      `UPDATE projects SET title=?,project_id=?,cached=?,fingerprint=?,dirty=?,stamp=?,
      opened=CASE WHEN ? THEN ? ELSE opened END WHERE id=?`,
    ).run(
      state.title,
      state.initialized ? meta.project_id : null,
      projected,
      state.fingerprint,
      Number(dirty),
      signature,
      Number(opened),
      Date.now(),
      row.id,
    )
    db.prepare(
      `INSERT INTO project_scans(project,fingerprint,cache,has_prompts) VALUES(?,?,?,?)
      ON CONFLICT(project) DO UPDATE SET fingerprint=excluded.fingerprint,cache=excluded.cache,
      has_prompts=excluded.has_prompts`,
    ).run(
      row.id,
      state.fingerprint,
      JSON.stringify(cache),
      Number(prompts.size > 0),
    )
    // Registration alone is read-only. Only opening or editing an initialized
    // project authorizes generation of a missing static page.
    if (registering && dirty && !queue.pageStatus(db, row.id)?.needs_build) {
      // A previous ready record does not authorize a new build from the
      // read-only connect command. Open will queue the newly observed version.
      db.prepare(
        "DELETE FROM rebuild_jobs WHERE project=? AND state='ready'",
      ).run(row.id)
    } else if (state.initialized)
      queue.targetPage(db, row.id, state.fingerprint, meta.revision, dirty)
    const delta = updateSampleIndex(db, row.id, state)
    if (entry) saveUndo(db, row.id, state.fingerprint, meta.revision, entry)
    if (meta.last_operation_id)
      db.prepare(
        "UPDATE operations SET state='applied' WHERE project=? AND id=? AND state!='applied'",
      ).run(row.id, meta.last_operation_id)
    db.exec('COMMIT')
    stats.inserted += delta.inserted
    stats.updated += delta.updated
    stats.deleted += delta.deleted
    projectPrompts.delete(row.id)
    if (prompts.size) {
      if (projectPrompts.size >= 10)
        projectPrompts.delete(projectPrompts.keys().next().value!)
      projectPrompts.set(row.id, { fingerprint: state.fingerprint, prompts })
    }
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

export function lookupPrompt(id: string, known: string, path: string) {
  const recent = projectPrompts.get(id)
  return recent?.fingerprint === known ? recent.prompts.get(path) : undefined
}

// Internal CLI consumers still use a full snapshot. HTTP provides a bounded
// page and an explicit header, never arbitrary extension data or link lists.
function present(
  db: DatabaseSync,
  row: Row,
  state: State,
  stats: Metrics,
  query?: CatalogQuery,
  offline?: string,
) {
  if (query) {
    ensureCatalog(db, row.id, state)
    const {
      schema_version,
      project_id,
      revision,
      categories,
      subcategories,
      samples,
    } = state.meta
    return {
      id: row.id,
      title: state.title,
      folder: row.root,
      initialized: state.initialized,
      needs_build: state.needs_build,
      fingerprint: state.fingerprint,
      offline,
      scan: stats,
      warningCount: state.warnings?.length ?? 0,
      warnings: state.warnings?.slice(0, 50),
      recordCount: samples.length,
      meta: {
        schema_version,
        project_id,
        revision,
        categories,
        ...(subcategories !== undefined && { subcategories }),
      },
      ...firstPage(
        db,
        row.id,
        state.fingerprint,
        query,
        !!offline,
        lookupPrompt,
      ),
    }
  }
  const ids = new Map(state.meta.samples.map((s) => [s.path, s]))
  const inventory = state.inventory
    .filter((x) => !x.archived && !x.deleted)
    .map((item) => {
      const sample = ids.get(item.path)!
      const params = new URLSearchParams({
        project: row.id,
        sample: mediaId(state, sample),
        v: sample.content_sha256 || state.fingerprint,
      })
      return {
        ...item,
        url: !offline && item.exists ? '/api/sync?' + params : undefined,
      }
    })
  return {
    ...state,
    id: row.id,
    folder: row.root,
    inventory,
    offline,
    scan: stats,
  }
}

// Next can load the route and the Node instrumentation hook in separate
// bundles. Share foreground activity so the scheduler yields to active edits.
const runtime = globalThis as typeof globalThis & {
  framebaseEdits?: Map<string, Promise<unknown>>
  framebaseWorker?: NodeJS.Timeout
}
const pending = (runtime.framebaseEdits ??= new Map<string, Promise<unknown>>())
export type Action =
  'audit' | 'open' | 'refresh' | 'initialize' | 'apply' | 'poll'
export async function synchronize(
  db: DatabaseSync,
  id: string,
  action: Action | 'artwork' | 'import_file' | 'replace_file',
  mutation?: Mutation,
  known?: string,
  query?: CatalogQuery,
  undo?: string,
  artwork?: ImageImport,
  fileImport?: FileImport,
  replacement?: FileReplacement,
) {
  // The Python lock and fingerprint protect cross-process writers. This queue
  // serializes foreground changes only. Rendering never holds this queue.
  const before = pending.get(id)
  const task = (async () => {
    await before?.catch(() => {})
    const row = get(db, id)
    const root = row.root
    const stats = metrics()
    try {
      await verify(root)
      const monitor = observe(root)
      const signature = await stamp(root)
      if (
        action === 'poll' &&
        known === row.fingerprint &&
        monitor &&
        !monitor.changed &&
        Date.now() - monitor.checked < 30000 &&
        signature === row.stamp
      )
        return null
      if (monitor) {
        monitor.changed = false
        monitor.checked = Date.now()
      }
      const prior = action === 'audit' ? undefined : priorScan(db, row)
      let loaded: Snapshot
      try {
        loaded = await cli(root, 'inspect', stats, { prior })
      } catch (error) {
        // A page/marker rename during a read can invalidate the dependency
        // pass. Re-read once. Never replay an edit or bypass the CAS check.
        if (!(error instanceof SyncError && error.status === 409)) throw error
        loaded = await cli(root, 'inspect', stats, { prior })
      }
      let state = loaded.state
      if (
        row.project_id &&
        (!state.initialized || state.meta.project_id !== row.project_id)
      )
        throw new SyncError('项目 ID 发生变化，请核对目录和备份。', 409)
      if (action === 'artwork') {
        if (!artwork || !state.initialized || state.fingerprint !== known)
          throw new SyncError('项目已变化，请重新核对图片。', 409)
        loaded = await cli(root, 'meta-init', stats, {
          prior: loaded,
          expected: known,
          artwork,
        })
        state = loaded.state
      }
      if (action === 'import_file') {
        if (!fileImport || !state.initialized || state.fingerprint !== known)
          throw new SyncError('项目已变化，请重新核对导入文件。', 409)
        loaded = await cli(root, 'meta-init', stats, {
          prior: loaded,
          expected: known,
          file_import: fileImport,
        })
        state = loaded.state
      }
      if (action === 'replace_file') {
        if (!replacement || !state.initialized || state.fingerprint !== known)
          throw new SyncError('项目已变化，请重新核对替换文件。', 409)
        loaded = await cli(root, 'meta-init', stats, {
          prior: loaded,
          expected: known,
          replacement,
        })
        state = loaded.state
      }
      if (action === 'initialize') {
        if (known !== state.fingerprint)
          throw new SyncError('预览已过期，请载入最新项目。', 409)
        if (!state.initialized)
          loaded = await cli(root, 'meta-init', stats, {
            prior: loaded,
            expected: state.fingerprint,
          })
        state = loaded.state
      }
      let entry: ReturnType<typeof checkpoint> | undefined
      if (action === 'apply') {
        if (
          !mutation ||
          !state.initialized ||
          typeof mutation.operation_id !== 'string' ||
          !Array.isArray(mutation.changes) ||
          !Array.isArray(mutation.categories)
        )
          throw new SyncError('项目尚未升级或修改命令不完整。')
        if (mutation.category_op !== undefined) {
          const op = mutation.category_op
          const validRename =
            op &&
            op.type === 'rename' &&
            typeof op.from === 'string' &&
            typeof op.to === 'string'
          const validDelete =
            op && op.type === 'delete' && typeof op.name === 'string'
          const validRenameSub =
            op &&
            op.type === 'rename_sub' &&
            typeof op.category === 'string' &&
            typeof op.from === 'string' &&
            typeof op.to === 'string'
          const validDeleteSub =
            op &&
            op.type === 'delete_sub' &&
            typeof op.category === 'string' &&
            typeof op.name === 'string'
          if (
            (!validRename &&
              !validDelete &&
              !validRenameSub &&
              !validDeleteSub) ||
            mutation.changes.length > 0
          )
            throw new SyncError('无效的分类操作命令。', 400)
        }
        const data = JSON.stringify(mutation)
        const existing = db
          .prepare('SELECT project,request FROM operations WHERE id=?')
          .get(mutation.operation_id)
        if (existing && (existing.project !== id || existing.request !== data))
          throw new SyncError('重复操作编号。', 409)
        if (
          !existing &&
          (mutation.fingerprint !== state.fingerprint ||
            mutation.base_revision !== state.meta.revision)
        )
          throw new SyncError('项目已被修改，请重新载入并核对变更。', 409)
        db.prepare(
          "INSERT OR IGNORE INTO operations VALUES(?,?,?,'prepared',?)",
        ).run(mutation.operation_id, id, data, Date.now())
        try {
          loaded = await cli(root, 'meta-apply', stats, {
            prior: loaded,
            mutation,
            undo: !!undo,
          })
          if (
            query &&
            !existing &&
            state.fingerprint !== loaded.state.fingerprint
          )
            entry = checkpoint(state.meta, mutation, undo)
          state = loaded.state
        } catch (error) {
          if (error instanceof SyncError && error.status === 409)
            db.prepare(
              "UPDATE operations SET state='conflict' WHERE id=? AND state='prepared'",
            ).run(mutation.operation_id)
          throw error
        }
      }
      // Reconcile discovered assets before returning. An asynchronous build
      // must never silently advance the revision behind the editor's back.
      if (state.initialized && state.needs_sync) {
        loaded = await cli(root, 'meta-init', stats, {
          prior: loaded,
          expected: state.fingerprint,
        })
        state = loaded.state
      }
      const after = await stamp(root)
      if (loaded.unchanged) {
        if (action === 'open' || after !== row.stamp)
          db.prepare(
            'UPDATE projects SET stamp=?, opened=CASE WHEN ? THEN ? ELSE opened END WHERE id=? AND fingerprint=?',
          ).run(
            signature === after ? after : '',
            Number(action === 'open'),
            Date.now(),
            id,
            state.fingerprint,
          )
      } else
        index(
          db,
          row,
          loaded,
          signature === after ? after : '',
          action === 'open',
          stats,
          false,
          entry,
        )
      let status = queue.pageStatus(db, id)
      if (state.initialized && !status) {
        // Older libraries and newly registered roots can have a cached
        // projection without a queue row.
        db.exec('BEGIN IMMEDIATE')
        try {
          const current = get(db, id)
          if (current.fingerprint !== state.fingerprint)
            throw new SyncError('项目已在另一窗口更新，请重新同步。', 409)
          queue.targetPage(
            db,
            id,
            state.fingerprint,
            state.meta.revision,
            !!current.dirty,
          )
          status = queue.pageStatus(db, id)
          db.exec('COMMIT')
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
      }
      if (
        action === 'poll' &&
        known === state.fingerprint &&
        !!row.dirty === state.needs_build
      )
        return null
      return {
        ...present(db, row, state, stats, query),
        ...(entry && !entry.undo && { undoId: entry.edit.operation_id }),
        ...(status?.fingerprint === state.fingerprint && status),
      }
    } catch (e) {
      if (action === 'open') {
        const saved = stored(db, row)
        if (saved)
          return present(
            db,
            row,
            saved,
            stats,
            query,
            e instanceof Error ? e.message : '项目不可用',
          )
      }
      throw e
    }
  })()
  pending.set(id, task)
  try {
    return await task
  } finally {
    if (pending.get(id) === task) pending.delete(id)
  }
}

export function buildStatus(db: DatabaseSync, id: string) {
  const status = queue.pageStatus(db, id)
  if (!status) throw new SyncError('该项目尚未启用静态页同步。', 404)
  return status
}

export function retryBuild(db: DatabaseSync, id: string) {
  queue.expedite(db, id)
  return buildStatus(db, id)
}

// Never keep the request connection alive or block the foreground operation
// queue while Python prepares the page. Both publishers use a fingerprint CAS:
// Python under the project lock and SQLite under the job's unique lease.
export async function runRebuild(
  db: DatabaseSync,
  id: string,
  immediate = true,
) {
  const run = queue.claim(db, id, immediate)
  if (!run) return
  try {
    const row = get(db, id)
    if (!row.project_id || row.fingerprint !== run.fingerprint)
      throw new SyncError('重建目标已变更，请重新同步。', 409)
    const prior = priorScan(db, row, true)
    const built = await cli(row.root, 'build', metrics(), {
      prior,
      expected: run.fingerprint,
    })
    if (
      !built.state.initialized ||
      built.state.needs_build ||
      built.state.needs_sync ||
      built.state.meta.project_id !== row.project_id ||
      built.state.meta.revision !== run.revision ||
      built.state.fingerprint !== run.fingerprint
    )
      throw new SyncError('重建期间项目发生变化，请重新同步。', 409)
    const signature = await stamp(row.root)
    db.exec('BEGIN IMMEDIATE')
    try {
      if (queue.complete(db, run, built.incremental ? 'incremental' : 'full')) {
        db.prepare('UPDATE projects SET dirty=0, stamp=? WHERE id=?').run(
          signature,
          id,
        )
        // Only the generated file signatures and renderer baseline change.
        // Keep the existing sanitized projection and all sample rows intact.
        db.prepare(
          'UPDATE project_scans SET cache=? WHERE project=? AND fingerprint=?',
        ).run(JSON.stringify(built.cache), id, run.fingerprint)
      }
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  } catch (error) {
    const message =
      error instanceof SyncError
        ? error.message
        : '静态页更新失败，请检查目录权限和项目文件。'
    if (
      queue.fail(db, run, message) &&
      error instanceof SyncError &&
      error.status === 409
    ) {
      // External Skill edits may have superseded this target. A fresh
      // inspection can adopt the new revision, never replay the old patch.
      await synchronize(db, id, 'refresh').catch(() => {})
    }
  } finally {
    queue.release(db, run)
  }
}

// A single local worker drains all projects even when the tab is closed.
// Reopening the process reclaims abandoned jobs directly from SQLite.
export function startRebuilder() {
  if (runtime.framebaseWorker) return
  let db: DatabaseSync | undefined
  let active = false
  async function tick() {
    if (active) return
    active = true
    try {
      db ??= connect()
      const id = queue.nextProject(db, pending)
      if (id) await runRebuild(db, id, false)
    } catch (error) {
      console.error('静态页队列暂时不可用', error)
      db?.close()
      db = undefined
    } finally {
      active = false
    }
  }
  runtime.framebaseWorker = setInterval(tick, 500).unref()
}

const mime = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
])
type ImageGuard = { path: string; maxBytes: number; signal: AbortSignal }
// Many gallery requests share a large meta file. Coalesce its identity check
// by file version, but still verify the real path on each request.
const identities = new Map<string, { stamp: string; id: Promise<unknown> }>()
async function projectIdentity(path: string) {
  if ((await realpath(path)) !== path) throw staleBatch()
  const file = await lstat(path, { bigint: true })
  if (!file.isFile()) throw staleBatch()
  const stamp = [
    file.dev,
    file.ino,
    file.size,
    file.mtimeNs,
    file.ctimeNs,
  ].join(':')
  const prior = identities.get(path)
  if (prior?.stamp === stamp) return prior.id
  const id = readFile(path, 'utf8').then((text) => JSON.parse(text).project_id)
  if (identities.size >= 32) identities.delete(identities.keys().next().value!)
  identities.set(path, { stamp, id })
  try {
    return await id
  } catch (error) {
    if (identities.get(path)?.id === id) identities.delete(path)
    throw error
  }
}

export async function imageFile(
  db: DatabaseSync,
  project: string,
  sample: string,
  guard?: ImageGuard,
  compact = false,
) {
  const entry = db
    .prepare(
      `SELECT p.root,p.project_id,s.path FROM samples s JOIN projects p ON s.project=p.id
    WHERE s.project=? AND s.sample_id=? AND s.available=1`,
    )
    .get(project, sample)
  if (!entry) throw new SyncError('样本不存在。', 404)
  if (guard && (!entry.project_id || guard.path !== entry.path))
    throw new SyncError('样本关联已变化，请重新载入项目。', 409)
  const root = String(entry.root)
  await verify(root)
  if (entry.project_id) {
    const meta = join(root, '.studio/meta.json')
    if ((await projectIdentity(meta)) !== entry.project_id)
      throw new SyncError('项目已变化。', 409)
  }
  return readImage(root, String(entry.path), guard, compact)
}

async function readImage(
  root: string,
  name: string,
  guard?: ImageGuard,
  compact = false,
) {
  const source = join(root, name)
  const path = await realpath(source)
  const rel = relative(root, path)
  const type = mime.get(extname(path).toLowerCase())
  // The Skill indexes resolved paths. Even a link to a different in-project
  // image is a replacement and must wait for a new scan.
  if (
    path !== source ||
    !type ||
    isAbsolute(rel) ||
    rel === '..' ||
    rel.startsWith('..' + sep)
  )
    throw new SyncError('图片路径不可用。', 403)
  const info = await stat(path, { bigint: true })
  if (!info.isFile()) throw new SyncError('图片路径不可用。', 403)
  if (!guard && compact) return preview(path, type, info)

  // Pin the resolved file, then verify the handle still refers to the
  // authorized location. A concurrent append cannot enlarge this allocation.
  guard?.signal.throwIfAborted()
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    const opened = await file.stat({ bigint: true })
    const current = await stat(source, { bigint: true })
    if (
      !opened.isFile() ||
      opened.dev !== info.dev ||
      opened.ino !== info.ino ||
      opened.dev !== current.dev ||
      opened.ino !== current.ino ||
      (await realpath(source)) !== path
    )
      throw new SyncError('图片位置已变化，请重新载入项目。', 409)
    if (!guard) return { data: await file.readFile(), type }
    if (opened.size > guard.maxBytes)
      throw new SyncError(
        '源图超出 ' + guard.maxBytes / 1048576 + ' MiB 限制。',
      )
    const data = Buffer.alloc(Number(opened.size))
    for (let offset = 0; offset < data.length;) {
      guard.signal.throwIfAborted()
      const { bytesRead } = await file.read(data, offset, data.length - offset)
      if (!bytesRead) throw new SyncError('图片已变化，请重新载入项目。', 409)
      offset += bytesRead
    }
    return { data, type }
  } finally {
    await file.close()
  }
}

// Each job owns its connection. Only a fresh, successful Skill inspection
// grants access, including after a restart. Keep no prompts or image data.
const inspected = new WeakMap<
  DatabaseSync,
  {
    project: string
    root: string
    projectId: string
    fingerprint: string
    revision: number
    markers: string
    targets: Map<string, { path: string; sha: string }>
  }
>()

function staleBatch() {
  return new SyncError('项目或样本已变化，请重新同步并核对范围。', 409)
}

// Detect replacements and in-place changes (including unversioned edits)
// without parsing the entire sample catalogue for every thumbnail.
async function controlMarkers(root: string) {
  try {
    await verify(root)
    const markers = await Promise.all(
      ['project.json', 'meta.json'].map(async (name) => {
        const file = await lstat(join(root, '.studio', name), { bigint: true })
        if (!file.isFile()) throw staleBatch()
        return [file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].join(
          '-',
        )
      }),
    )
    return markers.join(':')
  } catch {
    throw staleBatch()
  }
}

export type RepairAction = {
  code: string
  file: string
  summary: string
  detail: string
}
export type RepairIssue = {
  file: string
  message: string
}
export type RepairReport = {
  valid: boolean
  applied: boolean
  can_apply: boolean
  actions: RepairAction[]
  unfixable: RepairIssue[]
  backups: string[]
  folder?: string
}

const REPAIR_TTL_MS = 30 * 60 * 1000
const MAX_PENDING_REPAIRS = 20
const pendingRepairs = new Map<string, { root: string; created: number }>()

function pruneRepairs() {
  const now = Date.now()
  for (const [token, entry] of pendingRepairs) {
    if (now - entry.created > REPAIR_TTL_MS) pendingRepairs.delete(token)
  }
  while (pendingRepairs.size > MAX_PENDING_REPAIRS) {
    const oldest = pendingRepairs.keys().next().value
    if (!oldest) break
    pendingRepairs.delete(oldest)
  }
}

export function rememberRepair(root: string): string {
  pruneRepairs()
  const token = randomUUID()
  pendingRepairs.set(token, { root, created: Date.now() })
  return token
}

async function resolveRepairRoot(
  db: DatabaseSync,
  target: { id?: string; repairToken?: string },
): Promise<string> {
  let root: string | undefined
  if (typeof target.id === 'string' && target.id) {
    root = get(db, target.id).root
  } else if (typeof target.repairToken === 'string' && target.repairToken) {
    pruneRepairs()
    const entry = pendingRepairs.get(target.repairToken)
    if (!entry)
      throw new SyncError('修复会话已过期，请重新选择项目目录。', 404)
    root = entry.root
  } else {
    throw new SyncError('无效的修复请求。', 400)
  }
  await verify(root)
  return root
}

async function runRepairCli(root: string, apply: boolean): Promise<RepairReport> {
  const output = await run(
    process.env.FRAMEBASE_PYTHON || 'python3',
    [
      '-I',
      '-B',
      '-X',
      'utf8',
      skill,
      'repair',
      root,
      '--json',
      ...(apply ? ['--apply'] : []),
    ],
  )
  const parsed = JSON.parse(output)
  if (
    !parsed ||
    typeof parsed.valid !== 'boolean' ||
    typeof parsed.can_apply !== 'boolean' ||
    !Array.isArray(parsed.actions) ||
    !Array.isArray(parsed.unfixable)
  )
    throw new SyncError('Skill 修复接口返回格式不兼容。')
  return { ...parsed, folder: basename(root) }
}

export async function chooseProject(db: DatabaseSync, query?: CatalogQuery) {
  const chosen = await chooseDirectory()
  const root = await realpath(resolve(chosen))
  try {
    const id = await register(db, root)
    return await synchronize(db, id, 'open', undefined, undefined, query)
  } catch (err) {
    if (err instanceof SyncError && err.status === 422) {
      try {
        await verify(root)
        throw new SyncError(err.message, 422, {
          repairToken: rememberRepair(root),
          folder: basename(root),
        })
      } catch (verifyErr) {
        if (verifyErr instanceof SyncError && verifyErr.extra?.repairToken)
          throw verifyErr
      }
    }
    throw err
  }
}

export async function diagnoseProject(
  db: DatabaseSync,
  target: { id?: string; repairToken?: string },
): Promise<RepairReport> {
  const root = await resolveRepairRoot(db, target)
  return runRepairCli(root, false)
}

export async function deleteSamples(
  db: DatabaseSync,
  id: string,
  paths: unknown,
  reason: unknown,
  known?: string,
  query?: CatalogQuery,
) {
  if (
    !Array.isArray(paths) ||
    !paths.length ||
    paths.length > 100 ||
    paths.some((p) => typeof p !== 'string' || !p.trim()) ||
    new Set(paths).size !== paths.length
  )
    throw new SyncError('请选择 1 到 100 张要删除的样本。', 400)
  if (typeof reason !== 'string' || !reason.trim() || reason.trim().length > 300)
    throw new SyncError('请填写 1 到 300 字的删除原因。', 400)
  if (typeof known !== 'string' || !known.trim())
    throw new SyncError('项目已在其他窗口更新，请重新载入后核对。', 409)
  const before = pending.get(id)
  const task = (async () => {
    await before?.catch(() => {})
    const row = get(db, id)
    if (!row.fingerprint || known !== row.fingerprint)
      throw new SyncError('项目已在其他窗口更新，请重新载入后核对。', 409)
    await verify(row.root)
    await run(
      process.env.FRAMEBASE_PYTHON || 'python3',
      ['-I', '-B', '-X', 'utf8', skill, 'delete', row.root, '--json', '--stdin-json'],
      JSON.stringify({
        paths,
        reason: reason.trim(),
        include_protected: true,
      }),
    )
  })()
  pending.set(id, task)
  try {
    await task
  } finally {
    if (pending.get(id) === task) pending.delete(id)
  }
  return synchronize(db, id, 'refresh', undefined, undefined, query)
}

export async function repairProject(
  db: DatabaseSync,
  target: { id?: string; repairToken?: string },
  query?: CatalogQuery,
) {
  const root = await resolveRepairRoot(db, target)
  const report = await runRepairCli(root, true)
  if (target.repairToken) pendingRepairs.delete(target.repairToken)
  const id = await register(db, root)
  const snapshot = await synchronize(db, id, 'open', undefined, undefined, query)
  return { ...snapshot, repair: report }
}

export async function batchImageReader(
  db: DatabaseSync,
  project: string,
  fingerprint: string,
  revision: number,
  scope: Sample[],
  signal: AbortSignal,
) {
  const pin = inspected.get(db)
  if (
    !pin ||
    pin.project !== project ||
    pin.fingerprint !== fingerprint ||
    pin.revision !== revision
  )
    throw staleBatch()

  const active = db.prepare(`
    SELECT 1 FROM projects p JOIN samples s ON s.project=p.id
    WHERE p.id=? AND p.root=? AND p.project_id=? AND p.fingerprint=?
    AND s.sample_id=? AND s.path=? AND s.available=1`)

  const target = (s: Sample) => {
    const expected = s.sample_id && pin.targets.get(s.sample_id)
    if (
      !s.sample_id ||
      !expected ||
      expected.path !== s.path ||
      expected.sha !== s.content_sha256 ||
      !active.get(
        project,
        pin.root,
        pin.projectId,
        fingerprint,
        s.sample_id,
        s.path,
      )
    )
      throw staleBatch()
    return expected
  }
  const check = async () => {
    signal.throwIfAborted()
    if (
      (await controlMarkers(pin.root)) !== pin.markers ||
      inspected.get(db) !== pin
    )
      throw staleBatch()
    signal.throwIfAborted()
    scope.forEach(target)
  }
  await check()
  return {
    check,
    async read(sample: Sample, maxBytes: number) {
      const { path } = target(sample)
      return readImage(pin.root, path, { path, maxBytes, signal })
    },
  }
}

// Agent reads must never trigger a build or fall back to an offline projection.
export async function inspectScope(
  db: DatabaseSync,
  id: string,
  fingerprint: string,
  revision: number,
  ids: string[],
) {
  inspected.delete(db)
  const row = get(db, id)
  const markers = await controlMarkers(row.root)
  const prior = priorScan(db, row, true)
  const wanted = new Set(ids)
  const paths = prior?.state?.meta.samples
    .filter((s) => s.sample_id && wanted.has(s.sample_id))
    .map((s) => s.path)
  const stats = metrics()
  const { state } = await cli(row.root, 'inspect', stats, {
    prior,
    scope: ids.length && paths?.length === ids.length ? paths : undefined,
  })
  if (
    !state.initialized ||
    !row.project_id ||
    state.meta.project_id !== row.project_id ||
    state.fingerprint !== fingerprint ||
    state.meta.revision !== revision ||
    (await controlMarkers(row.root)) !== markers
  )
    throw new SyncError('项目已变化或未启用同步，请重新载入后再试。', 409)
  const active = new Map(
    state.inventory
      .filter((x) => !x.archived && !x.deleted)
      .map((x) => [x.path, x.exists]),
  )
  const byId = new Map(state.meta.samples.map((s) => [s.sample_id, s]))
  const targets = new Map<string, { path: string; sha: string }>()
  const scope = ids.map((key) => {
    const s = byId.get(key)
    if (!s || !active.has(s.path))
      throw new SyncError('请求包含不可访问的样本。', 403)
    // The Skill preserves historical hashes for missing registered files.
    // Do not treat one as a current cache key, even on a fully cached job.
    if (!active.get(s.path)) return { ...s, content_sha256: undefined }
    if (s.content_sha256)
      targets.set(key, { path: s.path, sha: s.content_sha256 })
    return s
  })
  const activeSamples: Sample[] = state.meta.samples
    .filter((s) => active.has(s.path))
    .map((s) =>
      active.get(s.path) ? s : { ...s, content_sha256: undefined },
    )
  let scanRoots = ['references', 'inputs', 'tasks', 'retained']
  try {
    const manifest = JSON.parse(
      await readFile(join(row.root, '.studio/project.json'), 'utf8'),
    )
    if (
      Array.isArray(manifest?.scan_roots) &&
      manifest.scan_roots.every((r: unknown) => typeof r === 'string')
    )
      scanRoots = manifest.scan_roots
  } catch {
    // Keep default scan roots if manifest cannot be parsed.
  }
  inspected.set(db, {
    project: id,
    root: row.root,
    projectId: row.project_id,
    fingerprint,
    revision,
    markers,
    targets,
  })
  return { meta: state.meta, scope, active: activeSamples, scanRoots, scan: stats }
}
