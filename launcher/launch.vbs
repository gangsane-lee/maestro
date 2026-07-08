' MAESTRO Web - run launch.ps1 fully hidden (no console flash).
' Use the absolute powershell.exe path: a bare "powershell.exe" can resolve before
' PATH is ready (early logon) and fail as Permission denied 800A0046. This is a
' user-initiated launcher, so we deliberately do NOT swallow errors here -- if it
' cannot open, the user should see why (unlike the silent watchdog in
' build\run_hidden.vbs).
Dim shell, scriptDir, ps
Set shell = CreateObject("WScript.Shell")
scriptDir = Left(WScript.ScriptFullName, InStrRev(WScript.ScriptFullName, "\"))
ps = shell.ExpandEnvironmentStrings("%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe")
shell.Run """" & ps & """ -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & scriptDir & "launch.ps1""", 0, False
