import { useCallback, useEffect, useMemo, useReducer, useState } from 'react'
import {
  defaultQuery,
  pageSize,
  pickCatalogQuery,
  sameCatalogQuery,
  type CatalogPage,
  type CatalogQuery,
} from '../shared/catalog'
import type { MediaMap, Sample } from '../shared/library'
import { live, type Snapshot } from './sync'

const maxPages = 8
const pageStart = (index: number) => Math.floor(index / pageSize) * pageSize

// The strip can scroll independently of the review frame. Keep its current
// image pinned, even when the user jumps all the way to the other end.
function pageOffsets(start: number, end: number, pinned?: number) {
  const offsets = new Set<number>()
  for (let offset = pageStart(start); offset < end; offset += pageSize)
    offsets.add(offset)
  if (pinned !== undefined) offsets.add(pageStart(pinned))
  return [...offsets].join(',')
}

type Pages = Map<number, CatalogPage>
function project(pages: Pages) {
  const total = pages.values().next().value?.total ?? 0
  // Sparse slots preserve the global scroll geometry. Only loaded pages
  // allocate Sample objects or hold image URLs.
  const items = new Array<Sample | undefined>(total)
  const media: MediaMap = new Map()
  for (const page of pages.values()) {
    page.samples.forEach((s, n) => {
      items[page.offset + n] = s
    })
    for (const item of page.inventory) media.set(item.path, item)
  }
  return { items, media }
}

export function useCatalog(snapshot: Snapshot | null, query: CatalogQuery) {
  const id = snapshot?.id
  const known = snapshot?.fingerprint
  const offline = !!snapshot?.offline
  const { search, category, subcategory, decision, sort } = query
  const original = snapshot?.query ?? defaultQuery
  const normalizedQuery = pickCatalogQuery({
    search,
    category,
    subcategory,
    decision,
    sort,
  })
  const seed = sameCatalogQuery(original, normalizedQuery)
    ? snapshot?.page
    : undefined
  // Publishing the static file updates build status without invalidating
  // this identity or the in-flight page requests.
  const source = useMemo(
    () => ({
      params: {
        id,
        known,
        query: pickCatalogQuery({
          search,
          category,
          subcategory,
          decision,
          sort,
        }),
        offline,
      },
      initial: new Map<number, CatalogPage>(seed ? [[seed.offset, seed]] : []),
    }),
    [id, known, search, category, subcategory, decision, sort, offline, seed],
  )
  const [viewport, setViewport] = useState<{
    source: typeof source
    offsets: string
  }>()
  const [cache, setCache] = useState<{ source: typeof source; pages: Pages }>()
  const [failure, setFailure] = useState<{
    source: typeof source
    offsets: string
    message: string
  }>()
  const [attempt, retry] = useReducer((n: number) => n + 1, 0)
  const loadRange = useCallback(
    (start: number, end: number, pinned?: number) => {
      const offsets = pageOffsets(start, end, pinned)
      setViewport((last) =>
        last?.source === source && last.offsets === offsets
          ? last
          : { source, offsets },
      )
    },
    [source],
  )
  const offsets =
    viewport?.source === source ? viewport.offsets : String(seed?.offset ?? 0)
  const pages = cache?.source === source ? cache.pages : source.initial

  useEffect(() => {
    setFailure(undefined)
    if (!id || !offsets) return
    const wanted = offsets.split(',').map(Number)
    const missing = wanted.filter((offset) => !pages.has(offset))
    if (!missing.length) return

    const controller = new AbortController()
    const { signal } = controller
    async function fetchPage(offset: number) {
      const page = await live<CatalogPage>(
        'page',
        {
          ...source.params,
          offset,
          limit: pageSize,
        },
        signal,
      )
      const total = pages.values().next().value?.total
      if (
        page.offset !== offset ||
        !Number.isSafeInteger(page.total) ||
        page.total < 0 ||
        (total !== undefined && page.total !== total) ||
        page.samples.length !== Math.min(pageSize, page.total - offset) ||
        page.inventory.length !== page.samples.length
      )
        throw Error('分页结果已变化，请重新同步。')
      return page
    }
    let inFlight = false
    const timer = setTimeout(
      async () => {
        inFlight = true
        try {
          const loaded = await Promise.all(missing.map(fetchPage))
          if (signal.aborted) return
          const next = new Map(pages)
          for (const page of loaded) next.set(page.offset, page)
          // Evict oldest pages first, retaining all visible or pinned pages.
          for (const offset of next.keys()) {
            if (next.size <= maxPages) break
            if (!wanted.includes(offset)) next.delete(offset)
          }
          setCache({ source, pages: next })
        } catch (error) {
          if (!signal.aborted)
            setFailure({
              source,
              offsets,
              message:
                error instanceof Error
                  ? error.message
                  : '样本读取失败，请重试。',
            })
        } finally {
          inFlight = false
        }
      },
      !pages.size && search ? 120 : 0,
    )
    return () => {
      clearTimeout(timer)
      if (inFlight) controller.abort()
    }
  }, [id, source, pages, offsets, search, attempt])

  const error =
    failure?.source === source && failure.offsets === offsets
      ? failure.message
      : ''
  const projection = useMemo(() => project(pages), [pages])
  return {
    ...projection,
    loadRange,
    loading: !!snapshot && !pages.size && !error,
    error,
    retry,
  }
}
