import {
  buildDocumentCategoryItems,
  extractMarkdownExcerpt,
  extractMarkdownTitle,
  isDefaultIndexPath,
  isDocumentOrigin,
  isMarkdownPath,
  isReservedWorkspacePath,
  isSystemDocumentCategory,
  sortWorkspaceDocuments,
  validateDocumentCategoryName,
  type DocumentCategoryItem,
  type DocumentOrigin,
  type DocumentStatus,
  type WorkspaceDocument,
} from '../shared/documents.ts'
import {
  demoCategories,
  safePath,
  validateMeta,
  type Asset,
  type Manifest,
  type Media,
  type MediaMap,
  type Meta,
  type Project,
  type Sample,
  type Step,
} from '../shared/library.ts'

export function previewUrl(url: string) {
  return url.startsWith('/api/projects?') || url.startsWith('/api/sync?')
    ? url + '&preview=1'
    : url
}

const names = [
  '信使 · 晴空',
  '海岬灯塔',
  '赤翼水上飞机',
  '午后的工作室',
  '向海的背影',
  '飞行邮差包',
  '落日航线',
  '耳机与微笑',
  '蔚蓝港湾',
  '启程 · 全身设定',
  '航海罗盘',
  '灯塔之夜',
  '码头的海鸥',
  '驾驶舱内',
  '穿越山谷',
  '停靠的飞艇',
]

export function demo(): Project {
  const samples = names.map((title, tile): Sample => ({
    tile,
    title,
    path: 'tasks/wind/outputs/' + String(tile + 1).padStart(2, '0') + '.png',
    decision: [0, 1, 4, 7, 9, 11].includes(tile)
      ? 'accepted'
      : [6, 12].includes(tile)
        ? 'rejected'
        : 'pending',
    category:
      demoCategories[[0, 1, 2, 1, 0, 3, -1, 0, 1, 0, -1, 1, -1, 0, 1, 2][tile]] ||
      '',
    note: '',
  }))
  return {
    id: 'demo',
    title: '风之信使',
    folder: '示例项目',
    meta: {
      schema_version: 1,
      project_id: 'demo',
      revision: 0,
      categories: demoCategories,
      samples,
    },
  }
}

export function demoDocuments(): WorkspaceDocument[] {
  const indexMd = `# 标准参考索引 · 风之信使

> 本索引按部位与分类组织当前项目的首选参考和补充参考，修改样本分类结构后可调用 AI 自动更新。

## 按部位查找

| 部位或问题 | 首选参考 | 补充参考及适用范围 |
| --- | --- | --- |
| 角色服装与配饰 | [CHARACTER.md](CHARACTER.md) | 浅灰飞行夹克、深蓝背带短裤、邮差包与黄铜罗盘 |
| 环境与载具 | 工作区样本库 · 场景 / 道具 | 海岬灯塔、赤翼水上飞机与港湾透视参考 |

## 参考登记

- **R-DOC-1** · [CHARACTER.md](CHARACTER.md) — 已确认角色基础外观与肩带叠压规范

## 用户明确确认的设定

- 主角飞行夹克为浅灰色防风面料，领口与邮差包肩带叠压关系需保持清晰。

## 待确认与冲突

- 驾驶舱内景仪表盘发光色调尚待补充参考。
`
  const characterMd = `# 风之信使 · 角色设定

> 本示例文档用于演示工作区 Markdown 设定资料的阅读与检索能力。

## 基础外观

| 部位 | 设定说明 | 适用范围 |
| --- | --- | --- |
| 服装 | 浅灰防风飞行夹克与深蓝背带短裤 | 全身正面 / 背面 |
| 配饰 | 皮革飞行邮差包、黄铜航海罗盘 | 道具与特写 |
| 发型 | 短碎发配复古防风护目镜 | 头部与表情 |

## 检查要点

- [x] 保持邮差包肩带与夹克领口的叠压关系清晰
- [x] 护目镜镜片反光需符合当前时段光线
- [ ] 驾驶舱内景补充仪表盘发光参考

## 相关文档

查看工作区目录说明：[README.md](../README.md)。

\`\`\`json
{
  "category": "角色设定",
  "status": "confirmed"
}
\`\`\`
`
  const readmeMd = `# 风之信使 · 工作区说明

这是示例项目的根目录说明文件，对应 Skill 工作区协议中的以下目录：

- \`references/\` — 可信参考原件与角色设定 Markdown
- \`inputs/\` — 用户提供的底图与草图
- \`tasks/<task-id>/\` — 每次创作任务的 \`task.json\`、\`PLAN.md\` 与 \`NOTES.md\`
- \`retained/\` — 明确保留的候选成果

阅读主角色设定：[references/CHARACTER.md](references/CHARACTER.md)。
`
  const utf8Len = (s: string) => new TextEncoder().encode(s).byteLength
  return sortWorkspaceDocuments([
    {
      path: 'references/INDEX.md',
      title: '标准参考索引 · 风之信使',
      category: '参考索引',
      origin: 'index',
      status: 'confirmed',
      scope: '汇总当前项目的样本分类与参考文档映射。',
      source: '示例项目内置索引',
      confirmation: '示例已确认索引',
      exists: true,
      bytes: utf8Len(indexMd),
      excerpt: extractMarkdownExcerpt(indexMd),
      content: indexMd,
      indexStale: true,
    },
    {
      path: 'references/CHARACTER.md',
      title: '风之信使 · 角色设定',
      category: '角色设定',
      origin: 'reference',
      status: 'confirmed',
      scope: '主角服装与核心配饰设定，适用于全身与半身参考。',
      source: '示例项目内置设定',
      confirmation: '示例已确认设定',
      referenceId: 'R-DOC-1',
      referenceTitle: '角色设定文档',
      exists: true,
      bytes: utf8Len(characterMd),
      excerpt: extractMarkdownExcerpt(characterMd),
      content: characterMd,
    },
    {
      path: 'README.md',
      title: '风之信使 · 工作区说明',
      category: '工作区说明',
      origin: 'workspace',
      status: 'unregistered',
      exists: true,
      bytes: utf8Len(readmeMd),
      excerpt: extractMarkdownExcerpt(readmeMd),
      content: readmeMd,
    },
  ])
}

type OfflineDocRef = {
  title?: string
  path?: string
  category?: string
  scope?: string
  status?: DocumentStatus
  source?: string
  confirmation?: string
}

type OfflineManifest = Manifest & {
  references?: Array<
    Asset &
      OfflineDocRef & {
        id?: string
        documents?: OfflineDocRef[]
      }
  >
}

export async function readFolder(files: File[]) {
  const folder = files[0]?.webkitRelativePath.split('/')[0]
  const index = new Map<string, File>()
  for (const f of files) {
    const path = f.webkitRelativePath.slice(folder.length + 1)
    if (safePath(path)) index.set(path, f)
  }
  async function json<T>(path: string): Promise<T> {
    const file = index.get(path)
    if (!file)
      throw Error('找不到 ' + path + '，请选取包含 .studio 的项目根目录')
    if (file.size > 8_000_000) throw Error('登记文件过大：' + path)
    try {
      return JSON.parse(await file.text())
    } catch {
      throw Error('无法解析 ' + path)
    }
  }
  const project = await json<OfflineManifest>('.studio/project.json')
  if (
    project.schema_version !== 1 ||
    !project.title ||
    typeof project.title !== 'string'
  )
    throw Error('不支持此项目格式')
  const existing = index.has('.studio/meta.json')
    ? validateMeta(await json<Meta>('.studio/meta.json'))
    : undefined
  if (existing?.samples.some((s) => 'tile' in s))
    throw Error('tile 是示例项目保留字段')
  const samples = new Map<string, Sample>()
  const media: MediaMap = new Map()
  const archived = new Set(
    project.archives?.filter((a) => a.archived).map((a) => a.path),
  )
  function add(item: Asset, source: string, extra?: Partial<Media>) {
    const path = item.path
    if (!safePath(path)) throw Error('无效的项目路径')
    if (/^(?:dashboard|training|\.studio)\//i.test(path)) return
    if (!/\.(png|jpe?g|webp|gif)$/i.test(path) || archived.has(path)) return
    if (media.has(path) && !extra) return
    samples.set(path, {
      path,
      title: item.title || path.split('/').pop()!,
      category: '',
      decision: 'pending',
      note: '',
    })
    media.set(path, { source, ...extra })
  }
  for (const ref of project.references ?? []) add(ref, '参考资料')
  const paths = new Set([
    ...(project.tasks ?? []),
    ...Array.from(index.keys()).filter((p) =>
      /^tasks\/[^/]+\/task\.json$/.test(p),
    ),
  ])
  const taskMeta = new Map<string, { id?: string; title?: string; documents?: OfflineDocRef[] }>()
  for (const path of paths) {
    const task = await json<{
      id?: string
      title: string
      documents?: OfflineDocRef[]
      steps?: Step[]
    }>(path)
    taskMeta.set(path, task)
    for (const step of task.steps ?? []) {
      const f = step.prompt?.path && index.get(step.prompt.path)
      const prompt = f ? await f.slice(0, 64000).text() : step.prompt?.text
      for (const input of step.inputs ?? []) add(input, '输入 · ' + task.title)
      for (const output of step.outputs ?? [])
        add(output, task.title + ' · ' + step.version, {
          prompt,
          model: step.model,
        })
    }
  }
  for (const kept of project.retained ?? []) add(kept, '保留作品')
  for (const path of index.keys())
    if (
      !path.split('/').includes('dashboard') &&
      project.scan_roots?.some(
        (root) => root === '.' || path.startsWith(root + '/'),
      )
    )
      add({ path }, '未登记')
  // Keep unlinked annotations intact even if files moved or were archived.
  const prior = new Map(existing?.samples.map((s) => [s.path, s]))
  for (const [path, s] of samples)
    if (prior.has(path)) samples.set(path, { ...s, ...prior.get(path) })
  const detached = existing?.samples.filter((s) => !samples.has(s.path)) ?? []
  const id = existing?.project_id || crypto.randomUUID()
  const meta: Meta = {
    schema_version: 1,
    project_id: id,
    revision: 0,
    categories: [],
    ...existing,
    samples: [...samples.values(), ...detached],
  }
  for (const [path, info] of media) {
    const file = index.get(path)
    if (file) info.url = URL.createObjectURL(file)
  }
  const docImages = new Map<string, string>()
  for (const [path, file] of index) {
    if (
      !isReservedWorkspacePath(path) &&
      !archived.has(path) &&
      /\.(png|jpe?g|webp|gif)$/i.test(path) &&
      !media.has(path)
    ) {
      docImages.set(path, URL.createObjectURL(file))
    }
  }
  const docDrafts = new Map<
    string,
    {
      path: string
      explicitTitle?: string
      category: string
      origin: DocumentOrigin
      status: DocumentStatus
      scope?: string
      source?: string
      confirmation?: string
      taskId?: string
      taskTitle?: string
      referenceId?: string
      referenceTitle?: string
    }
  >()
  const addDocDraft = (draft: {
    path: string
    explicitTitle?: string
    category: string
    origin: DocumentOrigin
    status: DocumentStatus
    scope?: string
    source?: string
    confirmation?: string
    taskId?: string
    taskTitle?: string
    referenceId?: string
    referenceTitle?: string
  }) => {
    if (
      !safePath(draft.path) ||
      !isMarkdownPath(draft.path) ||
      isReservedWorkspacePath(draft.path) ||
      archived.has(draft.path) ||
      docDrafts.has(draft.path)
    )
      return
    docDrafts.set(draft.path, draft)
  }
  for (const ref of project.references ?? []) {
    if (isMarkdownPath(ref.path)) {
      const defaultIndex = isDefaultIndexPath(ref.path)
      addDocDraft({
        path: ref.path,
        explicitTitle: ref.title,
        category: ref.category?.trim() || (defaultIndex ? '参考索引' : '未分类'),
        origin: defaultIndex ? 'index' : 'reference',
        status: ref.status ?? 'unregistered',
        scope: ref.scope,
        source: ref.source,
        confirmation: ref.confirmation,
        referenceId: ref.id,
        referenceTitle: ref.title,
      })
    }
  }
  for (const ref of project.references ?? []) {
    for (const doc of ref.documents ?? []) {
      if (!doc.path || !isMarkdownPath(doc.path)) continue
      const defaultIndex = isDefaultIndexPath(doc.path)
      addDocDraft({
        path: doc.path,
        explicitTitle: doc.title,
        category: doc.category?.trim() || (defaultIndex ? '参考索引' : '未分类'),
        origin: defaultIndex ? 'index' : 'reference',
        status: doc.status ?? ref.status ?? 'unregistered',
        scope: doc.scope,
        source: doc.source,
        confirmation: doc.confirmation,
        referenceId: ref.id,
        referenceTitle: ref.title,
      })
    }
  }
  const taskByFolder = new Map<string, { id?: string; title?: string }>()
  for (const [taskPath, task] of taskMeta) {
    const parts = taskPath.split('/')
    if (parts.length >= 2 && parts[0] === 'tasks') {
      taskByFolder.set(parts.slice(0, 2).join('/'), {
        id: task.id,
        title: task.title,
      })
    }
    for (const doc of task.documents ?? []) {
      if (!doc.path || !isMarkdownPath(doc.path)) continue
      addDocDraft({
        path: doc.path,
        explicitTitle: doc.title,
        category: doc.category?.trim() || '任务文档',
        origin: 'task',
        status: doc.status ?? 'unregistered',
        scope: doc.scope,
        source: doc.source,
        confirmation: doc.confirmation,
        taskId: task.id,
        taskTitle: task.title,
      })
    }
  }
  const allPaths = Array.from(index.keys()).sort()
  for (const path of allPaths) {
    if (isReservedWorkspacePath(path) || !isMarkdownPath(path)) continue
    if (path.startsWith('references/')) {
      const defaultIndex = isDefaultIndexPath(path)
      addDocDraft({
        path,
        category: defaultIndex ? '参考索引' : '未分类',
        origin: defaultIndex ? 'index' : 'reference',
        status: 'unregistered',
      })
    } else if (path.startsWith('tasks/') && path.split('/').length <= 5) {
      const folderKey = path.split('/').slice(0, 2).join('/')
      const info = taskByFolder.get(folderKey)
      addDocDraft({
        path,
        category: '任务文档',
        origin: 'task',
        status: 'unregistered',
        taskId: info?.id,
        taskTitle: info?.title,
      })
    } else if (!path.includes('/')) {
      addDocDraft({
        path,
        category: '工作区说明',
        origin: 'workspace',
        status: 'unregistered',
      })
    }
  }
  let customDocCategories: string[] = []
  if (index.has('.studio/documents.json')) {
    try {
      const tax = await json<{
        schema_version?: number
        categories?: unknown[]
        overrides?: Record<string, { origin?: unknown; category?: unknown }>
      }>('.studio/documents.json')
      if (tax?.schema_version === 1) {
        if (Array.isArray(tax.categories)) {
          customDocCategories = tax.categories
            .map((c) => validateDocumentCategoryName(c))
            .filter((c): c is string => Boolean(c && !isSystemDocumentCategory(c)))
        }
        if (tax.overrides && typeof tax.overrides === 'object') {
          for (const draft of docDrafts.values()) {
            const ov = tax.overrides[draft.path]
            if (!ov || typeof ov !== 'object') continue
            if (isDocumentOrigin(ov.origin)) draft.origin = ov.origin
            const cat = validateDocumentCategoryName(ov.category)
            if (cat) draft.category = cat
          }
        }
      }
    } catch {
      // Ignore malformed offline documents.json
    }
  }
  const documents: WorkspaceDocument[] = []
  for (const draft of docDrafts.values()) {
    const file = index.get(draft.path)
    if (!file) {
      if (draft.status === 'unregistered' && !draft.referenceId && !draft.taskId)
        continue
      documents.push({
        path: draft.path,
        title: draft.explicitTitle || extractMarkdownTitle('', draft.path),
        category: draft.category,
        origin: draft.origin,
        status: draft.status,
        scope: draft.scope,
        source: draft.source,
        confirmation: draft.confirmation,
        taskId: draft.taskId,
        taskTitle: draft.taskTitle,
        referenceId: draft.referenceId,
        referenceTitle: draft.referenceTitle,
        exists: false,
        excerpt: '',
      })
      continue
    }
    const maxBytes = 512 * 1024
    const truncated = file.size > maxBytes
    const content = await file.slice(0, maxBytes).text()
    documents.push({
      path: draft.path,
      title: draft.explicitTitle || extractMarkdownTitle(content, draft.path),
      category: draft.category,
      origin: draft.origin,
      status: draft.status,
      scope: draft.scope,
      source: draft.source,
      confirmation: draft.confirmation,
      taskId: draft.taskId,
      taskTitle: draft.taskTitle,
      referenceId: draft.referenceId,
      referenceTitle: draft.referenceTitle,
      exists: true,
      bytes: file.size,
      mtimeMs: file.lastModified,
      excerpt: extractMarkdownExcerpt(content),
      content,
      ...(truncated && { truncated: true }),
    })
  }
  const sortedDocuments = sortWorkspaceDocuments(documents)
  const documentCategories: DocumentCategoryItem[] = buildDocumentCategoryItems(
    sortedDocuments,
    customDocCategories,
  )
  return {
    project: {
      id: 'local:' + crypto.randomUUID(),
      title: project.title,
      folder,
      meta,
    },
    media,
    documents: sortedDocuments,
    documentCategories,
    customDocCategories,
    docImages,
  }
}
