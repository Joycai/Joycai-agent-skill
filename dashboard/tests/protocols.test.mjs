import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { createServer } from 'node:http'
import { chat } from '../server/providers/protocols/registry.ts'
import {
  fetchProviderModels,
  markVerified,
  providerAction,
  resolveModel,
} from '../server/providers.ts'
import { matchModelPreset, resolveProtocolEndpoint, formatTokenCount } from '../shared/model-presets.ts'

function sseResponse(frames) {
  const text = frames.map((f) => 'data: ' + JSON.stringify(f) + '\n\n').join('')
  return new Response(text, {
    headers: { 'Content-Type': 'text/event-stream' },
  })
}

test('model presets match GPT-6+, Gemini 4, Claude Opus 5+ and format token counts', () => {
  const gpt = matchModelPreset('gpt-6-pro')
  assert.equal(gpt?.protocol, 'responses')
  assert.equal(gpt?.supportsVision, true)
  assert.equal(gpt?.contextWindow, 1048576)
  assert.ok(gpt?.reasoningEfforts.includes('xhigh'))
  assert.ok(gpt?.reasoningEfforts.includes('max'))

  const gemini = matchModelPreset('gemini-4-pro')
  assert.equal(gemini?.protocol, 'gemini')
  assert.equal(gemini?.contextWindow, 1048576)
  assert.ok(gemini?.reasoningEfforts.includes('high'))

  const opus = matchModelPreset('claude-opus-5')
  assert.equal(opus?.protocol, 'chat-completions')
  assert.equal(opus?.contextWindow, 1048576)
  assert.ok(opus?.reasoningEfforts.includes('max'))

  assert.equal(formatTokenCount(65536), '64K')
  assert.equal(formatTokenCount(393280), '384K')
  assert.equal(formatTokenCount(1048576), '1M')
})

test('resolveProtocolEndpoint uses default and custom paths per protocol', () => {
  const p = { baseUrl: 'https://api.example.com' }
  assert.equal(
    resolveProtocolEndpoint(p, 'chat-completions'),
    'https://api.example.com/v1/chat/completions',
  )
  assert.equal(
    resolveProtocolEndpoint(p, 'responses'),
    'https://api.example.com/v1/responses',
  )
  assert.equal(
    resolveProtocolEndpoint(p, 'gemini', 'gemini-4-pro'),
    'https://api.example.com/v1beta/models/gemini-4-pro:streamGenerateContent',
  )
  assert.equal(
    resolveProtocolEndpoint(
      { ...p, responsesPath: '/custom/resp' },
      'responses',
    ),
    'https://api.example.com/custom/resp',
  )
})

test('provider baseUrl + 3 paths and fetchProviderModels (OpenAI & Gemini standards)', async (t) => {
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/v1/models') {
      res.end(
        JSON.stringify({
          data: [{ id: 'gpt-6-pro' }, { id: 'custom-model' }],
        }),
      )
      return
    }
    if (req.url === '/v1beta/models') {
      res.end(
        JSON.stringify({
          models: [
            {
              name: 'models/gemini-4-pro',
              displayName: 'Gemini 4 Pro',
              inputTokenLimit: 1048576,
              outputTokenLimit: 65536,
            },
          ],
        }),
      )
      return
    }
    res.statusCode = 404
    res.end('{}')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const { port } = server.address()
  const baseUrl = `http://127.0.0.1:${port}`

  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())

  const saved = await providerAction(db, {
    op: 'saveProvider',
    name: 'Local Multi',
    baseUrl,
    auth: 'none',
  })
  const providerId = saved.providers[0].id
  assert.equal(saved.providers[0].baseUrl, baseUrl)
  assert.equal(
    saved.providers[0].endpoint,
    `${baseUrl}/v1/chat/completions`,
  )

  const oai = await fetchProviderModels(
    db,
    { providerId, standard: 'openai' },
    new AbortController().signal,
  )
  assert.equal(oai.models.length, 2)
  const gpt = oai.models.find((m) => m.id === 'gpt-6-pro')
  assert.equal(gpt?.protocol, 'responses')
  assert.equal(gpt?.supportsVision, true)

  const gem = await fetchProviderModels(
    db,
    { providerId, standard: 'gemini' },
    new AbortController().signal,
  )
  assert.equal(gem.models.length, 1)
  assert.equal(gem.models[0].id, 'gemini-4-pro')
  assert.equal(gem.models[0].contextWindow, 1048576)

  const withModel = await providerAction(db, {
    op: 'saveModel',
    providerId,
    name: 'Gemini 4 Pro',
    model: 'gemini-4-pro',
    protocol: 'gemini',
    supportsVision: true,
    contextWindow: 1048576,
    maxTokens: 65536,
    reasoningEfforts: ['low', 'medium', 'high'],
    defaultEffort: 'high',
  })
  const modelId = withModel.models[0].id
  const { route, stamp } = await resolveModel(db, modelId, true)
  assert.equal(
    route.endpoint,
    `${baseUrl}/v1beta/models/gemini-4-pro:streamGenerateContent`,
  )
  assert.equal(route.protocol, 'gemini')
  assert.equal(route.reasoningEffort, 'high')
  markVerified(db, modelId, stamp)
  const updated = await providerAction(db, {
    op: 'saveModel',
    id: modelId,
    providerId,
    name: 'Gemini 4 Pro',
    model: 'gemini-4-pro',
    protocol: 'gemini',
    supportsVision: false,
    contextWindow: 1048576,
    maxTokens: 65536,
    reasoningEfforts: ['low', 'medium', 'high'],
    defaultEffort: 'high',
  })
  assert.ok(updated.models[0].verifiedAt)
})

test('chat supports Responses API streaming text, tool calls and reasoning effort', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () =>
    sseResponse([
      { type: 'response.output_text.delta', delta: '收到' },
      {
        type: 'response.output_item.added',
        item: {
          type: 'function_call',
          id: 'fc_1',
          call_id: 'call_1',
          name: 'list_samples',
          arguments: '',
        },
      },
      {
        type: 'response.function_call_arguments.delta',
        item_id: 'fc_1',
        delta: '{}',
      },
      {
        type: 'response.completed',
        response: {
          usage: { input_tokens: 12, output_tokens: 4, total_tokens: 16 },
        },
      },
    ]),
  )
  const chunks = []
  const reply = await chat(
    {
      endpoint: 'https://example.invalid/v1/responses',
      model: 'gpt-6-pro',
      apiKey: 'tok',
      protocol: 'responses',
      maxTokens: 8192,
      reasoningEffort: 'xhigh',
    },
    [{ role: 'system', content: 'sys' }, { role: 'user', content: 'hi' }],
    [{ type: 'function', function: { name: 'list_samples', parameters: { type: 'object', properties: {} } } }],
    new AbortController().signal,
    (d) => chunks.push(d),
  )
  assert.deepEqual(chunks, ['收到'])
  assert.equal(reply.calls.length, 1)
  assert.equal(reply.calls[0].id, 'call_1')
  assert.equal(reply.usage.total_tokens, 16)
  const body = JSON.parse(fetchMock.mock.calls[0].arguments[1].body)
  assert.deepEqual(body.reasoning, { effort: 'xhigh' })
  assert.equal(body.instructions, 'sys')
})

test('chat supports Gemini SSE streaming text, tool calls, thoughtSignature and inline images', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () =>
    sseResponse([
      {
        candidates: [
          {
            content: {
              parts: [
                { text: 'internal', thought: true },
                { text: '分析完成' },
                {
                  functionCall: { name: 'check_connection', args: {} },
                  thoughtSignature: 'sig-1',
                },
              ],
            },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: {
          promptTokenCount: 10,
          candidatesTokenCount: 5,
          totalTokenCount: 15,
        },
      },
    ]),
  )
  const chunks = []
  const reply = await chat(
    {
      endpoint:
        'https://example.invalid/v1beta/models/gemini-4-pro:streamGenerateContent',
      model: 'gemini-4-pro',
      apiKey: 'gem-key',
      protocol: 'gemini',
      maxTokens: 8192,
      reasoningEffort: 'high',
    },
    [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'look' },
          {
            type: 'image_url',
            image_url: { url: 'data:image/png;base64,AAAA' },
          },
        ],
      },
    ],
    [
      {
        type: 'function',
        function: {
          name: 'check_connection',
          parameters: {
            type: 'object',
            properties: {},
            additionalProperties: false,
          },
        },
      },
    ],
    new AbortController().signal,
    (d) => chunks.push(d),
  )
  assert.deepEqual(chunks, ['分析完成'])
  assert.equal(reply.calls.length, 1)
  assert.equal(reply.calls[0].name, 'check_connection')
  assert.equal(reply.usage.total_tokens, 15)
  const [url, init] = fetchMock.mock.calls[0].arguments
  assert.equal(url.searchParams.get('alt'), 'sse')
  assert.equal(init.headers['x-goog-api-key'], 'gem-key')
  const body = JSON.parse(init.body)
  assert.deepEqual(body.generationConfig.thinkingConfig, {
    thinkingLevel: 'HIGH',
  })
  assert.equal(
    body.tools[0].functionDeclarations[0].parameters.additionalProperties,
    undefined,
  )
  assert.equal(body.contents[0].parts[1].inlineData.mimeType, 'image/png')
})

test('chat Responses protocol sends effort=none and falls back to response.completed message text', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () =>
    sseResponse([
      {
        type: 'response.completed',
        response: {
          output: [
            {
              type: 'message',
              content: [{ type: 'output_text', text: '完整文本回退' }],
            },
          ],
          usage: { input_tokens: 5, output_tokens: 3, total_tokens: 8 },
        },
      },
    ]),
  )
  const chunks = []
  const reply = await chat(
    {
      endpoint: 'https://example.invalid/v1/responses',
      model: 'gpt-6-mini',
      apiKey: 'tok',
      protocol: 'responses',
      maxTokens: 4096,
      reasoningEffort: 'none',
    },
    [{ role: 'user', content: 'hi' }],
    [],
    new AbortController().signal,
    (d) => chunks.push(d),
  )
  assert.equal(reply.text, '完整文本回退')
  assert.deepEqual(chunks, ['完整文本回退'])
  const body = JSON.parse(fetchMock.mock.calls[0].arguments[1].body)
  assert.deepEqual(body.reasoning, { effort: 'none' })
})
