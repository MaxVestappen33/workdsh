/** Main workbench bridge: report task count and expose the floating-ball preference. */
import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('workdshShell', Object.freeze({
  reportTaskCount: (count: number) => ipcRenderer.send('workdsh:mini-assistant-task-count', count),
  getFloatingBallEnabled: (): Promise<boolean> => ipcRenderer.invoke('workdsh:mini-assistant-ball-enabled'),
  setFloatingBallEnabled: (enabled: boolean): Promise<boolean> => ipcRenderer.invoke('workdsh:mini-assistant-ball-set-enabled', enabled),
  getFloatingBallScale: (): Promise<number> => ipcRenderer.invoke('workdsh:mini-assistant-ball-scale'),
  setFloatingBallScale: (scale: number): Promise<number> => ipcRenderer.invoke('workdsh:mini-assistant-ball-set-scale', scale),
  getFloatingWorkspaceDir: (): Promise<string> => ipcRenderer.invoke('workdsh:floating-workspace-dir'),
  getPresetWorkspaceDir: (name: string): Promise<string | undefined> =>
    ipcRenderer.invoke('workdsh:preset-workspace-dir', name),
  pickWorkspaceDirectory: (current: string): Promise<string | undefined> =>
    ipcRenderer.invoke('workdsh:workspace-directory-pick', current),
  loadWorkspaceSettings: (): Promise<Array<{ workspaceId: string, workspacePath: string, name: string }>> =>
    ipcRenderer.invoke('workdsh:workspace-settings-load'),
  saveWorkspaceSettings: (
    rows: Array<{ workspaceId: string, workspacePath: string, name: string }>,
  ): Promise<{ ok: boolean, error?: string }> =>
    ipcRenderer.invoke('workdsh:workspace-settings-save', rows),
  onWorkspaceAddressApply: (callback: (rows: Array<{ workspaceId: string, workspacePath: string }>) => void) => {
    const listener = (_event: unknown, rows: unknown): void => {
      if (Array.isArray(rows)) callback(rows as Array<{ workspaceId: string, workspacePath: string }>)
    }
    ipcRenderer.on('workdsh:workspace-address-apply', listener)
    return () => ipcRenderer.off('workdsh:workspace-address-apply', listener)
  },
  reportWorkspaceAddressApply: (result: { ok: boolean, error?: string }): Promise<void> =>
    ipcRenderer.invoke('workdsh:workspace-address-applied', result),
  onOpenSession: (callback: (sessionId: string) => void) => {
    const listener = (_event: unknown, sessionId: unknown): void => {
      if (typeof sessionId === 'string' && sessionId.length > 0) callback(sessionId)
    }
    ipcRenderer.on('workdsh:open-session', listener)
    return () => ipcRenderer.off('workdsh:open-session', listener)
  },
}))
