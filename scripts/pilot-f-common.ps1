# Pilot F: wspolne stale i kontrole TYLKO DO ODCZYTU. Dolaczany przez pilot-f-create-job.ps1 i pilot-f-run-once.ps1.
# Nie zapisuje niczego w LINKARO ani w n8n. Sekrety sa czytane tylko do pamieci i nigdy nie sa wypisywane.
$ErrorActionPreference = 'Stop'

$PilotF = [ordered]@{
    Source        = 'companies_house'
    Sic           = '69201'
    Location      = 'Edinburgh'
    RegionFilter  = 'Scotland'
    TargetCount   = 10
    MaxPages      = 1
    MaxCandidates = 10
    ApiBase       = 'http://127.0.0.1:8787'
    PgContainer   = 'linkaro-mvp-postgres-1'
    N8nContainer  = 'linkaro-mvp-n8n-1'
    # Workflowy, ktore MUSZA byc nieaktywne: Discovery runner, codzienne zlecenie CH.
    ForbiddenWorkflows = @('ugMCz3Ud55Oof5Qy', 'tWwAEcCaXKbvDMob')
    JobFile       = 'C:/example/tidyrow-source\data\pilot-f-job.json'
    RunMarker     = 'C:/example/tidyrow-source\data\pilot-f-run.done'
    RunResult     = 'C:/example/tidyrow-source\data\pilot-f-run-result.json'
    EnvFile       = 'C:/example/tidyrow-source\.env'
    IngestSecret  = 'D:/example-secrets\ingest_token'
}

function Stop-Pilot([string]$reason) { throw "STOP: $reason" }

# Jedno zapytanie SELECT; zwraca tablice wierszy (pola rozdzielone '|').
function Invoke-PilotSelect([string]$sql) {
    if ($sql -notmatch '^\s*SELECT\b') { Stop-Pilot 'only SELECT is allowed in checks' }
    $out = docker exec $PilotF.PgContainer psql -U mala_owner -d mala_baza -At -F '|' -v ON_ERROR_STOP=1 -c $sql
    if ($LASTEXITCODE -ne 0) { Stop-Pilot "psql failed: $sql" }
    return , [string[]]@($out | Where-Object { $_ -ne '' })
}

function Assert-AutoSendOff {
    $v = Invoke-PilotSelect "SELECT value::text FROM app_settings WHERE key = 'auto_send'"
    if ($v.Count -ne 1 -or $v[0] -notmatch '"enabled":\s*false') { Stop-Pilot "auto_send is not false ($($v -join ';'))" }
    Write-Host 'OK  auto_send = false'
}

function Assert-ForbiddenWorkflowsInactive {
    $active = docker exec $PilotF.N8nContainer n8n list:workflow --active=true 2>$null
    if ($LASTEXITCODE -ne 0) { Stop-Pilot 'cannot list active n8n workflows' }
    foreach ($id in $PilotF.ForbiddenWorkflows) {
        if (@($active | Where-Object { $_ -like "$id|*" }).Count -gt 0) { Stop-Pilot "n8n workflow $id is ACTIVE (must be inactive)" }
    }
    Write-Host 'OK  Discovery runner and daily Companies House job are inactive'
}

function Get-ActiveJobs { Invoke-PilotSelect "SELECT id FROM discovery_jobs WHERE status IN ('queued', 'running') ORDER BY created_at" }

function Get-AdminHeaders {
    $cfg = @{}
    foreach ($line in Get-Content -LiteralPath $PilotF.EnvFile) {
        if ($line -match '^\s*(LINKARO_API_USER|LINKARO_API_PASSWORD)\s*=\s*(.*?)\s*$') { $cfg[$Matches[1]] = $Matches[2].Trim('"').Trim("'") }
    }
    foreach ($k in 'LINKARO_API_USER', 'LINKARO_API_PASSWORD') { if (-not $cfg[$k]) { Stop-Pilot "missing $k in .env" } }
    $basic = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes("$($cfg['LINKARO_API_USER']):$($cfg['LINKARO_API_PASSWORD'])"))
    return @{ Authorization = "Basic $basic" }
}

function Get-IngestHeaders {
    if (-not (Test-Path -LiteralPath $PilotF.IngestSecret)) { Stop-Pilot 'ingest token file not found' }
    $token = (Get-Content -LiteralPath $PilotF.IngestSecret -Raw).Trim()
    if ($token.Length -lt 16) { Stop-Pilot 'ingest token looks invalid' }
    return @{ Authorization = "Bearer $token" }
}

function Test-Uuid([string]$s) { return $s -match '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' }
