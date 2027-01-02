import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { decodeTargetKey, encodeTargetKey } from '../shared/target-codec.ts'
import {
  addSubcategory,
  deleteSubcategory,
  getSubcategories,
  renameCategory,
  renameSubcategory,
  reorderSubcategories,
  validateMeta,
} from '../shared/library.ts'
import { matchModelPreset } from '../shared/model-presets.ts'
import {
  isPathInsideResolvedRoot,
  readBoundedUtf8,
} from '../server/core/fs-safe.ts'

test('ai target codec round-trips local and remote keys consistently', () => {
  const localKey = encodeTargetKey({ kind: 'local', engine: 'agy' })
  assert.equal(localKey, 'local:agy')
  assert.deepEqual(decodeTargetKey(localKey), { kind: 'local', engine: 'agy' })

  const remoteKey = encodeTargetKey({ kind: 'remote', modelId: 'm-123' })
  assert.equal(remoteKey, 'remote:m-123')
  assert.deepEqual(decodeTargetKey(remoteKey), {
    kind: 'remote',
    modelId: 'm-123',
  })

  assert.equal(decodeTargetKey('local:unknown'), null)
  assert.equal(decodeTargetKey('remote:'), null)
})

test('all category and subcategory operations remain prototype-key safe', () => {
  let meta = validateMeta({
    schema_version: 1,
    project_id: 'proj-proto',
    revision: 0,
    categories: ['normal'],
    subcategories: Object.create(null),
    samples: [
      {
        path: 'a.png',
        title: 'A',
        category: 'normal',
        decision: 'pending',
        note: '',
      },
    ],
  })
  meta = addSubcategory(meta, 'normal', 's1')
  meta = addSubcategory(meta, 'normal', 's2')
  meta = renameCategory(meta, 'normal', '__proto__')
  assert.deepEqual(getSubcategories(meta, '__proto__'), ['s1', 's2'])
  meta = renameSubcategory(meta, '__proto__', 's1', 's1-renamed')
  meta = reorderSubcategories(meta, '__proto__', ['s2', 's1-renamed'])
  assert.deepEqual(getSubcategories(meta, '__proto__'), ['s2', 's1-renamed'])
  meta = deleteSubcategory(meta, '__proto__', 's2')
  assert.deepEqual(getSubcategories(meta, '__proto__'), ['s1-renamed'])
})

test('gpt-image-2 preset matches exact family without colliding with sunburst/flare variants', () => {
  assert.equal(matchModelPreset('gpt-image-2')?.id, 'gpt-image-2')
  assert.equal(matchModelPreset('gpt-image-2.6-sunburst')?.id, 'gpt-image-2.6-sunburst')
  assert.equal(matchModelPreset('gpt-image-2.5-flare')?.id, 'gpt-image-2.5-flare')
})

test('readBoundedUtf8 trims incomplete trailing UTF-8 bytes without U+FFFD', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fb-utf8-'))
  try {
    const file = join(dir, 'cjk.txt')
    // Each Chinese character is 3 UTF-8 bytes; reading 5 bytes cuts into char #2.
    await writeFile(file, '中文测试文本', 'utf8')
    const res = await readBoundedUtf8(file, 5)
    assert.equal(res.truncated, true)
    assert.equal(res.text, '中')
    assert.equal(res.text.includes('\uFFFD'), false)
    assert.equal(isPathInsideResolvedRoot('/tmp/root', '/tmp/root/sub/a.md'), true)
    assert.equal(isPathInsideResolvedRoot('/tmp/root', '/tmp/root-evil/a.md'), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
