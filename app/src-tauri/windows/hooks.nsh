; NOT WIRED: tauri.windows.conf.json does not name this file (bundle.windows.nsis.installerHooks), so no installer
; runs it. The filters it installs broke every caged TCP connect (loopback included) when first measured with them in
; place, and the hook stays unwired until a fixed set has been verified on a Windows machine with the filters installed.
; Re-wire it with "bundle": {"windows": {"nsis": {"installerHooks": "windows/hooks.nsh"}}} and set
; NETWORK_FILTERS_OFFERED in src/sandbox/net_filters.rs at the same time.
;
; NSIS installer hooks (tauri.windows.conf.json: bundle.windows.nsis.installerHooks).
;
; The Windows execution cage (wincage) refuses learner programs' bind() and UDP with Windows Filtering Platform filters
; keyed on its AppContainer's package SID. Adding a filter needs administrator rights; the installer here runs as the
; user (installMode currentUser), so the one step that needs them is run through a single UAC prompt:
; `wincage.exe --install-filters` (idempotent, persistent across reboots; wincage/src/wfp.rs says what they are).
; Declining the prompt (or a silent install, which cannot answer one) leaves the app installed and working: without the
; filters the cage still runs learner code, because the AppContainer and the firewall's policy already drop the traffic
; (measured), and the cage logs the missing filters on every run. The app then tells the learner once, in plain words, and
; Settings offers the same elevated step later; an administrator can also run `wincage.exe --install-filters`.
;
; Not asked when the installer runs silently (/S, the updater's passive mode): an update finds the filters already in
; place from the first install. Removal on uninstall skips an update's uninstall of the old version.
; The install stays per-user (installMode currentUser); only this one step is elevated.

!macro NSIS_HOOK_POSTINSTALL
  ${If} ${FileExists} "$INSTDIR\wincage.exe"
  ${AndIfNot} ${Silent}
    Push $0
    Push $1
    nsExec::ExecToStack '"$INSTDIR\wincage.exe" --check-filters'
    Pop $0
    Pop $1
    ${If} $0 <> 0
      ExecShellWait "runas" "$INSTDIR\wincage.exe" "--install-filters" SW_HIDE
    ${EndIf}
    Pop $1
    Pop $0
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ${If} ${FileExists} "$INSTDIR\wincage.exe"
  ${AndIf} $UpdateMode <> 1
  ${AndIfNot} ${Silent}
    ExecShellWait "runas" "$INSTDIR\wincage.exe" "--remove-filters" SW_HIDE
  ${EndIf}
!macroend
