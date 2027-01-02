import { execFile } from 'node:child_process'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, openSync, closeSync, writeSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { homedir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  nativeTheme,
  shell,
  utilityProcess,
} from 'electron'

const __dirname = dirname(fileURLToPath(import.meta.url))
const APP_NAME = 'Framebase'
const SPLASH_FILE_URL = pathToFileURL(join(__dirname, 'splash.html')).href
const HEALTH_TIMEOUT_MS = 25_000
const HEALTH_POLL_MS = 150
const SHUTDOWN_TIMEOUT_MS = 3_000
const MAX_LOG_TAIL_CHARS = 2_000
const MAX_PICKER_BODY_BYTES = 16 * 1024

let mainWindow = null
let serverChild = null
let serverExited = false
let serverReady = false
let serverOrigin = null
let pickerServer = null
let pickerUrl = null
let pickerToken = null
let pickerBusy = false
let isQuitting = false
let serverLogTail = ''

function isAllowedServerUrl(rawUrl, origin) {
  if (!origin || typeof rawUrl !== 'string') return false
  try {
    return new URL(rawUrl).origin === origin
  } catch {
    return false
  }
}

function isTokenEqual(header, token) {
  if (typeof header !== 'string' || !token) return false
  const expected = Buffer.from(`Bearer ${token}`, 'utf8')
  const actual = Buffer.from(header, 'utf8')
  if (expected.length !== actual.length) return false
  return timingSafeEqual(expected, actual)
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
  process.exit(0)
}

function appendLogTail(chunk) {
  const text = String(chunk)
  serverLogTail = (serverLogTail + text).slice(-MAX_LOG_TAIL_CHARS)
}

function resolveRuntimeDir() {
  return app.isPackaged
    ? join(process.resourcesPath, 'runtime')
    : resolve(__dirname, '../runtime')
}

function resolveDataDir() {
  return process.env.FRAMEBASE_DATA_DIR || join(app.getPath('userData'), 'data')
}

function createLogWriter() {
  const logDir = app.getPath('logs')
  mkdirSync(logDir, { recursive: true })
  const logFile = join(logDir, 'server.log')
  const fd = openSync(logFile, 'a', 0o600)
  return {
    logFile,
    write(line) {
      try {
        writeSync(fd, line)
      } catch {
        /* ignore log write failure */
      }
    },
    close() {
      try {
        closeSync(fd)
      } catch {
        /* ignore */
      }
    },
  }
}

function resolveUserPath() {
  const home = homedir()
  const fallbackDirs = [
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
    join(home, '.local', 'bin'),
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
  ]

  const mergeDirs = (rawPath) => {
    const parts = [
      ...(rawPath ? rawPath.split(delimiter) : []),
      ...(process.env.PATH ? process.env.PATH.split(delimiter) : []),
      ...fallbackDirs,
    ].filter(Boolean)
    return Array.from(new Set(parts)).join(delimiter)
  }

  if (process.platform === 'win32') {
    return mergeDirs(process.env.PATH || '')
  }

  const userShell = process.env.SHELL || '/bin/zsh'
  return new Promise((resolvePath) => {
    execFile(
      userShell,
      ['-ilc', 'printf "__FB_PATH__%s__FB_PATH__" "$PATH"'],
      { timeout: 3_000, encoding: 'utf8', maxBuffer: 64 * 1024 },
      (err, stdout) => {
        if (!err && stdout) {
          const match = /__FB_PATH__(.*?)__FB_PATH__/s.exec(stdout)
          if (match?.[1]) {
            resolvePath(mergeDirs(match[1].trim()))
            return
          }
        }
        resolvePath(mergeDirs(''))
      },
    )
  })
}

function getFreeLoopbackPort() {
  return new Promise((resolvePort, reject) => {
    const srv = createNetServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = addr && typeof addr === 'object' ? addr.port : 0
      srv.close(() => {
        if (port > 0) resolvePort(port)
        else reject(new Error('无法分配本地监听端口。'))
      })
    })
  })
}

function startPickerServer() {
  pickerToken = randomBytes(32).toString('hex')
  return new Promise((resolveServer, reject) => {
    const srv = createHttpServer(async (req, res) => {
      const sendJson = (status, body) => {
        res.writeHead(status, {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
        })
        res.end(JSON.stringify(body))
      }

      if (req.method !== 'POST' || req.url !== '/pick-directory') {
        sendJson(404, { error: 'not_found' })
        return
      }
      if (!isTokenEqual(req.headers.authorization, pickerToken)) {
        sendJson(401, { error: 'unauthorized' })
        return
      }
      if (pickerBusy) {
        sendJson(409, { error: 'dialog_busy' })
        return
      }
      pickerBusy = true
      try {
        let prompt = '选择 Reference Image Studio 项目根目录'
        try {
          const chunks = []
          let size = 0
          for await (const chunk of req) {
            size += chunk.length
            if (size > MAX_PICKER_BODY_BYTES) {
              sendJson(413, { error: 'payload_too_large' })
              return
            }
            chunks.push(chunk)
          }
          const raw = Buffer.concat(chunks).toString('utf8')
          if (raw) {
            const parsed = JSON.parse(raw)
            if (typeof parsed?.prompt === 'string' && parsed.prompt.trim()) {
              prompt = parsed.prompt.trim().slice(0, 200)
            }
          }
        } catch {
          /* fallback to default prompt */
        }

        const options = {
          title: prompt,
          message: prompt,
          buttonLabel: '打开项目',
          properties: ['openDirectory'],
        }
        const result =
          mainWindow && !mainWindow.isDestroyed()
            ? await dialog.showOpenDialog(mainWindow, options)
            : await dialog.showOpenDialog(options)
        if (result.canceled || !result.filePaths.length) {
          sendJson(200, { canceled: true })
          return
        }
        sendJson(200, { canceled: false, path: result.filePaths[0] })
      } catch {
        sendJson(500, { error: 'dialog_failed' })
      } finally {
        pickerBusy = false
      }
    })

    srv.requestTimeout = 15_000
    srv.headersTimeout = 10_000
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      if (!addr || typeof addr !== 'object') {
        reject(new Error('无法启动桌面目录选择器服务。'))
        return
      }
      pickerServer = srv
      pickerUrl = `http://127.0.0.1:${addr.port}/pick-directory`
      resolveServer()
    })
  })
}

async function waitForHealth(origin, childExited) {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (childExited.value) {
      throw new Error('本地服务进程已提前退出。')
    }
    try {
      const res = await fetch(`${origin}/api/health`, {
        signal: AbortSignal.timeout(1_500),
      })
      if (res.ok) return
    } catch {
      /* keep polling until deadline */
    }
    await new Promise((r) => setTimeout(r, HEALTH_POLL_MS))
  }
  throw new Error('等待本地服务就绪超时。')
}

async function startNextServer() {
  const runtimeDir = resolveRuntimeDir()
  const appDir = join(runtimeDir, 'app')
  const serverScript = join(appDir, 'server.js')
  const pluginsDir = join(runtimeDir, 'plugins')
  const dataDir = resolveDataDir()

  if (!existsSync(serverScript)) {
    throw new Error(
      `缺少内置服务端入口：${serverScript}\n请先运行 pnpm desktop:pack 或 pnpm --dir desktop prepare-runtime。`,
    )
  }

  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  const log = createLogWriter()
  const userPath = await resolveUserPath()
  const port = await getFreeLoopbackPort()
  const origin = `http://127.0.0.1:${port}`
  serverOrigin = origin
  serverReady = false
  serverLogTail = ''

  log.write(`\n[${new Date().toISOString()}] Starting Framebase server on ${origin}\n`)

  const env = {
    ...process.env,
    NODE_ENV: 'production',
    HOSTNAME: '127.0.0.1',
    PORT: String(port),
    PATH: userPath,
    FRAMEBASE_DATA_DIR: dataDir,
    FRAMEBASE_PLUGINS_DIR: pluginsDir,
    FRAMEBASE_PICKER_URL: pickerUrl,
    FRAMEBASE_PICKER_TOKEN: pickerToken,
  }

  const child = utilityProcess.fork(serverScript, [], {
    cwd: appDir,
    env,
    stdio: 'pipe',
    serviceName: 'Framebase Server',
  })
  serverChild = child
  serverExited = false

  const childExited = { value: false }
  child.stdout?.on('data', (chunk) => {
    log.write(chunk)
    appendLogTail(chunk)
    if (!app.isPackaged) process.stdout.write(chunk)
  })
  child.stderr?.on('data', (chunk) => {
    log.write(chunk)
    appendLogTail(chunk)
    if (!app.isPackaged) process.stderr.write(chunk)
  })
  child.once('exit', (code) => {
    childExited.value = true
    log.write(`[${new Date().toISOString()}] Server exited (code=${code})\n`)
    log.close()
    if (serverChild === child) {
      const wasReady = serverReady
      serverChild = null
      serverExited = true
      serverReady = false
      serverOrigin = null
      if (wasReady && !isQuitting) {
        void handleUnexpectedServerExit(code)
      }
    }
  })

  await waitForHealth(origin, childExited)
  serverReady = true
  return { origin, dataDir, logFile: log.logFile }
}

async function handleUnexpectedServerExit(code) {
  const detail = serverLogTail.trim()
    ? `内置服务意外退出（code=${code ?? 'unknown'}）。\n\n最近日志：\n${serverLogTail.trim().slice(-600)}`
    : `内置服务意外退出（code=${code ?? 'unknown'}）。`
  const opts = {
    type: 'error',
    buttons: ['重启服务', '退出应用'],
    defaultId: 0,
    cancelId: 1,
    title: `${APP_NAME} 服务异常`,
    message: '本地服务已停止运行',
    detail,
  }
  const res =
    mainWindow && !mainWindow.isDestroyed()
      ? await dialog.showMessageBox(mainWindow, opts)
      : await dialog.showMessageBox(opts)
  if (isQuitting) return
  if (res.response === 0) {
    try {
      if (!pickerServer) await startPickerServer()
      const { origin } = await startNextServer()
      if (mainWindow && !mainWindow.isDestroyed()) {
        await mainWindow.loadURL(origin)
      }
    } catch (err) {
      dialog.showErrorBox(
        `${APP_NAME} 重启失败`,
        err instanceof Error ? err.message : String(err),
      )
      app.quit()
    }
  } else {
    app.quit()
  }
}

function stopNextServer() {
  return new Promise((resolveStop) => {
    if (pickerServer) {
      try {
        pickerServer.close()
      } catch {
        /* ignore */
      }
      pickerServer = null
    }

    const child = serverChild
    serverChild = null
    if (!child || serverExited) {
      resolveStop()
      return
    }

    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolveStop()
    }

    const timer = setTimeout(() => {
      try {
        if (process.platform !== 'win32' && child.pid) {
          process.kill(child.pid, 'SIGKILL')
        }
      } catch {
        /* ignore */
      }
      try {
        child.kill()
      } catch {
        /* ignore */
      }
      finish()
    }, SHUTDOWN_TIMEOUT_MS)

    child.once('exit', finish)
    try {
      if (process.platform !== 'win32' && child.pid) {
        process.kill(child.pid, 'SIGTERM')
      } else {
        child.kill()
      }
    } catch {
      finish()
    }
  })
}

function buildAppMenu() {
  const isMac = process.platform === 'darwin'
  const template = [
    ...(isMac
      ? [
          {
            label: APP_NAME,
            submenu: [
              { role: 'about', label: `关于 ${APP_NAME}` },
              { type: 'separator' },
              { role: 'services', label: '服务' },
              { type: 'separator' },
              { role: 'hide', label: `隐藏 ${APP_NAME}` },
              { role: 'hideOthers', label: '隐藏其他' },
              { role: 'unhide', label: '全部显示' },
              { type: 'separator' },
              { role: 'quit', label: `退出 ${APP_NAME}` },
            ],
          },
        ]
      : []),
    {
      label: '文件',
      submenu: [
        {
          label: '打开项目…',
          accelerator: 'CmdOrCtrl+O',
          click: () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('framebase:open-project')
            }
          },
        },
        {
          label: '在 Finder 中打开数据目录',
          click: () => {
            const dir = resolveDataDir()
            mkdirSync(dir, { recursive: true, mode: 0o700 })
            void shell.openPath(dir)
          },
        },
        { type: 'separator' },
        isMac
          ? { role: 'close', label: '关闭窗口' }
          : { role: 'quit', label: '退出' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '拷贝' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '重新载入' },
        { role: 'forceReload', label: '强制重新载入' },
        { role: 'toggleDevTools', label: '切换开发者工具' },
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '进入全屏幕' },
      ],
    },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize', label: '最小化' },
        { role: 'zoom', label: '缩放' },
        ...(isMac
          ? [
              { type: 'separator' },
              { role: 'front', label: '前置全部窗口' },
            ]
          : []),
      ],
    },
  ]

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function createMainWindow() {
  const isMac = process.platform === 'darwin'
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 920,
    minHeight: 620,
    show: false,
    title: APP_NAME,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#161618' : '#ffffff',
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset',
          trafficLightPosition: { x: 14, y: 18 },
        }
      : {}),
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  win.once('ready-to-show', () => {
    win.show()
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedServerUrl(url, serverOrigin)) {
      void win.loadURL(url)
      return { action: 'deny' }
    }
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  win.webContents.on('will-navigate', (event, url) => {
    if (url === SPLASH_FILE_URL) return
    if (isAllowedServerUrl(url, serverOrigin)) return
    event.preventDefault()
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url)
    }
  })

  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
  })

  mainWindow = win
  return win
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  }
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0 && serverOrigin) {
    const win = createMainWindow()
    void win.loadURL(serverOrigin)
  }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('before-quit', (event) => {
  if (isQuitting) return
  if (!serverChild && !pickerServer) return
  event.preventDefault()
  isQuitting = true
  void stopNextServer().finally(() => {
    app.quit()
  })
})

app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    if (isAllowedServerUrl(url, serverOrigin) && mainWindow && !mainWindow.isDestroyed()) {
      void mainWindow.loadURL(url)
    } else if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })
  contents.on('will-navigate', (event, url) => {
    if (url === SPLASH_FILE_URL || isAllowedServerUrl(url, serverOrigin)) return
    event.preventDefault()
  })
})

process.on('SIGINT', () => {
  app.quit()
})
process.on('SIGTERM', () => {
  app.quit()
})

app.whenReady().then(async () => {
  buildAppMenu()
  const win = createMainWindow()
  await win.loadFile(join(__dirname, 'splash.html'))

  try {
    await startPickerServer()
    const { origin } = await startNextServer()
    if (!win.isDestroyed() && !isQuitting) {
      await win.loadURL(origin)
    }
  } catch (err) {
    if (isQuitting) return
    const message = err instanceof Error ? err.message : String(err)
    const detail = serverLogTail.trim()
      ? `${message}\n\n最近日志：\n${serverLogTail.trim().slice(-800)}`
      : message
    dialog.showErrorBox(`${APP_NAME} 启动失败`, detail)
    isQuitting = true
    await stopNextServer()
    app.quit()
  }
})
