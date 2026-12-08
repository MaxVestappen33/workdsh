/** M1: the floating ball opens the assistant panel and moves itself with the pointer. */
import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('workdshMiniBall', Object.freeze({
  openPanel: () => ipcRenderer.send('workdsh:mini-assistant-open'),
  beginDrag: (x: number, y: number) => ipcRenderer.send('workdsh:mini-assistant-ball-drag-start', { x, y }),
  moveDrag: (x: number, y: number) => ipcRenderer.send('workdsh:mini-assistant-ball-drag-move', { x, y }),
  endDrag: (moved: boolean) => ipcRenderer.send('workdsh:mini-assistant-ball-drag-end', { moved }),
}))
