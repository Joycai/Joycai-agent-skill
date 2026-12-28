import type { Meta, Sample } from '../../shared/library.ts'

export type ContextFragment = {
  id: string
  content: string
}

export type AgentContextInput = {
  projectId: string
  meta?: Meta
  scope: Sample[]
  mode: 'remote' | 'local'
}

export type ContextProvider = {
  id: string
  provide: (ctx: AgentContextInput) => Promise<ContextFragment[]> | ContextFragment[]
}

export const defaultProjectContextProvider: ContextProvider = {
  id: 'project-overview',
  provide(ctx) {
    const categories = ctx.meta?.categories ?? []
    if (!categories.length) return []
    const subs = ctx.meta?.subcategories ?? {}
    const lines = categories.map((cat) => {
      const list = subs[cat]
      return list?.length ? `${cat}（${list.join('、')}）` : cat
    })
    return [
      {
        id: 'categories',
        content: `现有分类结构：${lines.join('；')}。`,
      },
    ]
  },
}

export async function collectContext(
  providers: readonly ContextProvider[],
  ctx: AgentContextInput,
): Promise<ContextFragment[]> {
  const fragments: ContextFragment[] = []
  for (const provider of providers) {
    const out = await provider.provide(ctx)
    for (const frag of out) {
      if (frag.content.trim()) fragments.push(frag)
    }
  }
  return fragments
}
