import { createHash, randomUUID } from 'node:crypto'
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
} from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import {
  cli,
  getSkillPath,
  metrics,
  resolvePluginsDir,
  run,
} from '../bridge/python-cli.ts'
import { SyncError } from '../core/errors.ts'
import { getRuntimeStore } from '../core/runtime-store.ts'
import type { CatalogQuery } from '../../shared/catalog.ts'
import type {
  WorkspaceDirectorySummary,
  WorkspaceInitPlannedFile,
  WorkspaceInitPlanPreview,
} from '../../shared/workspace-init.ts'
import { register, synchronize } from './sync.ts'

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif'])
const RESERVED_TOP_DIRS = new Set(['.studio', 'dashboard', 'training'])
const STANDARD_DIRS = ['references', 'inputs', 'tasks', 'retained'] as const
const CREATE_DIRS = [
  'references',
  'inputs',
  'tasks',
  'retained',
  '.studio',
  'dashboard',
] as const

const MAX_WALK_DEPTH = 4
const MAX_WALK_ENTRIES = 1500
const MAX_SURVEY_IMAGES = 250
const MAX_SURVEY_TASKS = 40
const MAX_SURVEY_MARKDOWN_FILES = 20
const MAX_MARKDOWN_EXCERPT_BYTES = 8 * 1024
const MAX_TOTAL_MARKDOWN_BYTES = 48 * 1024
const MAX_STUDIO_RAW_BYTES = 24 * 1024

export function getWorkspaceAssetsDir(): string {
  return join(
    resolvePluginsDir(),
    'reference-image-studio/skills/reference-image-workspace/assets',
  )
}

export const workspaceAssetsDir = getWorkspaceAssetsDir()

export class WorkspaceInitValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WorkspaceInitValidationError'
  }
}

export type NormalizedWorkspaceInitPlan = {
  summary: string
  project: Record<string, unknown>
  sampleCategories: string[]
  sampleSubcategories: Record<string, string[]>
  sampleAssignments: Array<{
    path: string
    category: string
    subcategory?: string
  }>
  indexMarkdown?: string
  notes: string[]
  planDigest: string
}

export type WorkspaceSurveyForAi = {
  summary: WorkspaceDirectorySummary
  images: string[]
  imageDirCounts: Record<string, number>
  imagesTruncated: boolean
  tasks: Array<{
    path: string
    id?: string
    title?: string
    kind?: string
    status?: string
    outputs: Array<{ stepId?: string; id?: string; path?: string }>
  }>
  markdowns: Array<{ path: string; content: string; truncated: boolean }>
  studioFiles: {
    projectJson?: string
    categoriesJson?: string
    metaJson?: string
  }
  repairDiagnosis?: {
    valid: boolean
    can_apply: boolean
    actions: Array<{ code: string; file: string; summary: string }>
    unfixable: Array<{ file: string; message: string }>
  }
}

function isErrno(err: unknown, code: string): boolean {
  return Boolean(
    err &&
      typeof err === 'object' &&
      'code' in err &&
      (err as NodeJS.ErrnoException).code === code,
  )
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0
}

function formatStamp(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

async function existsAsFile(p: string): Promise<boolean> {
  try {
    return (await lstat(p)).isFile()
  } catch {
    return false
  }
}

async function existsAsDir(p: string): Promise<boolean> {
  try {
    return (await lstat(p)).isDirectory()
  } catch {
    return false
  }
}

export async function assertSafeWorkspaceRoot(root: string): Promise<void> {
  let rootStat
  try {
    rootStat = await stat(root)
  } catch (err) {
    if (isErrno(err, 'ENOENT')) {
      throw new SyncError('找不到该项目目录，请检查文件夹是否已被移动或删除。', 404)
    }
    throw new SyncError('无法访问该项目目录，请检查磁盘权限。', 422)
  }
  if (!rootStat.isDirectory()) {
    throw new SyncError('指定的项目路径不是有效目录。', 422)
  }
  let resolvedRoot: string
  try {
    resolvedRoot = await realpath(root)
  } catch {
    throw new SyncError('无法解析项目目录路径。', 422)
  }
  if (resolvedRoot !== root) {
    throw new SyncError('项目目录已被替换或为符号链接，请重新选择真实目录。', 409)
  }
  for (const rel of [
    '.studio',
    '.studio/backups',
    '.studio/project.json',
    '.studio/meta.json',
    '.studio/categories.json',
    'dashboard',
    'references',
    'AGENTS.md',
    'REFERENCE_WORKSPACE.md',
    'references/INDEX.md',
  ]) {
    try {
      const info = await lstat(join(root, rel))
      if (info.isSymbolicLink()) {
        throw new SyncError('项目登记入口不能是符号链接。', 422)
      }
    } catch (err) {
      if (err instanceof SyncError) throw err
      if (!isErrno(err, 'ENOENT')) {
        throw new SyncError('无法读取项目登记入口，请检查目录权限。', 422)
      }
    }
  }
}

function isValidRelativePosixPath(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.length > 500) return false
  if (value.includes('\\') || value.includes('\0') || value.startsWith('/')) {
    return false
  }
  const parts = value.split('/')
  if (parts.some((p) => !p || p === '.' || p === '..')) return false
  if (parts[0].includes(':')) return false
  const top = parts[0].toLowerCase()
  if (RESERVED_TOP_DIRS.has(top)) return false
  return true
}

async function resolveSafeExistingPath(
  root: string,
  rel: string,
  expect: 'any' | 'file' | 'dir' = 'any',
): Promise<boolean> {
  if (!isValidRelativePosixPath(rel)) return false
  const full = join(root, rel)
  try {
    const [realRoot, info, resolved] = await Promise.all([
      realpath(root),
      lstat(full),
      realpath(full),
    ])
    if (info.isSymbolicLink()) return false
    const relPath = relative(realRoot, resolved)
    if (relPath !== '' && (relPath.startsWith('..') || isAbsolute(relPath))) {
      return false
    }
    if (expect === 'file') return info.isFile()
    if (expect === 'dir') return info.isDirectory()
    return true
  } catch {
    return false
  }
}

async function walkWorkspace(root: string): Promise<{
  images: string[]
  imageDirCounts: Record<string, number>
  markdownPaths: string[]
  taskJsonPaths: string[]
  topDirsWithAssets: Set<string>
  allTopDirs: string[]
  totalImages: number
  totalMarkdowns: number
}> {
  const images: string[] = []
  const imageDirCounts: Record<string, number> = {}
  const markdownPaths: string[] = []
  const taskJsonPaths: string[] = []
  const topDirsWithAssets = new Set<string>()
  const allTopDirs: string[] = []
  let totalImages = 0
  let totalMarkdowns = 0
  let visited = 0

  async function visit(dir: string, relDir: string, depth: number) {
    if (depth > MAX_WALK_DEPTH || visited >= MAX_WALK_ENTRIES) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (visited >= MAX_WALK_ENTRIES) break
      const name = entry.name
      if (name.startsWith('.') || name === 'node_modules') continue
      const lower = name.toLowerCase()
      if (depth === 0 && RESERVED_TOP_DIRS.has(lower)) continue
      if (entry.isSymbolicLink()) continue

      visited++
      const rel = relDir ? `${relDir}/${name}` : name
      const full = join(dir, name)
      if (entry.isDirectory()) {
        if (depth === 0) allTopDirs.push(name)
        await visit(full, rel, depth + 1)
      } else if (entry.isFile()) {
        const ext = extname(name).toLowerCase()
        const top = relDir ? relDir.split('/')[0] : '.'
        if (IMAGE_EXTS.has(ext)) {
          totalImages++
          imageDirCounts[top] = (imageDirCounts[top] ?? 0) + 1
          if (depth > 0) topDirsWithAssets.add(top)
          if (images.length < MAX_SURVEY_IMAGES) images.push(rel)
        } else if (ext === '.md') {
          totalMarkdowns++
          if (depth > 0) topDirsWithAssets.add(top)
          markdownPaths.push(rel)
        } else if (name === 'task.json') {
          if (depth > 0) topDirsWithAssets.add(top)
          taskJsonPaths.push(rel)
        }
      }
    }
  }

  await visit(root, '', 0)
  return {
    images,
    imageDirCounts,
    markdownPaths,
    taskJsonPaths,
    topDirsWithAssets,
    allTopDirs,
    totalImages,
    totalMarkdowns,
  }
}

export async function inspectWorkspaceDirectory(
  root: string,
): Promise<WorkspaceDirectorySummary> {
  await assertSafeWorkspaceRoot(root)
  const [
    hasProjectJson,
    hasMetaJson,
    hasCategoriesJson,
    hasAgentsMd,
    hasRefWorkspaceMd,
    hasIndexMd,
    hasLegacyDashboard,
    walk,
  ] = await Promise.all([
    existsAsFile(join(root, '.studio/project.json')),
    existsAsFile(join(root, '.studio/meta.json')),
    existsAsFile(join(root, '.studio/categories.json')),
    existsAsFile(join(root, 'AGENTS.md')),
    existsAsFile(join(root, 'REFERENCE_WORKSPACE.md')),
    existsAsFile(join(root, 'references/INDEX.md')),
    existsAsFile(join(root, 'dashboard/index.html')),
    walkWorkspace(root),
  ])

  const missingFiles: string[] = []
  if (!hasProjectJson) missingFiles.push('.studio/project.json')
  if (!hasMetaJson) missingFiles.push('.studio/meta.json')
  if (!hasIndexMd) missingFiles.push('references/INDEX.md')
  if (!hasAgentsMd && !hasRefWorkspaceMd) missingFiles.push('AGENTS.md')

  const existingDirs = walk.allTopDirs.filter(
    (d) =>
      walk.topDirsWithAssets.has(d) ||
      (STANDARD_DIRS as readonly string[]).includes(d) ||
      ['edits', 'generations', 'finals', 'photos', 'design_notes'].includes(d),
  )

  return {
    folder: basename(root),
    missingFiles,
    existingDirs,
    imageCount: walk.totalImages,
    markdownCount: walk.totalMarkdowns,
    hasAgentsMd,
    hasIndexMd,
    hasLegacyDashboard,
    hasProjectJson,
    hasMetaJson,
    hasCategoriesJson,
  }
}

async function readBoundedText(
  fullPath: string,
  maxBytes: number,
): Promise<{ content: string; truncated: boolean } | undefined> {
  try {
    const info = await lstat(fullPath)
    if (!info.isFile() || info.isSymbolicLink()) return undefined
    const buf = await readFile(fullPath)
    if (buf.byteLength <= maxBytes) {
      return { content: buf.toString('utf8'), truncated: false }
    }
    return {
      content: buf.subarray(0, maxBytes).toString('utf8'),
      truncated: true,
    }
  } catch {
    return undefined
  }
}

function markdownPriority(rel: string): number {
  if (rel === 'references/INDEX.md') return 0
  if (rel === 'AGENTS.md') return 1
  if (rel === 'REFERENCE_WORKSPACE.md') return 2
  if (rel.startsWith('references/')) return 3
  if (rel.endsWith('/NOTES.md') || rel.endsWith('/PLAN.md')) return 4
  return 5
}

function imagePriority(rel: string): number {
  if (rel.startsWith('references/')) return 0
  if (rel.startsWith('retained/')) return 1
  if (rel.startsWith('inputs/')) return 2
  if (rel.startsWith('tasks/')) return 3
  if (rel.startsWith('edits/')) return 4
  if (rel.startsWith('generations/')) return 5
  return 6
}

export async function collectWorkspaceSurveyForAi(
  root: string,
): Promise<WorkspaceSurveyForAi> {
  const summary = await inspectWorkspaceDirectory(root)
  const walk = await walkWorkspace(root)

  const sortedImages = [...walk.images].sort(
    (a, b) => imagePriority(a) - imagePriority(b) || a.localeCompare(b),
  )

  const tasks: WorkspaceSurveyForAi['tasks'] = []
  for (const rel of walk.taskJsonPaths.slice(0, MAX_SURVEY_TASKS)) {
    const text = await readBoundedText(join(root, rel), 16 * 1024)
    if (!text) continue
    try {
      const parsed = JSON.parse(text.content)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        continue
      }
      const obj = parsed as Record<string, unknown>
      const outputs: Array<{ stepId?: string; id?: string; path?: string }> = []
      if (Array.isArray(obj.steps)) {
        for (const s of obj.steps.slice(0, 12)) {
          if (!s || typeof s !== 'object') continue
          const step = s as Record<string, unknown>
          const stepId = typeof step.id === 'string' ? step.id : undefined
          if (Array.isArray(step.outputs)) {
            for (const o of step.outputs.slice(0, 8)) {
              if (!o || typeof o !== 'object') continue
              const out = o as Record<string, unknown>
              outputs.push({
                stepId,
                id: typeof out.id === 'string' ? out.id : undefined,
                path: typeof out.path === 'string' ? out.path : undefined,
              })
            }
          }
        }
      }
      tasks.push({
        path: rel,
        id: typeof obj.id === 'string' ? obj.id : undefined,
        title: typeof obj.title === 'string' ? obj.title : undefined,
        kind: typeof obj.kind === 'string' ? obj.kind : undefined,
        status: typeof obj.status === 'string' ? obj.status : undefined,
        outputs,
      })
    } catch {
      // Skip syntactically invalid task.json in survey
    }
  }

  const sortedMds = [...walk.markdownPaths].sort(
    (a, b) => markdownPriority(a) - markdownPriority(b) || a.localeCompare(b),
  )
  const markdowns: WorkspaceSurveyForAi['markdowns'] = []
  let mdBudget = MAX_TOTAL_MARKDOWN_BYTES
  for (const rel of sortedMds.slice(0, MAX_SURVEY_MARKDOWN_FILES)) {
    if (mdBudget <= 0) break
    const limit = Math.min(MAX_MARKDOWN_EXCERPT_BYTES, mdBudget)
    const read = await readBoundedText(join(root, rel), limit)
    if (!read) continue
    markdowns.push({ path: rel, content: read.content, truncated: read.truncated })
    mdBudget -= Buffer.byteLength(read.content, 'utf8')
  }

  const [projRaw, catRaw, metaRaw] = await Promise.all([
    readBoundedText(join(root, '.studio/project.json'), MAX_STUDIO_RAW_BYTES),
    readBoundedText(join(root, '.studio/categories.json'), MAX_STUDIO_RAW_BYTES),
    readBoundedText(join(root, '.studio/meta.json'), MAX_STUDIO_RAW_BYTES),
  ])

  const studioFiles: WorkspaceSurveyForAi['studioFiles'] = {
    ...(projRaw ? { projectJson: projRaw.content } : {}),
    ...(catRaw ? { categoriesJson: catRaw.content } : {}),
    ...(metaRaw ? { metaJson: metaRaw.content } : {}),
  }

  let repairDiagnosis: WorkspaceSurveyForAi['repairDiagnosis']
  if (summary.hasProjectJson) {
    try {
      const output = await run(process.env.FRAMEBASE_PYTHON || 'python3', [
        '-I',
        '-B',
        '-X',
        'utf8',
        getSkillPath(),
        'repair',
        root,
        '--json',
      ])
      const parsed = JSON.parse(output)
      if (parsed && typeof parsed === 'object') {
        repairDiagnosis = {
          valid: Boolean(parsed.valid),
          can_apply: Boolean(parsed.can_apply),
          actions: Array.isArray(parsed.actions)
            ? parsed.actions.slice(0, 20).map((a: Record<string, unknown>) => ({
                code: String(a.code ?? ''),
                file: String(a.file ?? ''),
                summary: String(a.summary ?? ''),
              }))
            : [],
          unfixable: Array.isArray(parsed.unfixable)
            ? parsed.unfixable.slice(0, 20).map((u: Record<string, unknown>) => ({
                file: String(u.file ?? ''),
                message: String(u.message ?? ''),
              }))
            : [],
        }
      }
    } catch {
      // Best-effort diagnostic only
    }
  }

  return {
    summary,
    images: sortedImages,
    imageDirCounts: walk.imageDirCounts,
    imagesTruncated: walk.totalImages > MAX_SURVEY_IMAGES,
    tasks,
    markdowns,
    studioFiles,
    ...(repairDiagnosis ? { repairDiagnosis } : {}),
  }
}

async function readExistingProjectArchives(
  root: string,
): Promise<Array<Record<string, unknown>>> {
  try {
    const raw = await readFile(join(root, '.studio/project.json'), 'utf8')
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed?.archives)) {
      return parsed.archives.filter(
        (e: unknown): e is Record<string, unknown> =>
          Boolean(e && typeof e === 'object' && !Array.isArray(e)),
      )
    }
  } catch {
    // Missing or unreadable existing project.json
  }
  return []
}

async function runPythonProjectValidation(
  root: string,
  project: Record<string, unknown>,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const loader = [
    'import importlib.util, json, sys',
    'from pathlib import Path',
    'skill_path, root_path = sys.argv[1], sys.argv[2]',
    'spec = importlib.util.spec_from_file_location("dashboard", skill_path)',
    'mod = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(mod)',
    'payload = json.load(sys.stdin)',
    'project = payload["project"]',
    'root = Path(root_path).resolve()',
    'try:',
    '    tasks = [mod.load(p) for p in mod._task_paths(root, project)]',
    '    mod.validate(project, tasks)',
    '    mod.validate_paths(root, project)',
    '    mod.validate_paths(root, tasks)',
    '    for folder in project.get("scan_roots", []):',
    '        mod.local(root, folder)',
    '    mod.validate_copies(root, project, tasks)',
    '    print(json.dumps({"ok": True}))',
    'except Exception as e:',
    '    print(json.dumps({"ok": False, "error": str(e)}, ensure_ascii=True))',
  ].join('\n')

  const output = await run(
    process.env.FRAMEBASE_PYTHON || 'python3',
    ['-I', '-B', '-X', 'utf8', '-c', loader, getSkillPath(), root],
    JSON.stringify({ project }),
  )
  const parsed = JSON.parse(output)
  if (parsed?.ok === true) return { ok: true }
  return {
    ok: false,
    error:
      typeof parsed?.error === 'string' && parsed.error.trim()
        ? parsed.error.trim()
        : 'project.json 未通过 dashboard.py 校验。',
  }
}

function canonicalDigest(plan: Omit<NormalizedWorkspaceInitPlan, 'planDigest'>) {
  return createHash('sha256')
    .update(JSON.stringify(plan))
    .digest('hex')
}

export async function buildPlannedFiles(
  root: string,
  summary: WorkspaceDirectorySummary,
  hasIndexMarkdown: boolean,
): Promise<WorkspaceInitPlannedFile[]> {
  const files: WorkspaceInitPlannedFile[] = []
  files.push({
    path: '.studio/project.json',
    action: summary.hasProjectJson ? 'backup_and_update' : 'create',
    description: summary.hasProjectJson
      ? '备份旧版登记表后写入修复/初始化后的 project.json'
      : '创建项目登记表 .studio/project.json',
  })
  files.push({
    path: '.studio/meta.json',
    action: summary.hasMetaJson ? 'preserve' : 'create',
    description: summary.hasMetaJson
      ? '保留现有样本整理清单并同步缺失字段'
      : '生成工作台共享样本清单 .studio/meta.json',
  })
  if (summary.hasAgentsMd) {
    const hasRefMd = await existsAsFile(join(root, 'REFERENCE_WORKSPACE.md'))
    files.push({
      path: hasRefMd ? 'REFERENCE_WORKSPACE.md' : 'AGENTS.md',
      action: 'preserve',
      description: '保留已有规则文档，不覆盖原有内容',
    })
    if (!hasRefMd) {
      files.push({
        path: 'REFERENCE_WORKSPACE.md',
        action: 'create',
        description: '已有 AGENTS.md，参考工作区规则写入独立文件',
      })
    }
  } else {
    files.push({
      path: 'AGENTS.md',
      action: 'create',
      description: '写入标准参考工作区规则模板',
    })
  }
  if (summary.hasIndexMd) {
    files.push({
      path: 'references/INDEX.md',
      action: 'preserve',
      description: '保留已有参考索引文档，不覆盖原有内容',
    })
  } else {
    files.push({
      path: 'references/INDEX.md',
      action: 'create',
      description: hasIndexMarkdown
        ? '写入 AI 生成的初始参考索引草案'
        : '写入标准参考索引模板',
    })
  }
  files.push({
    path: 'dashboard/index.html',
    action: summary.hasLegacyDashboard ? 'update' : 'create',
    description: '构建离线静态 Dashboard 快照页面',
  })
  return files
}

export function buildPlanPreview(
  plan: NormalizedWorkspaceInitPlan,
  engineLabel: string,
  files: WorkspaceInitPlannedFile[],
): WorkspaceInitPlanPreview {
  const refs = Array.isArray(plan.project.references)
    ? plan.project.references.length
    : 0
  const tasks = Array.isArray(plan.project.tasks) ? plan.project.tasks.length : 0
  const retained = Array.isArray(plan.project.retained)
    ? plan.project.retained.length
    : 0
  const scanRoots = Array.isArray(plan.project.scan_roots)
    ? (plan.project.scan_roots as string[])
    : []
  return {
    summary: plan.summary,
    engineLabel,
    title: String(plan.project.title ?? ''),
    scanRoots,
    referenceCount: refs,
    taskCount: tasks,
    retainedCount: retained,
    categoryCount: plan.sampleCategories.length,
    files,
    ...(plan.notes.length > 0 ? { notes: plan.notes } : {}),
    planDigest: plan.planDigest,
  }
}

export async function sanitizeAndValidateWorkspaceInitPlan(
  root: string,
  rawPlan: unknown,
  summary: WorkspaceDirectorySummary,
): Promise<NormalizedWorkspaceInitPlan> {
  if (!rawPlan || typeof rawPlan !== 'object' || Array.isArray(rawPlan)) {
    throw new WorkspaceInitValidationError('AI 返回结果不是有效的 JSON 对象。')
  }
  const obj = rawPlan as Record<string, unknown>
  const rawProject =
    obj.project && typeof obj.project === 'object' && !Array.isArray(obj.project)
      ? (obj.project as Record<string, unknown>)
      : null
  if (!rawProject) {
    throw new WorkspaceInitValidationError('缺少有效的 project 对象。')
  }

  const notes: string[] = Array.isArray(obj.notes)
    ? obj.notes
        .filter((n): n is string => typeof n === 'string' && n.trim().length > 0)
        .map((n) => n.trim().slice(0, 240))
        .slice(0, 12)
    : []

  const title = isNonEmptyString(rawProject.title)
    ? rawProject.title.trim().slice(0, 120)
    : summary.folder

  // scan_roots: standard dirs + LLM valid existing dirs + detected top dirs
  const scanRootSet = new Set<string>(STANDARD_DIRS)
  if (Array.isArray(rawProject.scan_roots)) {
    for (const entry of rawProject.scan_roots) {
      if (typeof entry !== 'string') continue
      const clean = entry.trim().replace(/\/+$/, '')
      if (
        isValidRelativePosixPath(clean) &&
        (await resolveSafeExistingPath(root, clean, 'dir'))
      ) {
        scanRootSet.add(clean)
      } else if (clean && !RESERVED_TOP_DIRS.has(clean.toLowerCase())) {
        notes.push(`已忽略无效或不存在的扫描目录：${clean}`)
      }
    }
  }
  for (const d of summary.existingDirs) {
    if (isValidRelativePosixPath(d)) scanRootSet.add(d)
  }

  // tasks: keep only existing valid JSON files inside root
  const tasks: string[] = []
  const seenTasks = new Set<string>()
  if (Array.isArray(rawProject.tasks)) {
    for (const entry of rawProject.tasks) {
      if (typeof entry !== 'string') continue
      const clean = entry.trim()
      if (seenTasks.has(clean)) continue
      if (await resolveSafeExistingPath(root, clean, 'file')) {
        try {
          const parsed = JSON.parse(await readFile(join(root, clean), 'utf8'))
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            seenTasks.add(clean)
            tasks.push(clean)
          }
        } catch {
          notes.push(`已跳过无法解析的任务文件：${clean}`)
        }
      } else {
        notes.push(`已忽略无效或不存在的任务清单：${clean}`)
      }
    }
  }

  // references
  const references: Record<string, unknown>[] = []
  const seenRefIds = new Set<string>()
  if (Array.isArray(rawProject.references)) {
    for (const rawRef of rawProject.references) {
      if (!rawRef || typeof rawRef !== 'object' || Array.isArray(rawRef)) {
        continue
      }
      const r = rawRef as Record<string, unknown>
      const id = isNonEmptyString(r.id) ? r.id.trim() : ''
      const refTitle = isNonEmptyString(r.title) ? r.title.trim() : ''
      const refPath = isNonEmptyString(r.path) ? r.path.trim() : ''
      const scope = isNonEmptyString(r.scope) ? r.scope.trim() : ''
      const source = isNonEmptyString(r.source) ? r.source.trim() : '历史目录迁移（来源待核实）'
      if (!id || seenRefIds.has(id) || !refTitle || !scope) continue
      if (!(await resolveSafeExistingPath(root, refPath, 'file'))) {
        notes.push(`已跳过不存在的参考路径：${refPath}`)
        continue
      }
      let status =
        r.status === 'confirmed' ||
        r.status === 'provisional' ||
        r.status === 'superseded'
          ? r.status
          : 'provisional'
      const confirmation = isNonEmptyString(r.confirmation)
        ? r.confirmation.trim()
        : undefined
      if (status === 'confirmed' && !confirmation) {
        status = 'provisional'
        notes.push(`参考 ${id} 缺少确认依据，已降级为 provisional`)
      }
      const cleanRef: Record<string, unknown> = {
        id,
        title: refTitle,
        path: refPath,
        status,
        scope,
        source,
        ...(confirmation ? { confirmation } : {}),
        ...(isNonEmptyString(r.category)
          ? { category: r.category.trim() }
          : {}),
      }
      if (Array.isArray(r.documents)) {
        const docs: Record<string, unknown>[] = []
        for (const d of r.documents) {
          if (!d || typeof d !== 'object' || Array.isArray(d)) continue
          const docObj = d as Record<string, unknown>
          if (
            isNonEmptyString(docObj.path) &&
            (await resolveSafeExistingPath(root, docObj.path.trim(), 'file'))
          ) {
            docs.push({
              path: docObj.path.trim(),
              ...(isNonEmptyString(docObj.title)
                ? { title: docObj.title.trim() }
                : {}),
              ...(isNonEmptyString(docObj.category)
                ? { category: docObj.category.trim() }
                : {}),
            })
          }
        }
        if (docs.length > 0) cleanRef.documents = docs
      }
      if (r.origin && typeof r.origin === 'object' && !Array.isArray(r.origin)) {
        const o = r.origin as Record<string, unknown>
        if (
          isNonEmptyString(o.task) &&
          isNonEmptyString(o.step) &&
          isNonEmptyString(o.output)
        ) {
          cleanRef.origin = {
            task: o.task.trim(),
            step: o.step.trim(),
            output: o.output.trim(),
          }
        }
      }
      seenRefIds.add(id)
      references.push(cleanRef)
    }
  }

  // retained
  const retained: Record<string, unknown>[] = []
  const seenRetainedIds = new Set<string>()
  if (Array.isArray(rawProject.retained)) {
    for (const rawItem of rawProject.retained) {
      if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
        continue
      }
      const item = rawItem as Record<string, unknown>
      const id = isNonEmptyString(item.id) ? item.id.trim() : ''
      const itemTitle = isNonEmptyString(item.title) ? item.title.trim() : ''
      const itemPath = isNonEmptyString(item.path) ? item.path.trim() : ''
      const scope = isNonEmptyString(item.scope) ? item.scope.trim() : ''
      const status =
        item.status === 'retained' || item.status === 'superseded'
          ? item.status
          : 'retained'
      const confirmation = isNonEmptyString(item.confirmation)
        ? item.confirmation.trim()
        : undefined
      const o =
        item.origin &&
        typeof item.origin === 'object' &&
        !Array.isArray(item.origin)
          ? (item.origin as Record<string, unknown>)
          : null
      if (
        !id ||
        seenRetainedIds.has(id) ||
        !itemTitle ||
        !scope ||
        !o ||
        !isNonEmptyString(o.task) ||
        !isNonEmptyString(o.step) ||
        !isNonEmptyString(o.output)
      ) {
        continue
      }
      if (status === 'retained' && !confirmation) {
        notes.push(`已跳过缺少确认依据的 retained 记录：${id}`)
        continue
      }
      if (!(await resolveSafeExistingPath(root, itemPath, 'file'))) {
        notes.push(`已跳过不存在的 retained 路径：${itemPath}`)
        continue
      }
      seenRetainedIds.add(id)
      retained.push({
        id,
        title: itemTitle,
        path: itemPath,
        status,
        scope,
        ...(confirmation ? { confirmation } : {}),
        origin: {
          task: o.task.trim(),
          step: o.step.trim(),
          output: o.output.trim(),
        },
      })
    }
  }

  // archives: always preserve existing valid archives verbatim; never let LLM alter them
  const archives = await readExistingProjectArchives(root)

  // Optional cover: keep only if paths & ref IDs are valid
  let cover: Record<string, unknown> | undefined
  if (
    rawProject.cover &&
    typeof rawProject.cover === 'object' &&
    !Array.isArray(rawProject.cover)
  ) {
    const c = rawProject.cover as Record<string, unknown>
    const cleanCover: Record<string, unknown> = {}
    if (isNonEmptyString(c.name)) cleanCover.name = c.name.trim()
    if (
      isNonEmptyString(c.character_document) &&
      (await resolveSafeExistingPath(root, c.character_document.trim(), 'file'))
    ) {
      cleanCover.character_document = c.character_document.trim()
    }
    if (Array.isArray(c.concept_refs)) {
      const validIds = c.concept_refs.filter(
        (rid): rid is string => typeof rid === 'string' && seenRefIds.has(rid),
      )
      if (validIds.length > 0) cleanCover.concept_refs = validIds
    }
    if (Object.keys(cleanCover).length > 0) cover = cleanCover
  }

  const project: Record<string, unknown> = {
    schema_version: 1,
    title,
    references,
    tasks,
    retained,
    scan_roots: [...scanRootSet],
    ...(archives.length > 0 ? { archives } : {}),
    ...(cover ? { cover } : {}),
  }

  // Python dashboard.py strict in-memory validation
  const pyCheck = await runPythonProjectValidation(root, project)
  if (!pyCheck.ok) {
    throw new WorkspaceInitValidationError(pyCheck.error)
  }

  // Sample categories & assignments (strictly sanitized)
  const sampleCategories: string[] = []
  const seenCats = new Set<string>()
  if (Array.isArray(obj.sample_categories)) {
    for (const c of obj.sample_categories) {
      if (typeof c !== 'string') continue
      const clean = c.trim()
      if (!clean || clean === '未分类' || seenCats.has(clean)) continue
      seenCats.add(clean)
      sampleCategories.push(clean.slice(0, 60))
    }
  }

  const sampleSubcategories: Record<string, string[]> = {}
  if (
    obj.sample_subcategories &&
    typeof obj.sample_subcategories === 'object' &&
    !Array.isArray(obj.sample_subcategories)
  ) {
    for (const [parent, list] of Object.entries(
      obj.sample_subcategories as Record<string, unknown>,
    )) {
      if (!seenCats.has(parent) || !Array.isArray(list)) continue
      const seenSub = new Set<string>()
      const validSubs: string[] = []
      for (const s of list) {
        if (typeof s !== 'string') continue
        const clean = s.trim()
        if (!clean || clean === '未分类' || seenSub.has(clean)) continue
        seenSub.add(clean)
        validSubs.push(clean.slice(0, 60))
      }
      if (validSubs.length > 0) sampleSubcategories[parent] = validSubs
    }
  }

  const sampleAssignments: NormalizedWorkspaceInitPlan['sampleAssignments'] = []
  const seenAssignPaths = new Set<string>()
  if (Array.isArray(obj.sample_assignments)) {
    for (const a of obj.sample_assignments) {
      if (!a || typeof a !== 'object' || Array.isArray(a)) continue
      const item = a as Record<string, unknown>
      const p = isNonEmptyString(item.path) ? item.path.trim() : ''
      const cat = isNonEmptyString(item.category) ? item.category.trim() : ''
      const sub = isNonEmptyString(item.subcategory)
        ? item.subcategory.trim()
        : undefined
      if (!p || seenAssignPaths.has(p) || !seenCats.has(cat)) continue
      if (!IMAGE_EXTS.has(extname(p).toLowerCase())) continue
      if (!(await resolveSafeExistingPath(root, p, 'file'))) continue
      const validSub =
        sub && sampleSubcategories[cat]?.includes(sub) ? sub : undefined
      seenAssignPaths.add(p)
      sampleAssignments.push({
        path: p,
        category: cat,
        ...(validSub ? { subcategory: validSub } : {}),
      })
    }
  }

  const indexMarkdown =
    !summary.hasIndexMd && isNonEmptyString(obj.index_markdown)
      ? obj.index_markdown.trim() + '\n'
      : undefined

  const planSummary = isNonEmptyString(obj.summary)
    ? obj.summary.trim().slice(0, 300)
    : `已按 Skill 规范生成「${title}」工作区初始化方案。`

  const withoutDigest = {
    summary: planSummary,
    project,
    sampleCategories,
    sampleSubcategories,
    sampleAssignments,
    ...(indexMarkdown ? { indexMarkdown } : {}),
    notes,
  }
  return { ...withoutDigest, planDigest: canonicalDigest(withoutDigest) }
}

async function writeExclusiveFile(
  path: string,
  content: Buffer | string,
): Promise<boolean> {
  try {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, content, { flag: 'wx' })
    return true
  } catch (err) {
    if (isErrno(err, 'EEXIST')) return false
    throw err
  }
}

async function atomicWriteFile(
  path: string,
  content: Buffer | string,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temp = join(dirname(path), `.tmp-${randomUUID()}`)
  await writeFile(temp, content)
  try {
    await rename(temp, path)
  } catch (err) {
    await rm(temp, { force: true }).catch(() => {})
    throw err
  }
}

export async function hashProjectJson(root: string): Promise<string | null> {
  try {
    const raw = await readFile(join(root, '.studio/project.json'))
    return createHash('sha256').update(raw).digest('hex')
  } catch (err) {
    if (isErrno(err, 'ENOENT')) return null
    throw err
  }
}

export async function applyWorkspaceInitPlan(
  db: DatabaseSync,
  root: string,
  plan: NormalizedWorkspaceInitPlan,
  query?: CatalogQuery,
) {
  await assertSafeWorkspaceRoot(root)
  const edits = getRuntimeStore().edits
  const lockKey = `workspace:${await realpath(root).catch(() => resolve(root))}`
  const prev = edits.get(lockKey) ?? Promise.resolve()
  const task = prev
    .catch(() => undefined)
    .then(() => applyWorkspaceInitPlanLocked(db, root, plan, query))
  edits.set(lockKey, task)
  try {
    return await task
  } finally {
    if (edits.get(lockKey) === task) edits.delete(lockKey)
  }
}

async function applyWorkspaceInitPlanLocked(
  db: DatabaseSync,
  root: string,
  plan: NormalizedWorkspaceInitPlan,
  query?: CatalogQuery,
) {
  await assertSafeWorkspaceRoot(root)
  const createdFiles: string[] = []
  const backups: Array<{ target: string; backupPath: string; raw: Buffer }> = []
  const stamp = formatStamp()

  async function backupIfExists(rel: string) {
    const target = join(root, rel)
    try {
      const info = await lstat(target)
      if (!info.isFile()) return
      const raw = await readFile(target)
      const safeName = rel.replace(/\//g, '__')
      let backupPath = join(root, '.studio/backups', `${safeName}.${stamp}.bak`)
      let suffix = 2
      while (await existsAsFile(backupPath)) {
        backupPath = join(
          root,
          '.studio/backups',
          `${safeName}.${stamp}-${suffix}.bak`,
        )
        suffix++
      }
      await mkdir(dirname(backupPath), { recursive: true })
      await writeFile(backupPath, raw)
      backups.push({ target, backupPath, raw })
    } catch (err) {
      if (!isErrno(err, 'ENOENT')) throw err
    }
  }

  try {
    for (const dir of CREATE_DIRS) {
      await mkdir(join(root, dir), { recursive: true })
    }

    // Read skill template assets (best-effort safe fallback if missing)
    const assetsDir = getWorkspaceAssetsDir()
    const [templateAgents, templateIndex] = await Promise.all([
      readFile(join(assetsDir, 'AGENTS.md')).catch(() =>
        Buffer.from(
          '# 参考工作区规则\n\n- 原图与参考文档保持原位，不随意覆盖。\n- 通过 Framebase 或 reference-image-dashboard 维护 `.studio/project.json` 与 `.studio/meta.json`。\n',
          'utf8',
        ),
      ),
      readFile(join(assetsDir, 'INDEX.md')).catch(() =>
        Buffer.from('# 参考索引\n\n- 待补充参考条目与分类映射。\n', 'utf8'),
      ),
    ])

    // Write AGENTS.md or REFERENCE_WORKSPACE.md without overwriting
    const agentsPath = join(root, 'AGENTS.md')
    if (await existsAsFile(agentsPath)) {
      const existing = await readFile(agentsPath)
      if (!existing.equals(templateAgents)) {
        const altPath = join(root, 'REFERENCE_WORKSPACE.md')
        if (await writeExclusiveFile(altPath, templateAgents)) {
          createdFiles.push(altPath)
        }
      }
    } else if (await writeExclusiveFile(agentsPath, templateAgents)) {
      createdFiles.push(agentsPath)
    }

    // Write references/INDEX.md without overwriting
    const indexPath = join(root, 'references/INDEX.md')
    if (!(await existsAsFile(indexPath))) {
      const content = plan.indexMarkdown ?? templateIndex
      if (await writeExclusiveFile(indexPath, content)) {
        createdFiles.push(indexPath)
      }
    }

    // Back up and atomically write .studio/project.json
    const projectJsonPath = join(root, '.studio/project.json')
    const hadProjectJson = await existsAsFile(projectJsonPath)
    if (hadProjectJson) {
      await backupIfExists('.studio/project.json')
    }
    await atomicWriteFile(
      projectJsonPath,
      JSON.stringify(plan.project, null, 2) + '\n',
    )
    if (!hadProjectJson) createdFiles.push(projectJsonPath)

    // Check if existing .studio/meta.json is corrupt; back up before rebuild if so
    const metaJsonPath = join(root, '.studio/meta.json')
    const hadMetaJson = await existsAsFile(metaJsonPath)
    if (hadMetaJson) {
      try {
        JSON.parse(await readFile(metaJsonPath, 'utf8'))
      } catch {
        await backupIfExists('.studio/meta.json')
        await rm(metaJsonPath, { force: true })
      }
    }
    const dashboardHtmlPath = join(root, 'dashboard/index.html')
    const hadDashboardHtml = await existsAsFile(dashboardHtmlPath)

    // Build dashboard (initializes/syncs .studio/meta.json and generates dashboard/index.html)
    await run(process.env.FRAMEBASE_PYTHON || 'python3', [
      '-I',
      '-B',
      '-X',
      'utf8',
      getSkillPath(),
      'build',
      root,
      '--json',
    ])
    if (!hadMetaJson && (await existsAsFile(metaJsonPath))) {
      createdFiles.push(metaJsonPath)
    }
    if (!hadDashboardHtml && (await existsAsFile(dashboardHtmlPath))) {
      createdFiles.push(dashboardHtmlPath)
    }

    // Merge optional AI-proposed sample categories & uncategorized sample assignments
    if (
      plan.sampleCategories.length > 0 ||
      plan.sampleAssignments.length > 0
    ) {
      const stats = metrics()
      const inspected = await cli(root, 'inspect', stats)
      const currentMeta = inspected.state.meta
      if (inspected.state.initialized) {
        const mergedCats = [...currentMeta.categories]
        const catSet = new Set(mergedCats)
        for (const c of plan.sampleCategories) {
          if (!catSet.has(c)) {
            catSet.add(c)
            mergedCats.push(c)
          }
        }
        const mergedSubs: Record<string, string[]> = {
          ...(currentMeta.subcategories ?? {}),
        }
        for (const [parent, subs] of Object.entries(plan.sampleSubcategories)) {
          if (!catSet.has(parent)) continue
          const existing = [...(mergedSubs[parent] ?? [])]
          const subSet = new Set(existing)
          for (const s of subs) {
            if (!subSet.has(s)) {
              subSet.add(s)
              existing.push(s)
            }
          }
          if (existing.length > 0) mergedSubs[parent] = existing
        }

        const sampleByPath = new Map(
          currentMeta.samples.map((s) => [s.path, s]),
        )
        const changes: Array<{
          path: string
          patch: { category: string; subcategory?: string }
        }> = []
        for (const a of plan.sampleAssignments) {
          const sample = sampleByPath.get(a.path)
          if (!sample || sample.category !== '') continue
          const subAllowed =
            a.subcategory && mergedSubs[a.category]?.includes(a.subcategory)
              ? a.subcategory
              : undefined
          changes.push({
            path: a.path,
            patch: {
              category: a.category,
              ...(subAllowed ? { subcategory: subAllowed } : {}),
            },
          })
        }

        const catsChanged =
          mergedCats.length !== currentMeta.categories.length ||
          Object.keys(mergedSubs).some(
            (k) =>
              (mergedSubs[k]?.length ?? 0) !==
              (currentMeta.subcategories?.[k]?.length ?? 0),
          )
        if (catsChanged || changes.length > 0) {
          await cli(root, 'meta-apply', stats, {
            prior: inspected,
            mutation: {
              operation_id: randomUUID(),
              base_revision: currentMeta.revision,
              fingerprint: inspected.state.fingerprint,
              changes,
              categories: mergedCats,
              ...(Object.keys(mergedSubs).length > 0
                ? { subcategories: mergedSubs }
                : {}),
            },
          })
          await run(process.env.FRAMEBASE_PYTHON || 'python3', [
            '-I',
            '-B',
            '-X',
            'utf8',
            getSkillPath(),
            'build',
            root,
            '--json',
          ])
        }
      }
    }
  } catch (err) {
    // Roll back written/modified files on any error (binary-safe)
    for (const b of backups) {
      await atomicWriteFile(b.target, b.raw).catch(() => {})
    }
    for (const created of createdFiles) {
      await rm(created, { force: true }).catch(() => {})
    }
    if (err instanceof SyncError) throw err
    throw new SyncError(
      err instanceof Error ? err.message : '初始化工作区失败。',
      422,
    )
  }

  const id = await register(db, root)
  return synchronize(db, id, 'open', undefined, undefined, query)
}

export async function buildTemplateInitPlan(
  root: string,
): Promise<NormalizedWorkspaceInitPlan> {
  const summary = await inspectWorkspaceDirectory(root)
  const archives = await readExistingProjectArchives(root)
  const scanRoots = [...new Set([...STANDARD_DIRS, ...summary.existingDirs])]
    .filter((d) => isValidRelativePosixPath(d))
  const rawProject = {
    schema_version: 1,
    title: summary.folder,
    references: [],
    tasks: [],
    retained: [],
    scan_roots: scanRoots,
    ...(archives.length > 0 ? { archives } : {}),
  }
  return sanitizeAndValidateWorkspaceInitPlan(
    root,
    {
      summary: `使用基础模板初始化「${summary.folder}」，保留所有现有文件并将目录纳入扫描范围。`,
      project: rawProject,
      notes:
        summary.imageCount > 0
          ? [`检测到 ${summary.imageCount} 张图片，初始化后将原地纳入未登记样本。`]
          : [],
    },
    summary,
  )
}
