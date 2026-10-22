$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$installDir = Join-Path $env:LOCALAPPDATA 'PCPowerHistory'
$installDir = [System.IO.Path]::GetFullPath($installDir)
if ((Test-Path -LiteralPath $installDir) -and ((Get-Item -LiteralPath $installDir).Attributes -band [System.IO.FileAttributes]::ReparsePoint)) {
    throw 'インストール先がリンクのため安全に削除できません。自動アンインストールを中止しました。'
}
$startupShortcut = Join-Path ([Environment]::GetFolderPath('Startup')) 'PC Local Dashboard 自動記録.lnk'
$desktopShortcut = Join-Path ([Environment]::GetFolderPath('Desktop')) 'PC Local Dashboard.lnk'
$pidPath = Join-Path $installDir 'app\dashboard.pid'
$storagePidPath = Join-Path $installDir 'app\storage-map\storage-map.pid'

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
if (Test-Path -LiteralPath $pidPath) {
    $dashboardPid = Get-Content -LiteralPath $pidPath -ErrorAction SilentlyContinue
    if ($dashboardPid -match '^\d+$') {
        $dashboardProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$dashboardPid" -ErrorAction SilentlyContinue
        $scriptPattern = '(?i)(?:^|[\s"])' + [regex]::Escape((Join-Path $installDir 'app\server.js')) + '(?:"|\s|$)'
        if ($dashboardProcess -and $dashboardProcess.Name -eq 'node.exe' -and $dashboardProcess.CommandLine -match $scriptPattern) {
            & "$env:SystemRoot\System32\taskkill.exe" /PID $dashboardPid /T /F 2>$null | Out-Null
        }
    }
}
if (Test-Path -LiteralPath $storagePidPath) {
    $storagePid = Get-Content -LiteralPath $storagePidPath -ErrorAction SilentlyContinue
    if ($storagePid -match '^\d+$') {
        $storageProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$storagePid" -ErrorAction SilentlyContinue
        $scriptPattern = '(?i)(?:^|[\s"])' + [regex]::Escape((Join-Path $installDir 'app\storage-map\server.js')) + '(?:"|\s|$)'
        if ($storageProcess -and $storageProcess.Name -eq 'node.exe' -and $storageProcess.CommandLine -match $scriptPattern) {
            & "$env:SystemRoot\System32\taskkill.exe" /PID $storagePid /T /F 2>$null | Out-Null
        }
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
