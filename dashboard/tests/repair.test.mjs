import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { connect } from '../server/storage/db.ts'
import { diagnoseProject, rememberRepair, repairProject } from '../server/project/repair.ts'
import { register } from '../server/project/sync.ts'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=',
  'base64',
)

test('diagnose and repair a broken legacy project via repair token', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'framebase-repair-'))
  const prevDataDir = process.env.FRAMEBASE_DATA_DIR
  process.env.FRAMEBASE_DATA_DIR = join(dir, 'db')
  const root = await realpath(dir)
  const projectRoot = join(root, 'broken-project')
  await mkdir(join(projectRoot, '.studio'), { recursive: true })
  await mkdir(join(projectRoot, 'generations/batch-1'), { recursive: true })
  await writeFile(join(projectRoot, 'generations/batch-1/out.png'), PNG)
  await writeFile(
    join(projectRoot, 'generations/batch-1/task.json'),
    JSON.stringify({
      id: '2026-11-29-sect-uniform-sheet',
      title: 'Sect Uniform',
      kind: 'generation',
      status: 'completed',
      steps: [
        {
          id: 'formal-mcp-01',
          version: 'V1',
          status: 'completed',
          outputs: [
            { id: 'O001', path: 'generations/batch-1/out.png' },
          ],
        },
      ],
    }),
  )
  await writeFile(
    join(projectRoot, '.studio/project.json'),
    JSON.stringify({
      schema_version: 1,
      title: 'Broken Legacy',
      references: [],
      tasks: [],
      retained: [
        {
          id: 'R1',
          title: 'Uniform',
          path: 'generations/batch-1/out.png',
          scope: 'main',
          status: 'retained',
          confirmation: 'ok',
          origin: {
            task: '2026-11-29-sect-uniform-sheet',
            step: 'formal-mcp-01',
            output: 'O001',
          },
        },
      ],
      scan_roots: ['generations'],
    }),
  )

  const db = connect()
  t.after(async () => {
    db.close()
    await rm(dir, { recursive: true, force: true })
    if (prevDataDir === undefined) delete process.env.FRAMEBASE_DATA_DIR
    else process.env.FRAMEBASE_DATA_DIR = prevDataDir
  })

  await assert.rejects(() => register(db, projectRoot), /Unknown origin/)

  const repairToken = rememberRepair(projectRoot)
  const report = await diagnoseProject(db, { repairToken })
  assert.equal(report.valid, false)
  assert.equal(report.can_apply, true)
  assert.equal(report.applied, false)
  assert.ok(report.actions.some((a) => a.code === 'register_discovered_tasks'))

  const snapshot = await repairProject(db, { repairToken })
  assert.equal(snapshot.repair.applied, true)
  assert.equal(snapshot.repair.valid, true)
  assert.ok(snapshot.repair.backups.length > 0)
  assert.equal(snapshot.title, 'Broken Legacy')

  // Repair token is consumed after applying
  await assert.rejects(
    () => diagnoseProject(db, { repairToken }),
    /修复会话已过期/,
  )
})
