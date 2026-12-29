import type { Protocol, ReasoningEffort } from './model-presets.ts'
export type { Protocol, ReasoningEffort } from './model-presets.ts'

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
  auth: 'keychain' | 'env' | 'none'
  env?: string
}

export type Model = {
  id: string
  providerId: string
  name: string
  model: string
  protocol: Protocol
  supportsVision: boolean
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
  protocol?: Protocol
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
      auth: 'keychain' | 'env' | 'none'
      env?: string
    }
  | {
      op: 'saveModel'
      id?: string
      providerId: string
      name: string
      model: string
      protocol?: Protocol
      supportsVision?: boolean
      contextWindow?: number
      reasoningEfforts?: ReasoningEffort[]
      defaultEffort?: ReasoningEffort
      temperature?: number
      maxTokens: number
    }
  | { op: 'default' | 'deleteModel'; modelId: string }
  | {
      op: 'probe' | 'probeVision'
      modelId: string
      endpoint: string
      model: string
    }
  | { op: 'deleteProvider'; providerId: string }
  | { op: 'fetchModels'; providerId: string; standard: 'openai' | 'gemini' }
