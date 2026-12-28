export const PROTOCOLS = ['chat-completions', 'responses', 'gemini'] as const
export type Protocol = (typeof PROTOCOLS)[number]

export const PROTOCOL_LABELS: Record<Protocol, string> = {
  'chat-completions': 'Chat Completions',
  responses: 'Responses',
  gemini: 'Gemini',
}

export const DEFAULT_PATHS: Record<Protocol, string> = {
  'chat-completions': '/v1/chat/completions',
  responses: '/v1/responses',
  gemini: '/v1beta/models/{model}:streamGenerateContent',
}

export const EFFORT_LEVELS = [
  'none',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const
export type ReasoningEffort = (typeof EFFORT_LEVELS)[number]

export const CONTEXT_STOPS = [
  65536, 131072, 262144, 393280, 524288, 1048576, 2097152,
] as const
export const OUTPUT_STOPS = [
  4096, 8192, 16384, 32768, 65536, 131072, 262144,
] as const

export function formatTokenCount(n: number): string {
  if (n >= 1048576) {
    const m = n / 1048576
    return Number.isInteger(m) ? `${m}M` : `${m.toFixed(1)}M`
  }
  if (n === 393280) return '384K'
  if (n >= 1024) {
    const k = n / 1024
    return Number.isInteger(k) ? `${k}K` : `${Math.round(k)}K`
  }
  return String(n)
}

export function nearestStopIndex(
  stops: readonly number[],
  value: number,
): number {
  let best = 0
  let diff = Math.abs(stops[0] - value)
  for (let i = 1; i < stops.length; i++) {
    const next = Math.abs(stops[i] - value)
    if (next < diff) {
      diff = next
      best = i
    }
  }
  return best
}

export type ModelPreset = {
  id: string
  label: string
  match: RegExp
  protocol: Protocol
  reasoningEfforts: ReasoningEffort[]
  defaultEffort: ReasoningEffort
  supportsVision: boolean
  contextWindow: number
  maxTokens: number
}

export const MODEL_PRESETS: readonly ModelPreset[] = [
  {
    id: 'gpt-6-pro',
    label: 'GPT-6 Pro',
    match: /^gpt-6(?:[.-]\d+)?-pro\b/i,
    protocol: 'responses',
    reasoningEfforts: ['medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'high',
    supportsVision: true,
    contextWindow: 1048576,
    maxTokens: 131072,
  },
  {
    id: 'gpt-6',
    label: 'GPT-6',
    match: /^gpt-6(?:[.-](?!mini|nano|pro)\w+)*$/i,
    protocol: 'responses',
    reasoningEfforts: ['none', 'low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'medium',
    supportsVision: true,
    contextWindow: 524288,
    maxTokens: 131072,
  },
  {
    id: 'gpt-6-mini',
    label: 'GPT-6 Mini',
    match: /^gpt-6(?:[.-]\d+)?-(?:mini|nano)\b/i,
    protocol: 'responses',
    reasoningEfforts: ['none', 'low', 'medium', 'high'],
    defaultEffort: 'low',
    supportsVision: true,
    contextWindow: 393280,
    maxTokens: 65536,
  },
  {
    id: 'gemini-4-ultra',
    label: 'Gemini 4 Ultra',
    match: /^gemini-4(?:[.-]\d+)?-ultra\b/i,
    protocol: 'gemini',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'high',
    supportsVision: true,
    contextWindow: 2097152,
    maxTokens: 131072,
  },
  {
    id: 'gemini-4-pro',
    label: 'Gemini 4 Pro',
    match: /^gemini-4(?:[.-]\d+)?-pro\b/i,
    protocol: 'gemini',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'medium',
    supportsVision: true,
    contextWindow: 1048576,
    maxTokens: 65536,
  },
  {
    id: 'gemini-4-flash',
    label: 'Gemini 4 Flash',
    match: /^gemini-4(?:[.-]\d+)?-flash\b/i,
    protocol: 'gemini',
    reasoningEfforts: ['none', 'low', 'medium', 'high'],
    defaultEffort: 'low',
    supportsVision: true,
    contextWindow: 1048576,
    maxTokens: 65536,
  },
  {
    id: 'claude-opus-5',
    label: 'Claude Opus 5',
    match: /^(?:anthropic\/)?claude-opus-5\b/i,
    protocol: 'chat-completions',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'high',
    supportsVision: true,
    contextWindow: 1048576,
    maxTokens: 131072,
  },
  {
    id: 'claude-sonnet-5',
    label: 'Claude Sonnet 5',
    match: /^(?:anthropic\/)?claude-sonnet-5\b/i,
    protocol: 'chat-completions',
    reasoningEfforts: ['none', 'low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'medium',
    supportsVision: true,
    contextWindow: 524288,
    maxTokens: 65536,
  },
]

const FALLBACK_PRESETS: readonly ModelPreset[] = [
  {
    id: 'gpt-5-family',
    label: 'GPT-5 / o3 / o4',
    match: /^(?:gpt-5|o3|o4)\b/i,
    protocol: 'responses',
    reasoningEfforts: ['none', 'low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'medium',
    supportsVision: true,
    contextWindow: 393280,
    maxTokens: 131072,
  },
  {
    id: 'gemini-3-family',
    label: 'Gemini 2.5 / 3',
    match: /^gemini-(?:2\.5|3)\b/i,
    protocol: 'gemini',
    reasoningEfforts: ['none', 'low', 'medium', 'high'],
    defaultEffort: 'medium',
    supportsVision: true,
    contextWindow: 1048576,
    maxTokens: 65536,
  },
  {
    id: 'claude-4-family',
    label: 'Claude 4',
    match: /^(?:anthropic\/)?claude-(?:opus|sonnet|haiku)-4\b/i,
    protocol: 'chat-completions',
    reasoningEfforts: ['none', 'low', 'medium', 'high'],
    defaultEffort: 'medium',
    supportsVision: true,
    contextWindow: 262144,
    maxTokens: 65536,
  },
]

export function matchModelPreset(modelId: string): ModelPreset | undefined {
  const id = modelId.trim()
  if (!id) return undefined
  for (const preset of MODEL_PRESETS) if (preset.match.test(id)) return preset
  for (const preset of FALLBACK_PRESETS) if (preset.match.test(id)) return preset
  return undefined
}

export function resolveProtocolEndpoint(
  provider: {
    baseUrl?: string
    endpoint?: string
    chatPath?: string
    responsesPath?: string
    geminiPath?: string
  },
  protocol: Protocol = 'chat-completions',
  model?: string,
): string {
  const rawBase = (provider.baseUrl || '').trim()
  let base = rawBase.replace(/\/+$/, '')
  if (!base && provider.endpoint) {
    try {
      const parsed = new URL(provider.endpoint)
      if (protocol === 'chat-completions' && !provider.chatPath)
        return parsed.href
      base = parsed.origin
    } catch {
      return provider.endpoint
    }
  }
  if (!base) return ''
  const customPath =
    protocol === 'chat-completions'
      ? provider.chatPath
      : protocol === 'responses'
        ? provider.responsesPath
        : provider.geminiPath
  let path = (customPath?.trim() || DEFAULT_PATHS[protocol]).trim()
  if (!path.startsWith('/')) path = '/' + path
  if (protocol === 'gemini' && path.includes('{model}')) {
    const cleanModel = (model?.trim() || '{model}').replace(/^models\//, '')
    path = path.replace(
      /\{model\}/g,
      cleanModel === '{model}' ? '{model}' : encodeURIComponent(cleanModel),
    )
  }
  return base + path
}
