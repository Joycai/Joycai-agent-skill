import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import sharp from 'sharp'
import { setup, publish } from './fixture.mjs'
import {
  encodeForTargetExtension,
  validateUploadBuffer,
} from '../server/vision-images.ts'
import {
  discardUpload,
  getUpload,
  storeUpload,
} from '../server/uploads.ts'
import { toolRegistry } from '../server/agent/tools/registry.ts'
import { approve, runAgent } from '../server/agent/orchestrator.ts'
import {
  markVerified,
  providerAction,
  recordVisionProbe,
  resolveModel,
} from '../server/providers.ts'
import { defaultQuery } from '../shared/catalog.ts'

async function makePng(color = { r: 20, g: 120, b: 220 }, w = 24, h = 18) {
  return sharp({
    create: { width: w, height: h, channels: 3, background: color },
  })
    .png()
    .toBuffer()
}

// Build a minimal APNG-like buffer where an acTL chunk precedes IDAT.
function injectAcTL(png) {
  const actlData = Buffer.alloc(8)
  actlData.writeUInt32BE(2, 0) // num_frames
  actlData.writeUInt32BE(0, 4) // num_plays
  const chunkLen = Buffer.alloc(4)
  chunkLen.writeUInt32BE(actlData.length, 0)
  const chunkType = Buffer.from('acTL', 'latin1')
  const crc = Buffer.alloc(4)
  const idatIndex = png.indexOf(Buffer.from('IDAT', 'latin1')) - 4
  assert.ok(idatIndex > 8)
  return Buffer.concat([
    png.subarray(0, idatIndex),
    chunkLen,
    chunkType,
    actlData,
    crc,
    png.subarray(idatIndex),
  ])
}

async function setupRemoteModel(t, db) {
  const endpoint = 'http://127.0.0.1:1234/v1/chat/completions'
  const p = await providerAction(db, {
    op: 'saveProvider',
    name: 'mock local',
    auth: 'none',
    endpoint,
  })
  const modelId = (
    await providerAction(db, {
      op: 'saveModel',
      providerId: p.providers[0].id,
      name: 'mock-model',
      model: 'mock-model',
      maxTokens: 1024,
    })
  ).models[0].id
  const { stamp } = await resolveModel(db, modelId, true)
  markVerified(db, modelId, stamp)
  recordVisionProbe(db, modelId, stamp, true)
  const m = (await providerAction(db, { op: 'list' })).models[0]
  return {
    modelId,
    endpoint,
    model: 'mock-model',
    verifiedAt: m.verifiedAt,
    visionVerifiedAt: m.visionVerifiedAt,
  }
}

function sse(delta) {
  return new Response(
    'data: ' +
      JSON.stringify({
        choices: [{ delta, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }],
        usage: { total_tokens: 10 },
      }) +
      '\n\ndata: [DONE]\n\n',
  )
}

test('validateUploadBuffer accepts static PNG/JPEG/WebP and rejects SVG, APNG and empty', async () => {
  const signal = new AbortController().signal
  const png = await makePng()
  const jpg = await sharp(png).jpeg().toBuffer()
  const webp = await sharp(png).webp().toBuffer()

  const pngInfo = await validateUploadBuffer(png, signal)
  assert.equal(pngInfo.format, 'png')
  assert.equal(pngInfo.mime, 'image/png')
  assert.equal(pngInfo.width, 24)
  assert.equal(pngInfo.height, 18)
  assert.equal(pngInfo.sha256, createHash('sha256').update(png).digest('hex'))

  const jpgInfo = await validateUploadBuffer(jpg, signal)
  assert.equal(jpgInfo.format, 'jpeg')
  assert.equal(jpgInfo.mime, 'image/jpeg')

  const webpInfo = await validateUploadBuffer(webp, signal)
  assert.equal(webpInfo.format, 'webp')
  assert.equal(webpInfo.mime, 'image/webp')

  await assert.rejects(
    validateUploadBuffer(Buffer.alloc(0), signal),
    /1 字节/,
  )
  await assert.rejects(
    validateUploadBuffer(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), signal),
    /静态/,
  )
  await assert.rejects(
    validateUploadBuffer(injectAcTL(png), signal),
    /静态/,
  )
})

test('storeUpload, getUpload and discardUpload enforce project, thread and sha256 ownership', async () => {
  const png = await makePng()
  const sha256 = createHash('sha256').update(png).digest('hex')
  const meta = storeUpload({
    project: 'proj-a',
    thread: 'thread-1',
    name: 'hero.png',
    buffer: png,
    mime: 'image/png',
    width: 24,
    height: 18,
    sha256,
  })
  assert.equal(meta.sha256, sha256)
  assert.equal(meta.name, 'hero.png')
  assert.equal('buffer' in meta, false)

  const fetched = getUpload('proj-a', 'thread-1', meta.uploadId, sha256)
  assert.deepEqual(fetched.buffer, png)

  assert.throws(() =>
    getUpload('proj-b', 'thread-1', meta.uploadId, sha256),
  )
  assert.throws(() =>
    getUpload('proj-a', 'thread-2', meta.uploadId, sha256),
  )
  assert.throws(() =>
    getUpload('proj-a', 'thread-1', meta.uploadId, '0'.repeat(64)),
  )

  discardUpload(meta.uploadId)
  assert.throws(() =>
    getUpload('proj-a', 'thread-1', meta.uploadId, sha256),
  )
})

test('encodeForTargetExtension converts PNG to jpg/webp/png and rejects unsupported ext', async () => {
  const signal = new AbortController().signal
  const png = await makePng({ r: 200, g: 50, b: 80 })

  const asPng = await encodeForTargetExtension(png, '.png', signal)
  assert.equal((await sharp(asPng.buffer).metadata()).format, 'png')
  assert.equal(asPng.sha256, createHash('sha256').update(asPng.buffer).digest('hex'))

  const asJpg = await encodeForTargetExtension(png, '.jpg', signal)
  assert.equal((await sharp(asJpg.buffer).metadata()).format, 'jpeg')
  assert.equal(asJpg.sha256, createHash('sha256').update(asJpg.buffer).digest('hex'))

  const asWebp = await encodeForTargetExtension(png, '.webp', signal)
  assert.equal((await sharp(asWebp.buffer).metadata()).format, 'webp')
  assert.equal(asWebp.sha256, createHash('sha256').update(asWebp.buffer).digest('hex'))

  await assert.rejects(
    encodeForTargetExtension(png, '.bmp', signal),
    /不支持/,
  )
})

test('toolRegistry covers categories, search, subcategories, generate plan, import and replace validation', () => {
  const shaA = 'a'.repeat(64)
  const shaB = 'b'.repeat(64)
  const shaC = 'c'.repeat(64)
  const s1 = {
    sample_id: '11111111-1111-4111-8111-111111111111',
    content_sha256: shaA,
    path: 'inputs/hero.png',
    title: 'Hero Draft',
    category: '',
    decision: 'pending',
    note: '',
  }
  const s2 = {
    sample_id: '22222222-2222-4222-8222-222222222222',
    content_sha256: shaB,
    path: 'references/knight-accepted.png',
    title: 'Knight Accepted',
    category: '角色',
    subcategory: '主角',
    decision: 'accepted',
    note: 'final armor',
  }
  const s3 = {
    sample_id: '33333333-3333-4333-8333-333333333333',
    content_sha256: shaC,
    path: 'references/knight-pending.png',
    title: 'Knight Pending',
    category: '角色',
    subcategory: '主角',
    decision: 'pending',
    note: '',
  }
  const meta = {
    schema_version: 1,
    project_id: 'p1',
    revision: 0,
    categories: ['角色', '空分类'],
    subcategories: { 角色: ['主角', '空子类'] },
    samples: [s1, s2, s3],
  }
  const attachment = {
    uploadId: randomUUID(),
    sha256: 'd'.repeat(64),
    name: 'upload.png',
    width: 24,
    height: 18,
    bytes: 123,
    mime: 'image/png',
  }

  const reg = toolRegistry([s1], true, {
    meta,
    active: [s1, s2, s3],
    scanRoots: ['inputs', 'references'],
    attachments: [attachment],
  })

  // list_categories includes empty categories and subcategories + counts across active samples
  const cats = JSON.parse(reg.execute('list_categories', '{}'))
  assert.equal(cats.uncategorized, 1)
  const roleCat = cats.categories.find((c) => c.name === '角色')
  assert.equal(roleCat.count, 2)
  assert.deepEqual(roleCat.subcategories, [
    { name: '主角', count: 2 },
    { name: '空子类', count: 0 },
  ])
  const emptyCat = cats.categories.find((c) => c.name === '空分类')
  assert.equal(emptyCat.count, 0)

  // search_samples returns session-local ref_id without leaking path or sample_id UUID
  const found = JSON.parse(
    reg.execute('search_samples', JSON.stringify({ query: 'knight' })),
  )
  assert.equal(found.length, 2)
  const rawFound = JSON.stringify(found)
  assert.ok(!rawFound.includes('references/'))
  assert.ok(!rawFound.includes(s2.sample_id))
  assert.ok(!rawFound.includes(s3.sample_id))
  assert.equal(found[0].ref_id, 'p1')
  assert.equal(found[0].in_scope, false)

  // propose_subcategory rejects uncategorized target before category is proposed
  assert.throws(() =>
    reg.execute(
      'propose_subcategory',
      JSON.stringify({ ids: [1], value: '主角' }),
    ),
  )

  // propose_category accepts optional subcategory
  reg.execute(
    'propose_category',
    JSON.stringify({ ids: [1], value: '角色', subcategory: '主角' }),
  )
  assert.deepEqual(reg.changes(), [
    { path: 'inputs/hero.png', patch: { category: '角色', subcategory: '主角' } },
  ])

  // propose_generate_image resolves references from reference_category prioritizing accepted
  const planReg = toolRegistry([s1], true, {
    meta,
    active: [s1, s3, s2], // put pending before accepted to verify sorting
    scanRoots: ['inputs', 'references'],
    attachments: [attachment],
  })
  const genRes = JSON.parse(
    planReg.execute(
      'propose_generate_image',
      JSON.stringify({
        prompt: 'hero portrait',
        mode: 'generate',
        reference_category: '角色',
        target_category: '角色',
        target_subcategory: '主角',
      }),
    ),
  )
  assert.equal(genRes.reference_count, 2)
  assert.deepEqual(planReg.imagePlan().referenceSampleIds, [
    s2.sample_id,
    s3.sample_id,
  ])

  // propose_import_attachment validates directory allowlist, rejects traversal and bad extensions
  reg.execute(
    'propose_import_attachment',
    JSON.stringify({
      attachment_id: 1,
      directory: 'references',
      filename: 'hero.png',
      category: '角色',
      subcategory: '主角',
    }),
  )
  assert.equal(reg.imports().length, 1)
  assert.equal(reg.imports()[0].directory, 'references')
  assert.equal(reg.imports()[0].filename, 'hero.png')

  for (const bad of [
    { attachment_id: 1, directory: 'evil', filename: 'a.png' },
    { attachment_id: 1, directory: '.studio', filename: 'a.png' },
    { attachment_id: 1, directory: 'references', filename: '../escape.png' },
    { attachment_id: 1, directory: 'references', filename: 'sub/dir.png' },
    { attachment_id: 1, directory: 'references', filename: 'malware.svg' },
  ]) {
    assert.throws(() =>
      reg.execute('propose_import_attachment', JSON.stringify(bad)),
    )
  }

  // propose_replace_sample validates target_id and reason
  reg.execute(
    'propose_replace_sample',
    JSON.stringify({
      attachment_id: 1,
      target_id: 'p1',
      reason: 'update armor',
    }),
  )
  assert.equal(reg.replacements().length, 1)
  assert.equal(reg.replacements()[0].targetSampleId, s2.sample_id)
  assert.equal(reg.replacements()[0].reason, 'update armor')

  assert.throws(() =>
    reg.execute(
      'propose_replace_sample',
      JSON.stringify({ attachment_id: 1, target_id: 'p1', reason: '   ' }),
    ),
  )
  assert.throws(() =>
    reg.execute(
      'propose_replace_sample',
      JSON.stringify({ attachment_id: 1, target_id: 'p99', reason: 'bad ref' }),
    ),
  )
})

test('approve() imports uploaded PNG with category/subcategory and replaces sample with backup + audit', async (t) => {
  const { db, root, id, sync } = await setup(t)
  const projectJsonPath = join(root, '.studio/project.json')
  const proj = JSON.parse(await readFile(projectJsonPath, 'utf8'))
  proj.scan_roots = ['inputs', 'references']
  await writeFile(projectJsonPath, JSON.stringify(proj))
  const state = await sync('initialize')
  const model = await setupRemoteModel(t, db)
  const thread = randomUUID()

  const heroPng = await makePng({ r: 10, g: 200, b: 120 }, 32, 24)
  const heroSha = createHash('sha256').update(heroPng).digest('hex')
  const upload1 = storeUpload({
    project: id,
    thread,
    name: 'hero.png',
    buffer: heroPng,
    mime: 'image/png',
    width: 32,
    height: 24,
    sha256: heroSha,
  })

  // 1) End-to-end import_file via runAgent + approve
  let activeProposal = 'import'
  let toolCalled = false
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const body = JSON.parse(init.body)
    if (!body.tools?.length) {
      return sse({
        content: JSON.stringify([{ id: 1, description: '上传的参考图' }]),
      })
    }
    if (!toolCalled) {
      toolCalled = true
      if (activeProposal === 'import') {
        return sse({
          tool_calls: [
            {
              index: 0,
              id: 'call-import',
              function: {
                name: 'propose_import_attachment',
                arguments: JSON.stringify({
                  attachment_id: 1,
                  directory: 'references',
                  filename: 'hero.png',
                  title: 'Hero Upload',
                  category: '角色',
                  subcategory: '主角',
                }),
              },
            },
          ],
        })
      }
      return sse({
        tool_calls: [
          {
            index: 0,
            id: 'call-replace',
            function: {
              name: 'propose_replace_sample',
              arguments: JSON.stringify({
                attachment_id: 1,
                target_id: 1,
                reason: '更新为新版本',
              }),
            },
          },
        ],
      })
    }
    return sse({ content: '已生成提案。' })
  })

  // First run: import_file
  const importEvents = []
  await runAgent(
    db,
    {
      ...model,
      id,
      thread,
      runId: randomUUID(),
      fingerprint: state.fingerprint,
      revision: state.meta.revision,
      scope: [state.meta.samples[0].sample_id],
      notes: false,
      query: '导入这张图到 references/hero.png',
      attachments: [
        {
          uploadId: upload1.uploadId,
          sha256: upload1.sha256,
          name: upload1.name,
          width: upload1.width,
          height: upload1.height,
          bytes: upload1.bytes,
          mime: upload1.mime,
        },
      ],
    },
    new AbortController().signal,
    (e) => importEvents.push(e),
  )
  const importProp = importEvents.find((e) => e.type === 'proposal')
  assert.ok(importProp)
  assert.equal(importProp.imports.length, 1)

  const imported = await approve(db, importProp.proposal, defaultQuery)
  const heroSample = imported.page.samples.find(
    (s) => s.path === 'references/hero.png',
  )
  assert.ok(heroSample)
  assert.equal(heroSample.title, 'Hero Upload')
  assert.equal(heroSample.category, '角色')
  assert.equal(heroSample.subcategory, '主角')
  assert.equal(heroSample.content_sha256, heroSha)
  assert.deepEqual(await readFile(join(root, 'references/hero.png')), heroPng)
  await publish(db, imported)

  // 2) End-to-end replace_file using a WebP upload transcoded to match inputs/a.png
  const originalA = await readFile(join(root, 'inputs/a.png'))
  const originalASha = createHash('sha256').update(originalA).digest('hex')
  const replacementWebp = await sharp(
    await makePng({ r: 240, g: 180, b: 20 }, 40, 30),
  )
    .webp()
    .toBuffer()
  const replacementSha = createHash('sha256')
    .update(replacementWebp)
    .digest('hex')
  const upload2 = storeUpload({
    project: id,
    thread,
    name: 'replacement.webp',
    buffer: replacementWebp,
    mime: 'image/webp',
    width: 40,
    height: 30,
    sha256: replacementSha,
  })

  const sampleA = imported.page.samples.find((s) => s.path === 'inputs/a.png')
  assert.ok(sampleA)

  activeProposal = 'replace'
  toolCalled = false
  const replaceEvents = []
  await runAgent(
    db,
    {
      ...model,
      id,
      thread,
      runId: randomUUID(),
      fingerprint: imported.fingerprint,
      revision: imported.meta.revision,
      scope: [sampleA.sample_id],
      notes: false,
      query: '替换 inputs/a.png',
      attachments: [
        {
          uploadId: upload2.uploadId,
          sha256: upload2.sha256,
          name: upload2.name,
          width: upload2.width,
          height: upload2.height,
          bytes: upload2.bytes,
          mime: upload2.mime,
        },
      ],
    },
    new AbortController().signal,
    (e) => replaceEvents.push(e),
  )
  const replaceProp = replaceEvents.find((e) => e.type === 'proposal')
  assert.ok(replaceProp)
  assert.equal(replaceProp.replacements.length, 1)

  const replaced = await approve(db, replaceProp.proposal, defaultQuery)
  const updatedA = replaced.page.samples.find((s) => s.path === 'inputs/a.png')
  assert.ok(updatedA)
  assert.notEqual(updatedA.content_sha256, originalASha)
  const newDiskBytes = await readFile(join(root, 'inputs/a.png'))
  assert.equal(
    (await sharp(newDiskBytes).metadata()).format,
    'png',
    'replacement should be transcoded to match .png extension',
  )
  assert.equal(
    createHash('sha256').update(newDiskBytes).digest('hex'),
    updatedA.content_sha256,
  )

  // Verify backup and audit log
  const backupFiles = await readdir(join(root, '.studio/backups/replaced'))
  assert.equal(backupFiles.length, 1)
  assert.deepEqual(
    await readFile(join(root, '.studio/backups/replaced', backupFiles[0])),
    originalA,
  )
  const audit = JSON.parse(
    await readFile(join(root, '.studio/replace-audit.json'), 'utf8'),
  )
  assert.equal(audit.length, 1)
  assert.equal(audit[0].path, 'inputs/a.png')
  assert.equal(audit[0].old_sha256, originalASha)
  assert.equal(audit[0].new_sha256, updatedA.content_sha256)
  assert.equal(audit[0].reason, '更新为新版本')

  // Verify stale targetSha256 is rejected
  const upload3 = storeUpload({
    project: id,
    thread,
    name: 'stale.png',
    buffer: heroPng,
    mime: 'image/png',
    width: 32,
    height: 24,
    sha256: heroSha,
  })
  activeProposal = 'replace'
  toolCalled = false
  const staleEvents = []
  await runAgent(
    db,
    {
      ...model,
      id,
      thread,
      runId: randomUUID(),
      fingerprint: replaced.fingerprint,
      revision: replaced.meta.revision,
      scope: [updatedA.sample_id],
      notes: false,
      query: '再次替换 inputs/a.png',
      attachments: [
        {
          uploadId: upload3.uploadId,
          sha256: upload3.sha256,
          name: upload3.name,
          width: upload3.width,
          height: upload3.height,
          bytes: upload3.bytes,
          mime: upload3.mime,
        },
      ],
    },
    new AbortController().signal,
    (e) => staleEvents.push(e),
  )
  const staleProp = staleEvents.find((e) => e.type === 'proposal')
  assert.ok(staleProp)
  // Mutate the file on disk to make targetSha256 stale
  await writeFile(join(root, 'inputs/a.png'), heroPng)
  await assert.rejects(approve(db, staleProp.proposal, defaultQuery), {
    status: 409,
  })
})
