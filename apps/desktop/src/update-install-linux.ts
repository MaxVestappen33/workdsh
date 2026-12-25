/**
 * Linux 安装交接：校验下载的 .deb，并在应用退出后由独立助手脚本提权安装、重新拉起。
 * 覆盖银河麒麟 / 统信 UOS 桌面版的 arm64 与 c86(x86_64) 架构；这两种架构在
 * Electron/Node 里分别表现为 process.arch === 'arm64' 与 'x64'。
 * 与 Windows(NSIS) / macOS(.app) 对齐：用户确认后自动完成，不需手工 dpkg -i。
 */
import { spawn } from 'node:child_process'
import { chmod, mkdir, open, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/** Debian ar 归档魔数。 */
const AR_MAGIC = '!<arch>\n'
const AR_HEADER_SIZE = 60
/** 助手等待旧进程退出的最长秒数，避免极端情况下永久挂起。 */
const EXIT_WAIT_SECONDS = 120

export interface LinuxInstallerOptions {
  /** 下载并校验过的 .deb 路径。 */
  readonly debPath: string
  /** 当前运行的可执行文件绝对路径（app.getPath('exe')），安装后由新版本覆盖。 */
  readonly executablePath: string
  /** 当前应用进程号；助手等它退出后再安装，避免覆盖正在运行的二进制。 */
  readonly pid: number
  /** 助手脚本与日志的暂存目录，通常位于 userData/updates/staging/<version>。 */
  readonly stagingDirectory: string
  /** 助手进程日志路径。 */
  readonly logFile: string
  /** 启动助手进程；测试注入点。 */
  readonly launchDetached?: (scriptPath: string) => Promise<void>
  /** 平台判断注入点，默认 process.platform。 */
  readonly platform?: string
}

/** POSIX 单引号转义：路径里的空格、引号不能破坏脚本结构。 */
export function shellQuote(value: string): string {
  return `'${value.replaceAll('\'', '\'\\\'\'')}'`
}

export interface DebMembers {
  readonly magic: string
  readonly names: string[]
}

/** 解析 ar 归档的成员名，用于校验 deb 结构；非 ar 文件返回空成员列表。 */
export function inspectDebMembers(bytes: Buffer): DebMembers {
  const magic = bytes.subarray(0, AR_MAGIC.length).toString('latin1')
  if (magic !== AR_MAGIC) return { magic, names: [] }
  const names: string[] = []
  let offset = AR_MAGIC.length
  while (offset + AR_HEADER_SIZE <= bytes.length) {
    const header = bytes.subarray(offset, offset + AR_HEADER_SIZE).toString('latin1')
    const name = header.slice(0, 16).trim().replace(/\/+$/u, '')
    const sizeField = header.slice(48, 58).trim()
    if (!/^\d+$/u.test(sizeField)) break
    const size = Number(sizeField)
    names.push(name)
    offset += AR_HEADER_SIZE + size + (size % 2)
  }
  return { magic, names }
}

/** 校验是否为一个包含 debian-binary / control.tar / data.tar 的有效 Debian 归档。 */
export function verifyLinuxDeb(bytes: Buffer): boolean {
  const { magic, names } = inspectDebMembers(bytes)
  if (magic !== AR_MAGIC) return false
  const required = ['debian-binary', 'control.tar', 'data.tar']
  return required.every(prefix => names.some(name => name.startsWith(prefix)))
}

/**
 * 从磁盘按 ar 成员头逐个读取校验，不把整包（可能数百 MB）读进内存。
 * 只检查成员名与魔数，与 verifyLinuxDeb 判定口径一致。
 */
export async function verifyLinuxDebFile(path: string): Promise<boolean> {
  const handle = await open(path, 'r')
  try {
    const stat = await handle.stat()
    if (stat.size < AR_MAGIC.length) return false
    const magicBuf = Buffer.alloc(AR_MAGIC.length)
    await handle.read(magicBuf, 0, magicBuf.length, 0)
    if (magicBuf.toString('latin1') !== AR_MAGIC) return false
    const required = ['debian-binary', 'control.tar', 'data.tar']
    const found = new Set<string>()
    let offset = AR_MAGIC.length
    const header = Buffer.alloc(AR_HEADER_SIZE)
    while (offset + AR_HEADER_SIZE <= stat.size) {
      const { bytesRead } = await handle.read(header, 0, AR_HEADER_SIZE, offset)
      if (bytesRead < AR_HEADER_SIZE) break
      const name = header.toString('latin1', 0, 16).trim().replace(/\/+$/u, '')
      const sizeField = header.toString('latin1', 48, 58).trim()
      if (!/^\d+$/u.test(sizeField)) break
      const size = Number(sizeField)
      for (const prefix of required) {
        if (name.startsWith(prefix)) found.add(prefix)
      }
      if (found.size === required.length) return true
      offset += AR_HEADER_SIZE + size + (size % 2)
    }
    return false
  } finally {
    await handle.close()
  }
}

/**
 * 生成独立助手脚本：等主进程退出 → 提权执行 dpkg -i → 重新拉起应用。
 * 提权顺序：已是 root 直接装；否则优先 pkexec（麒麟/统信桌面 PolicyKit 授权框），
 * 再退到免密 sudo；都不可用时记日志并拉起旧版，避免把用户留在无应用状态。
 */
export function linuxInstallScript(input: {
  readonly pid: number
  readonly debPath: string
  readonly executablePath: string
  readonly logFile: string
  readonly waitSeconds?: number
}): string {
  const deb = shellQuote(input.debPath)
  const app = shellQuote(input.executablePath)
  const waitSeconds = input.waitSeconds ?? EXIT_WAIT_SECONDS
  return `#!/bin/sh
# WorkDSH Linux 在线更新助手：等待主进程退出后提权安装 deb 并重新拉起应用。
exec >>${shellQuote(input.logFile)} 2>&1
echo "[$(/bin/date '+%Y-%m-%dT%H:%M:%S%z')] waiting for pid ${input.pid}"
i=0
while kill -0 ${input.pid} 2>/dev/null; do
  i=$((i + 1))
  [ "$i" -gt ${waitSeconds} ] && break
  /bin/sleep 1
done

install_deb() {
  if [ "$(/usr/bin/id -u)" = "0" ]; then
    /usr/bin/dpkg -i ${deb}
  elif command -v pkexec >/dev/null 2>&1; then
    pkexec /usr/bin/dpkg -i ${deb}
  elif command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
    sudo -n /usr/bin/dpkg -i ${deb}
  else
    echo "no privilege escalation available (need root, pkexec or passwordless sudo)"
    return 1
  fi
}

if install_deb; then
  echo "[$(/bin/date '+%Y-%m-%dT%H:%M:%S%z')] installed"
else
  echo "[$(/bin/date '+%Y-%m-%dT%H:%M:%S%z')] install failed"
fi
nohup ${app} >/dev/null 2>&1 &
`
}

function launchDetached(scriptPath: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = spawn('/bin/sh', [scriptPath], {
      detached: true,
      stdio: 'ignore',
      shell: false,
    })
    const cleanup = (): void => {
      child.off('error', onError)
      child.off('spawn', onSpawn)
    }
    const onError = (error: Error): void => {
      cleanup()
      reject(error)
    }
    const onSpawn = (): void => {
      cleanup()
      child.unref()
      resolve()
    }
    child.once('error', onError)
    child.once('spawn', onSpawn)
  })
}

/**
 * 校验 deb 后启动独立安装助手；调用方随后退出应用，由助手完成提权安装与重新拉起。
 */
export async function launchLinuxInstaller(options: LinuxInstallerOptions): Promise<void> {
  if ((options.platform ?? process.platform) !== 'linux') {
    throw new Error('当前平台不支持 Linux deb 升级')
  }
  if (!await verifyLinuxDebFile(options.debPath)) throw new Error('安装包不是有效的 Debian 归档')

  await mkdir(dirname(options.logFile), { recursive: true })
  await mkdir(options.stagingDirectory, { recursive: true, mode: 0o700 })
  const scriptPath = join(options.stagingDirectory, 'install.sh')
  await writeFile(scriptPath, linuxInstallScript({
    pid: options.pid,
    debPath: options.debPath,
    executablePath: options.executablePath,
    logFile: options.logFile,
  }), { mode: 0o700 })
  await chmod(scriptPath, 0o700)
  await (options.launchDetached ?? launchDetached)(scriptPath)
}
