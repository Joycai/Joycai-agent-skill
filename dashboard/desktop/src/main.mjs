import { join } from 'node:path'
import { app, BrowserWindow, dialog, nativeTheme, shell } from 'electron'
import {
  APP_NAME,
  PRELOAD_PATH,
  SPLASH_HTML_PATH,
  WINDOW_DEFAULTS,
} from './config.mjs'
import { buildAppMenu } from './menu.mjs'
import { startPickerServer } from './picker-server.mjs'
import { createServerManager } from './server-process.mjs'
import {
  isAllowedNavigationUrl,
  isAllowedServerUrl,
  isExternalHttpUrl,
} from './window.mjs'

let mainWindow = null
let picker = null
let isQuitting = false

if (!app.requestSingleInstanceLock()) {
  app.quit()
  process.exit(0)
}

const getDataDir = () =>
  process.env.FRAMEBASE_DATA_DIR || join(app.getPath('userData'), 'data')

const server = createServerManager({
  isPackaged: app.isPackaged,
  getDataDir,
  getLogDir: () => app.getPath('logs'),
  getPickerEnv: () => ({ url: picker?.url ?? '', token: picker?.token ?? '' }),
  async onUnexpectedExit(code, logTail) {
    if (isQuitting) return
    const detail = logTail.trim()
      ? `内置服务意外退出（code=${code ?? 'unknown'}）。\n\n最近日志：\n${logTail.trim().slice(-600)}`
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
        if (!picker) picker = await startPickerServer({ pickDirectory })
        server.resetStopping()
        const { origin } = await server.start()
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
  },
})

function pickDirectory(prompt) {
  const options = {
    title: prompt,
    message: prompt,
    buttonLabel: '打开项目',
    properties: ['openDirectory'],
  }
  return mainWindow && !mainWindow.isDestroyed()
    ? dialog.showOpenDialog(mainWindow, options)
    : dialog.showOpenDialog(options)
}

function createMainWindow() {
  const isMac = process.platform === 'darwin'
  const win = new BrowserWindow({
    width: WINDOW_DEFAULTS.width,
    height: WINDOW_DEFAULTS.height,
    minWidth: WINDOW_DEFAULTS.minWidth,
    minHeight: WINDOW_DEFAULTS.minHeight,
    show: false,
    title: APP_NAME,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#161618' : '#ffffff',
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset',
          trafficLightPosition: WINDOW_DEFAULTS.trafficLightPosition,
        }
      : {}),
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  win.once('ready-to-show', () => win.show())
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
  })
  mainWindow = win
  return win
}

app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    const origin = server.getOrigin()
    if (isAllowedServerUrl(url, origin)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      }
    }
    if (isExternalHttpUrl(url)) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })
  contents.on('will-navigate', (event, url) => {
    if (isAllowedNavigationUrl(url, server.getOrigin())) return
    event.preventDefault()
    if (isExternalHttpUrl(url)) {
      void shell.openExternal(url)
    }
  })
})

app.on('second-instance', () => {
  if (!mainWindow) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.focus()
})

app.on('activate', () => {
  const origin = server.getOrigin()
  if (BrowserWindow.getAllWindows().length === 0 && origin) {
    void createMainWindow().loadURL(origin)
  }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', (event) => {
  if (isQuitting) return
  if (!server.isRunning() && !picker) return
  event.preventDefault()
  isQuitting = true
  server.markStopping()
  picker?.close()
  picker = null
  void server.stop().finally(() => app.quit())
})

process.on('SIGINT', () => app.quit())
process.on('SIGTERM', () => app.quit())

app.whenReady().then(async () => {
  buildAppMenu({ getMainWindow: () => mainWindow, getDataDir })
  const win = createMainWindow()
  await win.loadFile(SPLASH_HTML_PATH)
  try {
    picker = await startPickerServer({ pickDirectory })
    const { origin } = await server.start()
    const targetWin =
      mainWindow && !mainWindow.isDestroyed()
        ? mainWindow
        : !win.isDestroyed()
          ? win
          : null
    if (targetWin && !isQuitting) {
      await targetWin.loadURL(origin)
    }
  } catch (err) {
    if (isQuitting) return
    const message = err instanceof Error ? err.message : String(err)
    const tail = server.getLogTail().trim()
    dialog.showErrorBox(
      `${APP_NAME} 启动失败`,
      tail ? `${message}\n\n最近日志：\n${tail.slice(-800)}` : message,
    )
    isQuitting = true
    server.markStopping()
    picker?.close()
    picker = null
    await server.stop()
    app.quit()
  }
})
