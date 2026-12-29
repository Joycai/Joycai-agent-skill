import type { LocalEffort, LocalModelOption, LocalMode, LocalRoute } from '../../../../shared/agent.ts'

export type ExecutableInfo = {
  file: string
  stamp: string
}

export type LocalEngineInvokeContext = {
  cli: ExecutableInfo
  dir: string
  identity: { dev: number; ino: number }
  started: number
  mode: LocalMode
  media: boolean
  prompt: string
  files: string[]
  model?: string
  effort?: LocalEffort
  mcp?: { url: string; token: string; onWorkDir?: (dir: string) => void }
  signal: AbortSignal
}

export type LocalEngineAdapter = {
  id: string
  label: string
  efforts: readonly LocalEffort[]
  supportsImageGeneration: boolean
  formatMediaPromptInstructions?: (
    mode: 'generate' | 'edit',
    imageCount: number,
  ) => string
  listModels: (cli: ExecutableInfo, signal: AbortSignal) => Promise<LocalModelOption[]>
  invoke: (ctx: LocalEngineInvokeContext) => Promise<{ text: string; output?: Buffer }>
}

export type LocalInvokeOptions = {
  attachmentImages?: Buffer[]
  inspectImages?: Buffer[]
  mcp?: { url: string; token: string; onWorkDir?: (dir: string) => void }
}

export type LocalInvokeRoute = Omit<LocalRoute, 'engine'> & { engine: string }
