; Windows asks before a program listens on the network. The mobile app and
; the other nodes reach the core on the mesh port, and nodes on the same
; network find each other with beacons on UDP 7711, so the installer allows
; both with the administrator consent, only when a rule is missing: updates
; run the installer again and must not ask each time.
!macro customInstall
  nsExec::ExecToStack 'netsh advfirewall firewall show rule name="Dory"'
  Pop $0
  Pop $1
  ${if} $0 != 0
    ExecShellWait "runas" "netsh" 'advfirewall firewall add rule name="Dory" dir=in action=allow protocol=TCP localport=7710 profile=any' SW_HIDE
  ${endif}
  nsExec::ExecToStack 'netsh advfirewall firewall show rule name="Dory discovery"'
  Pop $0
  Pop $1
  ${if} $0 != 0
    ExecShellWait "runas" "netsh" 'advfirewall firewall add rule name="Dory discovery" dir=in action=allow protocol=UDP localport=7711 profile=any' SW_HIDE
  ${endif}
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    ExecShellWait "runas" "netsh" 'advfirewall firewall delete rule name="Dory"' SW_HIDE
    ExecShellWait "runas" "netsh" 'advfirewall firewall delete rule name="Dory discovery"' SW_HIDE
  ${endif}
!macroend
