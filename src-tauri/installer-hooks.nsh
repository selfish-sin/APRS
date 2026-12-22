; v1.5.4 改名（SPEC §26）：以前叫「ARPS制作工会」，Windows 按产品名认程序，新名字会装成另一个。
; 装完新的以后，把旧的卸掉（不带 /DELETEAPPDATA：最近打开的列表两边共用，要留着；制作组文件夹本来就不动）。
; 旧程序正开着就先不卸（下次装新版时再收），不强关别人的窗口。
; 从旧版自动更新过来时，安装程序按「更新」跑、不建快捷方式，所以旧的卸掉以后这里补上。
!define ARPS_OLD_NAME "ARPS制作工会"
!define ARPS_OLD_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${ARPS_OLD_NAME}"

!macro NSIS_HOOK_POSTINSTALL
  Push $R8
  Push $R9
  ReadRegStr $R8 HKCU "${ARPS_OLD_KEY}" "UninstallString"
  ${If} $R8 != ""
    ; 去掉两头的引号，取所在文件夹
    StrCpy $R8 $R8 -1 1
    ${GetParent} $R8 $R9
    ${If} ${FileExists} "$R9\uninstall.exe"
    ${AndIf} $R9 != $INSTDIR
      ; 正开着的 exe 删不掉：先试着打开来写，打不开就是还在用
      ClearErrors
      FileOpen $R8 "$R9\arps-guild.exe" a
      ${IfNot} ${Errors}
        FileClose $R8
        ExecWait '"$R9\uninstall.exe" /S _?=$R9' $R8
        ${If} $R8 = 0
          Delete "$R9\uninstall.exe"
          RMDir "$R9"
          Delete "$SMPROGRAMS\${ARPS_OLD_NAME}.lnk"
          Delete "$DESKTOP\${ARPS_OLD_NAME}.lnk"
          CreateShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
          CreateShortcut "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
        ${EndIf}
      ${EndIf}
    ${EndIf}
  ${EndIf}
  Pop $R9
  Pop $R8
!macroend
