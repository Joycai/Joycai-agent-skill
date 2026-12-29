import assert from 'node:assert/strict'
import test from 'node:test'
import { createToolRegistry } from '../server/agent/tools/registry.ts'
import {
  registerImageBackend,
  resolveImageBackend,
  unregisterImageBackend,
} from '../server/media/backends/registry.ts'
import {
  getTaskRunner,
  listTaskRunners,
  registerTaskRunner,
  unregisterTaskRunner,
} from '../server/agent/tasks/registry.ts'
import { getLocalEngine } from '../server/agent/local/engines/registry.ts'

test('ToolRegistry collects proposal extensions for custom proposal handlers', () => {
  const reg = createToolRegistry([], false)
  assert.equal(reg.extensions(), undefined)
  reg.setExtension('custom.tag', { score: 42 })
  assert.deepEqual(reg.extensions(), { 'custom.tag': { score: 42 } })
})

test('ImageBackendRegistry supports remote image generation routes', () => {
  const remoteBackend = {
    id: 'test-remote-flux',
    supports: (req) =>
      'kind' in req.route && req.route.kind === 'remote',
    async generate() {
      return {
        artwork: {
          sha256: '0'.repeat(64),
          width: 64,
          height: 64,
          bytes: 10,
          engine: 'codex',
          mode: 'generate',
        },
        png: Buffer.from([1, 2, 3]),
      }
    },
  }
  registerImageBackend(remoteBackend)
  try {
    const resolved = resolveImageBackend({
      db: null,
      projectId: 'p1',
      route: {
        kind: 'remote',
        modelId: 'm1',
        endpoint: 'https://example.com/images',
        model: 'flux-pro',
        mode: 'generate',
      },
      samples: [],
      prompt: 'test',
      signal: new AbortController().signal,
    })
    assert.equal(resolved.id, 'test-remote-flux')
  } finally {
    unregisterImageBackend('test-remote-flux')
  }
})

test('LocalEngineAdapter delegates formatMediaPromptInstructions', () => {
  const agy = getLocalEngine('agy')
  const codex = getLocalEngine('codex')
  assert.equal(typeof agy?.formatMediaPromptInstructions, 'function')
  assert.equal(typeof codex?.formatMediaPromptInstructions, 'function')
  assert.match(agy.formatMediaPromptInstructions('generate', 0), /image-generator/)
  assert.match(codex.formatMediaPromptInstructions('generate', 0), /image_generation/)
})

test('TaskRunnerRegistry supports registering and removing custom runners', () => {
  registerTaskRunner({ kind: 'custom_test_runner' })
  try {
    assert.equal(getTaskRunner('custom_test_runner')?.kind, 'custom_test_runner')
    assert.ok(listTaskRunners().some((r) => r.kind === 'custom_test_runner'))
  } finally {
    unregisterTaskRunner('custom_test_runner')
  }
  assert.equal(getTaskRunner('custom_test_runner'), undefined)
})
