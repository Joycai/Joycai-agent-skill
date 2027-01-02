import { constants } from 'node:fs'
import { lstat, open, readFile, realpath, stat } from 'node:fs/promises'
import { extname, isAbsolute, join, relative, sep } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { cli, metrics, verify, type Row, type State } from '../bridge/python-cli.ts'
import { SyncError } from '../core/errors.ts'
import { getRuntimeStore } from '../core/runtime-store.ts'
import { preview } from '../preview.ts'
import type { Sample } from '../../shared/library.ts'

const mime = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
])

export type ImageGuard = { path: string; maxBytes: number; signal: AbortSignal }

export function staleBatch() {
  return new SyncError('项目或样本已变化，请重新同步并核对范围。', 409)
}

export async function verifyProjectIdentity(
  root: string,
  expectedProjectId?: string | null,
) {
  if (!expectedProjectId) return
  const metaPath = join(root, '.studio/meta.json')
  if ((await projectIdentity(metaPath)) !== expectedProjectId) {
    throw new SyncError('项目已变化。', 409)
  }
}

// Many gallery requests share a large meta file. Coalesce its identity check
// by file version, but still verify the real path on each request.
export async function projectIdentity(path: string) {
  const identities = getRuntimeStore().identities
  if ((await realpath(path)) !== path) throw staleBatch()
  const file = await lstat(path, { bigint: true })
  if (!file.isFile()) throw staleBatch()
  const version = [
    file.dev,
    file.ino,
    file.size,
    file.mtimeNs,
    file.ctimeNs,
  ].join(':')
  const prior = identities.get(path)
  if (prior?.stamp === version) return prior.id
  const id = readFile(path, 'utf8').then((text) => JSON.parse(text).project_id)
  if (identities.size >= 32) identities.delete(identities.keys().next().value!)
  identities.set(path, { stamp: version, id })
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

export async function readImage(
  root: string,
  name: string,
  guard?: ImageGuard,
  compact = false,
) {
  const source = join(root, name)
  let path: string
  try {
    path = await realpath(source)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code
    if (code === 'ENOENT' || code === 'ENOTDIR')
      throw new SyncError('找不到指定的图片文件。', 404)
    throw err
  }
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
    if (!guard) {
      if (opened.size > BigInt(128 * 1024 * 1024))
        throw new SyncError('源图超出 128 MiB 限制。', 413)
      return { data: await file.readFile(), type }
    }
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

// Detect replacements and in-place changes (including unversioned edits)
// without parsing the entire sample catalogue for every thumbnail.
export async function controlMarkers(root: string) {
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

export function getProjectRow(db: DatabaseSync, id: string): Row {
  const row = db
    .prepare(
      'SELECT id,root,project_id,fingerprint,dirty,stamp FROM projects WHERE id=?',
    )
    .get(id)
  if (!row) throw new SyncError('项目未授权，请重新选择目录。', 404)
  return row as Row
}

export function readStoredState(db: DatabaseSync, row: Row): State | undefined {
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

export function priorScan(db: DatabaseSync, row: Row, analysis = false) {
  const projectPrompts = getRuntimeStore().prompts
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
  const state = readStoredState(db, row)
  if (state && saved.has_prompts && !analysis) {
    const recent = projectPrompts.get(row.id)
    if (recent?.fingerprint !== state.fingerprint) return { cache }
    for (const item of state.inventory)
      item.prompt = recent.prompts.get(item.path)
  }
  return { cache, state }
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
  const row = getProjectRow(db, id)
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
