/** M1: the floating ball opens the assistant panel and moves itself with the pointer. */
import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('workdshMiniBall', Object.freeze({
  openPanel: () => ipcRenderer.send('workdsh:mini-assistant-open'),
  beginDrag: (x: number, y: number) => ipcRenderer.send('workdsh:mini-assistant-ball-drag-start', { x, y }),
  moveDrag: (x: number, y: number) => ipcRenderer.send('workdsh:mini-assistant-ball-drag-move', { x, y }),
  endDrag: (moved: boolean) => ipcRenderer.send('workdsh:mini-assistant-ball-drag-end', { moved }),
  /**
   * 指针链路心跳：`hover` 说明命中与悬停正常，`press` 说明按下事件真的到达了渲染进程。
   * 主进程用两者时间差判断「能悬停但按不下」的输入失效，并做限频自愈。
   */
  pointer: (kind: 'hover' | 'press' | 'release') => ipcRenderer.send('workdsh:mini-assistant-ball-pointer', kind),
}))
