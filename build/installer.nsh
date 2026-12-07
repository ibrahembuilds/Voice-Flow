; Voice Flow installer hooks (electron-builder NSIS).
; Stop the app and its speech engine (voiceflow-engine.exe, a child process) so their files are not
; locked, and on uninstall remove the "start at login" entry so nothing is left behind.
!macro customUnInstall
  nsExec::Exec 'taskkill /IM "Voice Flow.exe" /F /T'
  nsExec::Exec 'taskkill /IM "voiceflow-engine.exe" /F'
  nsExec::Exec 'schtasks /Delete /TN "Voice Flow (wake)" /F'
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "app.voiceflow.desktop"
!macroend

; Make sure an older running copy does not block the upgrade.
!macro customInit
  nsExec::Exec 'taskkill /IM "Voice Flow.exe" /F /T'
  nsExec::Exec 'taskkill /IM "voiceflow-engine.exe" /F'
!macroend
