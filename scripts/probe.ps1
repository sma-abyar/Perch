#requires -Version 7.0
param([string]$Cli = "$env:LOCALAPPDATA\Programs\ai.opencode.desktop\opencode-cli.exe")
$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $Cli -PathType Leaf)) {
    throw 'Pass -Cli with the path to the OpenCode v2 executable.'
}
$version = & $Cli --version 2>$null
if ($LASTEXITCODE -ne 0 -or $version -notmatch '^opencode v(2\.\d+\.\d+)') { throw 'Expected OpenCode v2.' }
Write-Output "OpenCode $($Matches[1])"
$null = & $Cli service status 2>$null
if ($LASTEXITCODE -ne 0) { throw 'Check the OpenCode background service.' }

function Read-PerchCollection([string]$Route) {
    $raw = & $Cli api GET $Route 2>$null
    if ($LASTEXITCODE -ne 0) { throw 'OpenCode GET failed.' }
    try { $response = $raw | ConvertFrom-Json } catch { throw 'Expected JSON.' }
    if ($response.data -isnot [array]) { throw 'Expected a data array.' }
    return $response.data
}
$rows = @(Read-PerchCollection '/api/session?limit=1')
Write-Output 'Session list OK'
if ($rows.Count -eq 0) { Write-Output 'No sample session. Permission and form checks skipped.'; return }
$row = $rows[0]
if ($row.id -notmatch '^[A-Za-z0-9_-]+$' -or -not $row.time) { throw 'Unexpected session shape.' }
foreach ($kind in 'permission','form') {
    $null = Read-PerchCollection "/api/session/$($row.id)/$kind"
    Write-Output "$kind list OK"
}
