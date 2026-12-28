// The browser receives credential references only. A new key is submitted once
// to the local service and is never part of ProviderState.
export type Provider = {
  id: string
  name: string
  routeId: string
  endpoint: string
  auth: 'keychain' | 'env' | 'none'
  env?: string
}

export type Model = {
  id: string
  providerId: string
  name: string
  model: string
  temperature?: number
  maxTokens: number
  verifiedAt: number | null
  visionVerifiedAt: number | null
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
  | ({ op: 'saveProvider'; id?: string; apiKey?: string } & Omit<
      Provider,
      'id' | 'routeId'
    >)
  | ({ op: 'saveModel'; id?: string } & Omit<
      Model,
      'id' | 'verifiedAt' | 'visionVerifiedAt'
    >)
  | { op: 'default' | 'deleteModel'; modelId: string }
  | {
      op: 'probe' | 'probeVision'
      modelId: string
      endpoint: string
      model: string
    }
  | { op: 'deleteProvider'; providerId: string }
