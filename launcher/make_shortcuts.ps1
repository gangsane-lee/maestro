# Create "MAESTRO Web" shortcuts (Desktop + Start Menu).
# ASCII-only comments on purpose (PS 5.1 BOM issue).

$ErrorActionPreference = 'Stop'
$Here = $PSScriptRoot
$Vbs = Join-Path $Here 'launch.vbs'
$Icon = Join-Path $Here 'resources\icon.ico'

$targets = @(
  (Join-Path ([Environment]::GetFolderPath('Desktop')) 'MAESTRO Web.lnk'),
  (Join-Path ([Environment]::GetFolderPath('StartMenu')) 'Programs\MAESTRO Web.lnk')
)

$ws = New-Object -ComObject WScript.Shell
foreach ($lnkPath in $targets) {
  $lnk = $ws.CreateShortcut($lnkPath)
  $lnk.TargetPath = 'wscript.exe'
  $lnk.Arguments = ('"{0}"' -f $Vbs)
  $lnk.WorkingDirectory = $Here
  if (Test-Path $Icon) { $lnk.IconLocation = $Icon }
  $lnk.Description = 'MAESTRO Web (Edge app mode)'
  $lnk.Save()
  Write-Host "[OK] $lnkPath"
}
