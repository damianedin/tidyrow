<#
.SYNOPSIS
  Wykrywa (TYLKO ODCZYT), czy vornvex lokalna Tidyrow Audit z firm_id = discovery_candidate_id została już
  promowana do LINKARO companies, i czy w Tidyrow nie powstał duplikat.

.DESCRIPTION
  Trzy niezależne sygnały w LINKARO:
    1. discovery_candidates.promoted_company_id kandydata,
    2. companies.company_number (bez wielkości liter),
    3. companies.domain / companies.website (host bez www).
  Następnie w bazie Tidyrow (otwartej read-only) szuka wpisów z firm_id kandydata, z firm_id znalezionych w LINKARO
  oraz z tym samym hostem strony.

  Skrypt niczego nie zapisuje: w LINKARO wykonuje tylko SELECT, bazę Tidyrow otwiera w trybie readOnly.
  Domyślne parametry dotyczą taltal Dental Practice (SC900029).

  Werdykty:
    NOT_PROMOTED          LINKARO nie ma firmy w companies; wpis lokalny jest jedyny. Nic do zrobienia.
    PROMOTED_NOT_SYNCED   LINKARO ma companies.id, ale Tidyrow jeszcze nie ma tego firm_id (sync nie dostarczył firmy:
                          brak website albo website_status inny niż confirmed/probable, albo sync nie był uruchomiony).
    PROMOTED_DUPLICATE    W Tidyrow są oba wpisy (kandydat i companies.id): wymaga przejęcia (za zgodą: local-remove kandydata).
    PROMOTED_SYNCED       Wpis z companies.id dostarczony przez sync (origin linkaro), wpisu kandydata brak: przejęcie zakończone.
    PROMOTED_SAME_ID_LOCAL Wpis lokalny ma już companies.id (np. Holyrood, Gretna): sync przejmie go sam.
    CONFLICT              Sygnały wskazują różne companies.id: wymaga ręcznej analizy, niczego nie przejmować.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File C:/example/tidyrow-source\scripts\detect-linkaro-promotion.ps1
#>
param(
  [string]$CandidateId   = 'a275f82c-2649-4a4f-82e5-f1326d481d27',
  [string]$CompanyNumber = 'SC900029',
  [string]$Domain        = 'obertal.fictional',
  [string]$Container     = 'linkaro-mvp-postgres-1',
  [string]$TidyrowDb     = 'C:/example/tidyrow-source/data/audit.sqlite'
)
$ErrorActionPreference = 'Stop'

# Walidacja wejścia: wartości trafiają do SQL, więc dopuszczamy tylko ścisłe formaty.
if ($CandidateId -notmatch '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') { throw 'CandidateId: invalid UUID' }
if ($CompanyNumber -notmatch '^[A-Za-z0-9]{8}$') { throw 'CompanyNumber: expected 8 alphanumeric characters' }
if ($Domain -notmatch '^[a-z0-9.-]+\.[a-z]{2,}$') { throw 'Domain: invalid host' }
$CompanyNumber = $CompanyNumber.ToUpper()

function Invoke-LinkaroSelect([string]$sql) {
  $out = docker exec $Container psql -U mala_owner -d mala_baza -At -F '|' -v ON_ERROR_STOP=1 -c $sql
  if ($LASTEXITCODE -ne 0) { throw "psql failed: $sql" }
  # Przecinek zapobiega rozwinięciu jednoelementowej tablicy do pojedynczego napisu.
  return ,[string[]]@($out | Where-Object { $_ -ne '' })
}

Write-Output "== LINKARO (SELECT only)"

# 1. promoted_company_id kandydata
$cand = Invoke-LinkaroSelect "SELECT status, coalesce(promoted_company_id::text,''), updated_at FROM discovery_candidates WHERE id = '$CandidateId'"
if ($cand.Count -eq 0) { Write-Output "1. candidate $CandidateId : NOT FOUND"; $promotedId = '' }
else { $c = $cand[0].Split('|'); $promotedId = $c[1]; Write-Output "1. candidate status=$($c[0]) promoted_company_id=$(if($promotedId){$promotedId}else{'(none)'}) updated_at=$($c[2])" }

# 2 + 3. companies po numerze CH i po domenie/stronie
$hostExpr = "lower(regexp_replace(regexp_replace(coalesce(website,''), '^https?://(www\.)?', '', 'i'), '/.*$', ''))"
$rows = Invoke-LinkaroSelect @"
SELECT id, name, coalesce(website,''), website_status, status,
       (upper(coalesce(company_number,'')) = '$CompanyNumber')::int AS by_number,
       (lower(regexp_replace(coalesce(domain,''), '^www\.', '')) = '$Domain' OR $hostExpr = '$Domain')::int AS by_domain
FROM companies
WHERE upper(coalesce(company_number,'')) = '$CompanyNumber'
   OR lower(regexp_replace(coalesce(domain,''), '^www\.', '')) = '$Domain'
   OR $hostExpr = '$Domain'
"@
$companyIds = @()
if ($rows.Count -eq 0) { Write-Output "2. companies by number $CompanyNumber : none"; Write-Output "3. companies by domain $Domain : none" }
foreach ($r in $rows) {
  $f = $r.Split('|'); $companyIds += $f[0]
  $eligible = ($f[2] -ne '' -and ($f[3] -eq 'confirmed' -or $f[3] -eq 'probable'))
  Write-Output ("2/3. companies id={0} name={1} by_number={2} by_domain={3} website={4} website_status={5} status={6} sync_eligible={7}" -f $f[0], $f[1], $f[5], $f[6], $(if($f[2]){$f[2]}else{'(empty)'}), $f[3], $f[4], $eligible)
}
$awaiting = Invoke-LinkaroSelect "SELECT count(*) FROM companies_awaiting_contact WHERE upper(coalesce(company_number,'')) = '$CompanyNumber'"
Write-Output "   companies_awaiting_contact by number: $($awaiting[0]) (sync does not read this table)"

$allIds = @($companyIds + $(if ($promotedId) { $promotedId } else { @() })) | Sort-Object -Unique

# Tidyrow: odczyt bazy w trybie readOnly
Write-Output "== Tidyrow Audit (read-only)"
$js = @'
import { DatabaseSync } from 'node:sqlite';
const [dbPath, domain, ...ids] = process.argv.slice(2);
const db = new DatabaseSync(dbPath, { readOnly: true });
const host = (u) => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; } };
const rows = db.prepare('SELECT firm_id, company_name, website, origin, source_missing FROM firms').all()
  .filter((r) => ids.includes(r.firm_id) || host(r.website) === domain)
  .map((r) => ({ ...r, audits: db.prepare('SELECT count(*) n FROM audits WHERE firm_id = ?').get(r.firm_id).n }));
db.close();
console.log(JSON.stringify(rows));
'@
$tidy = ($js | node --input-type=module - $TidyrowDb $Domain $CandidateId @allIds) | ConvertFrom-Json
if (@($tidy).Count -eq 0) { Write-Output "   no Tidyrow entries for candidate, LINKARO ids or domain" }
foreach ($t in @($tidy)) { Write-Output ("   firm_id={0} origin={1} source_missing={2} audits={3} website={4}" -f $t.firm_id, $t.origin, $t.source_missing, $t.audits, $t.website) }

# Werdykt
$hasCandidate = @($tidy | Where-Object { $_.firm_id -eq $CandidateId }).Count -gt 0
$hasCompany   = @($tidy | Where-Object { $allIds -contains $_.firm_id }).Count -gt 0
$verdict =
  if ($allIds.Count -gt 1) { 'CONFLICT' }
  elseif ($allIds.Count -eq 0) { 'NOT_PROMOTED' }
  elseif ($hasCompany -and $hasCandidate) { 'PROMOTED_DUPLICATE' }
  elseif ($hasCompany -and @($tidy | Where-Object { $allIds -contains $_.firm_id -and $_.origin -eq 'linkaro' }).Count -gt 0) { 'PROMOTED_SYNCED' }
  elseif ($hasCompany) { 'PROMOTED_SAME_ID_LOCAL' }
  else { 'PROMOTED_NOT_SYNCED' }
Write-Output "== VERDICT: $verdict"
switch ($verdict) {
  'NOT_PROMOTED'        { Write-Output 'Nothing to do. Local entry (firm_id = candidate id) remains the only one.' }
  'PROMOTED_NOT_SYNCED' { Write-Output "LINKARO companies.id = $($allIds[0]). Tidyrow does not have it yet. Do nothing until sync delivers it; then run this check again." }
  'PROMOTED_DUPLICATE'  { Write-Output "Both entries in Tidyrow. Proposed takeover (requires owner approval): local-remove $CandidateId (hide, reversible, audits kept)." }
  'PROMOTED_SYNCED'     { Write-Output 'Company entry delivered by sync (origin linkaro), candidate entry absent: takeover done.' }
  'PROMOTED_SAME_ID_LOCAL' { Write-Output 'Local entry already uses companies.id: sync will take it over automatically (outcome promoted) once LINKARO has a website for it.' }
  'CONFLICT'            { Write-Output "Different companies ids: $($allIds -join ', '). Manual analysis required; take over nothing." }
}
