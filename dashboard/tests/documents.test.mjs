import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setup } from './fixture.mjs'
import {
  listWorkspaceDocuments,
  readWorkspaceDocument,
  readWorkspaceDocumentImage,
} from '../server/project/documents.ts'
import {
  extractMarkdownExcerpt,
  extractMarkdownTitle,
  resolveDocumentRelativePath,
} from '../shared/documents.ts'

test('document pure helpers extract title, excerpt, and resolve relative paths safely', () => {
  const md = `---
title: ignored
---
# 角色设定标题

> 一段引用说明，含 [链接](other.md) 和 **加粗文字**。

\`\`\`js
const hidden = true
\`\`\`
`
  assert.equal(extractMarkdownTitle(md, 'references/char.md'), '角色设定标题')
  assert.equal(extractMarkdownTitle('无标题正文', 'references/char.md'), 'char')

  const excerpt = extractMarkdownExcerpt(md)
  assert.ok(excerpt.includes('一段引用说明'))
  assert.ok(excerpt.includes('加粗文字'))
  assert.ok(!excerpt.includes('const hidden'))

  assert.equal(
    resolveDocumentRelativePath('references/sub/a.md', '../INDEX.md'),
    'references/INDEX.md',
  )
  assert.equal(
    resolveDocumentRelativePath('references/a.md', 'img.png#top'),
    'references/img.png',
  )
  assert.equal(
    resolveDocumentRelativePath('references/a.md', '../../outside.md'),
    null,
  )
  assert.equal(
    resolveDocumentRelativePath('references/a.md', '../.studio/meta.json'),
    null,
  )
  assert.equal(
    resolveDocumentRelativePath('references/a.md', 'https://example.com/a.md'),
    null,
  )
  assert.equal(
    resolveDocumentRelativePath('references/a.md', 'javascript:alert(1)'),
    null,
  )
})

test('listWorkspaceDocuments discovers 6 tiers and excludes reserved/archived/escaping files', async (t) => {
  const { db, id, root } = await setup(t)
  const outside = await mkdtemp(join(tmpdir(), 'fb-doc-outside-'))
  t.after(() => rm(outside, { recursive: true, force: true }))
  await writeFile(join(outside, 'secret.md'), '# Secret')

  await mkdir(join(root, 'references/sub'), { recursive: true })
  await mkdir(join(root, 'tasks/t1'), { recursive: true })
  await mkdir(join(root, 'training/ds1'), { recursive: true })
  await mkdir(join(root, 'dashboard'), { recursive: true })

  await writeFile(join(root, 'references/char.md'), '# 角色\n正文检索关键词')
  await writeFile(join(root, 'references/outfit.MD'), '# 服装')
  await writeFile(join(root, 'references/sub/notes.md'), '# 未登记子文档')
  await writeFile(join(root, 'references/archived.md'), '# 已归档文档')
  await writeFile(join(root, 'tasks/t1/PLAN.md'), '# 任务计划')
  await writeFile(join(root, 'tasks/t1/NOTES.md'), '# 任务笔记')
  await writeFile(
    join(root, 'tasks/t1/task.json'),
    JSON.stringify({
      id: 't1',
      title: '测试任务',
      kind: 'generate',
      status: 'completed',
      documents: [{ title: '任务方案', path: 'tasks/t1/PLAN.md' }],
      steps: [],
    }),
  )
  await writeFile(join(root, 'AGENTS.md'), '# 工作区规则')
  await writeFile(join(root, 'README.md'), '# 项目说明')
  await writeFile(join(root, '.studio/internal.md'), '# 内部')
  await writeFile(join(root, 'dashboard/generated.md'), '# 生成物')
  await writeFile(join(root, 'training/dataset.md'), '# 训练集')
  await symlink(
    join(outside, 'secret.md'),
    join(root, 'references/escape.md'),
  )

  await writeFile(
    join(root, '.studio/project.json'),
    JSON.stringify({
      schema_version: 1,
      title: 'DocTest',
      references: [
        {
          id: 'R-DOC',
          title: '主角色设定',
          path: 'references/char.md',
          category: '角色设定',
          status: 'confirmed',
          scope: '全身',
          source: '用户提供',
          confirmation: '已确认',
          documents: [
            { path: 'references/char.md' },
            {
              title: '服装资料',
              path: 'references/outfit.MD',
              category: '服装设定',
            },
          ],
        },
      ],
      tasks: [],
      retained: [],
      scan_roots: ['references', 'inputs', 'tasks', 'retained'],
      archives: [
        {
          path: 'references/archived.md',
          archived: true,
          reason: '已归档测试',
        },
      ],
    }),
  )

  const docs = await listWorkspaceDocuments(db, id)
  const byPath = new Map(docs.map((d) => [d.path, d]))

  assert.equal(byPath.get('references/char.md')?.title, '主角色设定')
  assert.equal(byPath.get('references/char.md')?.category, '角色设定')
  assert.equal(byPath.get('references/char.md')?.status, 'confirmed')
  assert.equal(byPath.get('references/char.md')?.origin, 'reference')
  assert.equal(byPath.get('references/outfit.MD')?.title, '服装资料')
  assert.equal(byPath.get('references/outfit.MD')?.category, '服装设定')
  assert.equal(byPath.get('references/sub/notes.md')?.status, 'unregistered')
  assert.equal(byPath.get('tasks/t1/PLAN.md')?.title, '任务方案')
  assert.equal(byPath.get('tasks/t1/PLAN.md')?.taskTitle, '测试任务')
  assert.equal(byPath.get('tasks/t1/NOTES.md')?.origin, 'task')
  assert.equal(byPath.get('tasks/t1/NOTES.md')?.taskId, 't1')
  assert.equal(byPath.get('AGENTS.md')?.origin, 'workspace')
  assert.equal(byPath.get('README.md')?.origin, 'workspace')

  // Excluded paths
  assert.equal(byPath.has('references/archived.md'), false)
  assert.equal(byPath.has('.studio/internal.md'), false)
  assert.equal(byPath.has('dashboard/generated.md'), false)
  assert.equal(byPath.has('training/dataset.md'), false)
  assert.equal(byPath.has('references/escape.md'), false)

  // Deduplicated
  assert.equal(
    docs.filter((d) => d.path === 'references/char.md').length,
    1,
  )

  // readWorkspaceDocument security & normal read
  const read = await readWorkspaceDocument(db, id, 'references/char.md')
  assert.ok(read.content.includes('正文检索关键词'))
  await assert.rejects(
    () => readWorkspaceDocument(db, id, 'references/missing.md'),
    /找不到/,
  )
  await assert.rejects(
    () => readWorkspaceDocument(db, id, '.studio/internal.md'),
    /不可用/,
  )
  await assert.rejects(
    () => readWorkspaceDocument(db, id, '../outside.md'),
    /不可用/,
  )
  await assert.rejects(
    () => readWorkspaceDocument(db, id, 'references/escape.md'),
    /不可用/,
  )

  // Oversize >2 MiB document rejected with 413 without loading into memory
  await writeFile(
    join(root, 'references/huge.md'),
    'x'.repeat(2 * 1024 * 1024 + 64),
  )
  await assert.rejects(
    () => readWorkspaceDocument(db, id, 'references/huge.md'),
    (err) => err?.status === 413 && /2 MiB/.test(err.message),
  )

  // readWorkspaceDocumentImage security & normal read
  const img = await readWorkspaceDocumentImage(db, id, 'inputs/a.png')
  assert.equal(img.type, 'image/png')
  await assert.rejects(
    () => readWorkspaceDocumentImage(db, id, '.studio/project.json'),
    /不可用/,
  )
  await assert.rejects(
    () => readWorkspaceDocumentImage(db, id, '../outside.png'),
    /不可用/,
  )
})

test('listWorkspaceDocuments preserves missing registered docs and flags >256 KiB inline truncation', async (t) => {
  const { db, id, root } = await setup(t)
  await mkdir(join(root, 'references'), { recursive: true })
  const bigBody = '# 大文档\n' + '内容'.repeat(100_000)
  assert.ok(Buffer.byteLength(bigBody, 'utf8') > 256 * 1024)
  await writeFile(join(root, 'references/big.md'), bigBody)

  await writeFile(
    join(root, '.studio/project.json'),
    JSON.stringify({
      schema_version: 1,
      title: 'DocEdgeTest',
      references: [
        {
          id: 'R-MISSING',
          title: '缺失的参考文档',
          path: 'references/gone.md',
          category: '角色设定',
          status: 'confirmed',
          scope: '测试',
          source: '测试',
          confirmation: '测试',
        },
        {
          id: 'R-BIG',
          title: '超大参考文档',
          path: 'references/big.md',
          category: '角色设定',
          status: 'confirmed',
          scope: '测试',
          source: '测试',
          confirmation: '测试',
        },
      ],
      tasks: [],
      retained: [],
      scan_roots: ['references'],
    }),
  )

  const docs = await listWorkspaceDocuments(db, id)
  const byPath = new Map(docs.map((d) => [d.path, d]))
  assert.equal(byPath.get('references/gone.md')?.exists, false)
  assert.equal(byPath.get('references/gone.md')?.title, '缺失的参考文档')
  assert.equal(byPath.get('references/big.md')?.exists, true)
  assert.equal(byPath.get('references/big.md')?.truncated, true)

  const full = await readWorkspaceDocument(db, id, 'references/big.md')
  assert.equal(full.content, bigBody)
})

import {
  listWorkspaceDocumentsState,
  mutateDocumentCategory,
  saveWorkspaceDocument,
  updateWorkspaceDocumentMeta,
} from '../server/project/documents.ts'
import {
  buildReferenceIndexPromptData,
  parseReferenceIndexReply,
} from '../server/agent/document-index.ts'
import {
  applyDocumentCategoryOpInMemory,
  buildDocumentCategoryItems,
  isDefaultIndexPath,
  isSystemDocumentCategory,
  SYSTEM_DOCUMENT_CATEGORIES,
} from '../shared/documents.ts'

test('saveWorkspaceDocument persists edits with CAS, size, and symlink guards', async (t) => {
  const { db, id, root } = await setup(t)
  const outside = await mkdtemp(join(tmpdir(), 'fb-doc-save-outside-'))
  t.after(() => rm(outside, { recursive: true, force: true }))
  await writeFile(join(outside, 'ext.md'), '# External')

  await mkdir(join(root, 'references'), { recursive: true })
  await writeFile(join(root, 'references/note.md'), '# 初始标题\n旧内容')
  await writeFile(join(root, 'README.md'), '# 根目录说明\n初始')
  await symlink(
    join(outside, 'ext.md'),
    join(root, 'references/ext-link.md'),
  )
  await symlink(
    join(root, 'references/note.md'),
    join(root, 'references/local-link.md'),
  )

  await writeFile(
    join(root, '.studio/project.json'),
    JSON.stringify({
      schema_version: 1,
      title: 'SaveDocTest',
      references: [],
      tasks: [],
      retained: [],
      scan_roots: ['references'],
    }),
  )

  const initial = await readWorkspaceDocument(db, id, 'references/note.md')
  const saved = await saveWorkspaceDocument(
    db,
    id,
    'references/note.md',
    '# 更新后标题\n新内容已保存',
    initial.mtimeMs,
  )
  assert.equal(saved.title, '更新后标题')
  assert.ok(saved.excerpt.includes('新内容已保存'))
  const reread = await readWorkspaceDocument(db, id, 'references/note.md')
  assert.equal(reread.content, '# 更新后标题\n新内容已保存')

  // Top-level README.md can also be saved safely
  const readmeInitial = await readWorkspaceDocument(db, id, 'README.md')
  const readmeSaved = await saveWorkspaceDocument(
    db,
    id,
    'README.md',
    '# 根目录说明\n已更新',
    readmeInitial.mtimeMs,
  )
  assert.equal(readmeSaved.path, 'README.md')

  // CAS conflict (expectedMtimeMs mismatch)
  await assert.rejects(
    () =>
      saveWorkspaceDocument(
        db,
        id,
        'references/note.md',
        '# 冲突内容',
        initial.mtimeMs - 5000,
      ),
    (err) => err?.status === 409 && /外部被修改/.test(err.message),
  )

  // Security guards
  await assert.rejects(
    () => saveWorkspaceDocument(db, id, 'references/ext-link.md', '# Bad'),
    (err) => err?.status === 403,
  )
  await assert.rejects(
    () => saveWorkspaceDocument(db, id, 'references/local-link.md', '# Bad'),
    (err) => err?.status === 403,
  )
  await assert.rejects(
    () => saveWorkspaceDocument(db, id, '.studio/internal.md', '# Bad'),
    (err) => err?.status === 403,
  )
  await assert.rejects(
    () => saveWorkspaceDocument(db, id, 'references/note.txt', 'bad'),
    (err) => err?.status === 400,
  )
  await assert.rejects(
    () => saveWorkspaceDocument(db, id, 'references/missing.md', '# Missing'),
    (err) => err?.status === 404,
  )
  await assert.rejects(
    () =>
      saveWorkspaceDocument(
        db,
        id,
        'references/note.md',
        'x'.repeat(2 * 1024 * 1024 + 10),
      ),
    (err) => err?.status === 413,
  )
})

test('document category CRUD protects system fallbacks and updates overrides', async (t) => {
  const { db, id, root } = await setup(t)
  await mkdir(join(root, 'references'), { recursive: true })
  await mkdir(join(root, 'tasks/t1'), { recursive: true })
  await writeFile(join(root, 'references/INDEX.md'), '# 标准参考索引\n内容')
  await writeFile(join(root, 'references/char.md'), '# 角色设定\n内容')
  await writeFile(join(root, 'tasks/t1/NOTES.md'), '# 任务笔记\n内容')
  await writeFile(join(root, 'README.md'), '# 工作区说明\n内容')

  await writeFile(
    join(root, '.studio/project.json'),
    JSON.stringify({
      schema_version: 1,
      title: 'TaxTest',
      references: [
        {
          id: 'R1',
          title: '角色设定',
          path: 'references/char.md',
          category: '初始分类',
          status: 'confirmed',
          scope: '全身',
          source: '用户',
          confirmation: '已确认',
        },
      ],
      tasks: [],
      retained: [],
      scan_roots: ['references'],
    }),
  )

  assert.equal(isDefaultIndexPath('references/INDEX.md'), true)
  assert.equal(isDefaultIndexPath('references/other.md'), false)
  assert.equal(isSystemDocumentCategory('未分类'), true)
  assert.equal(isSystemDocumentCategory('参考索引'), true)

  const st0 = await listWorkspaceDocumentsState(db, id)
  const idx0 = st0.documents.find((d) => d.path === 'references/INDEX.md')
  assert.equal(idx0?.origin, 'index')
  assert.equal(idx0?.category, '参考索引')
  for (const sys of SYSTEM_DOCUMENT_CATEGORIES) {
    assert.ok(st0.categories.some((c) => c.name === sys && c.system))
  }

  // Create custom empty category
  const st1 = await mutateDocumentCategory(db, id, {
    type: 'create',
    name: '服装资料',
  })
  assert.ok(
    st1.categories.some((c) => c.name === '服装资料' && !c.system && c.count === 0),
  )
  await assert.rejects(
    () => mutateDocumentCategory(db, id, { type: 'create', name: '服装资料' }),
    (err) => err?.status === 409,
  )
  await assert.rejects(
    () => mutateDocumentCategory(db, id, { type: 'create', name: '未分类' }),
    (err) => err?.status === 400,
  )

  // Rename category originating from project.json
  const st2 = await mutateDocumentCategory(db, id, {
    type: 'rename',
    from: '初始分类',
    to: '核心角色',
  })
  assert.equal(
    st2.documents.find((d) => d.path === 'references/char.md')?.category,
    '核心角色',
  )
  await assert.rejects(
    () =>
      mutateDocumentCategory(db, id, {
        type: 'rename',
        from: '未分类',
        to: '自定义',
      }),
    (err) => err?.status === 400,
  )

  // Update doc origin & category
  const st3 = await updateWorkspaceDocumentMeta(
    db,
    id,
    'tasks/t1/NOTES.md',
    { category: '服装资料' },
  )
  assert.equal(
    st3.documents.find((d) => d.path === 'tasks/t1/NOTES.md')?.category,
    '服装资料',
  )

  // Delete custom categories -> affected docs fall back to their origin's system category
  const st4 = await mutateDocumentCategory(db, id, {
    type: 'delete',
    name: '服装资料',
  })
  assert.equal(
    st4.documents.find((d) => d.path === 'tasks/t1/NOTES.md')?.category,
    '任务文档',
  )
  const st5 = await mutateDocumentCategory(db, id, {
    type: 'delete',
    name: '核心角色',
  })
  assert.equal(
    st5.documents.find((d) => d.path === 'references/char.md')?.category,
    '未分类',
  )
  await assert.rejects(
    () => mutateDocumentCategory(db, id, { type: 'delete', name: '任务文档' }),
    (err) => err?.status === 400,
  )

  // In-memory helper parity check
  const mem = applyDocumentCategoryOpInMemory(
    st5.documents,
    ['临时'],
    { type: 'rename', from: '临时', to: '正式' },
  )
  assert.ok(mem.categories.some((c) => c.name === '正式'))
  assert.ok(buildDocumentCategoryItems(st5.documents).some((c) => c.name === '参考索引'))
})

test('indexStale tracks sample category changes and AI index prompt/parser work', async (t) => {
  const { db, id, root } = await setup(t)
  await mkdir(join(root, 'references'), { recursive: true })
  await writeFile(join(root, 'references/INDEX.md'), '# 参考索引\n初始版本')
  await writeFile(join(root, 'references/char.md'), '# 角色设定\n详细说明')
  await writeFile(
    join(root, '.studio/project.json'),
    JSON.stringify({
      schema_version: 1,
      title: 'IndexAiTest',
      references: [
        {
          id: 'R-001',
          title: '角色主设定',
          path: 'references/char.md',
          status: 'confirmed',
          scope: '全身',
          source: '用户',
          confirmation: '已确认',
        },
      ],
      tasks: [],
      retained: [],
      scan_roots: ['references'],
    }),
  )
  await writeFile(
    join(root, '.studio/meta.json'),
    JSON.stringify({
      schema_version: 1,
      project_id: 'idx-test',
      revision: 1,
      categories: ['常服', '变身'],
      subcategories: { 常服: ['校服'] },
      samples: [
        {
          sample_id: 's1',
          path: 'inputs/a.png',
          title: '校服正面',
          category: '常服',
          subcategory: '校服',
          decision: 'accepted',
          note: '领口清晰',
        },
      ],
    }),
  )

  const before = await listWorkspaceDocumentsState(db, id)
  assert.equal(
    before.documents.find((d) => d.path === 'references/INDEX.md')?.indexStale,
    true,
  )

  // Non-index document rejected by prompt builder
  await assert.rejects(
    () => buildReferenceIndexPromptData(db, id, 'references/char.md'),
    (err) => err?.status === 400 && /参考索引/.test(err.message),
  )

  const promptData = await buildReferenceIndexPromptData(
    db,
    id,
    'references/INDEX.md',
  )
  assert.ok(promptData.userPrompt.includes('常服'))
  assert.ok(promptData.userPrompt.includes('校服正面'))
  assert.ok(promptData.userPrompt.includes('R-001'))
  assert.ok(promptData.userPrompt.includes('初始版本'))

  // Saving the index document marks it up-to-date
  await saveWorkspaceDocument(
    db,
    id,
    'references/INDEX.md',
    '# 参考索引\n已同步常服/校服',
  )
  const afterSave = await listWorkspaceDocumentsState(db, id)
  assert.equal(
    afterSave.documents.find((d) => d.path === 'references/INDEX.md')
      ?.indexStale,
    false,
  )

  // Changing sample categories marks index stale again
  await writeFile(
    join(root, '.studio/meta.json'),
    JSON.stringify({
      schema_version: 1,
      project_id: 'idx-test',
      revision: 2,
      categories: ['常服', '变身', '配饰'],
      subcategories: { 常服: ['校服'] },
      samples: [],
    }),
  )
  const afterCatChange = await listWorkspaceDocumentsState(db, id)
  assert.equal(
    afterCatChange.documents.find((d) => d.path === 'references/INDEX.md')
      ?.indexStale,
    true,
  )

  // Reply parser handles fenced JSON and raw Markdown fallback
  const jsonParsed = parseReferenceIndexReply(
    '```json\n{"summary":"新增配饰分类","markdown":"# 参考索引\\n含配饰"}\n```',
  )
  assert.equal(jsonParsed.summary, '新增配饰分类')
  assert.equal(jsonParsed.markdown, '# 参考索引\n含配饰')

  const mdParsed = parseReferenceIndexReply('# 参考索引\n\n| 分类 | 参考 |')
  assert.ok(mdParsed.markdown.includes('参考索引'))
  assert.ok(mdParsed.summary.length > 0)

  assert.throws(() => parseReferenceIndexReply('   '), /未返回有效/)
  assert.throws(
    () => parseReferenceIndexReply('{"broken": "# not markdown"'),
    /未返回有效/,
  )
})

test('readDocumentTaxonomy strict mode refuses corrupt or unsupported documents.json on write', async (t) => {
  const { db, id, root } = await setup(t)
  await mkdir(join(root, 'references'), { recursive: true })
  await writeFile(join(root, 'references/INDEX.md'), '# 参考索引\n内容')
  await writeFile(
    join(root, '.studio/project.json'),
    JSON.stringify({
      schema_version: 1,
      title: 'CorruptTaxTest',
      references: [],
      tasks: [],
      retained: [],
      scan_roots: ['references'],
    }),
  )
  await writeFile(join(root, '.studio/documents.json'), '{not valid json')
  await assert.rejects(
    () => mutateDocumentCategory(db, id, { type: 'create', name: '测试' }),
    (err) => err?.status === 422 && /格式无效/.test(err.message),
  )

  await writeFile(
    join(root, '.studio/documents.json'),
    JSON.stringify({ schema_version: 99, categories: ['未来分类'], overrides: {} }),
  )
  await assert.rejects(
    () =>
      updateWorkspaceDocumentMeta(db, id, 'references/INDEX.md', {
        category: '未分类',
      }),
    (err) => err?.status === 422 && /版本/.test(err.message),
  )
})
