; 业界动态监测 · 单文件绿色版（一个 exe，双击即运行，不安装）。Built by scripts/build-win.mjs with makensis.
; 第一次运行时把程序解压到 %LOCALAPPDATA%\NewsMonitor\app-<版本> 缓存（显示进度），之后双击直接启动。
; 数据与日志默认放在 exe 旁边的 NewsMonitor-data 文件夹；设置与 API Key 在系统用户文件夹（与其他版本共用）。
; Defines: VERSION, BUILDID, SRC, OUTFILE, ICON, [PRESET]
Unicode true
ManifestDPIAware true
SetCompressor /SOLID lzma
SetCompressorDictSize 64

!define APPNAME "业界动态监测"
!define EXE "NewsMonitor.exe"

Name "${APPNAME}"
Caption "${APPNAME} v${VERSION} · 首次启动准备中"
OutFile "${OUTFILE}"
Icon "${ICON}"
RequestExecutionLevel user
BrandingText "${APPNAME} v${VERSION} · 绿色版"
AutoCloseWindow true
ShowInstDetails nevershow
InstallDir "$LOCALAPPDATA\NewsMonitor\app-${BUILDID}"

!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "LogicLib.nsh"
!define MUI_ICON "${ICON}"
!define MUI_INSTFILESPAGE_FINISHHEADER_TEXT "准备完成"
!define MUI_INSTFILESPAGE_FINISHHEADER_SUBTEXT "正在启动 ${APPNAME}…"
!define MUI_PAGE_HEADER_TEXT "正在准备 ${APPNAME}"
!define MUI_PAGE_HEADER_SUBTEXT "只在第一次运行（或新版本）时解压一次，之后双击即可直接启动。"
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=${LANG_SIMPCHINESE} "ProductName" "${APPNAME}"
VIAddVersionKey /LANG=${LANG_SIMPCHINESE} "FileDescription" "${APPNAME}（单文件绿色版）"
VIAddVersionKey /LANG=${LANG_SIMPCHINESE} "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=${LANG_SIMPCHINESE} "ProductVersion" "${VERSION}"
VIAddVersionKey /LANG=${LANG_SIMPCHINESE} "LegalCopyright" "© 2026 News Monitor"

Function Launch
  ; green: default data directory and log beside this exe (falls back to the user folder when not writable)
  CreateDirectory "$EXEDIR\NewsMonitor-data"
  System::Call 'kernel32::SetEnvironmentVariable(t "NM_PORTABLE", t "1")i'
  System::Call 'kernel32::SetEnvironmentVariable(t "NM_PORTABLE_DIR", t "$EXEDIR\NewsMonitor-data")i'
  System::Call 'kernel32::SetEnvironmentVariable(t "NM_SINGLE_EXE", t "$EXEPATH")i'
  ${If} ${FileExists} "$EXEDIR\NewsMonitor.preset.json"
    System::Call 'kernel32::SetEnvironmentVariable(t "NM_PRESET_FILE", t "$EXEDIR\NewsMonitor.preset.json")i'
  ${ElseIf} ${FileExists} "$INSTDIR\NewsMonitor.preset.json"
    System::Call 'kernel32::SetEnvironmentVariable(t "NM_PRESET_FILE", t "$INSTDIR\NewsMonitor.preset.json")i'
  ${EndIf}
  ${GetParameters} $R0
  Exec '"$INSTDIR\${EXE}" $R0'
FunctionEnd

Function .onInit
  ; one launcher at a time while unpacking (a second double-click just waits for the first)
  System::Call 'kernel32::CreateMutex(p 0, i 1, t "NewsMonitorSfx-${BUILDID}") p .r0 ?e'
  Pop $1
  ${If} $1 = 183
    Quit
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\.complete"
  ${AndIf} ${FileExists} "$INSTDIR\${EXE}"
    Call Launch
    Quit
  ${EndIf}
FunctionEnd

Section "app"
  SetDetailsPrint textonly
  DetailPrint "正在解压程序文件…"
  SetDetailsPrint none
  RMDir /r "$INSTDIR"
  SetOutPath "$INSTDIR"
  File /r "${SRC}\*.*"
!ifdef PRESET
  File "/oname=NewsMonitor.preset.json" "${PRESET}"
!endif
  FileOpen $0 "$INSTDIR\.complete" w
  FileWrite $0 "${BUILDID}"
  FileClose $0
  ; remove caches of other versions. A copy that is still running must not lose files (it loads modules lazily),
  ; so rename first: Windows refuses to rename a folder whose exe is running — then it stays until next time.
  FindFirst $2 $3 "$LOCALAPPDATA\NewsMonitor\app-*"
  ${DoWhile} $3 != ""
    ${If} "$LOCALAPPDATA\NewsMonitor\$3" != "$INSTDIR"
      ClearErrors
      Rename "$LOCALAPPDATA\NewsMonitor\$3" "$LOCALAPPDATA\NewsMonitor\old-$3"
    ${EndIf}
    FindNext $2 $3
  ${Loop}
  FindClose $2
  FindFirst $2 $3 "$LOCALAPPDATA\NewsMonitor\old-*"
  ${DoWhile} $3 != ""
    RMDir /r "$LOCALAPPDATA\NewsMonitor\$3"
    FindNext $2 $3
  ${Loop}
  FindClose $2
  SetDetailsPrint textonly
  DetailPrint "正在启动…"
SectionEnd

Function .onInstSuccess
  Call Launch
FunctionEnd
