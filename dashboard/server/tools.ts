import { states, type Sample, type Patch, type Change } from '../app/library.ts'
import type { Deletion } from '../app/agent'
import { SyncError } from './sync.ts'

type Args = Record<string, unknown>
type Field = keyof Patch
type Tool = {
  description: string
  properties: Args
  execute: (args: Args) => unknown
}
function requireValid(ok: unknown): asserts ok {
  if (!ok) throw new SyncError('助手返回了越界目标或无效工具参数，未生成提案。')
}

// Only ordinals scoped to this run cross the provider boundary. Never spread a
// project object into the model context, even if a future Skill adds fields.
export function toolRegistry(scope: Sample[], notes: boolean) {
  const changes = new Map<number, Patch>()
  const deletions = new Map<number, string>()
  let matches: string[] | undefined
  const id = { type: 'integer', minimum: 1, maximum: scope.length }
  const summary = {
    total: scope.length,
    uncategorized: scope.filter((s) => !s.category).length,
    ...Object.fromEntries(
      states.map((value) => [
        value,
        scope.filter((s) => s.decision === value).length,
      ]),
    ),
  }
  function sample(key: unknown) {
    requireValid(
      typeof key === 'number' &&
        Number.isInteger(key) &&
        key >= 1 &&
        key <= scope.length,
    )
    return scope[key - 1]
  }
  function read(key: number) {
    const s = sample(key)
    return {
      id: key,
      title: s.title.slice(0, 200),
      category: s.category,
      decision: s.decision,
      ...(notes ? { note: s.note.slice(0, 1000) } : {}),
    }
  }
  function propose(field: Field, description: string, schema: Args): Tool {
    return {
      description,
      properties: {
        ids: {
          type: 'array',
          items: id,
          minItems: 1,
          maxItems: scope.length,
          uniqueItems: true,
        },
        value: { type: 'string', ...schema },
      },
      execute({ ids, value }) {
        requireValid(
          Array.isArray(ids) &&
            ids.length >= 1 &&
            ids.length <= scope.length &&
            new Set(ids).size === ids.length,
        )
        requireValid(
          typeof value === 'string' &&
            !/[\x00-\x08\x0B\x0C\x0E-\x1F\u202a-\u202e\u2066-\u2069]/u.test(
              value,
            ) &&
            value.isWellFormed(),
        )
        if (field === 'decision') requireValid(states.some((s) => s === value))
        if (field === 'category')
          requireValid(
            value.trim() === value &&
              value !== '未分类' &&
              value.length <= 64 &&
              !/[\t\r\n]/.test(value),
          )
        if (field === 'note') requireValid(value.length <= 1000)
        for (const key of ids) {
          const original = sample(key)
          const patch = changes.get(key) ?? {}
          requireValid(!(field in patch) || patch[field] === value)
          if (original[field] !== value)
            changes.set(key, { ...patch, [field]: value })
        }
        return { status: 'preview_only', targets: ids.length }
      },
    }
  }
  const registry = new Map<string, Tool>([
    [
      'summarize',
      {
        description: '统计本次范围内的采用和未分类数量。',
        properties: {},
        execute: () => summary,
      },
    ],
    [
      'list_samples',
      {
        description: '列出本次范围内所有样本，id 是本次序号。',
        properties: {},
        execute: () => scope.map((_, i) => read(i + 1)),
      },
    ],
    [
      'get_sample',
      {
        description: '查询一条样本。',
        properties: { id },
        execute: (args) => read(args.id as number),
      },
    ],
    [
      'select_samples',
      {
        description:
          '返回筛选结果供用户选中，不修改样本。一次提交全部匹配序号，无匹配时传空数组。',
        properties: {
          ids: {
            type: 'array',
            items: id,
            maxItems: scope.length,
            uniqueItems: true,
          },
        },
        execute({ ids }) {
          requireValid(
            matches === undefined &&
              Array.isArray(ids) &&
              ids.length <= scope.length &&
              new Set(ids).size === ids.length,
          )
          matches = ids.map((key) => {
            const { sample_id } = sample(key)
            requireValid(sample_id)
            return sample_id
          })
          return { status: 'preview_only', count: matches.length }
        },
      },
    ],
    [
      'propose_category',
      propose(
        'category',
        '为指定样本提议分类，可新建，空字符串表示移除分类。',
        { maxLength: 64 },
      ),
    ],
    [
      'propose_decision',
      propose('decision', '为指定样本提议采用状态。', { enum: states }),
    ],
    [
      'propose_note',
      propose('note', '提议替换指定样本的备注，空字符串表示清空。', {
        maxLength: 1000,
      }),
    ],
    [
      'propose_delete',
      {
        description:
          '当用户明确要求删除图片时，提议永久删除指定样本文件（仅预览，需用户在界面确认后才会执行磁盘删除并写入审计日志）。',
        properties: {
          ids: {
            type: 'array',
            items: id,
            minItems: 1,
            maxItems: scope.length,
            uniqueItems: true,
          },
          reason: { type: 'string', minLength: 1, maxLength: 200 },
        },
        execute({ ids, reason }) {
          requireValid(
            Array.isArray(ids) &&
              ids.length >= 1 &&
              ids.length <= scope.length &&
              new Set(ids).size === ids.length,
          )
          requireValid(
            typeof reason === 'string' &&
              reason.trim().length >= 1 &&
              reason.trim().length <= 200 &&
              !/[\x00-\x08\x0B\x0C\x0E-\x1F\u202a-\u202e\u2066-\u2069]/u.test(
                reason,
              ) &&
              reason.isWellFormed(),
          )
          for (const key of ids) {
            sample(key)
            deletions.set(key, reason.trim())
          }
          return { status: 'preview_only', delete_targets: ids.length }
        },
      },
    ],
  ])
  return {
    summary,
    definitions: Array.from(registry, ([name, t]) => ({
      type: 'function',
      function: {
        name,
        description: t.description,
        parameters: {
          type: 'object',
          properties: t.properties,
          required: Object.keys(t.properties),
          additionalProperties: false,
        },
      },
    })),
    execute(name: string, raw: string) {
      const tool = registry.get(name)
      requireValid(tool)
      let args
      try {
        args = JSON.parse(raw)
      } catch {
        throw new SyncError('工具参数不完整，未生成提案。')
      }
      requireValid(
        args &&
          typeof args === 'object' &&
          !Array.isArray(args) &&
          Object.keys(args).length === Object.keys(tool.properties).length &&
          Object.keys(args).every((k) => Object.hasOwn(tool.properties, k)),
      )
      return JSON.stringify(tool.execute(args))
    },
    matches: () => matches,
    changes: (): Change[] =>
      Array.from(changes, ([key, patch]) => ({
        path: sample(key).path,
        patch,
      })),
    deletions: (): Deletion[] =>
      Array.from(deletions, ([key, reason]) => ({
        path: sample(key).path,
        reason,
      })),
  }
}
