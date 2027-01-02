import assert from 'node:assert/strict'
import test from 'node:test'
import { parseInline, parseMarkdown } from '../app/lib/markdown-parser.ts'
import { isPathInsideResolvedRoot } from '../server/core/fs-safe.ts'
import { decodeTargetKey, encodeTargetKey } from '../shared/target-codec.ts'
import {
  isBlockedPrivateHost,
  isLoopbackHost,
} from '../server/providers/secrets.ts'
import {
  getTaskMap,
  invalidateWorkspaceInitTasks,
} from '../server/agent/tasks/store.ts'
import { resolveDataDir } from '../server/storage/paths.ts'

test('markdown-parser does not italicize multiplication or break links after unbalanced parens', () => {
  const math = parseMarkdown('Compute 2 * 3 * 4 now')
  assert.equal(math.length, 1)
  assert.equal(math[0].type, 'paragraph')
  assert.equal(
    math[0].tokens.some((t) => t.type === 'em'),
    false,
  )

  const linkAfterBroken = parseMarkdown('[bad](https://a.com/(oops and [ok](https://b.com)')
  assert.equal(linkAfterBroken.length, 1)
  assert.equal(linkAfterBroken[0].type, 'paragraph')
  const links = linkAfterBroken[0].tokens.filter((t) => t.type === 'link')
  assert.equal(links.length, 1)
  assert.equal(links[0].href, 'https://b.com')
})

test('markdown-parser keeps horizontal rule content inside blockquotes', () => {
  const blocks = parseMarkdown('> ---\n> title: keep me\n> ---\n> after')
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].type, 'blockquote')
  const serialized = JSON.stringify(blocks[0].blocks)
  assert.ok(serialized.includes('title: keep me'))
  assert.ok(serialized.includes('after'))
})

test('markdown-parser handles bold-italic and stars inside inline code', () => {
  const boldItalic = parseMarkdown('***combo***')
  assert.equal(boldItalic[0].type, 'paragraph')
  assert.equal(boldItalic[0].tokens[0].type, 'strong')
  assert.equal(boldItalic[0].tokens[0].children[0].type, 'em')

  const codeStar = parseMarkdown('*a `code *` b*')
  assert.equal(codeStar[0].type, 'paragraph')
  assert.equal(codeStar[0].tokens[0].type, 'em')
  assert.equal(codeStar[0].tokens[0].children.some((t) => t.type === 'code'), true)
})

test('isBlockedPrivateHost blocks non-standard 127.0.0.0/8 addresses', () => {
  assert.equal(isLoopbackHost('127.0.0.1'), true)
  assert.equal(isBlockedPrivateHost('127.0.0.1'), false)
  assert.equal(isLoopbackHost('127.0.0.2'), false)
  assert.equal(isBlockedPrivateHost('127.0.0.2'), true)
  assert.equal(isBlockedPrivateHost('127.255.255.1'), true)
})

test('invalidateWorkspaceInitTasks cancels needs_review tasks unless applying', () => {
  const map = getTaskMap()
  const root = '/tmp/fb-phase1-invalidate-test'
  map.set('t-review', {
    taskId: 't-review',
    projectId: 'init:1',
    kind: 'workspace_init',
    title: 'review',
    status: 'needs_review',
    progress: { stage: 'ready' },
    startedAt: 1,
    updatedAt: 1,
    workspaceRoot: root,
    stop: new AbortController(),
  })
  map.set('t-applying', {
    taskId: 't-applying',
    projectId: 'init:1',
    kind: 'workspace_init',
    title: 'applying',
    status: 'needs_review',
    applying: true,
    progress: { stage: 'applying' },
    startedAt: 1,
    updatedAt: 1,
    workspaceRoot: root,
    stop: new AbortController(),
  })
  try {
    const count = invalidateWorkspaceInitTasks(root, 'stale')
    assert.equal(count, 1)
    assert.equal(map.get('t-review')?.status, 'cancelled')
    assert.equal(map.get('t-applying')?.status, 'needs_review')
  } finally {
    map.delete('t-review')
    map.delete('t-applying')
  }
})

test('resolveDataDir resolves default directory without literal tracing path', () => {
  const prev = process.env.FRAMEBASE_DATA_DIR
  delete process.env.FRAMEBASE_DATA_DIR
  try {
    const dir = resolveDataDir()
    assert.ok(dir.endsWith('.local'))
  } finally {
    if (prev !== undefined) process.env.FRAMEBASE_DATA_DIR = prev
  }
})

test('parseInline completes pathological unmatched inputs in linear time', () => {
  const start = Date.now()
  parseInline('['.repeat(20000))
  parseInline('[a]('.repeat(10000))
  parseInline('*a '.repeat(20000))
  const elapsed = Date.now() - start
  assert.ok(elapsed < 200, `parseInline took too long: ${elapsed}ms`)
})

test('isPathInsideResolvedRoot allows in-root dotfiles and blocks parent traversal', () => {
  assert.equal(isPathInsideResolvedRoot('/tmp/root', '/tmp/root/..notes.md'), true)
  assert.equal(isPathInsideResolvedRoot('/tmp/root', '/tmp/root'), true)
  assert.equal(isPathInsideResolvedRoot('/tmp/root', '/tmp'), false)
  assert.equal(isPathInsideResolvedRoot('/tmp/root', '/tmp/other/a.md'), false)
})

test('isBlockedPrivateHost blocks full IPv6 link-local fe80::/10 range', () => {
  assert.equal(isBlockedPrivateHost('fe80::1'), true)
  assert.equal(isBlockedPrivateHost('fe90::1'), true)
  assert.equal(isBlockedPrivateHost('febf::1'), true)
  assert.equal(isBlockedPrivateHost('fec0::1'), false)
})

test('target-codec round-trips local and remote target keys', () => {
  const localKey = encodeTargetKey({ kind: 'local', engine: 'codex' })
  assert.deepEqual(decodeTargetKey(localKey), { kind: 'local', engine: 'codex' })
  const remoteKey = encodeTargetKey({ kind: 'remote', modelId: 'm-123' })
  assert.deepEqual(decodeTargetKey(remoteKey), { kind: 'remote', modelId: 'm-123' })
})
