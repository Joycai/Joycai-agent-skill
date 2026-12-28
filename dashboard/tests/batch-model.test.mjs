import test from 'node:test'
import assert from 'node:assert/strict'
import { analyzeBatch } from '../server/batch-model.ts'
import { SyncError } from '../server/core/errors.ts'

const route = {
  endpoint: 'https://example.invalid/v1/chat/completions',
  model: 'example',
  apiKey: 'private-key',
  maxTokens: 2048,
}
const images = ['data:image/jpeg;base64,QQ==', 'data:image/jpeg;base64,Qg==']
const query = '关注画面主体'
const analyze = (
  mode,
  inputs = images,
  signal = new AbortController().signal,
) => analyzeBatch(route, mode, query, inputs, signal)
const part = (delta, finish_reason = null) =>
  'data: ' + JSON.stringify({ choices: [{ delta, finish_reason }] }) + '\n\n'
const usage = 'data: {"choices":[],"usage":{"total_tokens":47,"private":1}}\n\n'
const done = 'data: [DONE]\n\n'
const stream = (content) =>
  new Response(
    part({ reasoning_content: 'private', content: content.slice(0, 5) }) +
      part({ content: content.slice(5) }, 'stop') +
      usage +
      done,
  )
const a = { id: 1, description: '手提包' }
const b = { id: 2, description: '树' }

test('batch sends ordered inline images once, without tools, history or metadata', async (t) => {
  const response = JSON.stringify([
    { ...a, match: false },
    { ...b, match: true },
  ])
  const fetch = t.mock.method(globalThis, 'fetch', async () => stream(response))
  assert.deepEqual(await analyze('filter'), {
    results: [
      { description: a.description, match: false },
      { description: b.description, match: true },
    ],
    usage: { total_tokens: 47 },
  })
  assert.equal(fetch.mock.callCount(), 1)
  const body = JSON.parse(fetch.mock.calls[0].arguments[1].body)
  assert.equal(body.stream, true)
  assert.equal('tools' in body, false)
  assert.equal(body.messages.length, 2)
  assert.equal(body.messages[0].role, 'system')
  assert.match(body.messages[0].content, /match/)
  assert.deepEqual(body.messages[1], {
    role: 'user',
    content: [
      { type: 'text', text: query },
      { type: 'text', text: 'id=1' },
      { type: 'image_url', image_url: { url: images[0] } },
      { type: 'text', text: 'id=2' },
      { type: 'image_url', image_url: { url: images[1] } },
    ],
  })
})

test('each mode returns only permitted values and allows omitted suggestions', async (t) => {
  let reply
  t.mock.method(globalThis, 'fetch', async () =>
    stream('```json\n' + JSON.stringify(reply) + '\n```'),
  )
  for (const [mode, fields] of [
    ['describe', {}],
    ['category', { category: '道具' }],
    ['decision', { decision: 'accepted' }],
    ['note', { note: '棕色皮包' }],
  ]) {
    reply = [{ ...a, ...fields }, b]
    assert.deepEqual((await analyze(mode)).results, [
      { description: a.description, ...fields },
      { description: b.description },
    ])
  }
})

test('invalid or partial results reject the entire batch without retry', async (t) => {
  let reply
  const fetch = t.mock.method(globalThis, 'fetch', async () => stream(reply))
  const cases = [
    ['describe', 'not JSON'],
    ['describe', JSON.stringify([a, b]) + 'extra'],
    ['describe', [a]],
    ['describe', [a, b, b]],
    ['describe', [b, a]],
    ['describe', [a, a]],
    ['describe', [a, null]],
    ['describe', [a, { id: 2 }]],
    ['describe', [a, { ...b, description: ' ' }]],
    ['describe', [a, { ...b, description: 'x'.repeat(601) }]],
    ['describe', [a, { ...b, description: 'data:image/jpeg;base64,ABC' }]],
    ['describe', [a, { ...b, category: '树' }]],
    ['describe', [a, { ...b, path: 'secret' }]],
    ['category', [a, { ...b, category: '未分类' }]],
    ['category', [a, { ...b, category: '植物\n园' }]],
    ['category', [a, { ...b, category: 'x'.repeat(65) }]],
    ['category', [a, { ...b, category: '' }]],
    ['decision', [a, { ...b, decision: 'yes' }]],
    ['decision', [a, { ...b, decision: null }]],
    ['filter', [{ ...a, match: true }, b]],
    [
      'filter',
      [
        { ...a, match: false },
        { ...b, match: 'false' },
      ],
    ],
    ['note', [a, { ...b, note: ' ' }]],
    ['note', [a, { ...b, note: '\u202eabc' }]],
    ['note', [a, { ...b, note: 'abc\ud800' }]],
    ['note', [a, { ...b, note: 'x'.repeat(1001) }]],
  ]
  for (const [mode, items] of cases) {
    reply = typeof items === 'string' ? items : JSON.stringify(items)
    await assert.rejects(analyze(mode), SyncError)
  }
  assert.equal(fetch.mock.callCount(), cases.length)
})

test('batch rejects tools, truncated replies, cancellation and unauthorized image URLs', async (t) => {
  const replies = [
    part(
      {
        tool_calls: [
          { id: 'x', index: 0, function: { name: 'write', arguments: '{}' } },
        ],
      },
      'tool_calls',
    ) + done,
    part({ content: JSON.stringify([a, b]) }, 'length') + done,
  ]
  const fetch = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(replies.shift()),
  )
  await assert.rejects(analyze('describe'), SyncError)
  await assert.rejects(analyze('describe'), /截断/)
  await assert.rejects(analyze('describe', images, AbortSignal.abort()), /取消/)
  await assert.rejects(analyze('describe', []), SyncError)
  await assert.rejects(analyze('describe', Array(9).fill(images[0])), SyncError)
  await assert.rejects(
    analyze('describe', ['https://example.invalid/private']),
    SyncError,
  )
  await assert.rejects(analyze('bad'), SyncError)
  assert.equal(fetch.mock.callCount(), 2)
})
