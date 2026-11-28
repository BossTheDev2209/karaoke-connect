; Remove the link handler registered by the retired standalone audio bridge.
!macro NSIS_HOOK_POSTINSTALL
  DeleteRegKey HKCU "Software\Classes\kcbridge"
!macroend
