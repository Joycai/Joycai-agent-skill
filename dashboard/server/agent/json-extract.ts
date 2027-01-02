/**
 * Extract the first JSON object from an LLM reply that may include markdown
 * code fences or brief surrounding commentary.
 */
export function extractJsonObject<T = Record<string, unknown>>(
  raw: string,
): T | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim()
  for (const candidate of [trimmed, unfenced]) {
    try {
      const parsed: unknown = JSON.parse(candidate)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as T
      }
    } catch {
      // try bounded brace slice below
    }
  }
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
  if (fenceMatch?.[1]) {
    try {
      const parsed: unknown = JSON.parse(fenceMatch[1].trim())
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as T
      }
    } catch {
      // fall through
    }
  }
  const start = unfenced.indexOf('{')
  const end = unfenced.lastIndexOf('}')
  if (start !== -1 && end > start) {
    try {
      const parsed: unknown = JSON.parse(unfenced.slice(start, end + 1))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as T
      }
    } catch {
      return null
    }
  }
  return null
}
