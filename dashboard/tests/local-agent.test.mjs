import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { join } from 'node:path'
import { readFile, writeFile, symlink, readdir, stat } from 'node:fs/promises'
import sharp from 'sharp'
import { setup, publish } from './fixture.mjs'
import { approve, cancelRun, executePlan, runAgent } from '../server/agent/orchestrator.ts'
import { localStatus, listLocalModels } from '../server/agent/local/engines/registry.ts'
import {
  executeImagePlan,
  pendingImage,
  validateLocal,
} from '../server/agent/local/runner.ts'
import { defaultQuery } from '../shared/catalog.ts'

async function session(t, engine = 'codex') {
  const f = await setup(t)
  const { root, db, id, dir } = f
  const state = await f.sync('initialize')
  if (engine === 'agy') {
    const home = process.env.HOME
    process.env.HOME = dir
    t.after(() => {
      if (home) process.env.HOME = home
      else delete process.env.HOME
    })
  }
  const bin = join(dir, engine)
  const trace = join(dir, 'trace')
  const png = await sharp({
    create: { width: 92, height: 64, channels: 3, background: 'red' },
  })
    .png()
    .toBuffer()
  const jpg = await sharp(png).jpeg().toBuffer()
  await writeFile(
    bin,
    `#!${process.execPath}
const fs=require('node:fs')
const args=process.argv.slice(2)
if(args[0]==='models'){
 console.log('Fetching available models...')
 console.log('gemini-test-high\\tGemini Test (High)')
 console.log('bad id\\tInvalid')
 console.log('gemini-test-high\\tDuplicate')
 console.log('--evil\\tEvil')
 process.exit(0)
}
const agy=args.includes('--print')
const prompt=fs.readFileSync(agy?'request.txt':0,'utf8')
const files=fs.readdirSync('.')
fs.writeFileSync(${JSON.stringify(trace)},JSON.stringify({prompt,args,files,cwd:process.cwd(),secret:process.env.FRAMEBASE_KEY_SAMPLE}))
if(prompt.includes('WAIT')) setTimeout(()=>{},60000)
else if(prompt.includes('SYMLINK')) fs.symlinkSync(${JSON.stringify(join(root, 'inputs/a.png'))},'result.png')
else if(prompt.includes('UNCHANGED'))fs.copyFileSync('source.png','result.png')
else if(prompt.includes('CORRUPT'))fs.writeFileSync('result.png','<svg/>')
else if(prompt.includes('ZERO'))fs.writeFileSync('result.png','')
else if(prompt.includes('NOIMAGE'))console.log('https://example.invalid/no.png')
else if(agy && prompt.includes('image-generator') && prompt.includes('generate_image')){
 const id=require('node:crypto').randomUUID()
 const folder=require('node:path').join(process.env.HOME,'.gemini/antigravity-cli/brain',id)
 fs.mkdirSync(folder,{recursive:true})
 const data=Buffer.from('${jpg.toString('base64')}','base64')
 if(prompt.includes('DIRECT'))fs.writeFileSync('result.png',data)
 if(prompt.includes('GONE')){
   const dir=process.cwd()
   fs.unlinkSync('request.txt')
   process.chdir('..')
   fs.rmdirSync(dir)
 }
 const name=folder+'/boat_1798439056517.jpg'
 if(prompt.includes('LINK'))fs.symlinkSync(${JSON.stringify(join(root, 'inputs/a.png'))},name)
 else if(!prompt.includes('EMPTY'))fs.writeFileSync(name,data)
 if(prompt.includes('MULTIPLE'))fs.writeFileSync(folder+'/other.jpg','invalid')
 if(prompt.includes('OLD'))fs.utimesSync(name,1,1)
 console.log(JSON.stringify({conversation_id:prompt.includes('INVALID')?'../'+id:id,status:prompt.includes('CANCEL')?'CANCELLED':'SUCCESS',response:prompt.includes('CHOSEN')?'Final\\nboat_1798439056517.jpg':'do not trust /other/dir/file.jpg'}))
}
else if(prompt.includes('result.png'))fs.writeFileSync('result.png',Buffer.from('${png.toString('base64')}','base64'))
else console.log(JSON.stringify({answer:'已整理',calls:[{name:'propose_category',args:{ids:[prompt.includes('OUTSIDE')?2:1],value:'天空'}},{name:'select_samples',args:{ids:[1]}}]}))
`,
    { mode: 0o700 },
  )
  const name = 'FRAMEBASE_' + engine.toUpperCase() + '_BIN'
  const original = process.env[name]
  process.env[name] = bin
  process.env.FRAMEBASE_KEY_SAMPLE = 'do not forward'
  t.after(() => {
    if (original) process.env[name] = original
    else delete process.env[name]
    delete process.env.FRAMEBASE_KEY_SAMPLE
  })
  const stamp = (await localStatus())[engine]
  const base = {
    id,
    thread: randomUUID(),
    fingerprint: state.fingerprint,
    revision: state.meta.revision,
    notes: false,
    query: '海边小屋',
    scope: [state.meta.samples[0].sample_id],
  }
  function input(mode, params = {}) {
    return {
      ...base,
      runId: randomUUID(),
      local: { engine, mode, stamp, authorized: true },
      sendImages: mode === 'edit',
      ...(mode === 'generate' ? { scope: [] } : {}),
      ...params,
    }
  }
  async function run(request) {
    const events = []
    await runAgent(db, request, new AbortController().signal, (e) =>
      events.push(e),
    )
    assert.equal(events.at(-1)?.type, 'done')
    return { events, ...events.find((e) => e.type === 'proposal') }
  }
  return {
    ...f,
    state,
    base,
    input,
    run,
    trace,
    log: async () => JSON.parse(await readFile(trace, 'utf8')),
  }
}

for (const engine of ['codex', 'agy']) {
  test(
    engine + ' validates scoped visual suggestions with normal approval',
    async (t) => {
      const { db, input, run, log, base } = await session(t, engine)
      const { proposal, changes, events } = await run(
        input('organize', { sendImages: true }),
      )
      assert.deepEqual(changes, [
        { path: 'inputs/a.png', patch: { category: '天空' } },
      ])
      assert.deepEqual(events.find((e) => e.type === 'matches').ids, base.scope)
      const { files, prompt, args, cwd, secret } = await log()
      assert.equal(secret, undefined)
      assert.ok(args.includes('--sandbox'))
      assert.ok(
        !args.some((a) => a.includes('dangerously') || a.includes(base.query)),
      )
      assert.ok(files.includes('sample-1.jpg'))
      if (engine === 'codex')
        assert.equal(
          args[args.indexOf('--image') + 1],
          join(cwd, 'sample-1.jpg'),
        )
      assert.ok(!prompt.includes(base.scope[0]))
      assert.ok(!prompt.includes('inputs/a.png'))
      assert.equal(
        JSON.parse(prompt.split('\n').at(-1)).samples[0].note,
        undefined,
      )
      await assert.rejects(stat(cwd), { code: 'ENOENT' })
      assert.equal(
        (await approve(db, proposal)).meta.samples[0].category,
        '天空',
      )
    },
  )
  for (const mode of ['generate', 'edit'])
    test(
      engine +
        ' ' +
        mode +
        ': preview, approve once, index, rebuild, preserve source',
      async (t) => {
        const { db, input, run, root, log, state } = await session(t, engine)
        const source = await readFile(join(root, 'inputs/a.png'))
        const { proposal, artwork } = await run(input(mode))
        const { files, args, secret, prompt, cwd } = await log()
        if (mode === 'edit') {
          const input = join(cwd, 'source.png')
          if (engine === 'codex')
            assert.equal(args[args.indexOf('--image') + 1], input)
          assert.ok(prompt.includes(JSON.stringify(input)))
          assert.ok(!prompt.includes(root))
        }
        assert.equal(secret, undefined)
        assert.ok(
          args.includes(
            engine === 'codex' ? 'workspace-write' : 'accept-edits',
          ),
        )
        if (engine === 'agy') {
          assert.equal(args[args.indexOf('--output-format') + 1], 'json')
          assert.ok(prompt.includes('image-generator'))
        }
        assert.equal(files.includes('source.png'), mode === 'edit')
        assert.ok(!prompt.includes('inputs/a.png'))
        assert.equal(artwork.width, 92)
        assert.equal(artwork.height, 64)
        assert.equal(artwork.mode, mode)
        const preview = pendingImage(db, proposal)
        assert.equal(
          artwork.sha256,
          createHash('sha256').update(preview).digest('hex'),
        )
        assert.throws(() => pendingImage(db, { ...proposal, digest: 'other' }))
        assert.throws(() =>
          pendingImage(db, { ...proposal, thread: randomUUID() }),
        )
        await assert.rejects(stat(join(root, 'tasks')), { code: 'ENOENT' })
        const saved = await approve(db, proposal, defaultQuery)
        assert.equal(saved.meta.revision, state.meta.revision + 1)
        assert.equal(saved.page.total, 2)
        assert.equal(saved.meta.samples, undefined)
        const path = 'tasks/ai-' + proposal.runId
        const added = saved.page.samples.find(
          (s) => s.path === path + '/result.png',
        )
        assert.equal(added.decision, 'pending')
        assert.equal(added.content_sha256, artwork.sha256)
        assert.deepEqual(await readFile(join(root, added.path)), preview)
        assert.deepEqual(await readFile(join(root, 'inputs/a.png')), source)
        const step = JSON.parse(
          await readFile(join(root, path, 'task.json'), 'utf8'),
        ).steps[0]
        assert.equal(step.prompt.text, '海边小屋')
        assert.equal(
          step.inputs[0]?.path,
          mode === 'edit' ? 'inputs/a.png' : undefined,
        )
        assert.throws(() => pendingImage(db, proposal))
        await assert.rejects(approve(db, proposal), { status: 409 })
        await publish(db, saved)
        assert.ok(
          (await readFile(join(root, 'dashboard/index.html'), 'utf8')).includes(
            added.path,
          ),
        )
      },
    )
}
test('authorization, command pinning, scope and output checks fail closed', async (t) => {
  const { input, run, trace, root } = await session(t)
  const req = input('edit')
  for (const patch of [
    { authorized: false },
    { engine: 'other' },
    { mode: 'other' },
    { stamp: '0'.repeat(64) },
  ])
    await assert.rejects(
      run({ ...input('edit'), local: { ...req.local, ...patch } }),
    )
  await assert.rejects(run(input('edit', { sendImages: false })))
  await assert.rejects(run(input('generate', { scope: req.scope })))
  await assert.rejects(run(input('generate', { sendImages: true })))
  await assert.rejects(run(input('organize', { scope: ['not permitted'] })))
  await assert.rejects(stat(trace), { code: 'ENOENT' })
  await assert.rejects(run(input('organize', { query: 'OUTSIDE' })), /越界/)
  await assert.rejects(run(input('generate', { query: 'ZERO' })), /独立图片/)
  for (const query of ['SYMLINK', 'CORRUPT', 'NOIMAGE', 'UNCHANGED'])
    await assert.rejects(
      run(input('edit', { query })),
      /result.png|静态|相同|有效图片/,
    )
  await assert.rejects(stat(join(root, 'tasks')), { code: 'ENOENT' })
})
test('reject, project changes and stale authorization cannot import', async (t) => {
  const { db, input, run, root } = await session(t)
  const a = await run(input('generate'))
  cancelRun(db, a.proposal)
  assert.throws(() => pendingImage(db, a.proposal))
  await assert.rejects(approve(db, a.proposal), { status: 409 })
  const b = await run(input('edit'))
  await writeFile(join(root, 'inputs/a.png'), 'changed')
  await assert.rejects(approve(db, b.proposal), { status: 409 })
  await assert.rejects(stat(join(root, 'tasks')), { code: 'ENOENT' })
})
test('image imports reject redirected task directories', async (t) => {
  const { db, input, run, root, dir } = await session(t)
  const a = await run(input('generate'))
  await symlink(dir, join(root, 'tasks'))
  await assert.rejects(approve(db, a.proposal))
  assert.ok(!(await readdir(dir)).includes('ai-' + a.proposal.runId))
})
test('stop terminates the CLI task and removes private files', async (t) => {
  const { db, run, input, log } = await session(t)
  const req = input('edit', { query: 'WAIT' })
  const stopped = assert.rejects(run(req), /已停止/)
  let info
  for (let i = 0; i < 200 && !info; i++) {
    await new Promise((r) => setTimeout(r, 50))
    info = await log().catch(() => null)
  }
  assert.equal(cancelRun(db, req).cancelled, true)
  await stopped
  assert.ok(info)
  await assert.rejects(stat(info.cwd), { code: 'ENOENT' })
})

test('agy media rejects invalid sessions, multiple images, links and stale files', async (t) => {
  const { run, input, root } = await session(t, 'agy')
  await assert.rejects(run(input('generate', { query: 'GONE' })), /目录已变化/)
  for (const query of [
    'INVALID',
    'EMPTY',
    'MULTIPLE',
    'LINK',
    'OLD',
    'CANCEL',
    'DIRECT CANCEL',
  ]) {
    await assert.rejects(
      run(input('generate', { query })),
      /agy|独立图片|本次调用/,
    )
  }
  await assert.rejects(stat(join(root, 'tasks')), { code: 'ENOENT' })
})

test('agy accepts an exact final basename among native attempts', async (t) => {
  const { run, input, db } = await session(t, 'agy')
  const { proposal, artwork } = await run(
    input('generate', { query: 'MULTIPLE CHOSEN' }),
  )
  assert.equal(artwork.width, 92)
  cancelRun(db, proposal)
})

for (const engine of ['codex', 'agy']) {
  test(engine + ' forwards model and effort flags and lists models', async (t) => {
    const { input, run, log } = await session(t, engine)
    const req = input('organize')
    const models = await listLocalModels(
      engine,
      req.local.stamp,
      new AbortController().signal,
    )
    if (engine === 'agy') {
      assert.deepEqual(models, [
        { id: 'gemini-test-high', label: 'Gemini Test (High)' },
      ])
    } else {
      assert.ok(models.some((m) => m.id === 'gpt-5.4'))
    }

    await run(req)
    const defaultLog = await log()
    assert.ok(!defaultLog.args.includes('--model'))
    assert.ok(!defaultLog.args.includes('--effort'))

    const modelName = engine === 'agy' ? 'gemini-test-high' : 'gpt-5.4'
    const effort = engine === 'agy' ? 'max' : 'xhigh'
    await run({
      ...req,
      runId: randomUUID(),
      local: { ...req.local, model: modelName, effort },
    })
    const customLog = await log()
    assert.equal(customLog.args[customLog.args.indexOf('--model') + 1], modelName)
    assert.equal(customLog.args[customLog.args.indexOf('--effort') + 1], effort)

    assert.throws(() =>
      validateLocal({
        ...req,
        local: { ...req.local, model: '--dangerously-skip-permissions' },
      }),
    )
    assert.throws(() =>
      validateLocal({
        ...req,
        local: { ...req.local, model: 'bad model' },
      }),
    )
    assert.throws(() =>
      validateLocal({
        ...req,
        local: {
          ...req.local,
          effort: engine === 'codex' ? 'max' : 'minimal',
        },
      }),
    )
  })
}

test('codex generate mode with 1..2 references, validation and --ignore-user-config gating', async (t) => {
  const { db, root, sync, input, run, log } = await session(t, 'codex')
  // Add a second reference image
  const secondPng = await sharp({
    create: { width: 48, height: 48, channels: 3, background: 'blue' },
  })
    .png()
    .toBuffer()
  await writeFile(join(root, 'inputs/b.png'), secondPng)
  const refreshed = await sync('refresh')
  const ids = refreshed.meta.samples.map((s) => s.sample_id)
  assert.equal(ids.length, 2)

  // Validation: reject sendImages: false when scope.length > 0, sendImages: true when scope.length === 0, scope.length > 8
  const baseReq = input('generate', {
    fingerprint: refreshed.fingerprint,
    revision: refreshed.meta.revision,
  })
  assert.throws(() =>
    validateLocal({ ...baseReq, scope: [ids[0]], sendImages: false }),
  )
  assert.throws(() =>
    validateLocal({ ...baseReq, scope: [], sendImages: true }),
  )
  assert.throws(() =>
    validateLocal({
      ...baseReq,
      scope: Array.from({ length: 9 }, (_, i) => 's' + i),
      sendImages: true,
    }),
  )

  // organize keeps --ignore-user-config
  await run({
    ...baseReq,
    runId: randomUUID(),
    local: { ...baseReq.local, mode: 'organize' },
    scope: [ids[0]],
    sendImages: false,
  })
  assert.ok((await log()).args.includes('--ignore-user-config'))

  // edit omits --ignore-user-config
  await run({
    ...baseReq,
    runId: randomUUID(),
    local: { ...baseReq.local, mode: 'edit' },
    scope: [ids[0]],
    sendImages: true,
  })
  assert.ok(!(await log()).args.includes('--ignore-user-config'))

  // generate with 2 references writes ref-1.png and ref-2.png, passes multiple --image flags,
  // prepends reference paths in prompt, and omits --ignore-user-config
  const { proposal, artwork } = await run({
    ...baseReq,
    runId: randomUUID(),
    scope: ids,
    sendImages: true,
  })
  const { files, args, prompt, cwd } = await log()
  assert.ok(!args.includes('--ignore-user-config'))
  assert.ok(files.includes('ref-1.png'))
  assert.ok(files.includes('ref-2.png'))
  const imgFlags = []
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--image') imgFlags.push(args[i + 1])
  }
  assert.deepEqual(imgFlags, [join(cwd, 'ref-1.png'), join(cwd, 'ref-2.png')])
  assert.ok(prompt.includes(JSON.stringify(join(cwd, 'ref-1.png'))))
  assert.ok(prompt.includes(JSON.stringify(join(cwd, 'ref-2.png'))))
  assert.equal(artwork.referenceCount, 2)
  cancelRun(db, proposal)
})

test('executeImagePlan and executePlan import artwork with multiple inputs and category/subcategory', async (t) => {
  const { db, root, id, sync, input, run } = await session(t, 'codex')
  const secondPng = await sharp({
    create: { width: 48, height: 48, channels: 3, background: 'green' },
  })
    .png()
    .toBuffer()
  await writeFile(join(root, 'inputs/b.png'), secondPng)
  const refreshed = await sync('refresh')
  const samples = refreshed.meta.samples
  assert.equal(samples.length, 2)

  // Direct executeImagePlan call
  const req = input('generate', {
    fingerprint: refreshed.fingerprint,
    revision: refreshed.meta.revision,
  })
  const direct = await executeImagePlan(
    db,
    req.local,
    id,
    samples,
    '合并角色与背景',
    new AbortController().signal,
    '合成',
    '海报',
  )
  assert.equal(direct.artwork.width, 92)
  assert.equal(direct.artwork.height, 64)
  assert.equal(direct.artwork.referenceCount, 2)
  assert.equal(direct.artwork.targetCategory, '合成')
  assert.equal(direct.artwork.targetSubcategory, '海报')

  // End-to-end flow: propose_generate_image -> executePlan -> approve -> check task.json inputs & category/subcategory
  const bin = process.env.FRAMEBASE_CODEX_BIN
  const originalMock = await readFile(bin, 'utf8')
  await writeFile(
    bin,
    originalMock.replace(
      "else console.log(JSON.stringify({answer:'已整理',calls:[{name:'propose_category',args:{ids:[prompt.includes('OUTSIDE')?2:1],value:'天空'}},{name:'select_samples',args:{ids:[1]}}]}))",
      "else console.log(JSON.stringify({answer:'已规划生图',calls:[{name:'propose_generate_image',args:{prompt:'合并角色与背景',mode:'generate',reference_ids:[1,2],target_category:'合成',target_subcategory:'海报'}}]}))",
    ),
    { mode: 0o700 },
  )
  const updatedLocal = { ...req.local, stamp: (await localStatus()).codex }

  const planRun = await run({
    ...req,
    runId: randomUUID(),
    local: { ...updatedLocal, mode: 'organize' },
    scope: samples.map((s) => s.sample_id),
    sendImages: false,
  })
  assert.ok(planRun.imagePlan)
  assert.equal(planRun.imagePlan.targetCategory, '合成')
  assert.equal(planRun.imagePlan.targetSubcategory, '海报')
  assert.deepEqual(
    planRun.imagePlan.referenceSampleIds,
    samples.map((s) => s.sample_id),
  )

  const executed = await executePlan(
    db,
    planRun.proposal,
    updatedLocal,
    new AbortController().signal,
  )
  assert.equal(executed.artwork.referenceCount, 2)
  assert.equal(executed.artwork.targetCategory, '合成')
  assert.equal(executed.artwork.targetSubcategory, '海报')

  const saved = await approve(db, executed.proposal, defaultQuery)
  const taskDir = 'tasks/ai-' + executed.proposal.runId
  const added = saved.page.samples.find(
    (s) => s.path === taskDir + '/result.png',
  )
  assert.ok(added)
  assert.equal(added.category, '合成')
  assert.equal(added.subcategory, '海报')
  const taskJson = JSON.parse(
    await readFile(join(root, taskDir, 'task.json'), 'utf8'),
  )
  assert.deepEqual(
    taskJson.steps[0].inputs.map((i) => i.path),
    samples.map((s) => s.path),
  )
})

test('codex organize supports multi-round inspect_images across >8 samples and accumulates proposals', async (t) => {
  const { db, input, run, root, sync } = await session(t, 'codex')
  // Add 9 more PNGs (total 10 samples)
  for (let i = 1; i <= 9; i++) {
    await sharp({
      create: { width: 32, height: 32, channels: 3, background: i <= 2 ? 'green' : 'blue' },
    })
      .png()
      .toFile(join(root, `inputs/m${i}.png`))
  }
  const fresh = await sync('refresh')
  const allSamples = fresh.meta.samples
  assert.equal(allSamples.length, 10)
  const categorized = await sync('apply', {
    operation_id: randomUUID(),
    base_revision: fresh.meta.revision,
    fingerprint: fresh.fingerprint,
    categories: ['制服', '常服'],
    changes: [{ path: allSamples[0].path, patch: { category: '制服' } }],
  })
  const scopeIds = categorized.meta.samples.map((s) => s.sample_id)

  const bin = process.env.FRAMEBASE_CODEX_BIN
  const originalMock = await readFile(bin, 'utf8')
  const roundTrace = join(root, '..', 'rounds.json')
  await writeFile(
    bin,
    originalMock.replace(
      "else console.log(JSON.stringify({answer:'已整理',calls:[{name:'propose_category',args:{ids:[prompt.includes('OUTSIDE')?2:1],value:'天空'}},{name:'select_samples',args:{ids:[1]}}]}))",
      `else {
        const line = prompt.split('\\n').at(-1);
        const payload = JSON.parse(line);
        const prev = fs.existsSync(${JSON.stringify(roundTrace)}) ? JSON.parse(fs.readFileSync(${JSON.stringify(roundTrace)}, 'utf8')) : [];
        prev.push({ round: payload.round, files, hasBatch: Boolean(payload.inspect_batch), staged: payload.staged_changes_count });
        fs.writeFileSync(${JSON.stringify(roundTrace)}, JSON.stringify(prev));
        if (payload.round === 1) {
          console.log(JSON.stringify({ answer: '先查看参考图', calls: [{ name: 'inspect_images', args: { ids: ['1', '2'], focus: '对比制服特征' } }], continue: true }));
        } else if (payload.round === 2) {
          if (!files.includes('inspect-1.jpg') || !files.includes('inspect-2.jpg')) process.exit(2);
          console.log(JSON.stringify({ answer: '归类第1批并继续查看', calls: [{ name: 'propose_category', args: { ids: [2, 3, 4], value: '制服' } }, { name: 'inspect_images', args: { ids: [5, 6] } }], continue: true }));
        } else {
          if (!files.includes('inspect-1.jpg') || !files.includes('inspect-2.jpg')) process.exit(3);
          console.log(JSON.stringify({ answer: '全部整理完成', calls: [{ name: 'propose_category', args: { ids: [5, 6], value: '常服' } }], continue: false }));
        }
      }`,
    ),
    { mode: 0o700 },
  )
  const stamp = (await localStatus()).codex
  const { proposal, changes, events } = await run(
    input('organize', {
      local: { engine: 'codex', mode: 'organize', stamp, authorized: true },
      scope: scopeIds,
      fingerprint: categorized.fingerprint,
      revision: categorized.meta.revision,
      sendImages: true,
    }),
  )
  assert.ok(proposal)
  assert.equal(changes.length, 5)
  assert.ok(events.some((e) => e.type === 'round' && e.round === 2))
  assert.ok(events.some((e) => e.type === 'round' && e.round === 3))
  const traceData = JSON.parse(await readFile(roundTrace, 'utf8'))
  assert.equal(traceData.length, 3)
  assert.equal(traceData[0].files.length, 0)
  assert.equal(traceData[1].hasBatch, true)
  assert.equal(traceData[2].staged, 3)

  const applied = await approve(db, proposal)
  assert.equal(
    applied.meta.samples.filter((s) => s.category === '制服').length,
    4,
  )
  assert.equal(
    applied.meta.samples.filter((s) => s.category === '常服').length,
    2,
  )
})

for (const engine of ['codex', 'agy']) {
  test(
    engine + ' runs single-process native MCP agent loop for multi-batch visual classification',
    async (t) => {
      const { db, input, run, root, sync } = await session(t, engine)
      for (let i = 1; i <= 9; i++) {
        await sharp({
          create: { width: 32, height: 32, channels: 3, background: i <= 2 ? 'green' : 'blue' },
        })
          .png()
          .toFile(join(root, `inputs/n${i}.png`))
      }
      const fresh = await sync('refresh')
      const allSamples = fresh.meta.samples
      const categorized = await sync('apply', {
        operation_id: randomUUID(),
        base_revision: fresh.meta.revision,
        fingerprint: fresh.fingerprint,
        categories: ['制服', '常服'],
        changes: [{ path: allSamples[0].path, patch: { category: '制服' } }],
      })
      const scopeIds = categorized.meta.samples.map((s) => s.sample_id)

      const bin =
        process.env['FRAMEBASE_' + engine.toUpperCase() + '_BIN']
      const spawnCountFile = join(root, '..', 'spawns-' + engine + '.txt')
      const mcpClientScript = `#!${process.execPath}
const fs = require('node:fs')
const args = process.argv.slice(2)
fs.appendFileSync(${JSON.stringify(spawnCountFile)}, '1\\n')
async function main() {
  let url, token
  if (${engine === 'codex'}) {
    const idx = args.findIndex((a) => typeof a === 'string' && a.startsWith('mcp_servers.framebase.url='))
    url = JSON.parse(args[idx].slice('mcp_servers.framebase.url='.length))
    token = process.env.FRAMEBASE_MCP_TOKEN
  } else {
    const cfg = JSON.parse(fs.readFileSync('.agents/plugins/framebase/mcp_config.json', 'utf8'))
    url = cfg.mcpServers.framebase.url
    token = cfg.mcpServers.framebase.headers.Authorization.slice(7)
  }
  async function rpc(id, method, params) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify(id === null ? { jsonrpc: '2.0', method, params } : { jsonrpc: '2.0', id, method, params }),
    })
    if (res.status === 202) return null
    const data = await res.json()
    if (data.error) throw new Error(data.error.message)
    return data.result
  }
  await rpc(1, 'initialize', { protocolVersion: '2025-03-26' })
  await rpc(null, 'notifications/initialized', {})
  const list = await rpc(2, 'tools/list', {})
  if (!list.tools.some((t) => t.name === 'inspect_images')) process.exit(2)
  await rpc(3, 'tools/call', { name: 'list_categories', arguments: {} })
  const b1 = await rpc(4, 'tools/call', { name: 'inspect_images', arguments: { ids: [1, 2] } })
  if (b1.isError || !b1.content.some((c) => c.type === 'image')) process.exit(3)
  if (!fs.existsSync('inspect-b1-1.jpg')) process.exit(4)
  const b2 = await rpc(5, 'tools/call', { name: 'inspect_images', arguments: { ids: [3, 4] } })
  if (b2.isError || !b2.content.some((c) => c.type === 'image')) process.exit(5)
  await rpc(6, 'tools/call', { name: 'propose_category', arguments: { ids: [2, 3], value: '制服' } })
  await rpc(7, 'tools/call', { name: 'propose_category', arguments: { ids: [4], value: '常服' } })
  console.log('已通过原生 MCP 工具完成两批看图并提交 3 条分类提案。')
}
main().catch((e) => { console.error(e); process.exit(1) })
`
      await writeFile(bin, mcpClientScript, { mode: 0o700 })
      const stamp = (await localStatus())[engine]
      const { proposal, changes, events } = await run(
        input('organize', {
          local: { engine, mode: 'organize', stamp, authorized: true },
          scope: scopeIds,
          fingerprint: categorized.fingerprint,
          revision: categorized.meta.revision,
          sendImages: true,
        }),
      )
      // Must have spawned the CLI process EXACTLY ONCE!
      const spawns = (await readFile(spawnCountFile, 'utf8')).trim().split('\n')
      assert.equal(spawns.length, 1)
      assert.ok(proposal)
      assert.equal(changes.length, 3)
      assert.ok(events.some((e) => e.type === 'tool' && e.name === 'inspect_images'))
      const applied = await approve(db, proposal)
      assert.equal(applied.meta.samples.filter((s) => s.category === '制服').length, 3)
      assert.equal(applied.meta.samples.filter((s) => s.category === '常服').length, 1)
    },
  )
}
