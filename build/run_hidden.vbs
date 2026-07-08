' Launch the backend starter completely hidden (no console flash at logon).
' Use the absolute powershell.exe path: at early logon the PATH may not yet be
' ready, and a bare "powershell.exe" can fail (reported as Permission denied 800A0046).
'
' Why On Error Resume Next + retry: this task is LogonType=Interactive, so any
' runtime error here pops a MODAL dialog on the user's screen. Defender's behavior
' monitor intermittently denies wscript.exe the right to spawn
' "powershell.exe -ExecutionPolicy Bypass -WindowStyle Hidden" (CreateProcess ->
' ACCESS_DENIED -> VBScript runtime error 800A0046 "Permission denied"). That
' denial is transient and leaves no detection record. The 5-minute watchdog
' already retries, so a failed tick must be SILENT, never a popup. We also retry a
' few times within the tick to shorten the gap before the backend comes back up.
On Error Resume Next

Dim shell, scriptDir, ps, cmd, attempt
Set shell = CreateObject("WScript.Shell")
scriptDir = Left(WScript.ScriptFullName, InStrRev(WScript.ScriptFullName, "\"))
ps = shell.ExpandEnvironmentStrings("%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe")
cmd = """" & ps & """ -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & scriptDir & "start_backend_service.ps1"""

For attempt = 1 To 3
  Err.Clear
  shell.Run cmd, 0, False
  If Err.Number = 0 Then Exit For
  WScript.Sleep 2000   ' brief backoff, then retry within this tick (silently)
Next
