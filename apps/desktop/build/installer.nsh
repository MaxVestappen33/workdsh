; Check the exact app process before launching the quit handoff. This preserves
; the #469 fix: unrelated helpers under $INSTDIR must never block an upgrade.
Var pid
; 升级流程标记：$dshUpdating 来自命令行 --updated，$dshInstallCompleted 由安装段置位。
; 两者只在安装器构建里使用；卸载器会展开 customCheckAppRunning，所以那里改为
; 现场解析命令行，避免在卸载器里声明未使用变量（构建把警告当错误）。
!ifndef BUILD_UNINSTALLER
  Var dshInstallCompleted
  Var dshUpdating
  Var dshDirPage
  Var dshDirEdit
  Var dshDirBrowse
  Var dshDirSpaceReq
  Var dshDirSpaceAvail
  Var dshSpaceText
!endif
; Set by the uninstall page below; "1" means the user asked to remove local data.
; Declared only for the uninstaller pass: the installer pass never expands the
; uninstall pages, and an unreferenced variable is a build-breaking warning.
!ifdef BUILD_UNINSTALLER
  Var dshUninstallDeleteUserData
!endif

; ── 安装/卸载/升级耗时打点（纯观测，不改变任何安装行为）──────────────────
; 每个阶段写一个独立小文件到 %TEMP%\workdsh-timing\，文件内容是该阶段的说明；
; 文件的“修改时间”就是时间戳。读取端按修改时间排序、求差，即得到各段耗时。
; 之所以不用 System::Call(GetTickCount)：这个文件在卸载器那趟属于顶层展开，
; 此时插件目录尚未定型，会和 nsDialogs 的 System::Call 冲突导致编译失败。
; 纯 FileOpen/FileWrite 不依赖任何插件；写不开就跳过，绝不影响安装。
; 阶段名固定，每次安装/卸载都会覆盖同名文件，不会累积历史脏数据。
!macro dshTimingMark name label
  CreateDirectory "$TEMP\workdsh-timing"
  ClearErrors
  FileOpen $R7 "$TEMP\workdsh-timing\${name}.txt" w
  StrCmp $R7 "" +3
    FileWrite $R7 "${label}"
    FileClose $R7
!macroend

; Windows 10 is the hard floor for this carrier: Electron 43 dropped Windows 7/8/8.1
; (Chromium 110), and the bundled DSH Node runtime requires Windows 10 as well. Refuse
; the installation instead of leaving a shortcut that cannot start. Expanded from
; .onInit, before any page or file extraction, so Quit aborts the install cleanly.
; The dialog caption follows the installer name derived from productName.
!macro customInit
  ${IfNot} ${AtLeastWin10}
    MessageBox MB_OK|MB_ICONSTOP "警务助手 不支持当前操作系统版本。$\r$\n$\r$\n当前系统低于 Windows 10。$\r$\n警务助手 需要 Windows 10 或更高版本（Windows 10 / 11 / Server 2016 及以上）才能正常运行，$\r$\n安装已中止。$\r$\n$\r$\n请升级到 Windows 10 或更高版本后，再重新运行安装程序。" /SD IDOK
    Quit
  ${EndIf}
  ; 记录本次是否为覆盖升级：--updated 由客户端更新流程传入。
  StrCpy $dshUpdating "0"
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "--updated" $R1
  ${IfNot} ${Errors}
    StrCpy $dshUpdating "1"
  ${EndIf}
  ; T0：安装器进程已进入（.onInit），此后才是页面等待与解压。
  ${If} $dshUpdating == "1"
    !insertmacro dshTimingMark i0-start "T0 安装器进入初始化 mode=update"
  ${Else}
    !insertmacro dshTimingMark i0-start "T0 安装器进入初始化 mode=fresh"
  ${EndIf}
!macroend

!macro customInstall
  StrCpy $dshInstallCompleted "1"
  ; T1：安装段收尾，此处已包含“旧版卸载 + 解压 + 快捷方式 + 注册表”全部工作。
  !insertmacro dshTimingMark i1-section-done "T1 安装段完成（旧版清理/解压/快捷方式/注册表）"
!macroend

; 升级时强制按“仅为我安装”并跳过安装范围页：覆盖升级只能落在原安装位置，
; 再让用户选一次范围既没有意义，也会像许可页一样挡住无人值守的升级流程。
!macro customInstallmode
  StrCpy $isForceCurrentInstall "0"
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "--updated" $R1
  ${IfNot} ${Errors}
    StrCpy $isForceCurrentInstall "1"
  ${EndIf}
!macroend

; ── 安装目录选择页 ────────────────────────────────────────────────────────
; package.json 中关闭了 electron-builder 内置目录页，用自定义 nsDialogs 页面还原
; 原版外观与标准文案，仅通过“浏览”选择文件夹时按需追加 PoliceAssistant：
; - 默认路径保持原样，不做任何修改；
; - 用户手工修改输入框时不追加、不改写（仅把 / 转为 \ 以避免 NSIS 吞斜杠）；
; - 点击“浏览”选择文件夹后，若最后一级目录不是 PoliceAssistant（忽略大小写）则追加；
; - 覆盖升级（--updated）跳过本页并沿用原安装位置。
!macro customHeader
  ; 关闭内置目录页会让 installUtil.nsh 的 setIsTryToKeepShortcuts 少走
  ; allowToChangeInstallationDirectory 分支；这里补回标记以保持原快捷方式语义。
  !define allowToChangeInstallationDirectory
!macroend

!macro customPageAfterChangeDir
  ; 让 MUI 语言文件加载 MUI_TEXT_DIRECTORY_TITLE / SUBTITLE 等标准目录页字符串。
  !define MUI_DIRECTORYPAGE ""
  Page custom dshDirPageCreate dshDirPageLeave

  ; 将 / 统一为 \，输入输出均为 $R0。
  Function dshNormalizeSlashes
    StrCpy $R1 ""
    StrCpy $R2 0
    dsh_sl_loop:
      StrCpy $R3 $R0 1 $R2
      StrCmp $R3 "" dsh_sl_done
      StrCmp $R3 "/" 0 dsh_sl_append
        StrCpy $R3 "\"
      dsh_sl_append:
      StrCpy $R1 "$R1$R3"
      IntOp $R2 $R2 + 1
      Goto dsh_sl_loop
    dsh_sl_done:
    StrCpy $R0 $R1
  FunctionEnd

  ; 规范化“浏览”选中的目录，输入输出均使用 $R0：
  ; - 去除首尾空格与引号
  ; - / 统一为 \
  ; - 去掉末尾多余分隔符（保留盘符根 D:\）
  ; - 最后一级不是 PoliceAssistant（忽略大小写）时追加 \PoliceAssistant
  Function dshNormalizeDir
    dsh_norm_leading:
      StrLen $R1 $R0
      IntCmp $R1 0 dsh_norm_empty
      StrCpy $R2 $R0 1 0
      StrCmp $R2 " " 0 dsh_norm_leading_quote
        IntOp $R1 $R1 - 1
        StrCpy $R0 $R0 $R1 1
        Goto dsh_norm_leading
      dsh_norm_leading_quote:
      StrCmp $R2 "$\"" 0 dsh_norm_leading_done
        IntOp $R1 $R1 - 1
        StrCpy $R0 $R0 $R1 1
        Goto dsh_norm_leading
    dsh_norm_leading_done:
    dsh_norm_trailing:
      StrLen $R1 $R0
      IntCmp $R1 0 dsh_norm_empty
      StrCpy $R2 $R0 1 -1
      StrCmp $R2 " " 0 dsh_norm_trailing_quote
        IntOp $R1 $R1 - 1
        StrCpy $R0 $R0 $R1
        Goto dsh_norm_trailing
      dsh_norm_trailing_quote:
      StrCmp $R2 "$\"" 0 dsh_norm_trimmed
        IntOp $R1 $R1 - 1
        StrCpy $R0 $R0 $R1
        Goto dsh_norm_trailing
    dsh_norm_trimmed:

    Call dshNormalizeSlashes
    StrCpy $R1 $R0

    dsh_norm_trim_sep:
      StrLen $R2 $R1
      IntCmp $R2 0 dsh_norm_empty
      StrCpy $R3 $R1 1 -1
      StrCmp $R3 "\" 0 dsh_norm_trim_sep_done
        IntOp $R2 $R2 - 1
        StrCpy $R1 $R1 $R2
        Goto dsh_norm_trim_sep
    dsh_norm_trim_sep_done:

    StrLen $R4 $R1
    StrCpy $R5 0
    StrCpy $R6 0
    dsh_norm_base_loop:
      IntCmp $R5 $R4 dsh_norm_base_done
      StrCpy $R3 $R1 1 $R5
      StrCmp $R3 "\" 0 dsh_norm_base_next
        IntOp $R6 $R5 + 1
      dsh_norm_base_next:
      IntOp $R5 $R5 + 1
      Goto dsh_norm_base_loop
    dsh_norm_base_done:
    IntOp $R7 $R4 - $R6
    StrCpy $R8 $R1 $R7 $R6

    StrCmp $R8 "PoliceAssistant" dsh_norm_keep
      StrCpy $R0 "$R1\PoliceAssistant"
      Return
    dsh_norm_keep:
      StrCpy $R0 $R1
      Return
    dsh_norm_empty:
      StrCpy $R0 ""
      Return
  FunctionEnd

  ; 把 $R0 中的 KB 数值格式化为 "X.Y GB" / "X.Y MB" 文本，结果写回 $R0。
  Function dshFormatKB
    IntCmp $R0 1048576 dsh_fmt_gb dsh_fmt_mb dsh_fmt_gb
    dsh_fmt_gb:
      StrCpy $1 0
      dsh_fmt_gb_div:
        IntCmp $R0 1048576 dsh_fmt_gb_sub dsh_fmt_gb_done dsh_fmt_gb_sub
      dsh_fmt_gb_sub:
        IntOp $R0 $R0 - 1048576
        IntOp $1 $1 + 1
        Goto dsh_fmt_gb_div
      dsh_fmt_gb_done:
        IntOp $R2 $R0 * 10
        IntOp $R2 $R2 + 524288
        IntOp $R2 $R2 / 1048576
        StrCmp $R2 10 0 dsh_fmt_gb_text
          IntOp $1 $1 + 1
          StrCpy $R2 0
        dsh_fmt_gb_text:
        StrCpy $R0 "$1.$R2 GB"
        Return
    dsh_fmt_mb:
      StrCpy $1 0
      dsh_fmt_mb_div:
        IntCmp $R0 1024 dsh_fmt_mb_sub dsh_fmt_mb_done dsh_fmt_mb_sub
      dsh_fmt_mb_sub:
        IntOp $R0 $R0 - 1024
        IntOp $1 $1 + 1
        Goto dsh_fmt_mb_div
      dsh_fmt_mb_done:
        IntOp $R2 $R0 * 10
        IntOp $R2 $R2 + 512
        IntOp $R2 $R2 / 1024
        StrCmp $R2 10 0 dsh_fmt_mb_text
          IntOp $1 $1 + 1
          StrCpy $R2 0
        dsh_fmt_mb_text:
        StrCpy $R0 "$1.$R2 MB"
        Return
  FunctionEnd

  ; 根据当前 $INSTDIR 更新“所需空间 / 可用空间”显示。
  Function dshUpdateSpace
    ; installer.nsi 中只有一个 install Section（索引 0）；INSTALL_SECTION_ID 在 Section
    ; 声明时才由 NSIS 生成，早于页面宏展开，因此这里直接使用索引 0。
    SectionGetSize 0 $R0
    Call dshFormatKB
    StrCpy $dshSpaceText "$(^SpaceRequired)$R0"
    ${NSD_SetText} $dshDirSpaceReq "$dshSpaceText"

    StrCpy $R1 $INSTDIR
    StrCpy $R2 $INSTDIR 3
    StrCpy $R3 $R2 1 1
    StrCmp $R3 ":" 0 dsh_space_have_path
      StrCpy $R1 $R2
    dsh_space_have_path:
    ${DriveSpace} "$R1" "/D=F /S=K" $R0
    StrCmp $R0 "" dsh_space_done
      Call dshFormatKB
      StrCpy $dshSpaceText "$(^SpaceAvailable)$R0"
      ${NSD_SetText} $dshDirSpaceAvail "$dshSpaceText"
    dsh_space_done:
  FunctionEnd

  ; 点击“浏览”按钮：弹出选文件夹对话框，仅在此路径上按需追加 PoliceAssistant。
  Function dshDirBrowseClick
    Pop $0
    ${NSD_GetText} $dshDirEdit $R0
    Call dshNormalizeSlashes
    StrCpy $R1 $R0
    ; 目标目录尚不存在时，以父目录作为起始位置。
    IfFileExists "$R1\*.*" dsh_browse_pick
      StrLen $R4 $R1
      StrCpy $R3 0
      StrCpy $R5 0
      dsh_browse_parent_loop:
        IntCmp $R5 $R4 dsh_browse_parent_done
        StrCpy $R6 $R1 1 $R5
        StrCmp $R6 "\" 0 dsh_browse_parent_next
          StrCpy $R3 $R5
        dsh_browse_parent_next:
        IntOp $R5 $R5 + 1
        Goto dsh_browse_parent_loop
      dsh_browse_parent_done:
      IntCmp $R3 0 dsh_browse_pick
      IntCmp $R3 2 dsh_browse_parent_drive dsh_browse_parent_general dsh_browse_parent_general
      dsh_browse_parent_drive:
        StrCpy $R1 $R1 3
        Goto dsh_browse_pick
      dsh_browse_parent_general:
        StrCpy $R1 $R1 $R3
    dsh_browse_pick:
    nsDialogs::SelectFolderDialog "$(^DirBrowseText)" "$R1"
    Pop $R2
    StrCmp $R2 "error" dsh_browse_done
    StrCmp $R2 "" dsh_browse_done
    StrCpy $R0 $R2
    Call dshNormalizeDir
    ${NSD_SetText} $dshDirEdit "$R0"
    StrCpy $INSTDIR $R0
    Call dshUpdateSpace
    dsh_browse_done:
    Return
  FunctionEnd

  Function dshDirPageCreate
    ${If} ${isUpdated}
      Abort
    ${EndIf}

    nsDialogs::Create 1018
    Pop $dshDirPage
    ${If} $dshDirPage == error
      Abort
    ${EndIf}

    !insertmacro MUI_HEADER_TEXT "$(MUI_TEXT_DIRECTORY_TITLE)" "$(MUI_TEXT_DIRECTORY_SUBTITLE)"
    ${NSD_CreateLabel} 0u 0u 100% 70u "$(^DirText)"
    Pop $0
    ${NSD_CreateGroupBox} 0u 74u 100% 30u "$(^DirSubText)"
    Pop $0
    ${NSD_CreateText} 8u 84u -70u 14u "$INSTDIR"
    Pop $dshDirEdit
    ${NSD_CreateButton} -58u 84u 50u 14u "$(^BrowseBtn)"
    Pop $dshDirBrowse
    ${NSD_OnClick} $dshDirBrowse dshDirBrowseClick
    ${NSD_CreateLabel} 0u 114u 100% 10u ""
    Pop $dshDirSpaceReq
    ${NSD_CreateLabel} 0u 124u 100% 10u ""
    Pop $dshDirSpaceAvail
    Call dshUpdateSpace
    nsDialogs::Show
  FunctionEnd

  Function dshDirPageLeave
    ; 手工输入路径不做追加/规范化，只修正正斜杠避免 NSIS 给 $INSTDIR 赋值时吞掉斜杠。
    ${NSD_GetText} $dshDirEdit $R0
    Call dshNormalizeSlashes
    StrCpy $INSTDIR $R0
  FunctionEnd
!macroend

!macro customCheckAppRunning
  ; 客户端在线升级：主程序已主动退出，安装期间保留的是独立的进度进程（同名 exe）。
  ; 这种情况下不能再按可执行文件名判定“应用仍在运行”，否则会强杀进度页并多等 30 秒。
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "--updated" $R1
  ${IfNot} ${Errors}
    Goto dsh_installer_app_stopped
  ${EndIf}
  !insertmacro IS_POWERSHELL_AVAILABLE
  !insertmacro FIND_PROCESS "${APP_EXECUTABLE_FILENAME}" $R0
  ${if} $R0 != 0
    Goto dsh_installer_app_stopped
  ${endIf}

  IfFileExists "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0 dsh_installer_scoped_fallback
    ; Newer versions receive this through Electron's single-instance channel.
    ; 2.0.2 ignores it, so the scoped builder fallback remains necessary for
    ; the first upgrade to a version that supports orderly shutdown.
    ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --dsh-installer-quit'
    StrCpy $R1 0

  dsh_installer_wait_for_exit:
    !insertmacro FIND_PROCESS "${APP_EXECUTABLE_FILENAME}" $R0
    ${if} $R0 != 0
      Goto dsh_installer_app_stopped
    ${endIf}
    IntOp $R1 $R1 + 1
    ; Slow disks, antivirus hooks, and a large physical runtime can keep the
    ; process alive after Cordis disposal begins. Give the orderly handoff a
    ; full 30 seconds before escalating to the scoped forced-close path.
    ${if} $R1 < 60
      Sleep 500
      Goto dsh_installer_wait_for_exit
    ${endIf}

  dsh_installer_scoped_fallback:
    ; The patched builder macros match PoliceAssistant.exe, not every executable
    ; below $INSTDIR. They handle pre-handoff releases and stubborn processes.
    MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDOK dsh_installer_stop_app
    Quit

  dsh_installer_stop_app:
    DetailPrint "$(appClosing)"
    ; KILL_PROCESS's tasklist fallback excludes $pid. The installer never has
    ; the application executable name, so zero is a safe sentinel here.
    StrCpy $pid 0
    !insertmacro KILL_PROCESS "${APP_EXECUTABLE_FILENAME}" 0
    Sleep 500
    StrCpy $R1 0

  dsh_installer_wait_for_fallback:
    !insertmacro FIND_PROCESS "${APP_EXECUTABLE_FILENAME}" $R0
    ${if} $R0 != 0
      Goto dsh_installer_app_stopped
    ${endIf}
    IntOp $R1 $R1 + 1
    ${if} $R1 > 1
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY dsh_installer_wait_for_fallback
      Quit
    ${endIf}
    Sleep 1000
    !insertmacro KILL_PROCESS "${APP_EXECUTABLE_FILENAME}" 1
    Sleep 500
    Goto dsh_installer_wait_for_fallback

  dsh_installer_app_stopped:
!macroend

; ── 升级体验：只保留“正在安装”进度页，装完自动重启 ──────────────────────
; 调用方以 `--updated` 且不传 `/S` 启动安装器时，许可页/安装模式页/目录页会被
; skipPageIfUpdated 跳过，完成页由下面替换为“升级时跳过”，用户看到的就是
; 解压进度页；安装段完成后由 .onGUIEnd 拉起新版本，无需用户再去找图标。
!ifndef BUILD_UNINSTALLER
  !macro customFinishPage
    !insertmacro skipPageIfUpdated
    Function dshStartApp
      ${if} ${isUpdated}
        StrCpy $R1 "--updated"
      ${else}
        StrCpy $R1 ""
      ${endif}
      ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$R1"
    FunctionEnd
    !define MUI_FINISHPAGE_RUN
    !define MUI_FINISHPAGE_RUN_FUNCTION "dshStartApp"
    !insertmacro MUI_PAGE_FINISH
  !macroend

  ; 静默升级没有 GUI 回调（.onGUIEnd 不执行），用 .onInstSuccess 在安装成功后
  ; 拉起新版本；普通静默安装（无 --updated）保持装完即退。
  Function .onInstSuccess
    ; T2：安装成功回调，紧接着会拉起新版本。
    !insertmacro dshTimingMark i2-success "T2 安装成功（即将拉起新版本）"
    StrCmp $dshUpdating "1" 0 dsh_instsuccess_done
    StrCmp $dshInstallCompleted "1" 0 dsh_instsuccess_done
    ExecShell "open" "$INSTDIR\${PRODUCT_FILENAME}.exe" "--updated"
  dsh_instsuccess_done:
  FunctionEnd
!endif

; Uninstall option: let the user remove the local data directory.
; app-builder-lib only deletes user data when "--delete-app-data" is passed or
; "deleteAppDataOnUninstall" is configured; this carrier sets neither, so the
; checkbox below is the single explicit way to drop sessions, credentials and
; installed plugins. The install directory itself is always removed by the
; builder and is not part of this choice.
;
; The page functions live inside a macro because NSIS parses Function bodies
; where they are textually included, and this file is included before MUI2 and
; nsDialogs. Expanding them from customUnWelcomePage defers parsing until both
; macro sets exist.
!macro dshUninstallUserDataPage
  Function un.dshUserDataPageCreate
    !insertmacro MUI_HEADER_TEXT "卸载选项" "选择是否一并删除本机保存的用户数据"
    nsDialogs::Create 1018
    Pop $0
    ${if} $0 == error
      Abort
    ${endIf}

    ${NSD_CreateLabel} 0u 0u 100% 30u "用户数据默认保留，位于：$\r$\n$APPDATA\PoliceAssistant$\r$\n其中包含会话记录、登录凭据、已安装插件与个人工作区文件。"
    Pop $1

    ${NSD_CreateCheckbox} 0u 38u 100% 12u "一并删除用户数据目录（删除后无法恢复）"
    Pop $2

    nsDialogs::Show
  FunctionEnd

  Function un.dshUserDataPageLeave
    ${NSD_GetState} $2 $0
    StrCpy $dshUninstallDeleteUserData $0
  FunctionEnd
!macroend

!macro customUnWelcomePage
  !insertmacro dshUninstallUserDataPage
  !insertmacro MUI_UNPAGE_WELCOME
  UninstPage custom un.dshUserDataPageCreate un.dshUserDataPageLeave
!macroend

!macro customUnInit
  ; U0：卸载器进程已进入（un.onInit），此后才开始确认进程退出与删除文件。
  !insertmacro dshTimingMark u0-init "U0 卸载器进入初始化"
!macroend

!macro customUnInstall
  ; U1：卸载段开始，紧接着删除安装目录（升级时这里会把 4 万多个文件逐个改名到
  ; $PLUGINSDIR\old-install，而不是直接删除）。
  !insertmacro dshTimingMark u1-section-start "U1 卸载段开始（即将删除安装目录）"
  ${if} $dshUninstallDeleteUserData == 1
    RMDir /r "$APPDATA\PoliceAssistant"
    DetailPrint "已删除用户数据目录 $APPDATA\PoliceAssistant"
  ${endIf}
!macroend

!ifdef BUILD_UNINSTALLER
  Function un.onUninstSuccess
    ; U2：卸载段结束。U1→U2 就是“删除/改名整棵安装目录 + 快捷方式 + 注册表”的净耗时。
    !insertmacro dshTimingMark u2-section-done "U2 卸载段完成"
  FunctionEnd
!endif
