#requires -Version 5.1
param([string]$OutDir = "dist")

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$pluginDir = Join-Path $root 'plugin'
$schema = Join-Path $root 'schemas\plugin.schema.json'
$validate = Join-Path $root 'scripts\validate.mjs'

if (-not (Test-Path -LiteralPath $pluginDir -PathType Container)) { throw "Missing plugin folder: $pluginDir" }
if (-not (Test-Path -LiteralPath $validate -PathType Leaf)) { throw "Missing schema validator: $validate" }

$manifestPath = Join-Path $pluginDir 'plugin.toml'
if (-not (Test-Path -LiteralPath (Join-Path $pluginDir 'mode.js') -PathType Leaf)) { throw 'plugin/mode.js is required for normal and monitor-only builds' }
$manifestText = Get-Content -LiteralPath $manifestPath -Raw
if ($manifestText -notmatch '(?m)^version\s*=\s*"([^"]+)"') { throw 'plugin.toml has no version' }
$version = $Matches[1]
$id = if ($manifestText -match '(?m)^id\s*=\s*"([^"]+)"') { $Matches[1] } else { throw 'plugin.toml has no id' }
if ($manifestText -notmatch 'capabilities\s*=\s*\["windows",\s*"server-write"\]') { throw 'plugin.toml must declare windows and server-write for the reply build' }

$outPath = Join-Path $root $OutDir
New-Item -ItemType Directory -Force -Path $outPath | Out-Null

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

function Add-ZipEntry($zip, [string]$name, [byte[]]$bytes) {
    $entry = $zip.CreateEntry($name)
    $stream = $entry.Open()
    try { $stream.Write($bytes, 0, $bytes.Length) } finally { $stream.Dispose() }
}

function Assert-Zip([string]$zipPath) {
    $zip = [System.IO.Compression.ZipFile]::OpenRead($zipPath)
    try {
        $names = @($zip.Entries | ForEach-Object { $_.FullName })
        if ($names -notcontains 'plugin.toml') { throw "Archive has no root plugin.toml: $zipPath" }
        if ($names -notcontains 'init.js') { throw "Archive has no root init.js: $zipPath" }
        foreach ($name in $names) {
            if ($name -match '(^|/)(node_modules|tests|dist|\.git)/') { throw "Forbidden path in archive: $name" }
            if ($name -match '(?i)\.(cjs|exe|dll|so|dylib|node|pem|pfx|key|log)$') { throw "Forbidden file in archive: $name" }
            if ($name -match '(^|/)package(-lock)?\.json$') { throw "Node runtime file in archive: $name" }
            if ($name -notmatch '^(plugin\.toml|[A-Za-z0-9_./-]+\.js|locales/[A-Za-z0-9_.-]+\.json|icons/[A-Za-z0-9_.-]+\.svg)$') {
                throw "Unexpected file in archive: $name"
            }
        }
    } finally {
        $zip.Dispose()
    }
}

function New-Archive([string]$name, [bool]$monitorOnly) {
    $zipPath = Join-Path $outPath $name
    if (Test-Path -LiteralPath $zipPath) { Remove-Item -LiteralPath $zipPath -Force }
    $zip = [System.IO.Compression.ZipFile]::Open($zipPath, [System.IO.Compression.ZipArchiveMode]::Create)
    try {
        $files = Get-ChildItem -LiteralPath $pluginDir -Recurse -File | Sort-Object FullName
        foreach ($file in $files) {
            $rel = $file.FullName.Substring($pluginDir.Length + 1).Replace('\', '/')
            if ($rel -match '(^|/)(node_modules|tests|dist|\.git)/' -or $rel -match '(?i)\.(cjs|exe|dll|so|dylib|node|pem|pfx|key|log)$') {
                throw "Unexpected source file in plugin folder: $rel"
            }
            if ($rel -notmatch '^(plugin\.toml|[A-Za-z0-9_./-]+\.js|locales/[A-Za-z0-9_.-]+\.json|icons/[A-Za-z0-9_.-]+\.svg)$') {
                throw "Unexpected source file in plugin folder: $rel"
            }
            if ($monitorOnly -and $rel -eq 'plugin.toml') {
                $text = $manifestText -replace 'capabilities\s*=\s*\["windows",\s*"server-write"\]', 'capabilities = ["windows"]'
                $bytes = [System.Text.Encoding]::UTF8.GetBytes($text)
            } elseif ($monitorOnly -and $rel -eq 'mode.js') {
                $bytes = [System.Text.Encoding]::UTF8.GetBytes("// Monitor-only build: replies are disabled.`r`nmodule.exports = { monitorOnly: true };`r`n")
            } else {
                $bytes = [System.IO.File]::ReadAllBytes($file.FullName)
            }
            Add-ZipEntry $zip $rel $bytes
        }
    } finally {
        $zip.Dispose()
    }
    Assert-Zip $zipPath
    if ($monitorOnly) {
        $check = [System.IO.Compression.ZipFile]::OpenRead($zipPath)
        try {
            $toml = $check.GetEntry('plugin.toml')
            $reader = New-Object System.IO.StreamReader($toml.Open())
            try { $tomlText = $reader.ReadToEnd() } finally { $reader.Dispose() }
            if ($tomlText -match 'server-write') { throw 'Monitor-only archive still requests server-write' }
            $mode = $check.GetEntry('mode.js')
            $reader2 = New-Object System.IO.StreamReader($mode.Open())
            try { $modeText = $reader2.ReadToEnd() } finally { $reader2.Dispose() }
            if ($modeText -notmatch 'monitorOnly:\s*true') { throw 'Monitor-only archive mode.js is not enabled' }
        } finally {
            $check.Dispose()
        }
    } else {
        $check = [System.IO.Compression.ZipFile]::OpenRead($zipPath)
        try {
            $toml = $check.GetEntry('plugin.toml')
            $reader = New-Object System.IO.StreamReader($toml.Open())
            try { $tomlText = $reader.ReadToEnd() } finally { $reader.Dispose() }
            if ($tomlText -notmatch 'server-write') { throw 'Normal archive is missing server-write' }
        } finally {
            $check.Dispose()
        }
    }
    $hash = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
    $shaPath = "$zipPath.sha256"
    Set-Content -LiteralPath $shaPath -Value "$hash  $name" -Encoding ASCII
    Write-Output "archive: $zipPath"
    Write-Output "sha256: $hash"
    return $zipPath
}

$normal = New-Archive "$id-$version.zip" $false
$monitor = New-Archive "$id-$version-monitor-only.zip" $true

# Validate the normal manifest against the pinned schema, and the monitor-only manifest too.
& node $validate $manifestPath $schema
if ($LASTEXITCODE -ne 0) { throw 'Normal manifest failed schema validation' }
$tempToml = Join-Path ([System.IO.Path]::GetTempPath()) "$id-monitor-$PID.toml"
try {
    $monitorText = $manifestText -replace 'capabilities\s*=\s*\["windows",\s*"server-write"\]', 'capabilities = ["windows"]'
    Set-Content -LiteralPath $tempToml -Value $monitorText -Encoding UTF8
    & node $validate $tempToml $schema
    if ($LASTEXITCODE -ne 0) { throw 'Monitor-only manifest failed schema validation' }
} finally {
    if (Test-Path -LiteralPath $tempToml) { Remove-Item -LiteralPath $tempToml -Force }
}
Write-Output "packaged ${id} ${version}: $([System.IO.Path]::GetFileName($normal)), $([System.IO.Path]::GetFileName($monitor))"
