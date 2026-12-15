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
  getFloatingWorkspaceDir: () => ipcRenderer.invoke('workdsh:floating-workspace-dir'),
}))
