# MAESTRO run script (web version).
# Electron was removed on 2026-06-12 - the UI now runs as an Edge app window.
# Delegates to the in-repo launcher (backend ensure + Edge app window).
# ASCII-only comments on purpose (PS 5.1 BOM issue).

& (Join-Path $PSScriptRoot 'launcher\launch.ps1')
