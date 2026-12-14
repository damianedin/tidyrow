# Zapisuje token Meta do magazynu sekretów. Token wpisujesz w ukrytym polu; nie trafia do logów, repo ani bazy.
$ErrorActionPreference = 'Stop'
$target = 'D:/example-secrets\tidyrow_meta_access_token'
$secure = Read-Host 'Wklej token Meta (znaki nie beda widoczne)' -AsSecureString
if ($secure.Length -lt 20) { Write-Host 'Nic nie zapisano: token jest za krotki.'; exit 1 }
$pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try { [IO.File]::WriteAllText($target, [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer).Trim()) }
finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
icacls $target /inheritance:r /grant:r "$($env:USERNAME):(R,W)" 'SYSTEM:(F)' 'Administrators:(F)' | Out-Null
Write-Host 'Zapisano. W Company 360 > Zrodla kliknij TESTUJ POLACZENIE.'
