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
