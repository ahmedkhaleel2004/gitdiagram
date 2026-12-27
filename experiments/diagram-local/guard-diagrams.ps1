# Watches free RAM and games every 3 s, and stops the diagram engine for either (guard.log says why and when).
# It never starts it again. Started by start-diagrams.ps1; ends with the engine.
param([int]$MinFreeMb=6144)
$d='C:\Users\ahmed\tools\diagram-gpu'
$ram=New-Object Diagnostics.PerformanceCounter('Memory','Available MBytes')
$low=0; $missing=0
while($true){
  Start-Sleep 3
  $engine=Get-Process basalt -EA SilentlyContinue | Where-Object { $_.Path -like "$d\*" }
  if($engine){ $missing=0 } elseif(++$missing -ge 10){ exit }
  $free=[int]$ram.NextValue()
  if($free -lt $MinFreeMb){ $low++ } else { $low=0 }
  $game=Get-Process | Where-Object { $_.Path -notmatch 'wallpaper_engine' -and ($_.Path -match 'steamapps\\common|\\VALORANT\\|Epic Games\\(?!Launcher)|XboxGames' -or $_.ProcessName -match '^(javaw|VALORANT.*|Minecraft.*|cs2)$') } | Select-Object -First 1
  $why=if($game){ "game $($game.ProcessName)" } elseif($low -ge 3){ "only $free MB of RAM free" }
  if($why){
    "$(Get-Date -Format s) stopped: $why" | Add-Content "$d\logs\guard.log"
    Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like "$d\*" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -EA SilentlyContinue }
    exit
  }
}
