# Tidyrow Audit server supervisor (Company 360 + 15-min growth handoff interval).
# - Single instance: exits if 127.0.0.1:8788 already answers.
# - Restarts the server after a crash (backoff 10 s -> max 60 s); stops after 20 crashes within 1 hour.
# - Logs: C:/example/tidyrow-source\logs\serve-YYYYMMDD.log (14 days kept).
# - Reads only .env via node --env-file; prints no secrets.
param(
  [string]$Root = 'C:/example/tidyrow-source',
  [int]$Port = 8788
)
$ErrorActionPreference = 'Stop'
$logDir = Join-Path $Root 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
Get-ChildItem $logDir -Filter 'serve-*.log' | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-14) } | Remove-Item -Force -ErrorAction SilentlyContinue

function Write-ServeLog([string]$message) {
  $file = Join-Path $logDir ("serve-{0}.log" -f (Get-Date -Format 'yyyyMMdd'))
  Add-Content -Path $file -Value ("{0} [supervisor] {1}" -f (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'), $message) -Encoding utf8
}

function Test-ServerUp {
  try { (Invoke-WebRequest -Uri "http://127.0.0.1:$Port/api/automation" -UseBasicParsing -TimeoutSec 5).StatusCode -eq 200 } catch { $false }
}

if (Test-ServerUp) { Write-ServeLog "already running on port $Port - supervisor exits"; exit 0 }

$node = (Get-Command node -ErrorAction Stop).Source
$crashes = New-Object System.Collections.Generic.List[datetime]
$delay = 10
Write-ServeLog "start (node $node)"
while ($true) {
  $file = Join-Path $logDir ("serve-{0}.log" -f (Get-Date -Format 'yyyyMMdd'))
  $started = Get-Date
  $proc = Start-Process -FilePath $node -ArgumentList @('--env-file=.env', 'dist/cli.js', 'serve') -WorkingDirectory $Root `
    -RedirectStandardOutput "$file.out" -RedirectStandardError "$file.err" -WindowStyle Hidden -PassThru
  $proc.WaitForExit()
  foreach ($stream in @("$file.out", "$file.err")) {
    if (Test-Path $stream) { Get-Content $stream | Add-Content -Path $file -Encoding utf8; Remove-Item $stream -Force }
  }
  Write-ServeLog ("server exited with code {0} after {1:N0} s" -f $proc.ExitCode, ((Get-Date) - $started).TotalSeconds)
  if (((Get-Date) - $started).TotalMinutes -gt 10) { $delay = 10 }
  $crashes.Add((Get-Date))
  $recent = @($crashes | Where-Object { $_ -gt (Get-Date).AddHours(-1) })
  if ($recent.Count -ge 20) { Write-ServeLog 'too many crashes within 1 hour - supervisor stops (check the log)'; exit 1 }
  if (Test-ServerUp) { Write-ServeLog "another instance answers on port $Port - supervisor exits"; exit 0 }
  Start-Sleep -Seconds $delay
  $delay = [Math]::Min($delay * 2, 60)
}
