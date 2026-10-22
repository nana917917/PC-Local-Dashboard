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
$backupRoot = Join-Path $targetFull ('updates\before-v013-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
New-Item -ItemType Directory -Path $backupRoot -Force | Out-Null

# 記録エンジンには触れず、この配置先の表示プロセスだけを終了する。
foreach ($relative in @('dashboard.pid', 'storage-map\storage-map.pid')) {
    $pidFile = Join-Path $targetApp $relative
    if (-not (Test-Path -LiteralPath $pidFile)) { continue }
    $processText = (Get-Content -LiteralPath $pidFile -Raw).Trim()
    if ($processText -notmatch '^\d+$') { continue }
    $ownedProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$processText" -ErrorAction SilentlyContinue
    $expectedScript = if ($relative -like 'storage-map*') { Join-Path $targetApp 'storage-map\server.js' } else { Join-Path $targetApp 'server.js' }
    if ($ownedProcess -and $ownedProcess.CommandLine -and $ownedProcess.CommandLine.IndexOf($expectedScript, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
        Stop-Process -Id ([int]$processText) -ErrorAction Stop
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
if ($RegisterStartup) {
    $startupLink = Join-Path ([Environment]::GetFolderPath('Startup')) 'PC Local Dashboard スマホ閲覧.lnk'
    $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($startupLink)
    $shortcut.TargetPath = "$env:SystemRoot\System32\wscript.exe"
    $shortcut.Arguments = '"' + (Join-Path $targetApp 'viewer.vbs') + '"'
    $shortcut.WorkingDirectory = $targetApp
    $shortcut.Description = '設定で有効な場合だけスマホ閲覧サービスを起動'
    $shortcut.Save()
}
if (-not $NoStart) { Start-Process -FilePath "$env:SystemRoot\System32\wscript.exe" -ArgumentList ('"' + (Join-Path $targetApp 'dashboard.vbs') + '"') -WindowStyle Hidden }
Write-Output 'アプリ更新完了。設定・DB・スキャン結果・WattSealは保持しました。'
