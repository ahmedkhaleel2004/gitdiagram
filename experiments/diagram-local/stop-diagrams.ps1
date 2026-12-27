# Stops the diagram engine and its watcher, found by their folder, and gives the card and RAM back.
$d='C:\Users\ahmed\tools\diagram-gpu'
Get-CimInstance Win32_Process | Where-Object { ($_.ExecutablePath -like "$d\*") -or ($_.Name -eq 'powershell.exe' -and $_.CommandLine -like "*-File $d\guard-diagrams.ps1*") } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -EA SilentlyContinue }
Start-Sleep 1
