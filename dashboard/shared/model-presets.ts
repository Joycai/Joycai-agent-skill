export const MODEL_CATEGORIES = ['llm', 'image'] as const
export type ModelCategory = (typeof MODEL_CATEGORIES)[number]

export const LLM_PROTOCOLS = [
  'chat-completions',
  'responses',
  'gemini',
  'anthropic-messages',
] as const
export type LlmProtocol = (typeof LLM_PROTOCOLS)[number]

export const IMAGE_PROTOCOLS = ['openai-images', 'gemini-image'] as const
export type ImageProtocol = (typeof IMAGE_PROTOCOLS)[number]

export const PROTOCOLS = [...LLM_PROTOCOLS, ...IMAGE_PROTOCOLS] as const
export type Protocol = (typeof PROTOCOLS)[number]

export const PROTOCOL_LABELS: Record<Protocol, string> = {
  'chat-completions': 'Chat Completions',
  responses: 'Responses',
  gemini: 'Gemini',
  'anthropic-messages': 'Claude Messages',
  'openai-images': 'OpenAI Images',
  'gemini-image': 'Gemini 生图',
}

export const DEFAULT_PATHS: Record<Protocol, string> = {
  'chat-completions': '/v1/chat/completions',
  responses: '/v1/responses',
  gemini: '/v1beta/models/{model}:generateContent',
  'anthropic-messages': '/v1/messages',
  'openai-images': '/v1/images/generations',
  'gemini-image': '/v1beta/models/{model}:generateContent',
}

export const IMAGE_ASPECT_RATIOS = [
  '',
  '1:1',
  '3:4',
  '4:3',
  '16:9',
  '9:16',
  '2:3',
  '3:2',
  '21:9',
  '1:4',
  '4:1',
  '1:8',
  '8:1',
] as const
export type ImageAspectRatio = (typeof IMAGE_ASPECT_RATIOS)[number]

export const IMAGE_QUALITIES = [
  '',
  'auto',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const
export type ImageQuality = (typeof IMAGE_QUALITIES)[number]

export const IMAGE_RESOLUTIONS = [
  '',
  'auto',
  '0.5K',
  '1K',
  '2K',
  '4K',
  '8K',
  '1024x1024',
  '1024x1536',
  '1536x1024',
  '1536x864',
  '864x1536',
  '2048x2048',
] as const
export type ImageResolution = (typeof IMAGE_RESOLUTIONS)[number]

export const IMAGE_FORMATS = ['', 'png', 'jpeg', 'webp'] as const
export type ImageFormat = (typeof IMAGE_FORMATS)[number]

export const IMAGE_BACKGROUNDS = [
  '',
  'auto',
  'opaque',
  'transparent',
] as const
export type ImageBackground = (typeof IMAGE_BACKGROUNDS)[number]

export function isImageProtocol(protocol: string): protocol is ImageProtocol {
  return (IMAGE_PROTOCOLS as readonly string[]).includes(protocol)
}

export function isLlmProtocol(protocol: string): protocol is LlmProtocol {
  return (LLM_PROTOCOLS as readonly string[]).includes(protocol)
}

export const EFFORT_LEVELS = [
  'none',
  'minimal',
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
  4096, 8192, 16384, 32768, 65536, 128000, 262144,
] as const

export function formatTokenCount(n: number): string {
  if (n === 1050000) return '1.05M'
  if (n === 1000000) return '1M'
  if (n >= 1048576) {
    const m = n / 1048576
    return Number.isInteger(m) ? `${m}M` : `${m.toFixed(1)}M`
  }
  if (n === 128000) return '128K'
  if (n === 64000) return '64K'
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
  category: ModelCategory
  protocol: Protocol
  streaming?: boolean
  supportsImageEdit?: boolean
  defaultAspectRatio?: ImageAspectRatio
  supportedQualities?: readonly Exclude<ImageQuality, ''>[]
  defaultImageQuality?: ImageQuality
  supportedResolutions?: readonly Exclude<ImageResolution, ''>[]
  defaultImageResolution?: ImageResolution
  supportedAspectRatios?: readonly ImageAspectRatio[]
  supportedFormats?: readonly Exclude<ImageFormat, ''>[]
  defaultImageFormat?: ImageFormat
  supportedBackgrounds?: readonly Exclude<ImageBackground, ''>[]
  defaultImageBackground?: ImageBackground
  reasoningEfforts: ReasoningEffort[]
  defaultEffort?: ReasoningEffort
  supportsVision: boolean
  contextWindow: number
  maxTokens: number
}

const OPENAI_IMAGE_QUALITIES_V25 = [
  'auto',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const
const OPENAI_IMAGE_RESOLUTIONS_V25 = [
  'auto',
  '1024x1024',
  '1024x1536',
  '1536x1024',
  '1536x864',
  '864x1536',
  '2048x2048',
] as const
const OPENAI_IMAGE_FORMATS = ['png', 'jpeg', 'webp'] as const
const OPENAI_IMAGE_BACKGROUNDS = ['auto', 'opaque', 'transparent'] as const
const GEMINI_IMAGE_FORMATS = ['png', 'jpeg', 'webp'] as const

export const MODEL_PRESETS: readonly ModelPreset[] = [
  // OpenAI GPT-6 (1.05M context, 128K max output, Responses API default)
  {
    id: 'gpt-6.3-astra',
    label: 'GPT-6.3 Astra',
    match: /^(?:openai\/)?gpt-6\.3-astra\b/i,
    category: 'llm',
    protocol: 'responses',
    streaming: true,
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'medium',
    supportsVision: true,
    contextWindow: 1050000,
    maxTokens: 128000,
  },
  {
    id: 'gpt-6.2-sol',
    label: 'GPT-6.2 Sol',
    match: /^(?:openai\/)?gpt-6\.2-sol\b/i,
    category: 'llm',
    protocol: 'responses',
    streaming: true,
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'medium',
    supportsVision: true,
    contextWindow: 1050000,
    maxTokens: 128000,
  },
  {
    id: 'gpt-6.1-terra',
    label: 'GPT-6.1 Terra',
    match: /^(?:openai\/)?gpt-6\.1-terra\b/i,
    category: 'llm',
    protocol: 'responses',
    streaming: true,
    reasoningEfforts: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'medium',
    supportsVision: true,
    contextWindow: 1050000,
    maxTokens: 128000,
  },
  {
    id: 'gpt-6-luna',
    label: 'GPT-6 Luna',
    match: /^(?:openai\/)?gpt-6-luna\b/i,
    category: 'llm',
    protocol: 'responses',
    streaming: true,
    reasoningEfforts: ['none', 'minimal', 'low', 'medium', 'high'],
    defaultEffort: 'medium',
    supportsVision: true,
    contextWindow: 1050000,
    maxTokens: 128000,
  },
  // Google Gemini 4 (1M unified context, 64K default sync output / up to 1M long decode)
  {
    id: 'gemini-4-carbon',
    label: 'Gemini 4 Carbon',
    match: /^(?:(?:google|models)\/)?gemini-4-carbon\b/i,
    category: 'llm',
    protocol: 'gemini',
    streaming: true,
    reasoningEfforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium',
    supportsVision: true,
    contextWindow: 1048576,
    maxTokens: 65536,
  },
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon',
    match: /^(?:(?:google|models)\/)?gemini-4-neon\b/i,
    category: 'llm',
    protocol: 'gemini',
    streaming: true,
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'high',
    supportsVision: true,
    contextWindow: 1048576,
    maxTokens: 65536,
  },
  {
    id: 'gemini-helium',
    label: 'Gemini Helium',
    match: /^(?:(?:google|models)\/)?gemini-(?:4-)?helium\b/i,
    category: 'llm',
    protocol: 'gemini',
    streaming: true,
    reasoningEfforts: ['minimal', 'low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'high',
    supportsVision: true,
    contextWindow: 1048576,
    maxTokens: 65536,
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    match: /^(?:(?:google|models)\/)?gemini-4-hydrogen\b/i,
    category: 'llm',
    protocol: 'gemini',
    streaming: true,
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'high',
    supportsVision: true,
    contextWindow: 1048576,
    maxTokens: 65536,
  },
  // Google Gemini 3 (1M input, 64K max output)
  {
    id: 'gemini-3.1-pro-preview',
    label: 'Gemini 3.1 Pro',
    match: /^(?:(?:google|models)\/)?gemini-3(?:\.1)?-pro\b(?!.*-image)/i,
    category: 'llm',
    protocol: 'gemini',
    streaming: true,
    reasoningEfforts: ['low', 'medium', 'high'],
    defaultEffort: 'high',
    supportsVision: true,
    contextWindow: 1048576,
    maxTokens: 65536,
  },
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash-Lite',
    match: /^(?:(?:google|models)\/)?gemini-3(?:\.\d+)?-flash-lite\b/i,
    category: 'llm',
    protocol: 'gemini',
    streaming: true,
    reasoningEfforts: ['minimal', 'low', 'medium', 'high'],
    defaultEffort: 'minimal',
    supportsVision: true,
    contextWindow: 1048576,
    maxTokens: 65536,
  },
  {
    id: 'gemini-3.8-flash',
    label: 'Gemini 3.8 Flash',
    match: /^(?:(?:google|models)\/)?gemini-3(?:\.\d+)?-flash\b(?!.*-image)(?!.*-lite)/i,
    category: 'llm',
    protocol: 'gemini',
    streaming: true,
    reasoningEfforts: ['minimal', 'low', 'medium', 'high'],
    defaultEffort: 'medium',
    supportsVision: true,
    contextWindow: 1048576,
    maxTokens: 65536,
  },
  // Anthropic Claude 5+ (1M context, 128K max output, adaptive thinking via output_config.effort)
  {
    id: 'claude-opus-5-6',
    label: 'Claude Opus 5.6',
    match: /^(?:anthropic\/)?claude-opus-[5-9](?:[-.]\d+)?\b/i,
    category: 'llm',
    protocol: 'anthropic-messages',
    streaming: true,
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'medium',
    supportsVision: true,
    contextWindow: 1000000,
    maxTokens: 128000,
  },
  {
    id: 'claude-sonnet-5-6',
    label: 'Claude Sonnet 5.6',
    match: /^(?:anthropic\/)?claude-sonnet-[5-9](?:[-.]\d+)?\b/i,
    category: 'llm',
    protocol: 'anthropic-messages',
    streaming: true,
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'medium',
    supportsVision: true,
    contextWindow: 1000000,
    maxTokens: 128000,
  },
  {
    id: 'claude-fable-5-2',
    label: 'Claude Fable 5.2',
    match: /^(?:anthropic\/)?claude-fable-[5-9](?:[-.]\d+)?\b/i,
    category: 'llm',
    protocol: 'anthropic-messages',
    streaming: true,
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'high',
    supportsVision: true,
    contextWindow: 1000000,
    maxTokens: 128000,
  },
  // Google Image Generation (Nano Banana 3 / 2 / Pro)
  {
    id: 'gemini-nano-banana-3',
    label: 'Nano Banana 3',
    match: /^(?:(?:google|models)\/)?(?:gemini-)?nano-?banana-3(?:\.\d+)?\b/i,
    category: 'image',
    protocol: 'gemini-image',
    supportsImageEdit: true,
    supportedQualities: [],
    supportedResolutions: ['0.5K', '1K', '2K', '4K', '8K'],
    defaultImageResolution: '1K',
    supportedAspectRatios: [
      '',
      '1:1',
      '3:4',
      '4:3',
      '16:9',
      '9:16',
      '2:3',
      '3:2',
      '21:9',
      '1:4',
      '4:1',
      '1:8',
      '8:1',
    ],
    defaultAspectRatio: '',
    supportedFormats: GEMINI_IMAGE_FORMATS,
    defaultImageFormat: 'png',
    supportedBackgrounds: ['auto', 'opaque', 'transparent'],
    defaultImageBackground: 'auto',
    reasoningEfforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium',
    supportsVision: false,
    contextWindow: 0,
    maxTokens: 0,
  },
  {
    id: 'gemini-3.1-flash-image',
    label: 'Nano Banana 2',
    match:
      /^(?:(?:google|models)\/)?(?:gemini-3(?:\.\d+)?-flash-image\b|nano-?banana-2(?:\.\d+)?\b)/i,
    category: 'image',
    protocol: 'gemini-image',
    supportsImageEdit: true,
    supportedQualities: [],
    supportedResolutions: ['0.5K', '1K', '2K', '4K'],
    defaultImageResolution: '1K',
    supportedAspectRatios: [
      '',
      '1:1',
      '3:4',
      '4:3',
      '16:9',
      '9:16',
      '2:3',
      '3:2',
      '1:4',
      '4:1',
      '1:8',
      '8:1',
    ],
    defaultAspectRatio: '',
    supportedFormats: GEMINI_IMAGE_FORMATS,
    defaultImageFormat: 'png',
    supportedBackgrounds: [],
    reasoningEfforts: ['minimal', 'low', 'medium', 'high'],
    defaultEffort: 'medium',
    supportsVision: false,
    contextWindow: 0,
    maxTokens: 0,
  },
  {
    id: 'gemini-3-pro-image',
    label: 'Nano Banana Pro',
    match:
      /^(?:(?:google|models)\/)?(?:gemini-3(?:\.\d+)?-pro-image\b|nano-?banana-pro\b)/i,
    category: 'image',
    protocol: 'gemini-image',
    supportsImageEdit: true,
    supportedQualities: [],
    supportedResolutions: ['1K', '2K', '4K'],
    defaultImageResolution: '1K',
    supportedAspectRatios: [
      '',
      '1:1',
      '3:4',
      '4:3',
      '16:9',
      '9:16',
      '2:3',
      '3:2',
      '21:9',
    ],
    defaultAspectRatio: '',
    supportedFormats: GEMINI_IMAGE_FORMATS,
    defaultImageFormat: 'png',
    supportedBackgrounds: [],
    reasoningEfforts: ['high'],
    defaultEffort: 'high',
    supportsVision: false,
    contextWindow: 0,
    maxTokens: 0,
  },
  // OpenAI Image Generation (GPT-Image 2.6 / 2.5 / 2)
  {
    id: 'gpt-image-2.6-sunburst',
    label: 'GPT-Image 2.6 Sunburst',
    match: /^(?:openai\/)?gpt-image-2\.6-sunburst\b/i,
    category: 'image',
    protocol: 'openai-images',
    supportsImageEdit: true,
    supportedQualities: OPENAI_IMAGE_QUALITIES_V25,
    defaultImageQuality: 'auto',
    supportedResolutions: OPENAI_IMAGE_RESOLUTIONS_V25,
    defaultImageResolution: 'auto',
    supportedAspectRatios: [],
    supportedFormats: OPENAI_IMAGE_FORMATS,
    defaultImageFormat: 'png',
    supportedBackgrounds: OPENAI_IMAGE_BACKGROUNDS,
    defaultImageBackground: 'auto',
    reasoningEfforts: [],
    supportsVision: false,
    contextWindow: 0,
    maxTokens: 0,
  },
  {
    id: 'gpt-image-2.6-flare',
    label: 'GPT-Image 2.6 Flare',
    match: /^(?:openai\/)?gpt-image-2\.6-flare\b/i,
    category: 'image',
    protocol: 'openai-images',
    supportsImageEdit: true,
    supportedQualities: OPENAI_IMAGE_QUALITIES_V25,
    defaultImageQuality: 'auto',
    supportedResolutions: OPENAI_IMAGE_RESOLUTIONS_V25,
    defaultImageResolution: 'auto',
    supportedAspectRatios: [],
    supportedFormats: OPENAI_IMAGE_FORMATS,
    defaultImageFormat: 'png',
    supportedBackgrounds: OPENAI_IMAGE_BACKGROUNDS,
    defaultImageBackground: 'auto',
    reasoningEfforts: [],
    supportsVision: false,
    contextWindow: 0,
    maxTokens: 0,
  },
  {
    id: 'gpt-image-2.5-sunburst',
    label: 'GPT-Image 2.5 Sunburst',
    match: /^(?:openai\/)?gpt-image-2\.5-sunburst\b/i,
    category: 'image',
    protocol: 'openai-images',
    supportsImageEdit: true,
    supportedQualities: OPENAI_IMAGE_QUALITIES_V25,
    defaultImageQuality: 'auto',
    supportedResolutions: OPENAI_IMAGE_RESOLUTIONS_V25,
    defaultImageResolution: 'auto',
    supportedAspectRatios: [],
    supportedFormats: OPENAI_IMAGE_FORMATS,
    defaultImageFormat: 'png',
    supportedBackgrounds: OPENAI_IMAGE_BACKGROUNDS,
    defaultImageBackground: 'auto',
    reasoningEfforts: [],
    supportsVision: false,
    contextWindow: 0,
    maxTokens: 0,
  },
  {
    id: 'gpt-image-2.5-flare',
    label: 'GPT-Image 2.5 Flare',
    match: /^(?:openai\/)?gpt-image-2\.5-flare\b/i,
    category: 'image',
    protocol: 'openai-images',
    supportsImageEdit: true,
    supportedQualities: OPENAI_IMAGE_QUALITIES_V25,
    defaultImageQuality: 'auto',
    supportedResolutions: OPENAI_IMAGE_RESOLUTIONS_V25,
    defaultImageResolution: 'auto',
    supportedAspectRatios: [],
    supportedFormats: OPENAI_IMAGE_FORMATS,
    defaultImageFormat: 'png',
    supportedBackgrounds: OPENAI_IMAGE_BACKGROUNDS,
    defaultImageBackground: 'auto',
    reasoningEfforts: [],
    supportsVision: false,
    contextWindow: 0,
    maxTokens: 0,
  },
  {
    id: 'gpt-image-2',
    label: 'GPT-Image 2',
    match: /^(?:openai\/)?gpt-image-2(?:\.\d+)?(?!(?:[-.](?:sunburst|flare))\b)\b/i,
    category: 'image',
    protocol: 'openai-images',
    supportsImageEdit: true,
    supportedQualities: ['auto', 'low', 'medium', 'high'],
    defaultImageQuality: 'auto',
    supportedResolutions: ['auto', '1024x1024', '1024x1536', '1536x1024'],
    defaultImageResolution: 'auto',
    supportedAspectRatios: [],
    supportedFormats: OPENAI_IMAGE_FORMATS,
    defaultImageFormat: 'png',
    supportedBackgrounds: OPENAI_IMAGE_BACKGROUNDS,
    defaultImageBackground: 'auto',
    reasoningEfforts: [],
    supportsVision: false,
    contextWindow: 0,
    maxTokens: 0,
  },
]

export function getImageCapabilities(
  protocol: ImageProtocol,
  preset?: ModelPreset,
): {
  qualities: readonly Exclude<ImageQuality, ''>[]
  resolutions: readonly Exclude<ImageResolution, ''>[]
  aspectRatios: readonly ImageAspectRatio[]
  formats: readonly Exclude<ImageFormat, ''>[]
  backgrounds: readonly Exclude<ImageBackground, ''>[]
  supportsThinking: boolean
} {
  if (preset && preset.category === 'image' && preset.protocol === protocol) {
    return {
      qualities: preset.supportedQualities ?? [],
      resolutions: preset.supportedResolutions ?? [],
      aspectRatios: preset.supportedAspectRatios ?? [],
      formats: preset.supportedFormats ?? ['png', 'jpeg', 'webp'],
      backgrounds: preset.supportedBackgrounds ?? [],
      supportsThinking: preset.reasoningEfforts.length > 0,
    }
  }
  if (protocol === 'openai-images') {
    return {
      qualities: OPENAI_IMAGE_QUALITIES_V25,
      resolutions: OPENAI_IMAGE_RESOLUTIONS_V25,
      aspectRatios: [],
      formats: OPENAI_IMAGE_FORMATS,
      backgrounds: OPENAI_IMAGE_BACKGROUNDS,
      supportsThinking: false,
    }
  }
  return {
    qualities: [],
    resolutions: ['0.5K', '1K', '2K', '4K', '8K'],
    aspectRatios: IMAGE_ASPECT_RATIOS,
    formats: GEMINI_IMAGE_FORMATS,
    backgrounds: ['auto', 'opaque', 'transparent'],
    supportsThinking: true,
  }
}

export function matchModelPreset(
  modelId: string,
  category?: ModelCategory,
): ModelPreset | undefined {
  const id = modelId.trim()
  if (!id) return undefined
  for (const preset of MODEL_PRESETS) {
    if (category && preset.category !== category) continue
    if (preset.match.test(id)) return preset
  }
  return undefined
}

export function resolveProtocolEndpoint(
  provider: {
    baseUrl?: string
    endpoint?: string
    chatPath?: string
    responsesPath?: string
    geminiPath?: string
    messagesPath?: string
    imagesPath?: string
  },
  protocol: Protocol = 'chat-completions',
  model?: string,
  opts?: { streaming?: boolean; imageMode?: 'generate' | 'edit' },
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
        : protocol === 'anthropic-messages'
          ? provider.messagesPath
          : protocol === 'openai-images'
            ? provider.imagesPath
            : provider.geminiPath
  let path = (customPath?.trim() || DEFAULT_PATHS[protocol]).trim()
  if (!path.startsWith('/')) path = '/' + path
  if (
    (protocol === 'gemini' || protocol === 'gemini-image') &&
    path.includes('{model}')
  ) {
    const cleanModel = (model?.trim() || '{model}').replace(/^models\//, '')
    path = path.replace(
      /\{model\}/g,
      cleanModel === '{model}' ? '{model}' : encodeURIComponent(cleanModel),
    )
  }
  if (protocol === 'gemini') {
    if (opts?.streaming === true && path.endsWith(':generateContent')) {
      path = path.slice(0, -':generateContent'.length) + ':streamGenerateContent'
    } else if (
      opts?.streaming === false &&
      path.endsWith(':streamGenerateContent')
    ) {
      path =
        path.slice(0, -':streamGenerateContent'.length) + ':generateContent'
    }
  } else if (protocol === 'gemini-image') {
    if (path.endsWith(':streamGenerateContent')) {
      path =
        path.slice(0, -':streamGenerateContent'.length) + ':generateContent'
    }
  } else if (protocol === 'openai-images' && opts?.imageMode === 'edit') {
    if (path.endsWith('/generations')) {
      path = path.slice(0, -'/generations'.length) + '/edits'
    }
  }
  return base + path
}

export function formatEndpointPreview(
  provider: {
    baseUrl?: string
    endpoint?: string
    chatPath?: string
    responsesPath?: string
    geminiPath?: string
    messagesPath?: string
    imagesPath?: string
  },
  protocol: Protocol,
  model?: string,
  streaming?: boolean,
): string {
  const url = resolveProtocolEndpoint(
    provider,
    protocol,
    model,
    protocol === 'gemini' ? { streaming } : undefined,
  )
  if (!url) return ''
  if (protocol === 'gemini' && streaming) return url + '?alt=sse'
  return url
}
