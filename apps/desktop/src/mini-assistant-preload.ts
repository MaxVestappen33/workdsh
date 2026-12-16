/** M0-1: marks the floating assistant renderer. */
import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('workdshMiniAssistant', Object.freeze({
  surface: 'mini',
  stage: 'm1',
  closePanel: () => ipcRenderer.send('workdsh:mini-assistant-close'),
  openMainWindow: (sessionId?: string) => ipcRenderer.send('workdsh:mini-assistant-open-main', sessionId),
  onShown: (callback: () => void) => {
    const listener = (): void => callback()
    ipcRenderer.on('workdsh:mini-assistant-shown', listener)
    return () => ipcRenderer.off('workdsh:mini-assistant-shown', listener)
  },
  getPanelPinned: () => ipcRenderer.invoke('workdsh:mini-assistant-panel-pinned'),
  setPanelPinned: (pinned: boolean) => ipcRenderer.invoke('workdsh:mini-assistant-panel-set-pinned', pinned),
  setPanelMode: (mode: string) => ipcRenderer.invoke('workdsh:mini-assistant-panel-set-mode', mode),
  // 页面分析模式的自动截图：返回 PNG base64 与窗口信息，面板直接作为图片附件发出。
  capturePage: () => ipcRenderer.invoke('workdsh:mini-assistant-page-capture'),
  getFloatingWorkspaceDir: () => ipcRenderer.invoke('workdsh:floating-workspace-dir'),
}))
