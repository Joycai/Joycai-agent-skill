const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld(
  'framebaseDesktop',
  Object.freeze({
    platform: process.platform,
    isDesktop: true,
    onOpenProject(callback) {
      if (typeof callback !== 'function') return () => {}
      const listener = () => callback()
      ipcRenderer.on('framebase:open-project', listener)
      return () => {
        ipcRenderer.removeListener('framebase:open-project', listener)
      }
    },
  }),
)
