import type { BrowserWindow } from 'electron'

/**
 * 工作区/会话后台同步占位实现。
 *
 * 正式源文件尚未随「工作区设置地址」提交入库；此处提供 start/stop 契约，
 * 保证桌面载体可编译启动。完整同步与地址弹窗需后续补齐真实实现。
 */
export interface ClientWorkspaceSyncOptions {
  readonly home: string
  readonly origin: string
  readonly token: string
  readonly syncPath: string
  readonly parentWindow: () => BrowserWindow | undefined
  readonly log: (message: string) => void
}

export class ClientWorkspaceSync {
  private readonly log: ClientWorkspaceSyncOptions['log']
  private running = false

  constructor(options: ClientWorkspaceSyncOptions) {
    this.log = options.log
  }

  start(): void {
    if (this.running) return
    this.running = true
    this.log('sync stub started (real client-workspace-sync.ts not present)')
  }

  stop(): void {
    if (!this.running) return
    this.running = false
    this.log('sync stub stopped')
  }
}
