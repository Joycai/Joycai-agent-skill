import { execFileSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const desktopDir = resolve(__dirname, '..')
const dashboardDir = resolve(desktopDir, '..')
const repoRoot = resolve(dashboardDir, '..')
const runtimeDir = join(desktopDir, 'runtime')
const appRuntimeDir = join(runtimeDir, 'app')
const pluginsRuntimeDir = join(runtimeDir, 'plugins')

const skipBuild = process.argv.includes('--skip-build')

function copyDir(src, dest, filter, dereference = false) {
  cpSync(src, dest, {
    recursive: true,
    dereference,
    force: true,
    ...(filter ? { filter } : {}),
  })
}

function shouldCopyStandaloneEntry(src) {
  const rel = src
    .replaceAll('\\', '/')
    .slice(join(dashboardDir, '.next/standalone').replaceAll('\\', '/').length)
  if (!rel) return true
  if (
    rel === '/.local' ||
    rel.startsWith('/.local/') ||
    rel === '/desktop' ||
    rel.startsWith('/desktop/') ||
    rel === '/tests' ||
    rel.startsWith('/tests/') ||
    rel === '/docs' ||
    rel.startsWith('/docs/')
  ) {
    return false
  }
  return true
}

function shouldCopySkillEntry(src) {
  const normalized = src.replaceAll('\\', '/')
  if (normalized.includes('/__pycache__/')) return false
  if (normalized.endsWith('/__pycache__')) return false
  if (normalized.includes('/scripts/tests/')) return false
  if (normalized.endsWith('/scripts/tests')) return false
  if (normalized.endsWith('.pyc') || normalized.endsWith('.DS_Store')) return false
  return true
}

function copyPackageFromPnpm(pkgName, targetNodeModules) {
  const dest = join(targetNodeModules, pkgName)
  if (existsSync(dest)) return
  const pnpmDir = join(dashboardDir, 'node_modules', '.pnpm')
  const directSrc = join(dashboardDir, 'node_modules', pkgName)
  if (existsSync(directSrc)) {
    mkdirSync(dirname(dest), { recursive: true })
    copyDir(directSrc, dest, undefined, true)
    return
  }
  if (!existsSync(pnpmDir)) return
  const prefix = pkgName.replaceAll('/', '+') + '@'
  for (const entry of readdirSync(pnpmDir)) {
    if (!entry.startsWith(prefix)) continue
    const candidate = join(pnpmDir, entry, 'node_modules', pkgName)
    if (existsSync(candidate) && statSync(candidate).isDirectory()) {
      mkdirSync(dirname(dest), { recursive: true })
      console.log(`Copying ${pkgName} into runtime/app/node_modules/...`)
      copyDir(candidate, dest, undefined, true)
      return
    }
  }
}

function ensureSharpInstalled() {
  const targetNodeModules = join(appRuntimeDir, 'node_modules')
  copyPackageFromPnpm('sharp', targetNodeModules)
  for (const dep of ['detect-libc', 'semver']) {
    copyPackageFromPnpm(dep, targetNodeModules)
  }

  // Ensure @img runtime and platform optional packages are copied cleanly
  const imgSrcDir = join(dashboardDir, 'node_modules', '@img')
  const pnpmDir = join(dashboardDir, 'node_modules', '.pnpm')
  const imgDestDir = join(targetNodeModules, '@img')

  if (existsSync(imgSrcDir)) {
    mkdirSync(imgDestDir, { recursive: true })
    for (const entry of readdirSync(imgSrcDir)) {
      const dest = join(imgDestDir, entry)
      if (!existsSync(dest)) {
        copyDir(join(imgSrcDir, entry), dest, undefined, true)
      }
    }
  }

  if (existsSync(pnpmDir)) {
    for (const pkgDir of readdirSync(pnpmDir)) {
      if (!pkgDir.startsWith('@img+')) continue
      const innerImg = join(pnpmDir, pkgDir, 'node_modules', '@img')
      if (!existsSync(innerImg)) continue
      for (const entry of readdirSync(innerImg)) {
        const src = join(innerImg, entry)
        const dest = join(imgDestDir, entry)
        if (!existsSync(dest) && statSync(src).isDirectory()) {
          mkdirSync(imgDestDir, { recursive: true })
          console.log(`Copying @img/${entry} into runtime/app/node_modules/@img/...`)
          copyDir(src, dest, undefined, true)
        }
      }
    }
  }
}

function verifyRuntime() {
  if (existsSync(join(appRuntimeDir, '.local'))) {
    throw new Error('Runtime verification failed: personal .local directory leaked into runtime/app')
  }
  const required = [
    join(appRuntimeDir, 'server.js'),
    join(
      pluginsRuntimeDir,
      'reference-image-studio/skills/reference-image-dashboard/scripts/dashboard.py',
    ),
    join(
      pluginsRuntimeDir,
      'reference-image-studio/skills/reference-image-workspace/assets/AGENTS.md',
    ),
  ]
  for (const file of required) {
    if (!existsSync(file)) {
      throw new Error(`Runtime verification failed, missing required file: ${file}`)
    }
  }

  // Test sharp & node:sqlite under Electron's bundled Node runtime if installed
  const electronBin = join(
    desktopDir,
    'node_modules/.bin',
    process.platform === 'win32' ? 'electron.cmd' : 'electron',
  )
  if (existsSync(electronBin)) {
    const out = execFileSync(
      electronBin,
      [
        '-e',
        "Promise.all([import('node:sqlite'), import('sharp')]).then(([sq, sh]) => console.log(JSON.stringify({ node: process.versions.node, sqlite: typeof sq.DatabaseSync, sharp: sh.default?.versions?.sharp })))",
      ],
      {
        cwd: appRuntimeDir,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        encoding: 'utf8',
      },
    )
    console.log('Electron runtime check:', out.trim())
  }
}

function main() {
  if (!skipBuild) {
    console.log('Building Next.js standalone bundle...')
    execFileSync('pnpm', ['build'], {
      cwd: dashboardDir,
      stdio: 'inherit',
    })
  }

  const standaloneDir = join(dashboardDir, '.next/standalone')
  const staticDir = join(dashboardDir, '.next/static')
  const publicDir = join(dashboardDir, 'public')

  if (!existsSync(join(standaloneDir, 'server.js'))) {
    throw new Error('Missing .next/standalone/server.js — confirm output: "standalone" in next.config.mjs')
  }

  console.log('Cleaning desktop/runtime...')
  rmSync(runtimeDir, { recursive: true, force: true })
  mkdirSync(appRuntimeDir, { recursive: true })
  mkdirSync(pluginsRuntimeDir, { recursive: true })

  console.log('Copying standalone server bundle (preserving pnpm relative symlinks)...')
  copyDir(standaloneDir, appRuntimeDir, shouldCopyStandaloneEntry, false)
  rmSync(join(appRuntimeDir, '.local'), { recursive: true, force: true })

  console.log('Copying .next/static assets...')
  copyDir(staticDir, join(appRuntimeDir, '.next/static'), undefined, true)

  if (existsSync(publicDir)) {
    console.log('Copying public assets...')
    copyDir(publicDir, join(appRuntimeDir, 'public'), undefined, true)
  }

  ensureSharpInstalled()

  console.log('Copying required Python skill scripts and assets...')
  const skills = ['reference-image-dashboard', 'reference-image-workspace']
  for (const skillName of skills) {
    const src = join(repoRoot, 'plugins/reference-image-studio/skills', skillName)
    const dest = join(pluginsRuntimeDir, 'reference-image-studio/skills', skillName)
    copyDir(src, dest, shouldCopySkillEntry, true)
  }

  verifyRuntime()
  console.log('Runtime bundle ready at', runtimeDir)
}

main()
