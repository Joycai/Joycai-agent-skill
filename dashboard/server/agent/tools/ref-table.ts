import type { Sample } from '../../../shared/library.ts'
import { SyncError } from '../../core/errors.ts'
import type { RefTable } from './types.ts'

const CONTROL_CHARS =
  /[\x00-\x08\x0B\x0C\x0E-\x1F\u202a-\u202e\u2066-\u2069]/u
const IMAGE_EXT = /\.(?:png|jpe?g|webp|gif)$/i

export function requireValid(ok: unknown): asserts ok {
  if (!ok) throw new SyncError('助手返回了越界目标或无效工具参数，未生成提案。')
}

export function validText(value: unknown, maxLen: number): value is string {
  return (
    typeof value === 'string' &&
    value.length <= maxLen &&
    !CONTROL_CHARS.test(value) &&
    value.isWellFormed()
  )
}

export function validCategoryName(value: unknown): value is string {
  return (
    validText(value, 64) &&
    value.trim() === value &&
    value !== '未分类' &&
    !/[\t\r\n]/.test(value)
  )
}

export function validFilename(value: unknown): value is string {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim())
    return false
  if (value.length > 180 || CONTROL_CHARS.test(value) || !value.isWellFormed())
    return false
  if (value === '.' || value === '..' || /[/\\:\0]/.test(value)) return false
  return IMAGE_EXT.test(value)
}

// Only ordinals scoped to this run (or session-local p1..pM refs from
// search_samples) cross the provider boundary. Never spread raw project
// paths or sample_id UUIDs into the model context.
export function createRefTable(
  scope: Sample[],
  activeSamples: Sample[],
): RefTable {
  const scopeBySampleId = new Map<string, number>()
  scope.forEach((s, i) => {
    if (s.sample_id) scopeBySampleId.set(s.sample_id, i + 1)
  })
  const projectRefs = new Map<string, Sample>()
  const bySampleId = new Map<string, string>()

  function refFor(s: Sample): { ref_id: string; in_scope: boolean } {
    if (s.sample_id && scopeBySampleId.has(s.sample_id)) {
      return { ref_id: String(scopeBySampleId.get(s.sample_id)!), in_scope: true }
    }
    const key = s.sample_id || s.path
    let ref = bySampleId.get(key)
    if (!ref) {
      ref = 'p' + (projectRefs.size + 1)
      projectRefs.set(ref, s)
      bySampleId.set(key, ref)
    }
    return { ref_id: ref, in_scope: false }
  }

  function resolveRef(ref: unknown): Sample {
    if (typeof ref === 'number') {
      requireValid(Number.isInteger(ref) && ref >= 1 && ref <= scope.length)
      return scope[ref - 1]
    }
    if (typeof ref === 'string') {
      if (/^[1-9]\d*$/.test(ref)) {
        const n = Number(ref)
        requireValid(n >= 1 && n <= scope.length)
        return scope[n - 1]
      }
      if (/^p[1-9]\d*$/.test(ref)) {
        const found = projectRefs.get(ref)
        requireValid(found)
        return found
      }
    }
    throw new SyncError('助手返回了越界目标或无效工具参数，未生成提案。')
  }

  function sample(key: unknown): Sample {
    requireValid(
      typeof key === 'number' &&
        Number.isInteger(key) &&
        key >= 1 &&
        key <= scope.length,
    )
    return scope[key - 1]
  }

  function validateIds(ids: unknown): asserts ids is number[] {
    requireValid(
      scope.length >= 1 &&
        Array.isArray(ids) &&
        ids.length >= 1 &&
        ids.length <= scope.length &&
        new Set(ids).size === ids.length,
    )
  }

  const idSchema = {
    type: 'integer',
    minimum: 1,
    maximum: Math.max(1, scope.length),
  }
  const refIdSchema = {
    anyOf: [
      { type: 'integer', minimum: 1, maximum: Math.max(1, scope.length) },
      { type: 'string', pattern: '^(?:[1-9]\\d*|p[1-9]\\d*)$' },
    ],
  }
  const idsSchema = {
    type: 'array',
    items: idSchema,
    minItems: 1,
    maxItems: Math.max(1, scope.length),
    uniqueItems: true,
  }

  return {
    scope,
    activeSamples,
    refFor,
    resolveRef,
    sample,
    validateIds,
    idSchema,
    refIdSchema,
    idsSchema,
  }
}
