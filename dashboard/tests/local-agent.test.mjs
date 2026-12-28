import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { join } from 'node:path'
import { readFile, writeFile, symlink, readdir, stat } from 'node:fs/promises'
import sharp from 'sharp'
import { setup, publish } from './fixture.mjs'
import { approve, cancelRun, runAgent } from '../server/agent.ts'
import { localStatus, listLocalModels } from '../server/local-cli.ts'
import { pendingImage, validateLocal } from '../server/local-agent.ts'
import { defaultQuery } from '../app/catalog.ts'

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
else if(agy && prompt.includes('generate_image')){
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
