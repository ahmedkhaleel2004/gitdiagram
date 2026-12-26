# Starts the diagram model on 127.0.0.1:8899: hidden, detached, warmed up. Nothing starts by itself.
#   powershell -NoProfile -ExecutionPolicy Bypass -File C:\Users\ahmed\tools\diagram-gpu\start-diagrams.ps1
# Stop with stop-diagrams.ps1. -NoGuard leaves out the watcher that stops it for a game or low RAM.
param([int]$Port=8899,[switch]$NoGuard)
$d='C:\Users\ahmed\tools\diagram-gpu'
$e="$d\engine\basalt-v0.10.0-windows-x64"
& "$d\stop-diagrams.ps1"
$a=@(
  "serve $d\packs\stq250.basalt --host 127.0.0.1 --port $Port --gpu 0"
  '--max-running 4 --max-context 6144'                                        # four at once; more wait without a limit
  '--kv nvfp4 --vram-reserve-mib 256 --adapt-swaps 0'                         # keeps every expert on the card
  '--resident-budget-gib 0.5 --ram-reserve-mib 3072'                          # the RAM it may pin
  '--prompt-cache 2 --prompt-cache-root 512 --checkpoint-pool-mib 256'        # reads the shared system prompt once
  '--conversation-idle-seconds 1 --conversation-cache-min-tokens 100000'      # forgets a finished diagram at once
  '--gbnf-grammar on'                                                         # accepts the strict answer grammar
) -join ' '
$si=New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ShowWindow=[uint16]0}
function Hidden([string]$line,[string]$dir){ $null=Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine=$line;CurrentDirectory=$dir;ProcessStartupInformation=$si} }
New-Item -ItemType Directory -Force "$d\logs" | Out-Null
Hidden "cmd /c $e\bin\basalt.exe $a > $d\logs\engine.log 2>&1" $e
if(-not $NoGuard){ Hidden "powershell -NoProfile -ExecutionPolicy Bypass -File $d\guard-diagrams.ps1" $d }
$t=Get-Date; $ok=$false
while(((Get-Date)-$t).TotalSeconds -lt 90){
  try{ if((Invoke-RestMethod "http://127.0.0.1:$Port/health" -TimeoutSec 2).loaded){ $ok=$true; break } }catch{}
  if(((Get-Date)-$t).TotalSeconds -gt 8 -and -not (Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like "$d\*" })){ break }
  Start-Sleep -Milliseconds 500
}
if(-not $ok){ 'did not start'; Get-Content "$d\logs\engine.log" -Tail 8; exit 1 }
"ready in $([int]((Get-Date)-$t).TotalSeconds) s on http://127.0.0.1:$Port/v1"
nvidia-smi --query-gpu=memory.used,memory.total --format=csv,noheader
