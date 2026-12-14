# Pilot kroku E: utworzenie JEDNEGO zlecenia Companies House (SIC 86230, Scotland, cel 10).
# Uruchamia wlasciciel konta LINKARO. Haslo jest czytane z C:/example/tidyrow-source\.env tylko w pamieci i nigdy nie jest wypisywane.
# Skrypt przerywa, jesli jakiekolwiek zlecenie jest w toku albo zlecenie z SIC 86230 juz istnieje (ochrona przed drugim uruchomieniem).
$ErrorActionPreference = 'Stop'
$envFile = 'C:/example/tidyrow-source\.env'
$cfg = @{}
foreach ($line in Get-Content -LiteralPath $envFile) {
    if ($line -match '^\s*(LINKARO_API_URL|LINKARO_API_USER|LINKARO_API_PASSWORD)\s*=\s*(.*?)\s*$') {
        $cfg[$Matches[1]] = $Matches[2].Trim('"').Trim("'")
    }
}
foreach ($k in 'LINKARO_API_URL', 'LINKARO_API_USER', 'LINKARO_API_PASSWORD') {
    if (-not $cfg[$k]) { throw "Brak $k w .env" }
}
$base = $cfg['LINKARO_API_URL'].TrimEnd('/')
$basic = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes("$($cfg['LINKARO_API_USER']):$($cfg['LINKARO_API_PASSWORD'])"))
$headers = @{ Authorization = "Basic $basic" }

$existing = (Invoke-RestMethod -Method Get -Uri "$base/api/discovery/jobs" -Headers $headers).items
$active = @($existing | Where-Object { $_.status -in 'queued', 'running', 'awaiting' })
if ($active.Count -gt 0) { throw "STOP: w LINKARO jest zlecenie w toku ($($active.Count)). Nie tworze drugiego." }
$dup = @($existing | Where-Object { $_.sic_codes -contains '86230' })
if ($dup.Count -gt 0) { throw "STOP: zlecenie z SIC 86230 juz istnieje ($($dup[0].id)). Nie tworze drugiego." }

$body = @{ source = 'companies_house'; sic_codes = @('86230'); region_filter = 'Scotland'; target_count = 10 } | ConvertTo-Json -Compress
Write-Host "Tworze zlecenie: $body"
$result = Invoke-RestMethod -Method Post -Uri "$base/api/discovery/jobs" -Headers ($headers + @{ 'Content-Type' = 'application/json' }) -Body $body
$result | ConvertTo-Json -Depth 4
