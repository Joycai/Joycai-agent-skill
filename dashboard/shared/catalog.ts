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
export type CatalogPage = {
  offset: number
  total: number
  samples: Sample[]
  inventory: (Media & { path: string })[]
}
