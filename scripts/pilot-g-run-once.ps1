# Pilot G, krok 2: DOKLADNIE JEDNO wywolanie POST /api/discovery/run z max_pages = 1.
# Uruchamia wlasciciel konta LINKARO, po osobnej zgodzie. Najwyzej 10 nowych kandydatow (jedna strona, rozmiar min(100, 10 - 0 - 0)).
# Ochrona przed drugim przebiegiem: (1) plik znacznika zapisywany PRZED wywolaniem, (2) wymog fetched_count = 0 i 0 kandydatow,
# (3) jedyne aktywne zlecenie musi byc zleceniem pilota G, (4) Discovery runner i codzienne zlecenie CH musza byc nieaktywne.
. "$PSScriptRoot\pilot-g-common.ps1"

Write-Host '== Pilot G: single discovery run (checks first)'
if (Test-Path -LiteralPath $PilotG.RunMarker) { Stop-Pilot "run marker exists ($($PilotG.RunMarker)); discovery for pilot G was already run. A second run is not allowed." }
if (-not (Test-Path -LiteralPath $PilotG.JobFile)) { Stop-Pilot 'job file not found; run pilot-g-create-job.ps1 first' }
$jobId = (Get-Content -LiteralPath $PilotG.JobFile -Raw | ConvertFrom-Json).job_id
if (-not (Test-Uuid $jobId)) { Stop-Pilot 'invalid job id in job file' }

Assert-AutoSendOff
Assert-ForbiddenWorkflowsInactive

# /api/discovery/run zawsze bierze NAJSTARSZE aktywne zlecenie: jedynym aktywnym musi byc pilot G.
$active = Get-ActiveJobs
if ($active.Count -ne 1 -or $active[0] -ne $jobId) { Stop-Pilot "active jobs must be exactly [$jobId], found [$($active -join ', ')]" }
Write-Host 'OK  the only active job is pilot G'

$row = Invoke-PilotSelect "SELECT status, array_to_string(sic_codes, ','), coalesce(location, ''), coalesce(region_filter, ''), target_count, fetched_count, next_start_index, sic_index, created_count FROM discovery_jobs WHERE id = '$jobId'"
$expected = "queued|$($PilotG.Sic)|$($PilotG.Location)|$($PilotG.RegionFilter)|$($PilotG.TargetCount)|0|0|0|0"
if ($row.Count -ne 1 -or $row[0] -ne $expected) { Stop-Pilot "job state differs from a never-run job: got '$($row -join ';')', expected '$expected'" }
Write-Host 'OK  job never run (queued, fetched_count 0, cursor 0, parameters as approved)'

$cands = (Invoke-PilotSelect "SELECT count(*) FROM discovery_candidates WHERE job_id = '$jobId'")[0]
if ($cands -ne '0') { Stop-Pilot "job already has $cands candidates" }
Write-Host 'OK  job has 0 candidates'

$headers = (Get-IngestHeaders) + @{ 'Content-Type' = 'application/json' }

# Znacznik zapisywany PRZED wywolaniem: nawet gdy wywolanie sie nie powiedzie, skrypt nie wykona drugiego przebiegu.
[ordered]@{ job_id = $jobId; started_at = (Get-Date).ToUniversalTime().ToString('o'); max_pages = $PilotG.MaxPages } |
    ConvertTo-Json | Set-Content -LiteralPath $PilotG.RunMarker -Encoding UTF8

$body = @{ max_pages = $PilotG.MaxPages } | ConvertTo-Json -Compress
Write-Host "Calling POST /api/discovery/run $body (one call, no retry)"
try {
    $result = Invoke-RestMethod -Method Post -Uri "$($PilotG.ApiBase)/api/discovery/run" -Headers $headers -Body $body -TimeoutSec 300
} catch {
    Write-Host "ERROR during the single call: $($_.Exception.Message)"
    Write-Host 'The run marker stays in place: do NOT repeat. Report the state to the owner.'
    throw
}
$result | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $PilotG.RunResult -Encoding UTF8

# Stan po przebiegu (SELECT).
$after = Invoke-PilotSelect "SELECT status, fetched_count, filtered_count, existing_count, created_count FROM discovery_jobs WHERE id = '$jobId'"
$candsAfter = [int](Invoke-PilotSelect "SELECT count(*) FROM discovery_candidates WHERE job_id = '$jobId'")[0]
Write-Host "Result state: $($result.state); has_more: $($result.has_more) (ignored: no further calls)"
Write-Host "Job after run (status|fetched|filtered|existing|created): $($after -join ';')"
Write-Host "New candidates: $candsAfter (maximum allowed: $($PilotG.MaxCandidates))"
if ($candsAfter -gt $PilotG.MaxCandidates) { Write-Host 'STOP CRITERION: more candidates than allowed. Report to the owner.' }
Write-Host "Saved response to $($PilotG.RunResult). Do not run this script again."
