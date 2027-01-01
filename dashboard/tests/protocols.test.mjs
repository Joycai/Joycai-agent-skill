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

test('model presets match verified GPT-6+, Gemini 3/4, Claude 5+, Nano Banana, and GPT-Image 2.x specs', () => {
  // OpenAI GPT-6
  const astra = matchModelPreset('gpt-6.3-astra')
  assert.equal(astra?.category, 'llm')
  assert.equal(astra?.protocol, 'responses')
  assert.equal(astra?.contextWindow, 1050000)
  assert.equal(astra?.maxTokens, 128000)
  assert.equal(astra?.supportsVision, true)
  assert.deepEqual(astra?.reasoningEfforts, ['low', 'medium', 'high', 'xhigh', 'max'])

  const sol = matchModelPreset('openai/gpt-6.2-sol')
  assert.equal(sol?.id, 'gpt-6.2-sol')
  assert.equal(sol?.contextWindow, 1050000)

  const terra = matchModelPreset('gpt-6.1-terra')
  assert.equal(terra?.id, 'gpt-6.1-terra')
  assert.ok(terra?.reasoningEfforts.includes('none'))
  assert.ok(terra?.reasoningEfforts.includes('minimal'))

  const luna = matchModelPreset('gpt-6-luna')
  assert.equal(luna?.id, 'gpt-6-luna')

  // Google Gemini 4 & 3
  const carbon = matchModelPreset('models/gemini-4-carbon')
  assert.equal(carbon?.category, 'llm')
  assert.equal(carbon?.protocol, 'gemini')
  assert.equal(carbon?.contextWindow, 1048576)
  assert.equal(carbon?.maxTokens, 65536)

  assert.equal(matchModelPreset('gemini-4-neon')?.id, 'gemini-4-neon')
  assert.equal(matchModelPreset('gemini-helium')?.id, 'gemini-helium')
  assert.equal(matchModelPreset('gemini-4-hydrogen')?.id, 'gemini-4-hydrogen')
  assert.equal(matchModelPreset('gemini-3.1-pro-preview')?.id, 'gemini-3.1-pro-preview')
  assert.equal(matchModelPreset('gemini-3.8-flash')?.id, 'gemini-3.8-flash')
  assert.equal(matchModelPreset('gemini-3.5-flash-lite')?.id, 'gemini-3.5-flash-lite')

  // Anthropic Claude 5+
  const opus = matchModelPreset('claude-opus-5-6')
  assert.equal(opus?.category, 'llm')
  assert.equal(opus?.protocol, 'anthropic-messages')
  assert.equal(opus?.contextWindow, 1000000)
  assert.equal(opus?.maxTokens, 128000)
  assert.deepEqual(opus?.reasoningEfforts, ['low', 'medium', 'high', 'xhigh', 'max'])

  const sonnet = matchModelPreset('claude-sonnet-5-6')
  assert.equal(sonnet?.id, 'claude-sonnet-5-6')

  const fable = matchModelPreset('claude-fable-5-2')
  assert.equal(fable?.id, 'claude-fable-5-2')
  assert.equal(fable?.defaultEffort, 'high')

  // Google Nano Banana Image
  const nb3 = matchModelPreset('gemini-nano-banana-3')
  assert.equal(nb3?.category, 'image')
  assert.equal(nb3?.protocol, 'gemini-image')
  assert.equal(nb3?.supportsImageEdit, true)
  assert.deepEqual(nb3?.supportedResolutions, ['0.5K', '1K', '2K', '4K', '8K'])
  assert.deepEqual(nb3?.supportedBackgrounds, ['auto', 'opaque', 'transparent'])
  assert.deepEqual(nb3?.reasoningEfforts, ['low', 'medium', 'high'])

  const nb2 = matchModelPreset('gemini-3.1-flash-image')
  assert.equal(nb2?.id, 'gemini-3.1-flash-image')
  assert.deepEqual(nb2?.supportedResolutions, ['0.5K', '1K', '2K', '4K'])

  const nbPro = matchModelPreset('gemini-3-pro-image')
  assert.equal(nbPro?.id, 'gemini-3-pro-image')
  assert.deepEqual(nbPro?.reasoningEfforts, ['high'])
  assert.equal(nbPro?.defaultEffort, 'high')

  // OpenAI GPT-Image 2 / 2.5 / 2.6
  const img26s = matchModelPreset('gpt-image-2.6-sunburst')
  assert.equal(img26s?.category, 'image')
  assert.equal(img26s?.protocol, 'openai-images')
  assert.deepEqual(img26s?.supportedQualities, [
    'auto',
    'low',
    'medium',
    'high',
    'xhigh',
    'max',
  ])
  assert.equal(matchModelPreset('gpt-image-2.6-flare')?.id, 'gpt-image-2.6-flare')
  assert.equal(matchModelPreset('gpt-image-2.5-sunburst')?.id, 'gpt-image-2.5-sunburst')
  const img2 = matchModelPreset('gpt-image-2')
  assert.equal(img2?.id, 'gpt-image-2')
  assert.deepEqual(img2?.supportedQualities, ['auto', 'low', 'medium', 'high'])

  // Obsolete models no longer match presets
  assert.equal(matchModelPreset('gpt-5-mini'), undefined)
  assert.equal(matchModelPreset('claude-sonnet-4'), undefined)

  assert.equal(formatTokenCount(65536), '64K')
  assert.equal(formatTokenCount(128000), '128K')
  assert.equal(formatTokenCount(393280), '384K')
  assert.equal(formatTokenCount(1000000), '1M')
  assert.equal(formatTokenCount(1050000), '1.05M')
})

test('resolveProtocolEndpoint uses default and custom paths per protocol including Gemini streaming rewrite', () => {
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
    resolveProtocolEndpoint(p, 'anthropic-messages'),
    'https://api.example.com/v1/messages',
  )
  assert.equal(
    resolveProtocolEndpoint(p, 'openai-images'),
    'https://api.example.com/v1/images/generations',
  )
  assert.equal(
    resolveProtocolEndpoint(p, 'openai-images', 'gpt-image-2.6', {
      imageMode: 'edit',
    }),
    'https://api.example.com/v1/images/edits',
  )
  // Default Gemini path is :generateContent
  assert.equal(
    resolveProtocolEndpoint(p, 'gemini', 'gemini-4-pro'),
    'https://api.example.com/v1beta/models/gemini-4-pro:generateContent',
  )
  // Streaming ON rewrites :generateContent -> :streamGenerateContent
  assert.equal(
    resolveProtocolEndpoint(p, 'gemini', 'gemini-4-pro', { streaming: true }),
    'https://api.example.com/v1beta/models/gemini-4-pro:streamGenerateContent',
  )
  // Streaming OFF keeps/rewrites to :generateContent
  assert.equal(
    resolveProtocolEndpoint(
      { ...p, geminiPath: '/v1beta/models/{model}:streamGenerateContent' },
      'gemini',
      'gemini-4-pro',
      { streaming: false },
    ),
    'https://api.example.com/v1beta/models/gemini-4-pro:generateContent',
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
          data: [{ id: 'gpt-6.3-astra' }, { id: 'custom-model' }],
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
  const gpt = oai.models.find((m) => m.id === 'gpt-6.3-astra')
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

test('chat Gemini protocol maps minimal and xhigh thinking levels accurately', async (t) => {
  const mkResp = () =>
    new Response(
      JSON.stringify({
        candidates: [
          {
            content: { parts: [{ text: 'ok' }] },
            finishReason: 'STOP',
          },
        ],
      }),
      { headers: { 'Content-Type': 'application/json' } },
    )
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => mkResp())
  await chat(
    {
      endpoint:
        'https://example.invalid/v1beta/models/gemini-3.5-flash-lite:generateContent',
      model: 'gemini-3.5-flash-lite',
      apiKey: 'k',
      protocol: 'gemini',
      streaming: false,
      maxTokens: 1024,
      reasoningEffort: 'minimal',
    },
    [{ role: 'user', content: 'hi' }],
    [],
    new AbortController().signal,
    () => {},
  )
  await chat(
    {
      endpoint:
        'https://example.invalid/v1beta/models/gemini-4-neon:generateContent',
      model: 'gemini-4-neon',
      apiKey: 'k',
      protocol: 'gemini',
      streaming: false,
      maxTokens: 1024,
      reasoningEffort: 'xhigh',
    },
    [{ role: 'user', content: 'hi' }],
    [],
    new AbortController().signal,
    () => {},
  )
  assert.deepEqual(
    JSON.parse(fetchMock.mock.calls[0].arguments[1].body).generationConfig
      .thinkingConfig,
    { thinkingLevel: 'MINIMAL' },
  )
  assert.deepEqual(
    JSON.parse(fetchMock.mock.calls[1].arguments[1].body).generationConfig
      .thinkingConfig,
    { thinkingLevel: 'XHIGH' },
  )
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

test('chat supports non-streaming JSON mode across all 4 LLM protocols', async (t) => {
  const responses = [
    new Response(
      JSON.stringify({
        choices: [
          {
            finish_reason: 'tool_calls',
            message: {
              content: 'ok-chat',
              tool_calls: [
                {
                  id: 'c1',
                  type: 'function',
                  function: { name: 'check_connection', arguments: '{}' },
                },
              ],
            },
          },
        ],
        usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
      }),
      { headers: { 'Content-Type': 'application/json' } },
    ),
    new Response(
      JSON.stringify({
        status: 'completed',
        output: [
          {
            type: 'message',
            content: [{ type: 'output_text', text: 'ok-responses' }],
          },
        ],
        usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 },
      }),
      { headers: { 'Content-Type': 'application/json' } },
    ),
    new Response(
      JSON.stringify({
        candidates: [
          {
            content: { parts: [{ text: 'ok-gemini' }] },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: {
          promptTokenCount: 2,
          candidatesTokenCount: 3,
          totalTokenCount: 5,
        },
      }),
      { headers: { 'Content-Type': 'application/json' } },
    ),
    new Response(
      JSON.stringify({
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'ok-claude' }],
        usage: { input_tokens: 6, output_tokens: 4 },
      }),
      { headers: { 'Content-Type': 'application/json' } },
    ),
  ]
  let idx = 0
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => responses[idx++])

  const r1 = await chat(
    {
      endpoint: 'https://example.invalid/v1/chat/completions',
      model: 'gpt-6.3',
      apiKey: 'k',
      protocol: 'chat-completions',
      streaming: false,
      maxTokens: 1024,
    },
    [{ role: 'user', content: 'hi' }],
    [],
    new AbortController().signal,
    () => {},
  )
  assert.equal(r1.text, 'ok-chat')
  assert.equal(r1.calls[0].name, 'check_connection')
  const b1 = JSON.parse(fetchMock.mock.calls[0].arguments[1].body)
  assert.equal(b1.stream, false)
  assert.equal(b1.stream_options, undefined)

  const r2 = await chat(
    {
      endpoint: 'https://example.invalid/v1/responses',
      model: 'gpt-6.3',
      apiKey: 'k',
      protocol: 'responses',
      streaming: false,
      maxTokens: 1024,
    },
    [{ role: 'user', content: 'hi' }],
    [],
    new AbortController().signal,
    () => {},
  )
  assert.equal(r2.text, 'ok-responses')
  assert.equal(JSON.parse(fetchMock.mock.calls[1].arguments[1].body).stream, false)

  const r3 = await chat(
    {
      endpoint:
        'https://example.invalid/v1beta/models/gemini-4-pro:streamGenerateContent',
      model: 'gemini-4-pro',
      apiKey: 'k',
      protocol: 'gemini',
      streaming: false,
      maxTokens: 1024,
    },
    [{ role: 'user', content: 'hi' }],
    [],
    new AbortController().signal,
    () => {},
  )
  assert.equal(r3.text, 'ok-gemini')
  const [gemUrl] = fetchMock.mock.calls[2].arguments
  assert.equal(
    gemUrl.pathname,
    '/v1beta/models/gemini-4-pro:generateContent',
  )
  assert.equal(gemUrl.searchParams.get('alt'), null)

  const r4 = await chat(
    {
      endpoint: 'https://example.invalid/v1/messages',
      model: 'claude-opus-5',
      apiKey: 'ant-key',
      protocol: 'anthropic-messages',
      streaming: false,
      maxTokens: 1024,
    },
    [{ role: 'user', content: 'hi' }],
    [],
    new AbortController().signal,
    () => {},
  )
  assert.equal(r4.text, 'ok-claude')
  assert.equal(r4.usage.total_tokens, 10)
  const [, init4] = fetchMock.mock.calls[3].arguments
  assert.equal(init4.headers['x-api-key'], 'ant-key')
  assert.equal(init4.headers['anthropic-version'], '2023-06-01')
  assert.equal(JSON.parse(init4.body).stream, false)
})

test('chat supports Claude Messages SSE streaming text, tool calls, and inline images', async (t) => {
  const events = [
    {
      type: 'message_start',
      message: { usage: { input_tokens: 14, output_tokens: 0 } },
    },
    { type: 'content_block_start', index: 0, content_block: { type: 'text' } },
    {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text: '正在检查' },
    },
    {
      type: 'content_block_start',
      index: 1,
      content_block: {
        type: 'tool_use',
        id: 'toolu_1',
        name: 'check_connection',
        input: {},
      },
    },
    {
      type: 'content_block_delta',
      index: 1,
      delta: { type: 'input_json_delta', partial_json: '{}' },
    },
    {
      type: 'message_delta',
      delta: { stop_reason: 'tool_use' },
      usage: { output_tokens: 8 },
    },
    { type: 'message_stop' },
  ]
  const sseText = events
    .map((f) => `event: ${f.type}\ndata: ${JSON.stringify(f)}\n\n`)
    .join('')
  const fetchMock = t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response(sseText, {
        headers: { 'Content-Type': 'text/event-stream' },
      }),
  )
  const chunks = []
  const reply = await chat(
    {
      endpoint: 'https://example.invalid/v1/messages',
      model: 'claude-fable-5',
      apiKey: 'ant-key',
      protocol: 'anthropic-messages',
      streaming: true,
      maxTokens: 4096,
      reasoningEffort: 'xhigh',
    },
    [
      { role: 'system', content: 'sys' },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'look' },
          {
            type: 'image_url',
            image_url: { url: 'data:image/jpeg;base64,BBBB' },
          },
        ],
      },
    ],
    [
      {
        type: 'function',
        function: {
          name: 'check_connection',
          description: 'test',
          parameters: { type: 'object', properties: {} },
        },
      },
    ],
    new AbortController().signal,
    (d) => chunks.push(d),
  )
  assert.deepEqual(chunks, ['正在检查'])
  assert.equal(reply.calls.length, 1)
  assert.equal(reply.calls[0].id, 'toolu_1')
  assert.equal(reply.usage.total_tokens, 22)
  const body = JSON.parse(fetchMock.mock.calls[0].arguments[1].body)
  assert.equal(body.system, 'sys')
  assert.deepEqual(body.output_config, { effort: 'xhigh' })
  assert.equal(body.messages[0].content[1].type, 'image')
  assert.equal(body.tools[0].input_schema.type, 'object')
})
