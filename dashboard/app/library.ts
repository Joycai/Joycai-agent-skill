export const states = ['pending', 'accepted', 'rejected'] as const
export type Status = (typeof states)[number]
export const labels = {
  pending: '待审核',
  accepted: '已采用',
  rejected: '未采用',
}
export const uncategorized = '未分类'
export type Sample = {
  sample_id?: string
  review_required?: boolean
  content_sha256?: string
  path: string
  title: string
  category: string
  subcategory?: string
  decision: Status
  note: string
  tile?: number
}
export type Meta = {
  schema_version: 1
  project_id: string
  last_operation_id?: string
  last_operation_sha256?: string
  revision: number
  categories: string[]
  subcategories?: Record<string, string[]>
  samples: Sample[]
}
export type Project = { id: string; title: string; folder: string; meta: Meta }
export type Media = {
  code?: string
  url?: string
  prompt?: string
  source: string
  model?: string
}
export type MediaMap = Map<string, Media>
export function previewUrl(url: string) {
  return url.startsWith('/api/sync?') ? url + '&preview=1' : url
}

const cats = ['角色设计', '环境场景', '载具设计', '道具细节']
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
      cats[[0, 1, 2, 1, 0, 3, -1, 0, 1, 0, -1, 1, -1, 0, 1, 2][tile]] || '',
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
      categories: cats,
      samples,
    },
  }
}

export function safePath(path: string) {
  return (
    typeof path === 'string' &&
    !/[\\:\0]/.test(path) &&
    path.split('/').every((p) => p && p !== '.' && p !== '..')
  )
}

function validSubcategories(
  subcategories: unknown,
  categories: Set<string>,
): subcategories is Record<string, string[]> {
  if (
    subcategories === null ||
    typeof subcategories !== 'object' ||
    Array.isArray(subcategories)
  )
    return false
  const proto = Object.getPrototypeOf(subcategories)
  if (proto !== Object.prototype && proto !== null) return false
  for (const [cat, list] of Object.entries(subcategories)) {
    if (!categories.has(cat) || !Array.isArray(list)) return false
    const seen = new Set<string>()
    for (const item of list) {
      if (
        typeof item !== 'string' ||
        !item.trim() ||
        item !== item.trim() ||
        item === uncategorized ||
        seen.has(item)
      )
        return false
      seen.add(item)
    }
  }
  return true
}

export function validateMeta(meta: Meta) {
  const categories = new Set(
    Array.isArray(meta?.categories) ? meta.categories : [],
  )
  const subOk =
    meta?.subcategories === undefined ||
    validSubcategories(meta.subcategories, categories)
  if (
    meta?.schema_version !== 1 ||
    !Number.isSafeInteger(meta.revision) ||
    meta.revision < 0 ||
    typeof meta.project_id !== 'string' ||
    !meta.project_id.trim() ||
    (meta.last_operation_id !== undefined &&
      (typeof meta.last_operation_id !== 'string' ||
        !meta.last_operation_id.trim())) ||
    (meta.last_operation_sha256 !== undefined &&
      (typeof meta.last_operation_sha256 !== 'string' ||
        !/^[0-9a-f]{64}$/.test(meta.last_operation_sha256))) ||
    !Array.isArray(meta.categories) ||
    categories.size !== meta.categories.length ||
    !meta.categories.every(
      (c) => typeof c === 'string' && c.trim() && c !== uncategorized,
    ) ||
    !subOk ||
    !Array.isArray(meta.samples) ||
    new Set(
      meta.samples
        .filter((s) => s.sample_id !== undefined)
        .map((s) => s.sample_id),
    ).size !== meta.samples.filter((s) => s.sample_id !== undefined).length ||
    new Set(meta.samples.map((s) => s.path)).size !== meta.samples.length ||
    !meta.samples.every(
      (s) =>
        safePath(s.path) &&
        !/^(?:dashboard|\.studio)\//i.test(s.path) &&
        (s.sample_id === undefined ||
          (typeof s.sample_id === 'string' && s.sample_id.trim())) &&
        (s.content_sha256 === undefined ||
          (typeof s.content_sha256 === 'string' &&
            /^[0-9a-f]{64}$/.test(s.content_sha256))) &&
        (s.review_required === undefined ||
          typeof s.review_required === 'boolean') &&
        typeof s.title === 'string' &&
        typeof s.note === 'string' &&
        states.includes(s.decision) &&
        (s.category === '' || categories.has(s.category)) &&
        (s.subcategory === undefined ||
          (typeof s.subcategory === 'string' &&
            (s.subcategory === '' ||
              (s.category !== '' &&
                !!meta.subcategories?.[s.category]?.includes(s.subcategory))))),
    )
  )
    throw Error('meta.json 格式不受支持，已停止导入')
  return meta
}

type Asset = { title?: string; path: string }
type Step = {
  version: string
  model?: string
  outputs?: Asset[]
  inputs?: Asset[]
  prompt?: { text?: string; path?: string }
}
type Manifest = {
  title: string
  schema_version: number
  tasks?: string[]
  references?: Asset[]
  retained?: Asset[]
  scan_roots?: string[]
  archives?: Array<Asset & { archived: boolean }>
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

export type CategoryOp =
  | { type: 'rename'; from: string; to: string }
  | { type: 'delete'; name: string }
  | { type: 'rename_sub'; category: string; from: string; to: string }
  | { type: 'delete_sub'; category: string; name: string }
export type Patch = Partial<
  Pick<Sample, 'category' | 'subcategory' | 'note' | 'decision'>
>
export type Change = { path: string; patch: Patch }

function cloneSubcategories(
  sub?: Record<string, string[]>,
): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  if (sub) {
    for (const [k, v] of Object.entries(sub)) out[k] = [...v]
  }
  return out
}

export function applyChanges(
  meta: Meta,
  changes: Change[],
  category?: string,
  subcategory?: string,
): Meta {
  const updates = new Map(changes.map((c) => [c.path, c.patch]))
  const categories = new Set(meta.categories)
  if (category) categories.add(category)
  const needsSubs =
    meta.subcategories !== undefined ||
    !!subcategory ||
    changes.some((c) => !!c.patch.subcategory)
  const subcategories = needsSubs
    ? cloneSubcategories(meta.subcategories)
    : undefined
  const ensureSub = (cat: string, sub: string) => {
    if (!subcategories || !cat || !sub) return
    const list = (subcategories[cat] ??= [])
    if (!list.includes(sub)) list.push(sub)
  }
  if (category && subcategory) ensureSub(category, subcategory)
  for (const { patch } of changes)
    if (patch.category) categories.add(patch.category)
  const samples = meta.samples.map((s) => {
    const patch = updates.get(s.path)
    if (!patch) return s
    const next: Sample = { ...s, ...patch }
    if (
      patch.category !== undefined &&
      patch.category !== s.category &&
      !('subcategory' in patch) &&
      s.subcategory
    ) {
      next.subcategory = ''
    }
    if (patch.subcategory) ensureSub(next.category, patch.subcategory)
    return next
  })
  return validateMeta({
    ...meta,
    revision: meta.revision + 1,
    categories: [...categories],
    ...(subcategories !== undefined && { subcategories }),
    samples,
  })
}

export function renameCategory(meta: Meta, from: string, to: string): Meta {
  const next = to.trim()
  if (
    !meta.categories.includes(from) ||
    !next ||
    next === uncategorized ||
    next === from ||
    meta.categories.includes(next)
  )
    throw Error('请填写不重复的有效分类名')
  let subcategories = meta.subcategories
  if (subcategories !== undefined) {
    const cloned = cloneSubcategories(subcategories)
    if (Object.hasOwn(cloned, from)) {
      cloned[next] = cloned[from]
      delete cloned[from]
    }
    subcategories = cloned
  }
  return validateMeta({
    ...meta,
    revision: meta.revision + 1,
    categories: meta.categories.map((c) => (c === from ? next : c)),
    ...(subcategories !== undefined && { subcategories }),
    samples: meta.samples.map((s) =>
      s.category === from ? { ...s, category: next } : s,
    ),
  })
}

export function deleteCategory(meta: Meta, name: string): Meta {
  if (!meta.categories.includes(name)) throw Error('找不到要删除的分类')
  let subcategories = meta.subcategories
  if (subcategories !== undefined) {
    const cloned = cloneSubcategories(subcategories)
    delete cloned[name]
    subcategories = cloned
  }
  return validateMeta({
    ...meta,
    revision: meta.revision + 1,
    categories: meta.categories.filter((c) => c !== name),
    ...(subcategories !== undefined && { subcategories }),
    samples: meta.samples.map((s) =>
      s.category === name
        ? { ...s, category: '', ...(s.subcategory ? { subcategory: '' } : {}) }
        : s,
    ),
  })
}

export function addSubcategory(
  meta: Meta,
  category: string,
  name: string,
): Meta {
  const next = name.trim()
  if (
    !meta.categories.includes(category) ||
    !next ||
    next === uncategorized ||
    meta.subcategories?.[category]?.includes(next)
  )
    throw Error('请填写不重复的有效子分类名')
  const subcategories = cloneSubcategories(meta.subcategories)
  subcategories[category] = [...(subcategories[category] ?? []), next]
  return validateMeta({
    ...meta,
    revision: meta.revision + 1,
    subcategories,
  })
}

export function renameSubcategory(
  meta: Meta,
  category: string,
  from: string,
  to: string,
): Meta {
  const next = to.trim()
  const list = meta.subcategories?.[category]
  if (
    !meta.categories.includes(category) ||
    !list?.includes(from) ||
    !next ||
    next === uncategorized ||
    next === from ||
    list.includes(next)
  )
    throw Error('请填写不重复的有效子分类名')
  const subcategories = cloneSubcategories(meta.subcategories)
  subcategories[category] = list.map((item) => (item === from ? next : item))
  return validateMeta({
    ...meta,
    revision: meta.revision + 1,
    subcategories,
    samples: meta.samples.map((s) =>
      s.category === category && s.subcategory === from
        ? { ...s, subcategory: next }
        : s,
    ),
  })
}

export function deleteSubcategory(
  meta: Meta,
  category: string,
  name: string,
): Meta {
  const list = meta.subcategories?.[category]
  if (!meta.categories.includes(category) || !list?.includes(name))
    throw Error('找不到要删除的子分类')
  const subcategories = cloneSubcategories(meta.subcategories)
  const remaining = list.filter((item) => item !== name)
  if (remaining.length) subcategories[category] = remaining
  else delete subcategories[category]
  return validateMeta({
    ...meta,
    revision: meta.revision + 1,
    subcategories,
    samples: meta.samples.map((s) =>
      s.category === category && s.subcategory === name
        ? { ...s, subcategory: '' }
        : s,
    ),
  })
}

export function propose(query: string, scope: Sample[], categories: string[]) {
  const changes: Change[] = []
  const pending = scope.filter((s) => s.decision === 'pending').length
  const missing = scope.filter((s) => !s.category).length
  if (/统计|概况|多少|总结/.test(query))
    return {
      changes,
      text: `共 ${scope.length} 张，${pending} 张待审核，${missing} 张未分类，已采用 ${scope.filter((s) => s.decision === 'accepted').length} 张。`,
    }
  const target = categories.find(
    (c) => query === '归入' + c || query === '归入 ' + c,
  )
  const state =
    /^(?:将(?:所选|当前范围的)样本)?(?:标为)?(已采用|未采用|不采用|待审核)$/.exec(
      query,
    )?.[1]
  const decision =
    state === '已采用'
      ? 'accepted'
      : state === '待审核'
        ? 'pending'
        : 'rejected'
  const classify = /分类|整理/.test(query)
  const note = query.match(/^备注[：:]\s*(.+)$/)?.[1]
  if (!target && !state && !classify && !note)
    return {
      changes,
      text: '本地演示支持「统计」「整理未分类样本」「标为已采用」「归入 + 分类名」或「备注：文字」。',
    }
  for (const s of scope) {
    const patch: Patch = {}
    if (note) patch.note = note
    else if (target) patch.category = target
    else if (state) patch.decision = decision
    else if (!s.category) {
      const name = s.title + ' ' + s.path
      patch.category = /罗盘|包|道具|compass|bag/i.test(name)
        ? cats[3]
        : /飞机|飞艇|载具|plane/i.test(name)
          ? cats[2]
          : /海鸥|信使|角色|人物|portrait/i.test(name)
            ? cats[0]
            : /航线|港|塔|海|山|场景|landscape/i.test(name)
              ? cats[1]
              : undefined
    }
    if (
      (patch.category && patch.category !== s.category) ||
      (patch.decision && patch.decision !== s.decision) ||
      (patch.note && patch.note !== s.note)
    )
      changes.push({ path: s.path, patch })
  }
  return {
    changes,
    text: changes.length
      ? `建议更新 ${changes.length} 张样本，请核对修改内容。`
      : '没有匹配的改动。自动分类只根据名称和路径判断，无法识别的样本保持原样。',
  }
}
