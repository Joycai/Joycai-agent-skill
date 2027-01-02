import { SPLASH_FILE_URL } from './config.mjs'

export function isAllowedServerUrl(rawUrl, origin) {
  if (!origin || typeof rawUrl !== 'string') return false
  try {
    return new URL(rawUrl).origin === origin
  } catch {
    return false
  }
}

export function isAllowedNavigationUrl(rawUrl, origin, splashUrl = SPLASH_FILE_URL) {
  if (typeof rawUrl !== 'string') return false
  if (rawUrl === splashUrl) return true
  return isAllowedServerUrl(rawUrl, origin)
}

export function isExternalHttpUrl(rawUrl) {
  return typeof rawUrl === 'string' && /^https?:\/\//i.test(rawUrl)
}
