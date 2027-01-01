import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { createServer } from 'node:http'
import sharp from 'sharp'
import {
  fetchProviderModels,
  markVerified,
  providerAction,
  resolveImageModel,
  resolveModel,
} from '../server/providers.ts'
import { probeImage } from '../server/image-probe.ts'

async function makeTinyPngBase64() {
  const buf = await sharp({
    create: { width: 16, height: 16, channels: 3, background: '#3b82f6' },
  })
    .png()
    .toBuffer()
  return buf.toString('base64')
}

test('LLM and image models maintain separate defaults, forward real image params, and Anthropic discovery works', async (t) => {
  const tinyPngB64 = await makeTinyPngBase64()
  const captured = {}
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json')
      if (req.url === '/v1/models' && req.headers['anthropic-version']) {
        res.end(
          JSON.stringify({
            data: [
              { id: 'claude-opus-5-6', display_name: 'Claude Opus 5.6' },
              { id: 'claude-fable-5-2', display_name: 'Claude Fable 5.2' },
            ],
          }),
        )
        return
      }
      if (req.url === '/v1/images/generations') {
        captured.openai = JSON.parse(body)
        res.end(JSON.stringify({ data: [{ b64_json: tinyPngB64 }] }))
        return
      }
      if (req.url === '/v1beta/models/gemini-nano-banana-3:generateContent') {
        captured.gemini = JSON.parse(body)
        res.end(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    { inlineData: { mimeType: 'image/png', data: tinyPngB64 } },
                  ],
                },
              },
            ],
          }),
        )
        return
      }
      res.statusCode = 404
      res.end('{}')
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const { port } = server.address()
  const baseUrl = `http://127.0.0.1:${port}`

  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())

  const saved = await providerAction(db, {
    op: 'saveProvider',
    name: 'Mock Multi',
    baseUrl,
    auth: 'none',
  })
  const providerId = saved.providers[0].id

  const fetched = await fetchProviderModels(
    db,
    { providerId, standard: 'anthropic' },
    new AbortController().signal,
  )
  assert.equal(fetched.models.length, 2)
  assert.equal(fetched.models[0].protocol, 'anthropic-messages')
  assert.equal(fetched.models[0].contextWindow, 1000000)

  // Add LLM model (streaming ON)
  let s = await providerAction(db, {
    op: 'saveModel',
    providerId,
    name: 'Claude Opus 5.6',
    model: 'claude-opus-5-6',
    category: 'llm',
    protocol: 'anthropic-messages',
    streaming: true,
    contextWindow: 1000000,
    maxTokens: 128000,
  })
  const llmId = s.models[0].id
  const llmResolved = await resolveModel(db, llmId, true)
  assert.equal(llmResolved.route.streaming, true)
  markVerified(db, llmId, llmResolved.stamp)

  // Reject transparent background with JPEG format
  await assert.rejects(
    () =>
      providerAction(db, {
        op: 'saveModel',
        providerId,
        name: 'Bad Combo',
        model: 'gpt-image-2.6-sunburst',
        category: 'image',
        protocol: 'openai-images',
        defaultImageFormat: 'jpeg',
        defaultImageBackground: 'transparent',
        maxTokens: 0,
      }),
    /透明背景/,
  )

  // Add OpenAI Image model with full verified parameters and probe it
  s = await providerAction(db, {
    op: 'saveModel',
    providerId,
    name: 'GPT-Image 2.6 Sunburst',
    model: 'gpt-image-2.6-sunburst',
    category: 'image',
    protocol: 'openai-images',
    supportsImageEdit: true,
    defaultImageQuality: 'xhigh',
    defaultImageResolution: '1536x864',
    defaultImageFormat: 'png',
    defaultImageBackground: 'transparent',
    maxTokens: 0,
  })
  const imgModel = s.models.find((m) => m.category === 'image')
  assert.ok(imgModel)
  assert.equal(imgModel.defaultImageQuality, 'xhigh')
  assert.equal(imgModel.defaultImageResolution, '1536x864')
  assert.equal(imgModel.defaultImageFormat, 'png')
  assert.equal(imgModel.defaultImageBackground, 'transparent')
  assert.equal(s.defaultModelId, llmId)
  assert.equal(s.defaultImageModelId, null)

  // resolveModel must reject image models
  await assert.rejects(() => resolveModel(db, imgModel.id, true), /生图模型/)

  // Probe OpenAI image model -> forwards quality, size, output_format, background without response_format
  s = await probeImage(
    db,
    {
      modelId: imgModel.id,
      endpoint: `${baseUrl}/v1/images/generations`,
      model: 'gpt-image-2.6-sunburst',
    },
    new AbortController().signal,
  )
  assert.equal(s.defaultModelId, llmId)
  assert.equal(s.defaultImageModelId, imgModel.id)
  assert.equal(captured.openai.quality, 'xhigh')
  assert.equal(captured.openai.size, '1536x864')
  assert.equal(captured.openai.output_format, 'png')
  assert.equal(captured.openai.background, 'transparent')
  assert.equal(captured.openai.response_format, undefined)

  // Add & probe Gemini image model (Nano Banana 3) with thinking & imageConfig
  s = await providerAction(db, {
    op: 'saveModel',
    providerId,
    name: 'Nano Banana 3',
    model: 'gemini-nano-banana-3',
    category: 'image',
    protocol: 'gemini-image',
    supportsImageEdit: true,
    defaultImageResolution: '2K',
    defaultAspectRatio: '16:9',
    defaultImageFormat: 'png',
    reasoningEfforts: ['low', 'medium', 'high'],
    defaultEffort: 'high',
    maxTokens: 0,
  })
  const nb = s.models.find((m) => m.model === 'gemini-nano-banana-3')
  const nbResolved = await resolveImageModel(db, nb.id, 'generate', true)
  assert.equal(
    nbResolved.route.endpoint,
    `${baseUrl}/v1beta/models/gemini-nano-banana-3:generateContent`,
  )
  s = await probeImage(
    db,
    {
      modelId: nb.id,
      endpoint: `${baseUrl}/v1beta/models/gemini-nano-banana-3:generateContent`,
      model: 'gemini-nano-banana-3',
    },
    new AbortController().signal,
  )
  assert.ok(s.models.find((m) => m.id === nb.id)?.verifiedAt)
  assert.deepEqual(captured.gemini.generationConfig.imageConfig, {
    aspectRatio: '16:9',
    imageSize: '2K',
    outputMimeType: 'image/png',
  })
  assert.deepEqual(captured.gemini.generationConfig.thinkingConfig, {
    thinkingLevel: 'HIGH',
  })

  // Switch default image model to Nano Banana 3 without touching default LLM
  s = await providerAction(db, {
    op: 'default',
    category: 'image',
    modelId: nb.id,
  })
  assert.equal(s.defaultModelId, llmId)
  assert.equal(s.defaultImageModelId, nb.id)

  // Toggling streaming on the LLM model resets its verification
  s = await providerAction(db, {
    op: 'saveModel',
    id: llmId,
    providerId,
    name: 'Claude Opus 5.6',
    model: 'claude-opus-5-6',
    category: 'llm',
    protocol: 'anthropic-messages',
    streaming: false,
    contextWindow: 1000000,
    maxTokens: 128000,
  })
  assert.equal(s.models.find((m) => m.id === llmId)?.verifiedAt, null)
  assert.equal(s.defaultModelId, null)
  assert.equal(s.defaultImageModelId, nb.id)
})
