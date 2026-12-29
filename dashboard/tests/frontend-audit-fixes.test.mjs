import assert from 'node:assert/strict'
import test from 'node:test'
import { getSubcategories } from '../shared/library.ts'
import { getEffectiveVisionVerifiedAt } from '../shared/providers.ts'
import { extractMarkdownTitle } from '../shared/documents.ts'
import { createRefTable } from '../server/agent/tools/ref-table.ts'
import { createInspectTool } from '../server/agent/tools/inspect-tools.ts'
import { events } from '../server/providers/protocols/types.ts'
import { readGeminiTurn } from '../server/providers/protocols/gemini.ts'

function streamOf(chunks) {
  const encoder = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
}

test('getSubcategories ignores Object.prototype keys like constructor/toString', () => {
  const meta = { subcategories: {} }
  assert.deepEqual(getSubcategories(meta, 'constructor'), [])
  assert.deepEqual(getSubcategories(meta, 'toString'), [])
  assert.deepEqual(getSubcategories(meta, '__proto__'), [])
  assert.deepEqual(
    getSubcategories({ subcategories: { '服装': ['常服'] } }, '服装'),
    ['常服'],
  )
})

test('getEffectiveVisionVerifiedAt treats 0 as explicit probe failure', () => {
  assert.equal(
    getEffectiveVisionVerifiedAt({
      supportsVision: true,
      verifiedAt: 1000,
      visionVerifiedAt: 0,
    }),
    null,
  )
  assert.equal(
    getEffectiveVisionVerifiedAt({
      supportsVision: true,
      verifiedAt: 1000,
      visionVerifiedAt: null,
    }),
    1000,
  )
  assert.equal(
    getEffectiveVisionVerifiedAt({
      supportsVision: false,
      verifiedAt: 1000,
      visionVerifiedAt: 2000,
    }),
    2000,
  )
})

test('inspect_images enforces allowProjectRefs for out-of-scope pN references', async () => {
  const sha = 'a'.repeat(64)
  const inScope = {
    sample_id: 's1',
    content_sha256: sha,
    path: 'a.png',
    title: 'A',
    category: 'Cat1',
    decision: 'pending',
    note: '',
  }
  const outScope = {
    sample_id: 's2',
    content_sha256: sha,
    path: 'b.png',
    title: 'B',
    category: 'Cat2',
    decision: 'pending',
    note: '',
  }
  const refs = createRefTable([inScope], [inScope, outScope])
  const outRef = refs.refFor(outScope)
  assert.equal(outRef.in_scope, false)

  const tool = createInspectTool(refs, () => {})
  assert.throws(() =>
    tool.execute(
      { ids: [outRef.ref_id] },
      { allowInspectImages: true, allowProjectRefs: false },
    ),
  )
  const allowed = tool.execute(
    { ids: [outRef.ref_id] },
    { allowInspectImages: true, allowProjectRefs: true },
  )
  assert.deepEqual(allowed, { status: 'pending_inspection', count: 1 })
})

test('extractMarkdownTitle strips only whitespace-preceded trailing hashes', () => {
  assert.equal(extractMarkdownTitle('# C#\nbody', 'fallback.md'), 'C#')
  assert.equal(extractMarkdownTitle('# Title ##\nbody', 'fallback.md'), 'Title')
  assert.equal(extractMarkdownTitle('plain text', 'notes/doc.md'), 'doc')
})

test('SSE events parser buffers multi-line data events per spec', async () => {
  const body = streamOf([
    'data: {"hello":\n',
    'data: "world"}\n',
    '\n',
    'data: [DONE]\n\n',
  ])
  const out = []
  for await (const frame of events(body, new AbortController().signal)) {
    out.push(frame)
  }
  assert.deepEqual(out, [{ hello: 'world' }])
})

test('readGeminiTurn rejects premature EOF with functionCall and no finishReason', async () => {
  const body = streamOf([
    'data: {"candidates":[{"content":{"parts":[{"functionCall":{"name":"list_samples","args":{}}}]}}]}\n\n',
  ])
  await assert.rejects(() =>
    readGeminiTurn(body, new AbortController().signal, () => {}),
  )
})
