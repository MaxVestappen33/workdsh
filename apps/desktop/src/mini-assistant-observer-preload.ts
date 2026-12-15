/** Main workbench bridge: report task count and expose the floating-ball preference. */
import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('workdshShell', Object.freeze({
  reportTaskCount: (count: number) => ipcRenderer.send('workdsh:mini-assistant-task-count', count),
  getFloatingBallEnabled: (): Promise<boolean> => ipcRenderer.invoke('workdsh:mini-assistant-ball-enabled'),
  setFloatingBallEnabled: (enabled: boolean): Promise<boolean> => ipcRenderer.invoke('workdsh:mini-assistant-ball-set-enabled', enabled),
  getFloatingBallScale: (): Promise<number> => ipcRenderer.invoke('workdsh:mini-assistant-ball-scale'),
  setFloatingBallScale: (scale: number): Promise<number> => ipcRenderer.invoke('workdsh:mini-assistant-ball-set-scale', scale),
  getFloatingWorkspaceDir: (): Promise<string> => ipcRenderer.invoke('workdsh:floating-workspace-dir'),
  onOpenSession: (callback: (sessionId: string) => void) => {
    const listener = (_event: unknown, sessionId: unknown): void => {
      if (typeof sessionId === 'string' && sessionId.length > 0) callback(sessionId)
    }
    ipcRenderer.on('workdsh:open-session', listener)
    return () => ipcRenderer.off('workdsh:open-session', listener)
  },
}))
