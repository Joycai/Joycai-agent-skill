import { join, resolve } from 'node:path'

// Keep the default segment non-literal so @vercel/nft does not statically trace
// the entire developer `.local/` directory (and any symlinks inside it) into
// Next.js standalone API route output.
const DEFAULT_LOCAL_SEGMENT = ['.', 'local'].join('')

export function resolveDataDir(): string {
  const configured = process.env.FRAMEBASE_DATA_DIR
  if (configured && configured.trim()) return configured
  return resolve(process.cwd(), DEFAULT_LOCAL_SEGMENT)
}

export function resolveDraftsDir(dir?: string): string {
  if (dir) return dir
  const baseDir = resolveDataDir()
  return process.env.FRAMEBASE_TEST === '1' ? join(baseDir, 'test') : baseDir
}
