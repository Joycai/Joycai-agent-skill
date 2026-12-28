import { states } from '../../../shared/library.ts'
import { requireValid, validText } from './ref-table.ts'
import type { RefTable, ToolDefinition, ToolSessionContext } from './types.ts'

export function createCatalogTools(
  refs: RefTable,
  notes: boolean,
  context: ToolSessionContext,
  setMatches: (ids: string[]) => void,
  hasMatches: () => boolean,
): { summary: Record<string, number>; tools: ToolDefinition[] } {
  const { scope, activeSamples, refFor, sample, idSchema } = refs

  const summary: Record<string, number> = {
    total: scope.length,
    uncategorized: scope.filter((s) => !s.category).length,
    ...Object.fromEntries(
      states.map((value) => [
        value,
        scope.filter((s) => s.decision === value).length,
      ]),
    ),
  }

  function read(key: number) {
    const s = sample(key)
    return {
      id: key,
      title: s.title.slice(0, 200),
      category: s.category,
      ...(s.subcategory ? { subcategory: s.subcategory } : {}),
      decision: s.decision,
      ...(notes ? { note: s.note.slice(0, 1000) } : {}),
    }
  }

  const tools: ToolDefinition[] = [
    {
      name: 'summarize',
      kind: 'read',
      description: '统计本次范围内的采用和未分类数量。',
      properties: {},
      execute: () => summary,
    },
    {
      name: 'list_samples',
      kind: 'read',
      description: '列出本次范围内所有样本，id 是本次序号。',
      properties: {},
      execute: () => scope.map((_, i) => read(i + 1)),
    },
    {
      name: 'get_sample',
      kind: 'read',
      description: '查询一条样本。',
      properties: { id: idSchema },
      execute: (args) => read(args.id as number),
    },
    {
      name: 'list_categories',
      kind: 'read',
      description: '列出整个项目的所有分类、二级分类及样本数量（包含空分类）。',
      properties: {},
      execute: () => {
        const catCounts = new Map<string, number>()
        const subCounts = new Map<string, Map<string, number>>()
        let uncategorized = 0
        for (const c of context.meta?.categories ?? []) {
          catCounts.set(c, 0)
          subCounts.set(c, new Map())
        }
        for (const [cat, subs] of Object.entries(
          context.meta?.subcategories ?? {},
        )) {
          if (!catCounts.has(cat)) catCounts.set(cat, 0)
          let sm = subCounts.get(cat)
          if (!sm) {
            sm = new Map()
            subCounts.set(cat, sm)
          }
          for (const sub of subs) sm.set(sub, 0)
        }
        for (const s of activeSamples) {
          if (!s.category) {
            uncategorized++
            continue
          }
          catCounts.set(s.category, (catCounts.get(s.category) ?? 0) + 1)
          let sm = subCounts.get(s.category)
          if (!sm) {
            sm = new Map()
            subCounts.set(s.category, sm)
          }
          if (s.subcategory) {
            sm.set(s.subcategory, (sm.get(s.subcategory) ?? 0) + 1)
          }
        }
        return {
          categories: Array.from(catCounts, ([name, count]) => ({
            name,
            count,
            subcategories: Array.from(
              subCounts.get(name) ?? new Map<string, number>(),
              ([subName, subCount]) => ({ name: subName, count: subCount }),
            ),
          })),
          uncategorized,
        }
      },
    },
    {
      name: 'search_samples',
      kind: 'read',
      description:
        '在全项目活跃样本中按标题、分类、二级分类、备注或采用状态检索。返回会话内 ref_id（当前范围内为数字字符串，范围外为 p1..pM）。',
      properties: {
        query: { type: 'string', maxLength: 200 },
        category: { type: 'string', maxLength: 64 },
        subcategory: { type: 'string', maxLength: 64 },
        decision: { type: 'string', enum: states },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
      },
      required: [],
      execute(args) {
        const q =
          args.query === undefined
            ? ''
            : (requireValid(validText(args.query, 200)),
              args.query.trim().toLowerCase())
        const cat =
          args.category === undefined
            ? undefined
            : (requireValid(validText(args.category, 64)), args.category.trim())
        const sub =
          args.subcategory === undefined
            ? undefined
            : (requireValid(validText(args.subcategory, 64)),
              args.subcategory.trim())
        const decision =
          args.decision === undefined
            ? undefined
            : (requireValid(states.some((s) => s === args.decision)),
              args.decision)
        const limit =
          args.limit === undefined
            ? 20
            : (requireValid(
                typeof args.limit === 'number' &&
                  Number.isInteger(args.limit) &&
                  args.limit >= 1 &&
                  args.limit <= 50,
              ),
              args.limit)
        const out = []
        for (const s of activeSamples) {
          if (cat !== undefined && s.category !== cat) continue
          if (sub !== undefined && (s.subcategory ?? '') !== sub) continue
          if (decision !== undefined && s.decision !== decision) continue
          if (q) {
            const hay = [
              s.title,
              s.category,
              s.subcategory ?? '',
              notes ? s.note : '',
            ]
              .join('\n')
              .toLowerCase()
            if (!hay.includes(q)) continue
          }
          const ref = refFor(s)
          out.push({
            ref_id: ref.ref_id,
            in_scope: ref.in_scope,
            title: s.title.slice(0, 200),
            category: s.category,
            subcategory: s.subcategory ?? '',
            decision: s.decision,
            has_image: Boolean(s.content_sha256),
          })
          if (out.length >= limit) break
        }
        return out
      },
    },
    {
      name: 'select_samples',
      kind: 'propose',
      description:
        '返回筛选结果供用户选中，不修改样本。一次提交全部匹配序号，无匹配时传空数组。',
      properties: {
        ids: {
          type: 'array',
          items: idSchema,
          maxItems: Math.max(0, scope.length),
          uniqueItems: true,
        },
      },
      execute({ ids }) {
        requireValid(
          !hasMatches() &&
            Array.isArray(ids) &&
            ids.length <= scope.length &&
            new Set(ids).size === ids.length,
        )
        const matched = (ids as number[]).map((key) => {
          const { sample_id } = sample(key)
          requireValid(sample_id)
          return sample_id
        })
        setMatches(matched)
        return { status: 'preview_only', count: matched.length }
      },
    },
  ]

  return { summary, tools }
}
