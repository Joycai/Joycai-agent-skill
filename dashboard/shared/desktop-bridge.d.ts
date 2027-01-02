export interface FramebaseDesktopBridge {
  isDesktop: boolean
  platform: string
  onOpenProject: (callback: () => void) => () => void
}

declare global {
  interface Window {
    framebaseDesktop?: FramebaseDesktopBridge
  }
}

export {}
