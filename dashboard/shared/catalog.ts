import type { Media, Sample, Status } from './library.ts'

export const pageSize = 64
export type CatalogQuery = {
  search: string
  category: string | null
  subcategory: string | null
  decision: Status | null
  sort: 'default' | 'reverse' | 'name' | 'category'
}
export const defaultQuery: CatalogQuery = {
  search: '',
  category: null,
  subcategory: null,
  decision: null,
  sort: 'default',
}
export function pickCatalogQuery(query: CatalogQuery): CatalogQuery {
  return {
    search: query.search,
    category: query.category,
    subcategory: query.subcategory ?? null,
    decision: query.decision,
    sort: query.sort,
  }
}
export function sameCatalogQuery(a: CatalogQuery, b: CatalogQuery): boolean {
  return (
    a.search === b.search &&
    a.category === b.category &&
    (a.subcategory ?? null) === (b.subcategory ?? null) &&
    a.decision === b.decision &&
    a.sort === b.sort
  )
}
export type CatalogRow = {
  sample: Sample
  code?: string
  source: string
  model?: string
  available: boolean
}
export type CatalogCounts = {
  total: number
  byCategory: [string, number][]
  bySubcategory?: Record<string, [string, number][]>
  byDecision: Record<Status, number>
}
export type CatalogScope = {
  query: CatalogQuery
  paths?: string[]
  count: number
}
export function sampleImageUrl(
  project: string,
  sample: string,
  version: string,
): string {
  return (
    '/api/projects?' +
    new URLSearchParams({ project, sample, v: version })
  )
}

export type CatalogPage = {
  offset: number
  total: number
  samples: Sample[]
  inventory: (Media & { path: string })[]
}
