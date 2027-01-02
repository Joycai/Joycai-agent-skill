import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { buildStatus, register, runRebuild, synchronize } from '../server/project/sync.ts'
import { connect } from '../server/storage/db.ts'
const cli = resolve(
  '../plugins/reference-image-studio/skills/reference-image-dashboard/scripts/dashboard.py',
)
// Unit tests drive the same durable worker as the API without a wall-clock
// debounce. A save must already be visible to the caller before this starts.
export async function publish(db, snapshot) {
  assert.equal(snapshot.needs_build, true)
  assert.equal(snapshot.build.state, 'queued')
  assert.equal(snapshot.build.revision, snapshot.meta.revision)
  await runRebuild(db, snapshot.id)
  const status = buildStatus(db, snapshot.id)
  assert.equal(status.build.state, 'ready', status.buildError)
  assert.equal(status.needs_build, false)
  assert.equal(status.build.revision, snapshot.meta.revision)
  assert.equal(status.fingerprint, snapshot.fingerprint)
  return status.build
}
export function invoke(root, action, input) {
  return JSON.parse(
    execFileSync(
      process.env.FRAMEBASE_PYTHON || 'python3',
      [
        '-I',
        '-B',
        cli,
        action,
        root,
        '--json',
        ...(input ? ['--stdin-json'] : []),
      ],
      { input: JSON.stringify(input), encoding: 'utf8' },
    ),
  )
}
export async function setup(t) {
  const prevDataDir = process.env.FRAMEBASE_DATA_DIR
  const dir = await mkdtemp(join(tmpdir(), 'framebase-'))
  process.env.FRAMEBASE_DATA_DIR = join(dir, 'db')
  const root = join(dir, '图像 project')
  await mkdir(join(root, '.studio'), { recursive: true })
  await mkdir(join(root, 'inputs'))
  await writeFile(
    join(root, '.studio/project.json'),
    JSON.stringify({
      schema_version: 1,
      title: '旧项目',
      references: [],
      retained: [],
      tasks: [],
      scan_roots: ['inputs'],
    }),
  )
  await writeFile(
    join(root, 'inputs/a.png'),
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAIAAADYYG7QAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAWUlEQVRYhe3WwQkAUQwC0em/abeJD9nDgxQQREdb/eo6/2AeikLx0KSsc/wMGKNQPDQp6xxCM9CiUDw0KQuHAsZUx5Rr5kf302wGWhSKhyZl4VDAmOrY0yh83xP3eautP7AAAAAASUVORK5CYII=',
      'base64',
    ),
  )
  const db = connect()
  t.after(async () => {
    db.close()
    if (prevDataDir === undefined) delete process.env.FRAMEBASE_DATA_DIR
    else process.env.FRAMEBASE_DATA_DIR = prevDataDir
    await rm(dir, { recursive: true, force: true })
  })
  const id = await register(db, root)
  const sync = async (action, mutation, known) => {
    if (action === 'initialize' && !known)
      known = (await synchronize(db, id, 'open')).fingerprint
    return synchronize(db, id, action, mutation, known)
  }
  return { db, root, id, dir, sync }
}
