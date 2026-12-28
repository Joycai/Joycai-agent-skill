import test from 'node:test'
import assert from 'node:assert/strict'
import { chat, ChatError } from '../server/providers/protocols/registry.ts'

const route = {
  endpoint: 'https://example.invalid/v1/chat/completions',
  model: 'test-chat',
  apiKey: 'not-a-real-secret',
  maxTokens: 2048,
}
const tools = [{ type: 'function', function: { name: 'list_samples' } }]
const done = 'data: [DONE]'
const event = (value) => 'data: ' + JSON.stringify(value) + '\r\n\r\n'
const part = (delta, finish_reason = null) =>
  event({ choices: [{ index: 0, delta, finish_reason }] })
const success = part({ content: '完成' }, 'stop') + done
const request = (messages = []) =>
  chat(route, messages, tools, new AbortController().signal, () => {})

test('chat streams UTF-8 fragments, uses the final usage snapshot and ignores private fields', async (t) => {
  const raw =
    ': ping\r\n\r\n' +
    part({ reasoning_content: 'hidden' }) +
    part({ content: [{ type: 'text', text: '你好' }] }) +
    event({ choices: [], usage: { completion_tokens: 1 } }) +
    part({ content: '。' }, 'stop') +
    event({
      choices: [],
      usage: {
        completion_tokens: 2,
        prompt_tokens: 8,
        total_tokens: 10,
        prompt_tokens_details: { cached_tokens: 3 },
        secret: 9000,
        prompt_cache_hit_tokens: -5,
        prompt_cache_miss_tokens: 'text',
      },
    }) +
    done
  const bytes = new TextEncoder().encode(raw)
  let i = 0
  const fetch = t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            if (i === bytes.length) return controller.close()
            controller.enqueue(bytes.slice(i, ++i))
          },
        }),
      ),
  )
  const chunks = []
  const res = await chat(
    { ...route, temperature: 0 },
    [],
    tools,
    new AbortController().signal,
    (x) => chunks.push(x),
  )
  assert.deepEqual(chunks, ['你好', '。'])
  assert.equal(res.text, '你好。')
  assert.equal(res.message.reasoning_content, 'hidden')
  assert.deepEqual(res.usage, {
    completion_tokens: 2,
    prompt_tokens: 8,
    total_tokens: 10,
    'prompt_tokens_details.cached_tokens': 3,
  })
  const [url, init] = fetch.mock.calls[0].arguments
  assert.equal(String(url), route.endpoint)
  assert.equal(init.redirect, 'error')
  assert.equal(init.headers.Authorization, 'Bearer ' + route.apiKey)
  assert.deepEqual(JSON.parse(init.body), {
    model: route.model,
    tools,
    messages: [],
    stream: true,
    stream_options: { include_usage: true },
    temperature: 0,
    max_tokens: 2048,
  })
})

test('chat reassembles interleaved calls by index and preserves opaque fields only for the next request', async (t) => {
  const extra = { google: { thought_signature: 'opaque' } }
  const stream =
    part({
      reasoning_content: 'priv',
      encrypted_content: 'encrypted-',
      tool_calls: [
        { index: 1, id: 'call_', function: { name: 'list_', arguments: '{' } },
        {
          index: 0,
          id: 'call_',
          type: 'function',
          function: { name: 'get_', arguments: '{"id":' },
          extra_content: extra,
        },
      ],
    }) +
    part(
      {
        reasoning_content: 'ate',
        encrypted_content: 'value',
        tool_calls: [
          {
            index: 0,
            id: '1',
            function: { name: 'sample', arguments: '"图"}' },
          },
          { index: 1, id: '2', function: { name: 'samples', arguments: '}' } },
        ],
      },
      'tool_calls',
    ) +
    done
  const fetch = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(stream),
  )
  const { message, calls, text } = await request()
  assert.equal(text, '')
  assert.deepEqual(calls, [
    { id: 'call_1', name: 'get_sample', arguments: '{"id":"图"}' },
    { id: 'call_2', name: 'list_samples', arguments: '{}' },
  ])
  assert.equal(message.encrypted_content, 'encrypted-value')
  assert.equal(message.reasoning_content, 'private')
  assert.deepEqual(message.tool_calls[0].extra_content, extra)
  const results = calls.map(({ id }) => ({
    role: 'tool',
    tool_call_id: id,
    content: 'ok',
  }))
  for (const messages of [
    [message],
    [message, results[0]],
    [message, results[0], results[0]],
    results,
  ]) {
    await assert.rejects(request(messages), /配对/)
  }
  assert.equal(fetch.mock.callCount(), 1)
  fetch.mock.mockImplementation(async () => new Response(success))
  const next = await request([message, ...results])
  assert.equal(next.text, '完成')
  assert.deepEqual(JSON.parse(fetch.mock.calls[1].arguments[1].body).messages, [
    message,
    ...results,
  ])
})

test('chat fails closed on business errors, malformed calls, oversized and unfinished streams without leaking server data', async (t) => {
  const call = (id, index = 0, args = '{}') => ({
    id,
    index,
    function: { name: 'test', arguments: args },
  })
  const invalid = [
    new Response(route.apiKey, { status: 401 }),
    new Response(JSON.stringify({ error: { message: route.apiKey } })),
    new Response('event: error\ndata: ' + route.apiKey + '\n'),
    new Response('data: ' + route.apiKey + '\n'),
    new Response(
      part({ content: 'partial' }) +
        event({ error: { message: route.apiKey } }) +
        success,
    ),
    new Response(
      event({ base_resp: { status_code: 1008, status_msg: route.apiKey } }) +
        success,
    ),
    new Response(part({ content: 'partial' }, 'stop')),
    new Response(part({ content: 'partial' }) + done),
    new Response(part({}, 'stop') + done),
    new Response('x'.repeat(2 * 1024 * 1024 + 1)),
    ...[
      'length',
      'sensitive',
      'content_filter',
      'network_error',
      'unknown',
    ].map(
      (reason) => new Response(part({ content: 'partial' }, reason) + done),
    ),
    ...[
      [call('')],
      [call('a', 1)],
      [call('a', 0, '{')],
      [call('a', 0, '[]')],
      [call('a'), call('a', 1)],
    ].map(
      (tool_calls) => new Response(part({ tool_calls }, 'tool_calls') + done),
    ),
    new Response(part({ tool_calls: [call('a')] }, 'tool_calls')),
    new Response(part({ tool_calls: [call('a')] }, 'stop') + done),
  ]
  const fetch = t.mock.method(globalThis, 'fetch', async () => invalid.shift())
  const safe = (error) =>
    error instanceof ChatError && !error.message.includes(route.apiKey)
  while (invalid.length) await assert.rejects(request(), safe)
  fetch.mock.mockImplementation(async () => {
    throw new Error(route.apiKey)
  })
  await assert.rejects(request(), safe)
})

test('chat cancellation releases pending reads and never sends incomplete history', async (t) => {
  const controller = new AbortController()
  let cancelled = false
  const fetch = t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response(
        new ReadableStream({
          start(stream) {
            stream.enqueue(
              new TextEncoder().encode(part({ content: 'partial' })),
            )
          },
          cancel() {
            cancelled = true
          },
        }),
      ),
  )
  const run = () =>
    chat(route, [], [], controller.signal, () => controller.abort(route.apiKey))
  await assert.rejects(run(), /取消/)
  assert.equal(cancelled, true)
  await assert.rejects(run(), /取消/)
  assert.equal(fetch.mock.callCount(), 1)
})

test('chat allows anonymous loopback and blocks insecure or credential-bearing addresses before sending', async (t) => {
  const fetch = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(success),
  )
  const run = (endpoint) =>
    chat(
      { ...route, endpoint, apiKey: '' },
      [],
      [],
      new AbortController().signal,
      () => {},
    )
  for (const endpoint of [
    'http://example.invalid',
    'https://user:pass@example.invalid',
    'https://example.invalid/?key=secret',
    'file:///tmp/file',
  ]) {
    await assert.rejects(run(endpoint), ChatError)
  }
  await run('http://127.0.0.1:8080/v1/chat/completions')
  assert.equal(fetch.mock.callCount(), 1)
  const init = fetch.mock.calls[0].arguments[1]
  assert.equal(init.headers.Authorization, undefined)
  assert.equal('temperature' in JSON.parse(init.body), false)
  assert.equal('tools' in JSON.parse(init.body), false)
})
