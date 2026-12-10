$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$installDir = Join-Path $env:LOCALAPPDATA 'PCPowerHistory'
$installDir = [System.IO.Path]::GetFullPath($installDir)
if ((Test-Path -LiteralPath $installDir) -and ((Get-Item -LiteralPath $installDir).Attributes -band [System.IO.FileAttributes]::ReparsePoint)) {
    throw 'インストール先がリンクのため安全に削除できません。自動アンインストールを中止しました。'
}
$startupShortcut = Join-Path ([Environment]::GetFolderPath('Startup')) 'PC Local Dashboard 自動記録.lnk'
$desktopShortcut = Join-Path ([Environment]::GetFolderPath('Desktop')) 'PC Local Dashboard.lnk'
$appDir = Join-Path $installDir 'app'

Remove-Item -LiteralPath $startupShortcut -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath (Join-Path ([Environment]::GetFolderPath('Startup')) 'PC Local Dashboard スマホ閲覧.lnk') -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $desktopShortcut -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath (Join-Path ([Environment]::GetFolderPath('Startup')) 'PC電気代自動記録.lnk') -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath (Join-Path ([Environment]::GetFolderPath('Desktop')) 'PC電気代を見る.lnk') -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\PCLocalDashboard' -Recurse -Force -ErrorAction SilentlyContinue
# このインストール先のWattSealだけを停止する（別の場所のWattSealを巻き込まない）
$wattSealPath = [System.IO.Path]::GetFullPath((Join-Path $installDir 'app\WattSeal.exe'))
$wattSealProcesses = @(Get-CimInstance Win32_Process -Filter "Name='WattSeal.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.ExecutablePath -eq $wattSealPath })
foreach ($process in $wattSealProcesses) {
    Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue
}
$watchPath = Join-Path $appDir 'telemetry-watch.vbs'
$watchPattern = '(?i)(?:^|[\s"])' + [regex]::Escape($watchPath) + '(?:"|\s|$)'
Get-CimInstance Win32_Process -Filter "Name='wscript.exe' OR Name='cscript.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match $watchPattern } | ForEach-Object {
        Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
        Wait-Process -Id $_.ProcessId -Timeout 5 -ErrorAction SilentlyContinue
    }
$ownedScripts = @{ 'dashboard.pid' = 'server.js'; 'storage-map\storage-map.pid' = 'storage-map\server.js'; 'telemetry.pid' = 'telemetry.js' }
foreach ($relative in $ownedScripts.Keys) {
    $pidFile = Join-Path $appDir $relative
    if (-not (Test-Path -LiteralPath $pidFile)) { continue }
    $id = (Get-Content -LiteralPath $pidFile -Raw -ErrorAction SilentlyContinue).Trim()
    if ($id -notmatch '^\d+$') { continue }
    $owned = Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction SilentlyContinue
    $scriptPattern = '(?i)(?:^|[\s"])' + [regex]::Escape((Join-Path $appDir $ownedScripts[$relative])) + '(?:"|\s|$)'
    if ($owned -and $owned.Name -eq 'node.exe' -and $owned.CommandLine -match $scriptPattern) {
        & "$env:SystemRoot\System32\taskkill.exe" /PID $id /T /F 2>$null | Out-Null
        Wait-Process -Id ([int]$id) -Timeout 10 -ErrorAction SilentlyContinue
    }
}

$answer = Read-Host '記録データも含めて削除しますか？ (y/N)'
if ($answer -match '^(?i)y(es)?$') {
    if (Test-Path -LiteralPath $installDir) {
        Remove-Item -LiteralPath $installDir -Recurse -Force
    }
    Write-Host 'アプリと記録データを削除しました。'
} else {
    Write-Host "自動起動とショートカットだけ削除しました。記録データは $installDir に残っています。"
}
