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
  return url.startsWith('/api/sync?') ? url + '&preview=1' : url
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
  const project = await json<Manifest>('.studio/project.json')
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
  for (const path of paths) {
    const task = await json<{ title: string; steps?: Step[] }>(path)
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
  return {
    project: {
      id: 'local:' + crypto.randomUUID(),
      title: project.title,
      folder,
      meta,
    },
    media,
  }
}
