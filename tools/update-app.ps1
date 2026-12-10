param(
    [string]$TargetRoot = (Join-Path $env:LOCALAPPDATA 'PCPowerHistory'),
    [switch]$NoStart,
    [switch]$RegisterStartup
)
$ErrorActionPreference = 'Stop'
$env:PSModulePath = (Join-Path $PSHOME 'Modules') + [System.IO.Path]::PathSeparator + $env:PSModulePath
function Get-ContentHash([string]$LiteralPath) {
    $hashAlgorithm = [System.Security.Cryptography.SHA256]::Create()
    $fileStream = [System.IO.File]::OpenRead($LiteralPath)
    try { return [BitConverter]::ToString($hashAlgorithm.ComputeHash($fileStream)) } finally { $fileStream.Dispose(); $hashAlgorithm.Dispose() }
}
$sourceRoot = Split-Path -Parent $PSScriptRoot
$sourceApp = Join-Path $sourceRoot 'app'
$targetFull = [System.IO.Path]::GetFullPath($TargetRoot)
$targetApp = Join-Path $targetFull 'app'
if (-not (Test-Path -LiteralPath $targetApp -PathType Container)) { throw '既存のインストール先がありません。初回はSETUP.cmdを利用してください。' }
if ($targetApp -eq $sourceApp) { throw 'ソースと配置先が同じです。' }
$nodeCommand = Get-Command node.exe -ErrorAction Stop
$nodeVersion = [version]((& $nodeCommand.Source --version).Trim().TrimStart('v'))
if ($nodeVersion -lt [version]'22.5.0') { throw 'Node.js 22.5以降が必要です。' }
$backupRoot = Join-Path $targetFull ('updates\before-update-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
New-Item -ItemType Directory -Path $backupRoot -Force | Out-Null

# WattSealは継続。更新対象の表示・追加記録プロセスだけを終了する。
$watchPath = Join-Path $targetApp 'telemetry-watch.vbs'
$watchPattern = '(?i)(?:^|[\s"])' + [regex]::Escape($watchPath) + '(?:"|\s|$)'
Get-CimInstance Win32_Process -Filter "Name='wscript.exe' OR Name='cscript.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match $watchPattern } | ForEach-Object {
        Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
        Wait-Process -Id $_.ProcessId -Timeout 5 -ErrorAction SilentlyContinue
    }
$ownedScripts = @{ 'dashboard.pid' = 'server.js'; 'storage-map\storage-map.pid' = 'storage-map\server.js'; 'telemetry.pid' = 'telemetry.js' }
foreach ($relative in $ownedScripts.Keys) {
    $pidFile = Join-Path $targetApp $relative
    if (-not (Test-Path -LiteralPath $pidFile)) { continue }
    $processText = (Get-Content -LiteralPath $pidFile -Raw).Trim()
    if ($processText -notmatch '^\d+$') { continue }
    $ownedProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$processText" -ErrorAction SilentlyContinue
    $expectedScript = Join-Path $targetApp $ownedScripts[$relative]
    $scriptPattern = '(?i)(?:^|[\s"])' + [regex]::Escape($expectedScript) + '(?:"|\s|$)'
    if ($ownedProcess -and $ownedProcess.Name -eq 'node.exe' -and $ownedProcess.CommandLine -match $scriptPattern) {
        & "$env:SystemRoot\System32\taskkill.exe" /PID $processText /T /F 2>$null | Out-Null
        Wait-Process -Id ([int]$processText) -Timeout 10 -ErrorAction SilentlyContinue
    }
}
$configPath = Join-Path $targetApp 'config.json'
$configHash = if (Test-Path -LiteralPath $configPath) { Get-ContentHash $configPath } else { $null }
$files = Get-ChildItem -LiteralPath $sourceApp -File -Recurse | Where-Object { $_.Extension -in @('.js', '.css', '.html', '.vbs', '.svg', '.webmanifest') -or $_.FullName -eq (Join-Path $sourceApp 'config.json') }
foreach ($file in $files) {
    $relative = $file.FullName.Substring($sourceApp.Length + 1)
    if ($relative -match '^(logs|storage-map\\data)\\') { continue }
    $destination = Join-Path $targetApp $relative
    if ($relative -eq 'config.json' -and (Test-Path -LiteralPath $destination)) { continue }
    if (Test-Path -LiteralPath $destination) {
        $backup = Join-Path $backupRoot $relative
        New-Item -ItemType Directory -Path (Split-Path -Parent $backup) -Force | Out-Null
        Copy-Item -LiteralPath $destination -Destination $backup
    }
    New-Item -ItemType Directory -Path (Split-Path -Parent $destination) -Force | Out-Null
    Copy-Item -LiteralPath $file.FullName -Destination $destination -Force
}
foreach ($rootFile in @('uninstall.ps1', 'アンインストール.cmd')) {
    $rootSource = Join-Path $sourceRoot $rootFile
    $rootDestination = Join-Path $targetFull $rootFile
    if (Test-Path -LiteralPath $rootDestination) { Copy-Item -LiteralPath $rootDestination -Destination (Join-Path $backupRoot $rootFile) }
    if (Test-Path -LiteralPath $rootSource) { Copy-Item -LiteralPath $rootSource -Destination $rootDestination -Force }
}
if ($configHash -and (Get-ContentHash $configPath) -ne $configHash) { throw '既存設定の保持確認に失敗しました。' }
foreach ($runtimeDirectory in @($targetApp, (Join-Path $targetApp 'storage-map'))) {
    [System.IO.File]::WriteAllText((Join-Path $runtimeDirectory 'node-path.txt'), $nodeCommand.Source, [System.Text.Encoding]::Unicode)
}
if ($RegisterStartup) {
    . (Join-Path $PSScriptRoot 'windows-install.ps1')
    Register-Dashboard -InstallDir $targetFull
}
if (-not $NoStart) { Start-Process -FilePath "$env:SystemRoot\System32\wscript.exe" -ArgumentList ('"' + (Join-Path $targetApp 'dashboard.vbs') + '"') -WindowStyle Hidden }
Write-Output 'アプリ更新完了。設定・DB・スキャン結果・WattSealは保持しました。'
