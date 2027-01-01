import type {
  ModelCategory,
  Protocol,
  ReasoningEffort,
} from './model-presets.ts'
export type {
  ImageAspectRatio,
  ImageBackground,
  ImageFormat,
  ImageProtocol,
  ImageQuality,
  ImageResolution,
  LlmProtocol,
  ModelCategory,
  Protocol,
  ReasoningEffort,
} from './model-presets.ts'

// The browser receives credential references only. A new key is submitted once
// to the local service and is never part of ProviderState.
export type Provider = {
  id: string
  name: string
  routeId: string
  baseUrl: string
  endpoint: string
  chatPath?: string
  responsesPath?: string
  geminiPath?: string
  messagesPath?: string
  imagesPath?: string
  auth: 'keychain' | 'env' | 'none'
  env?: string
}

export type Model = {
  id: string
  providerId: string
  name: string
  model: string
  category: ModelCategory
  protocol: Protocol
  streaming: boolean
  supportsVision: boolean
  supportsImageEdit?: boolean
  defaultAspectRatio?: string
  defaultImageQuality?: string
  defaultImageResolution?: string
  defaultImageFormat?: string
  defaultImageBackground?: string
  contextWindow: number
  reasoningEfforts: ReasoningEffort[]
  defaultEffort?: ReasoningEffort
  temperature?: number
  maxTokens: number
  verifiedAt: number | null
  visionVerifiedAt: number | null
}

export function getEffectiveVisionVerifiedAt(
  model?: Pick<Model, 'visionVerifiedAt' | 'supportsVision' | 'verifiedAt'> | null,
): number | null {
  if (!model) return null
  if (model.visionVerifiedAt === 0) return null
  return model.visionVerifiedAt ?? (model.supportsVision ? model.verifiedAt : null)
}

export type FetchedModel = {
  id: string
  name?: string
  category?: ModelCategory
  protocol?: Protocol
  streaming?: boolean
  supportsImageEdit?: boolean
  defaultAspectRatio?: string
  defaultImageQuality?: string
  defaultImageResolution?: string
  defaultImageFormat?: string
  defaultImageBackground?: string
  contextWindow?: number
  maxTokens?: number
  supportsVision?: boolean
  reasoningEfforts?: ReasoningEffort[]
  defaultEffort?: ReasoningEffort
}

export type ProviderState = {
  providers: Provider[]
  models: Model[]
  defaultModelId: string | null
  defaultImageModelId: string | null
  keychainAvailable: boolean
  warning?: string
}

export type ProviderRequest =
  | { op: 'list' }
  | {
      op: 'saveProvider'
      id?: string
      apiKey?: string
      name: string
      baseUrl?: string
      endpoint?: string
      chatPath?: string
      responsesPath?: string
      geminiPath?: string
      messagesPath?: string
      imagesPath?: string
      auth: 'keychain' | 'env' | 'none'
      env?: string
    }
  | {
      op: 'saveModel'
      id?: string
      providerId: string
      name: string
      model: string
      category?: ModelCategory
      protocol?: Protocol
      streaming?: boolean
      supportsVision?: boolean
      supportsImageEdit?: boolean
      defaultAspectRatio?: string
      defaultImageQuality?: string
      defaultImageResolution?: string
      defaultImageFormat?: string
      defaultImageBackground?: string
      contextWindow?: number
      reasoningEfforts?: ReasoningEffort[]
      defaultEffort?: ReasoningEffort
      temperature?: number
      maxTokens: number
    }
  | { op: 'default'; modelId: string; category?: ModelCategory }
  | { op: 'deleteModel'; modelId: string }
  | {
      op: 'probe' | 'probeVision' | 'probeImage'
      modelId: string
      endpoint: string
      model: string
    }
  | { op: 'deleteProvider'; providerId: string }
  | {
      op: 'fetchModels'
      providerId: string
      standard: 'openai' | 'gemini' | 'anthropic'
    }
