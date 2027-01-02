import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))

export const APP_NAME = 'Framebase'
export const SPLASH_HTML_PATH = join(__dirname, 'splash.html')
export const SPLASH_FILE_URL = pathToFileURL(SPLASH_HTML_PATH).href
export const PRELOAD_PATH = join(__dirname, 'preload.cjs')

export const TIMINGS = {
  healthTimeoutMs: 25_000,
  healthPollMs: 150,
  healthFetchTimeoutMs: 1_500,
  shutdownTimeoutMs: 3_000,
  pickerRequestTimeoutMs: 15_000,
  pickerHeadersTimeoutMs: 10_000,
  shellPathTimeoutMs: 3_000,
}

export const LIMITS = {
  maxLogTailChars: 2_000,
  maxLogFileBytes: 5 * 1024 * 1024,
  maxPickerBodyBytes: 16 * 1024,
  maxPortRetries: 3,
}

export const WINDOW_DEFAULTS = {
  width: 1440,
  height: 920,
  minWidth: 920,
  minHeight: 620,
  trafficLightPosition: { x: 14, y: 18 },
}

export const IPC_CHANNELS = {
  openProject: 'framebase:open-project',
}

export function getDataDirLabel(platform = process.platform) {
  if (platform === 'darwin') return '在 Finder 中打开数据目录'
  if (platform === 'win32') return '在资源管理器中打开数据目录'
  return '在文件管理器中打开数据目录'
}

export function resolveRuntimeDir(isPackaged, resourcesPath = process.resourcesPath) {
  return isPackaged ? join(resourcesPath, 'runtime') : resolve(__dirname, '../runtime')
}

export function resolveFallbackPathDirs(home = homedir()) {
  return [
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
    join(home, '.local', 'bin'),
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
  ]
}
