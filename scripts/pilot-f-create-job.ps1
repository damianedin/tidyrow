# Pilot F, krok 1: utworzenie JEDNEGO zlecenia Companies House (SIC 69201, location Edinburgh, region Scotland, target 10).
# Uruchamia wlasciciel konta LINKARO. NIE uruchamia discovery: zlecenie zostaje w stanie 'queued'.
# Przerywa, jesli: istnieje plik zlecenia pilota F, jest jakiekolwiek zlecenie queued/running, istnieje zlecenie z SIC 69201,
# Discovery runner lub codzienne zlecenie CH sa aktywne, auto_send nie jest false.
. "$PSScriptRoot\pilot-f-common.ps1"

Write-Host '== Pilot F: create job (checks first)'
if (Test-Path -LiteralPath $PilotF.JobFile) { Stop-Pilot "job file already exists ($($PilotF.JobFile)); the job was created before" }
if (Test-Path -LiteralPath $PilotF.RunMarker) { Stop-Pilot 'run marker already exists; pilot F was already run' }
Assert-AutoSendOff
Assert-ForbiddenWorkflowsInactive

$active = Get-ActiveJobs
if ($active.Count -gt 0) { Stop-Pilot "there is an active discovery job ($($active -join ', ')); not creating another" }
Write-Host 'OK  no queued/running discovery jobs'
$dup = Invoke-PilotSelect "SELECT id || ' ' || status FROM discovery_jobs WHERE '$($PilotF.Sic)' = ANY(sic_codes)"
if ($dup.Count -gt 0) { Stop-Pilot "a job with SIC $($PilotF.Sic) already exists ($($dup -join ', '))" }
Write-Host "OK  no earlier job with SIC $($PilotF.Sic)"

$body = [ordered]@{
    source        = $PilotF.Source
    sic_codes     = @($PilotF.Sic)
    location      = $PilotF.Location
    region_filter = $PilotF.RegionFilter
    target_count  = $PilotF.TargetCount
} | ConvertTo-Json -Compress
Write-Host "Creating job: $body"
$headers = (Get-AdminHeaders) + @{ 'Content-Type' = 'application/json' }
$result = Invoke-RestMethod -Method Post -Uri "$($PilotF.ApiBase)/api/discovery/jobs" -Headers $headers -Body $body -TimeoutSec 30
if (-not (Test-Uuid $result.id)) { Stop-Pilot "unexpected API response: $($result | ConvertTo-Json -Compress)" }

# Weryfikacja zapisanego wiersza (SELECT).
$row = Invoke-PilotSelect "SELECT status, array_to_string(sic_codes, ','), coalesce(location, ''), coalesce(region_filter, ''), target_count, fetched_count FROM discovery_jobs WHERE id = '$($result.id)'"
if ($row.Count -ne 1) { Stop-Pilot 'created job not found in database' }
$expected = "queued|$($PilotF.Sic)|$($PilotF.Location)|$($PilotF.RegionFilter)|$($PilotF.TargetCount)|0"
if ($row[0] -ne $expected) { Stop-Pilot "job row differs: got '$($row[0])', expected '$expected'" }

[ordered]@{ job_id = $result.id; created_at = (Get-Date).ToUniversalTime().ToString('o'); params = ($body | ConvertFrom-Json) } |
    ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $PilotF.JobFile -Encoding UTF8
Write-Host "OK  job created and verified: $($result.id) (status queued, nothing fetched)"
Write-Host "    saved to $($PilotF.JobFile). Discovery was NOT run. Next step: pilot-f-run-once.ps1 (separate approval)."
