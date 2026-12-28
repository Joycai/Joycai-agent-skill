import test from 'node:test'
import assert from 'node:assert/strict'
import { propose, applyChanges, safePath, validateMeta } from '../shared/library.ts'
import { demo, readFolder } from '../app/browser-library.ts'

function file(path, data) {
  const file = new File(
    [typeof data === 'string' ? data : JSON.stringify(data)],
    path.split('/').pop(),
  )
  Object.defineProperty(file, 'webkitRelativePath', {
    value: 'project/' + path,
  })
  return file
}
const manifest = file('.studio/project.json', {
  schema_version: 1,
  title: '测试',
  tasks: ['edits/b1/task.json'],
  scan_roots: ['inputs'],
  archives: [{ path: 'inputs/old.png', archived: true }],
})
const standard = file('tasks/test/task.json', {
  title: '标准',
  steps: [
    {
      version: 'v1',
      prompt: { path: 'tasks/test/prompt.txt' },
      outputs: [{ path: 'outputs/missing.png' }],
    },
  ],
})
const legacy = file('edits/b1/task.json', {
  title: '旧版',
  steps: [{ version: 'v2', outputs: [{ path: 'edits/b1/out.png' }] }],
})
test('merge automatic and explicit manifests, keep missing outputs, exclude archives', async () => {
  const { project, media } = await readFolder([
    manifest,
    standard,
    legacy,
    file('inputs/a.png', ''),
    file('inputs/old.png', ''),
    file('tasks/test/prompt.txt', '天空'),
  ])
  assert.deepEqual(
    project.meta.samples.map((s) => s.path),
    ['edits/b1/out.png', 'outputs/missing.png', 'inputs/a.png'],
  )
  assert.equal(media.get('outputs/missing.png').prompt, '天空')
  assert.equal(media.get('outputs/missing.png').url, undefined)
  assert.equal(media.get('inputs/a.png').source, '未登记')
  URL.revokeObjectURL(media.get('inputs/a.png').url)
})
test('reject invalid paths, malformed decisions and unreadable records', async () => {
  for (const p of [
    '../file',
    'a/../b',
    '/etc/passwd',
    'C:/outside',
    'a\\file',
    '',
  ])
    assert.equal(safePath(p), false)
  const meta = demo().meta
  meta.samples[0].decision = 'retained'
  assert.throws(() => validateMeta(meta))
  await assert.rejects(readFolder([manifest]), /edits/)
  await assert.rejects(
    readFolder([
      manifest,
      legacy,
      file('.studio/meta.json', { schema_version: 2 }),
    ]),
    /格式/,
  )
})
test('proposals have a fixed scope and do not mutate the draft before approval', () => {
  const meta = demo().meta
  const proposal = propose('整理未分类样本', meta.samples, meta.categories)
  assert.equal(proposal.changes.length, 3)
  const next = applyChanges(meta, proposal.changes)
  assert.equal(next.revision, 1)
  assert.equal(next.samples.filter((s) => !s.category).length, 0)
  assert.equal(meta.samples.filter((s) => !s.category).length, 3)
  const approval = propose('标为已采用', [meta.samples[3]], meta.categories)
  assert.equal(approval.changes.length, 1)
  assert.equal(approval.changes[0].path, meta.samples[3].path)
  assert.deepEqual(propose('统计', meta.samples, []).changes, [])
})
test('preserve metadata extensions and disconnected paths across materialization', async () => {
  const meta = {
    schema_version: 1,
    revision: 2,
    project_id: 'test',
    categories: ['旧图'],
    custom: 42,
    samples: [
      {
        title: '旧样本',
        path: 'edits/b1/out.png',
        category: '旧图',
        decision: 'rejected',
        note: '记录',
        vendor: 'custom',
      },
      {
        title: '已移走',
        path: 'x.png',
        category: '',
        decision: 'pending',
        note: '',
      },
    ],
  }
  const { project, media } = await readFolder([
    manifest,
    legacy,
    file('.studio/meta.json', meta),
  ])
  assert.deepEqual(project.meta, meta)
  assert.equal(media.has('x.png'), false)
})

test('directory copies have separate local drafts even with identical project IDs', async () => {
  const original = file('.studio/meta.json', {
    schema_version: 1,
    revision: 0,
    project_id: 'common',
    categories: [],
    samples: [],
  })
  const { project: a } = await readFolder([manifest, legacy, original])
  const { project: b } = await readFolder([manifest, legacy, original])
  assert.equal(a.meta.project_id, b.meta.project_id)
  assert.notEqual(a.id, b.id)
})
