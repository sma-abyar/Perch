#requires -Version 7.0
param([string]$Destination = "$env:APPDATA\rune-opencode.stable\plugins\perch")
$ErrorActionPreference = 'Stop'
$source = Join-Path (Split-Path -Parent $PSScriptRoot) 'plugin'
$target = [IO.Path]::GetFullPath($Destination)
if ($target -eq [IO.Path]::GetFullPath($source)) { throw 'Choose an installation directory outside the source plugin.' }
if (Test-Path -LiteralPath $target) {
    $old = Get-Content -LiteralPath "$target\plugin.toml" -Raw
    if ($old -notmatch '(?m)^id = "perch"\s*$') { throw 'Destination is not a Perch installation.' }
    if ($old -notmatch '"server-write"') { throw 'Refusing to replace a monitor-only installation with a write-enabled build.' }
    $backup = Join-Path $env:LOCALAPPDATA ("Perch\backups\" + (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
    New-Item -ItemType Directory -Path $backup -Force | Out-Null
    Copy-Item -LiteralPath $target -Destination $backup -Recurse
    Write-Output "Backup $backup"
}
Add-Type -AssemblyName PresentationFramework
$area = [Windows.SystemParameters]::WorkArea
if ($area.Width -lt 400 -or $area.Height -lt 344) { throw 'Display work area is too small.' }
$geometry = [ordered]@{ x = [int]$area.X; y = [int]$area.Y; width = [int]$area.Width; height = [int]$area.Height }
$json = $geometry | ConvertTo-Json -Compress
New-Item -ItemType Directory -Path $target -Force | Out-Null
foreach ($file in 'domain.js','transport.js','placement.js','view.js','mode.js','init.js') {
    Copy-Item -LiteralPath (Join-Path $source $file) -Destination $target
}
Set-Content -LiteralPath "$target\display.js" -Value "module.exports = $json;" -Encoding utf8NoBOM
Copy-Item -LiteralPath "$source\plugin.toml" -Destination $target
Write-Output "Installed Perch at $target. Primary work area $json"
