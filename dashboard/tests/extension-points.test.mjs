import test from 'node:test'
import assert from 'node:assert/strict'
import { createToolRegistry } from '../server/agent/tools/registry.ts'
import {
  createProposalRegistry,
} from '../server/agent/proposals/registry.ts'
import {
  getProtocolAdapter,
  registerProtocol,
  unregisterProtocol,
} from '../server/providers/protocols/registry.ts'
import {
  getLocalEngine,
  registerLocalEngine,
  unregisterLocalEngine,
} from '../server/agent/local/engines/registry.ts'
import {
  registerImageBackend,
  resolveImageBackend,
  unregisterImageBackend,
} from '../server/media/backends/registry.ts'
import {
  collectContext,
  defaultProjectContextProvider,
} from '../server/agent/context.ts'
import { appendContextFragments } from '../server/agent/prompts.ts'

test('ToolRegistry supports custom async ToolDefinition and ToolSource with OpenAI and MCP export', async () => {
  const scope = [
    {
      sample_id: 's1',
      path: 'inputs/a.png',
      title: 'A',
      category: '角色',
      decision: 'pending',
      note: '',
      content_sha256: 'a'.repeat(64),
    },
  ]
  const reg = createToolRegistry(scope, false, {
    meta: {
      schema_version: 1,
      project_id: 'p1',
      revision: 0,
      categories: ['角色'],
      samples: scope,
    },
    active: scope,
    allowInspectImages: true,
    async inspectImages(req) {
      return {
        content: [
          { type: 'text', text: `inspected:${req.refIds.join(',')}` },
          { type: 'image', data: 'abc', mimeType: 'image/jpeg' },
        ],
      }
    },
  })

  await reg.applySources([
    {
      id: 'ext-demo',
      async listTools() {
        return [
          {
            name: 'custom_tag',
            kind: 'external',
            description: 'Custom async extension tool',
            properties: { label: { type: 'string' } },
            required: ['label'],
            async execute(args) {
              return { tagged: String(args.label) }
            },
          },
        ]
      },
    },
  ])

  assert.equal(reg.has('custom_tag'), true)
  assert.equal(reg.kindOf('custom_tag'), 'external')
  assert.equal(reg.isReadOnly('custom_tag'), false)
  assert.equal(reg.isReadOnly('list_categories'), true)
  assert.ok(reg.toOpenAiTools().some((t) => t.function.name === 'custom_tag'))
  assert.ok(reg.toMcpTools().some((t) => t.name === 'custom_tag'))

  const extOut = await reg.executeAsync(
    'custom_tag',
    JSON.stringify({ label: 'portrait' }),
  )
  assert.deepEqual(JSON.parse(extOut.text), { tagged: 'portrait' })

  const inspectOut = await reg.executeAsync(
    'inspect_images',
    JSON.stringify({ ids: [1] }),
  )
  assert.equal(inspectOut.text, 'inspected:1')
  assert.equal(inspectOut.content?.length, 2)
  assert.equal(inspectOut.content?.[1].type, 'image')
})

test('ProposalRegistry supports registering custom proposal handlers', () => {
  const reg = createProposalRegistry()
  const custom = {
    kind: 'custom-webhook',
    matches: () => false,
    async commit() {},
  }
  reg.register(custom)
  assert.ok(reg.list().some((h) => h.kind === 'custom-webhook'))
  reg.unregister('custom-webhook')
  assert.ok(!reg.list().some((h) => h.kind === 'custom-webhook'))
})

test('ProtocolRegistry supports registering custom ProtocolAdapter', () => {
  const id = 'test-custom-protocol'
  try {
    registerProtocol({
      id,
      buildRequest(_route, url, _messages, _tools) {
        return { url, headers: {}, body: {} }
      },
      async readTurn() {
        return {
          message: { role: 'assistant', content: 'ok' },
          text: 'ok',
          calls: [],
          usage: {},
        }
      },
    })
    assert.equal(getProtocolAdapter(id).id, id)
  } finally {
    unregisterProtocol(id)
  }
})

test('LocalEngineRegistry supports registering custom LocalEngineAdapter', async () => {
  const id = 'test-custom-cli'
  try {
    registerLocalEngine({
      id,
      label: 'Custom CLI',
      efforts: ['low', 'high'],
      supportsImageGeneration: false,
      async listModels() {
        return [{ id: 'custom-v1', label: 'Custom V1' }]
      },
      async invoke() {
        return { text: 'hello' }
      },
    })
    const adapter = getLocalEngine(id)
    assert.equal(adapter?.label, 'Custom CLI')
    assert.equal(adapter?.supportsImageGeneration, false)
  } finally {
    unregisterLocalEngine(id)
  }
})

test('ImageBackendRegistry resolves custom ImageBackend before removing it', async () => {
  const id = 'test-custom-image-backend'
  try {
    registerImageBackend({
      id,
      supports: (req) => req.prompt === 'use-custom-backend',
      async generate() {
        return {
          artwork: {
            sha256: '0'.repeat(64),
            width: 64,
            height: 64,
            bytes: 12,
            engine: 'codex',
            mode: 'generate',
          },
          png: Buffer.from('fake-png'),
        }
      },
    })
    const resolved = resolveImageBackend({
      db: {},
      projectId: 'p1',
      route: {
        engine: 'codex',
        stamp: 'a'.repeat(64),
        mode: 'generate',
        authorized: true,
      },
      samples: [],
      prompt: 'use-custom-backend',
      signal: AbortSignal.timeout(1000),
    })
    assert.equal(resolved.id, id)
  } finally {
    unregisterImageBackend(id)
  }
})

test('ContextProvider collects and appends project and custom fragments', async () => {
  const fragments = await collectContext(
    [
      defaultProjectContextProvider,
      {
        id: 'style-rule',
        provide: () => [{ id: 'rule', content: '保持统一赛璐璐光影。' }],
      },
    ],
    {
      projectId: 'p1',
      mode: 'remote',
      scope: [],
      meta: {
        schema_version: 1,
        project_id: 'p1',
        revision: 0,
        categories: ['角色'],
        subcategories: { 角色: ['正面', '侧面'] },
        samples: [],
      },
    },
  )
  const prompt = appendContextFragments('BASE', fragments)
  assert.match(prompt, /BASE/)
  assert.match(prompt, /角色（正面、侧面）/)
  assert.match(prompt, /保持统一赛璐璐光影。/)
})
