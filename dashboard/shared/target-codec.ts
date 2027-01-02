import type { Engine } from './agent.ts'

export type DecodedTargetKey =
  | { kind: 'local'; engine: Engine }
  | { kind: 'remote'; modelId: string }

export function encodeTargetKey(target: DecodedTargetKey): string {
  return target.kind === 'local'
    ? `local:${target.engine}`
    : `remote:${target.modelId}`
}

export function decodeTargetKey(key: string): DecodedTargetKey | null {
  if (key.startsWith('local:')) {
    const engine = key.slice('local:'.length)
    if (engine === 'agy' || engine === 'codex') {
      return { kind: 'local', engine }
    }
    return null
  }
  if (key.startsWith('remote:')) {
    const modelId = key.slice('remote:'.length)
    return modelId ? { kind: 'remote', modelId } : null
  }
  return null
}
