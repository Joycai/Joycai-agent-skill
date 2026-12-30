import path from 'node:path'

export default {
  devIndicators: false,
  output: 'standalone',
  outputFileTracingRoot: path.resolve(import.meta.dirname),
  outputFileTracingExcludes: {
    '*': ['.local/**', 'desktop/**', 'tests/**', 'docs/**'],
  },
}
