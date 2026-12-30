import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const desktopDir = resolve(__dirname, '..')
const dashboardDir = resolve(desktopDir, '..')
const buildDir = join(desktopDir, 'build')
const svgPath = join(buildDir, 'icon.svg')

const require = createRequire(import.meta.url)
const sharp = require(join(dashboardDir, 'node_modules/sharp'))

function encodePngIco(images) {
  const count = images.length
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0) // reserved
  header.writeUInt16LE(1, 2) // icon type
  header.writeUInt16LE(count, 4)

  const dirEntries = []
  let offset = 6 + count * 16
  for (const { size, png } of images) {
    const entry = Buffer.alloc(16)
    entry.writeUInt8(size >= 256 ? 0 : size, 0)
    entry.writeUInt8(size >= 256 ? 0 : size, 1)
    entry.writeUInt8(0, 2) // palette
    entry.writeUInt8(0, 3) // reserved
    entry.writeUInt16LE(1, 4) // color planes
    entry.writeUInt16LE(32, 6) // bits per pixel
    entry.writeUInt32LE(png.length, 8)
    entry.writeUInt32LE(offset, 12)
    dirEntries.push(entry)
    offset += png.length
  }

  return Buffer.concat([header, ...dirEntries, ...images.map((i) => i.png)])
}

async function renderPng(svgBuffer, size) {
  return sharp(svgBuffer, { density: Math.max(72, Math.round((size / 1024) * 300)) })
    .resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png({ compressionLevel: 9 })
    .toBuffer()
}

async function main() {
  mkdirSync(buildDir, { recursive: true })
  const svgBuffer = readFileSync(svgPath)

  // Master 1024x1024 PNG
  const png1024 = await renderPng(svgBuffer, 1024)
  const iconPngPath = join(buildDir, 'icon.png')
  writeFileSync(iconPngPath, png1024)
  console.log('Generated', iconPngPath)

  // Multi-size Windows ICO (PNG-compressed)
  const icoSizes = [16, 32, 48, 64, 128, 256]
  const icoImages = []
  for (const size of icoSizes) {
    icoImages.push({ size, png: await renderPng(svgBuffer, size) })
  }
  const iconIcoPath = join(buildDir, 'icon.ico')
  writeFileSync(iconIcoPath, encodePngIco(icoImages))
  console.log('Generated', iconIcoPath)

  // macOS ICNS via iconutil
  if (process.platform === 'darwin') {
    const tmp = mkdtempSync(join(tmpdir(), 'framebase-iconset-'))
    const iconsetDir = join(tmp, 'Framebase.iconset')
    mkdirSync(iconsetDir, { recursive: true })
    try {
      const specs = [
        [16, 'icon_16x16.png'],
        [32, 'icon_16x16@2x.png'],
        [32, 'icon_32x32.png'],
        [64, 'icon_32x32@2x.png'],
        [128, 'icon_128x128.png'],
        [256, 'icon_128x128@2x.png'],
        [256, 'icon_256x256.png'],
        [512, 'icon_256x256@2x.png'],
        [512, 'icon_512x512.png'],
        [1024, 'icon_512x512@2x.png'],
      ]
      for (const [size, filename] of specs) {
        const dest = join(iconsetDir, filename)
        if (size === 1024) {
          writeFileSync(dest, png1024)
        } else {
          execFileSync('/usr/bin/sips', ['-z', String(size), String(size), iconPngPath, '--out', dest], {
            stdio: 'ignore',
          })
        }
      }
      const iconIcnsPath = join(buildDir, 'icon.icns')
      execFileSync('/usr/bin/iconutil', ['-c', 'icns', iconsetDir, '-o', iconIcnsPath])
      console.log('Generated', iconIcnsPath)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
