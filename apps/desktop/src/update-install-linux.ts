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
  /** 安装结果标记文件路径；默认与日志同目录。 */
  readonly statusFile?: string
  /** 为 false 时只生成脚本不启动，交由调用方（如进度助手进程）执行。默认 true。 */
  readonly launch?: boolean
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
 *
 * 关键：Debian 包名曾由 dsh-plugin-desktop 改为 police-assistant，两个包名拥有相同的
 * /opt/警务助手 与 /usr/bin/PoliceAssistant 文件。若目标机已装旧包名，直接 `dpkg -i`
 * 新 deb 会因文件归属冲突而报错（trying to overwrite ... which is also in package），
 * 静默失败后仍拉起旧版。因此安装前先按 control 里的 Package 名精确卸载同文件的旧包，
 * 再安装新包；同时写结果标记，便于主程序在重启后向用户提示失败原因。
 *
 * 提权顺序：已是 root 直接装；否则优先免密 sudo（绝不弹密码框），再退到 pkexec
 * （麒麟/统信桌面 PolicyKit 授权框，需带 DISPLAY/DBUS 会话环境）；都不可用时记日志
 * 并拉起旧版，避免把用户留在无应用状态。
 *
 * 并发防护：连续触发更新会留下多个助手，其中残留的旧版本助手（如 1.0.18）引用的
 * update.deb 可能已被清理。若无防护，它们会与新助手争抢 dpkg 前端锁（导致
 * dpkg-deb 被信号中断），并把已成功的 install-status.json 覆盖成 dpkg-failed，
 * 使新版本启动后误报“更新未成功”。因此这里做四件事：
 *   1. dpkg 临界区用 flock 串行化；
 *   2. 安装前确认 deb 仍存在，残留助手直接跳过且不写失败标记；
 *   3. 相同版本或更高版本也允许覆盖安装（含重装/修复场景），不再因已装版本跳过；
 *      并发冲突交由 flock 串行化与 dpkg 前端锁重试处理；
 *   4. 状态原子写，失败标记不得覆盖同一版本的成功标记，失败时核对实际版本避免误报。
 */
export function linuxInstallScript(input: {
  readonly pid: number
  readonly debPath: string
  readonly executablePath: string
  readonly logFile: string
  readonly statusFile?: string
  readonly waitSeconds?: number
}): string {
  const deb = shellQuote(input.debPath)
  const app = shellQuote(input.executablePath)
  const statusPath = input.statusFile ?? join(dirname(input.logFile), 'install-status.json')
  const status = shellQuote(statusPath)
  const lock = shellQuote(join(dirname(statusPath), 'install.lock'))
  const waitSeconds = input.waitSeconds ?? EXIT_WAIT_SECONDS
  return `#!/bin/sh
# WorkDSH Linux 在线更新助手：等待主进程退出后提权安装 deb 并重新拉起应用。
exec >>${shellQuote(input.logFile)} 2>&1
status_file=${status}
lock_file=${lock}
script_dir="$(/usr/bin/dirname "$0")"
write_status() {
  tmp="$status_file.tmp.$$"
  printf '%s\\n' "$1" > "$tmp" 2>/dev/null && /bin/mv -f "$tmp" "$status_file" 2>/dev/null || true
}
write_failure() {
  # 同一版本已经成功时保留成功标记，避免残留的重复助手把它覆盖成失败；
  # 新版本真正失败时仍照常写失败，以便重启后提示用户。
  if [ -f "$status_file" ] && /bin/grep -q '"ok":[[:space:]]*true' "$status_file" 2>/dev/null \\
     && /bin/grep -q '"version":"'"$pkg_ver"'"' "$status_file" 2>/dev/null; then
    echo "[$(/bin/date '+%Y-%m-%dT%H:%M:%S%z')] same version already succeeded; keep status"
    return 0
  fi
  write_status "$1"
}
skip_and_relaunch() {
  echo "[$(/bin/date '+%Y-%m-%dT%H:%M:%S%z')] $1"
  nohup ${app} >/dev/null 2>&1 &
  exit 0
}

echo "[$(/bin/date '+%Y-%m-%dT%H:%M:%S%z')] waiting for pid ${input.pid}"
i=0
while kill -0 ${input.pid} 2>/dev/null; do
  i=$((i + 1))
  [ "$i" -gt ${waitSeconds} ] && break
  /bin/sleep 1
done

# deb 可能已被后续更新清理：残留助手不安装、不写失败标记，避免误报与覆盖成功状态。
if [ ! -f ${deb} ]; then
  skip_and_relaunch "stale install: deb missing"
fi
pkg_name="$(/usr/bin/dpkg-deb -f ${deb} Package 2>/dev/null)"
pkg_ver="$(/usr/bin/dpkg-deb -f ${deb} Version 2>/dev/null)"
if [ -z "$pkg_name" ] || [ -z "$pkg_ver" ]; then
  skip_and_relaunch "deb metadata unreadable"
fi
echo "[$(/bin/date '+%Y-%m-%dT%H:%M:%S%z')] deb package=\${pkg_name} version=\${pkg_ver}"

# 相同版本或更高版本也照常覆盖安装（允许重装/修复），不因已装版本而跳过；
# 并发的多个助手由 install-privileged.sh 的 flock 与 dpkg 前端锁重试串行化。

# 把提权安装动作写成独立脚本，避免多层 shell 引号转义。dpkg 临界区用 flock 串行化，
# 防止多个助手并发争抢 dpkg 前端锁；先移除占用相同文件但包名不同的旧包
# （dsh-plugin-desktop <-> police-assistant），再安装新包。
install_sh="$script_dir/install-privileged.sh"
/bin/cat > "$install_sh" <<'EOF'
#!/bin/sh
set -e
target_pkg="$1"
deb_file="$2"
lock_file="$3"
if command -v flock >/dev/null 2>&1; then
  exec 9>>"$lock_file" 2>/dev/null || true
  flock -x 9 2>/dev/null || true
fi
[ -f "$deb_file" ] || { echo "deb missing: $deb_file"; exit 1; }
for old_pkg in dsh-plugin-desktop police-assistant; do
  if [ "$old_pkg" = "$target_pkg" ]; then continue; fi
  if /usr/bin/dpkg-query -W -f='\${Status}' "$old_pkg" 2>/dev/null | /bin/grep -q 'install ok installed'; then
    echo "removing conflicting legacy package: $old_pkg"
    /usr/bin/dpkg --purge "$old_pkg"
  fi
done
# dpkg 前端锁（/var/lib/dpkg/lock-frontend）可能被系统 apt、软件中心或其它用户的助手
# 占用，我们自己的 flock 只串行化了本用户的助手，挡不住外部 dpkg。遇到前端锁冲突时
# 有界重试，而不是立即判失败（截图中的 "另外一个进程已经为 dpkg frontend lock 加锁"）。
attempt=0
while true; do
  attempt=$((attempt + 1))
  if output="$(/usr/bin/dpkg -i "$deb_file" 2>&1)"; then
    printf '%s\n' "$output"
    exit 0
  fi
  printf '%s\n' "$output"
  if printf '%s' "$output" | /bin/grep -q 'dpkg frontend lock' \\
     && [ "$attempt" -lt 12 ]; then
    echo "waiting for dpkg frontend lock (attempt $attempt)"
    /bin/sleep 5
    continue
  fi
  exit 1
done
EOF
/bin/chmod 700 "$install_sh"

install_deb() {
  if [ "$(/usr/bin/id -u)" = "0" ]; then
    /bin/sh "$install_sh" "\${pkg_name}" ${deb} "$lock_file"
  elif command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
    # 优先免密 sudo（-n 绝不弹密码框）：目标机预置免密规则时可全程无感安装，
    # 系统授权框不会弹出，“正在安装更新”进度页也就能完整显示到安装结束。
    sudo -n /bin/sh "$install_sh" "\${pkg_name}" ${deb} "$lock_file"
  elif command -v pkexec >/dev/null 2>&1; then
    # 兜底走 PolicyKit 授权框；pkexec 会清理环境变量，需显式传递桌面会话变量。
    pkexec /usr/bin/env DISPLAY="$DISPLAY" XAUTHORITY="$XAUTHORITY" DBUS_SESSION_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS" XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR" /bin/sh "$install_sh" "\${pkg_name}" ${deb} "$lock_file"
  else
    echo "no privilege escalation available (need root, pkexec or passwordless sudo)"
    write_failure '{"ok":false,"reason":"no-privilege"}'
    return 1
  fi
}

if install_deb; then
  echo "[$(/bin/date '+%Y-%m-%dT%H:%M:%S%z')] installed"
  write_status "{\\"ok\\":true,\\"version\\":\\"\${pkg_ver}\\"}"
else
  echo "[$(/bin/date '+%Y-%m-%dT%H:%M:%S%z')] install failed"
  # 本助手可能因前端锁冲突而失败，但另一个并发助手/系统安装其实已把目标版本装上。
  # 落失败标记前再核对一次实际安装版本，已满足则不报失败，避免重启后误弹“更新未成功”。
  final_ver="$(/usr/bin/dpkg-query -W -f='\${Version}' "$pkg_name" 2>/dev/null || true)"
  final_state="$(/usr/bin/dpkg-query -W -f='\${Status}' "$pkg_name" 2>/dev/null || true)"
  case "$final_state" in
    deinstall*|purge*|not-installed*|'') write_failure '{"ok":false,"reason":"dpkg-failed"}' ;;
    *)
      if [ -n "$final_ver" ] && /usr/bin/dpkg --compare-versions "$final_ver" ge "$pkg_ver" 2>/dev/null; then
        echo "[$(/bin/date '+%Y-%m-%dT%H:%M:%S%z')] target version present despite lock error; keep success"
        write_status "{\\"ok\\":true,\\"version\\":\\"\${pkg_ver}\\"}"
      else
        write_failure '{"ok":false,"reason":"dpkg-failed"}'
      fi
      ;;
  esac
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
export async function launchLinuxInstaller(options: LinuxInstallerOptions): Promise<string> {
  if ((options.platform ?? process.platform) !== 'linux') {
    throw new Error('当前平台不支持 Linux deb 升级')
  }
  if (!await verifyLinuxDebFile(options.debPath)) throw new Error('安装包不是有效的 Debian 归档')

  await mkdir(dirname(options.logFile), { recursive: true })
  await mkdir(options.stagingDirectory, { recursive: true, mode: 0o700 })
  const scriptPath = join(options.stagingDirectory, 'install.sh')
  const statusFile = options.statusFile ?? join(dirname(options.logFile), 'install-status.json')
  await writeFile(scriptPath, linuxInstallScript({
    pid: options.pid,
    debPath: options.debPath,
    executablePath: options.executablePath,
    logFile: options.logFile,
    statusFile,
  }), { mode: 0o700 })
  await chmod(scriptPath, 0o700)
  if (options.launch !== false) {
    await (options.launchDetached ?? launchDetached)(scriptPath)
  }
  return scriptPath
}
