# Windows登録を初回・更新・データ保持後の再インストールで共用する。
function Register-Dashboard {
    param(
        [Parameter(Mandatory=$true)][string]$InstallDir,
        [string]$Version = '0.14.0-rc.3',
        [string]$StartupDir = [Environment]::GetFolderPath('Startup'),
        [string]$DesktopDir = [Environment]::GetFolderPath('Desktop'),
        [string]$UninstallKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\PCLocalDashboard'
    )
    $appDir = Join-Path $InstallDir 'app'
    $shell = New-Object -ComObject WScript.Shell
    Remove-Item -LiteralPath (Join-Path $startupDir 'PC電気代自動記録.lnk') -Force -ErrorAction SilentlyContinue
    $startupShortcut = $shell.CreateShortcut((Join-Path $startupDir 'PC Local Dashboard 自動記録.lnk'))
    $startupShortcut.TargetPath = "$env:SystemRoot\System32\wscript.exe"
    $startupShortcut.Arguments = '"' + (Join-Path $appDir 'background.vbs') + '"'
    $startupShortcut.WorkingDirectory = $appDir
    $startupShortcut.Description = 'PC消費電力を自動記録します'
    $startupShortcut.Save()

    $viewerShortcut = $shell.CreateShortcut((Join-Path $startupDir 'PC Local Dashboard スマホ閲覧.lnk'))
    $viewerShortcut.TargetPath = "$env:SystemRoot\System32\wscript.exe"
    $viewerShortcut.Arguments = '"' + (Join-Path $appDir 'viewer.vbs') + '"'
    $viewerShortcut.WorkingDirectory = $appDir
    $viewerShortcut.Description = '設定で有効な場合だけスマホ閲覧サービスを起動'
    $viewerShortcut.Save()

    Remove-Item -LiteralPath (Join-Path $desktopDir 'PC電気代を見る.lnk') -Force -ErrorAction SilentlyContinue
    $dashboardShortcut = $shell.CreateShortcut((Join-Path $desktopDir 'PC Local Dashboard.lnk'))
    $dashboardShortcut.TargetPath = "$env:SystemRoot\System32\wscript.exe"
    $dashboardShortcut.Arguments = '"' + (Join-Path $appDir 'dashboard.vbs') + '"'
    $dashboardShortcut.WorkingDirectory = $appDir
    $dashboardShortcut.Description = '電力・容量・PC状態を表示します'
    $dashboardShortcut.IconLocation = "$env:SystemRoot\System32\powercpl.dll,0"
    $dashboardShortcut.Save()

    New-Item -Path $uninstallKey -Force | Out-Null
    Set-ItemProperty -Path $uninstallKey -Name DisplayName -Value 'PC Local Dashboard'
    Set-ItemProperty -Path $uninstallKey -Name DisplayVersion -Value $Version
    Set-ItemProperty -Path $uninstallKey -Name Publisher -Value 'PC Local Dashboard contributors'
    Set-ItemProperty -Path $uninstallKey -Name InstallLocation -Value $installDir
    Set-ItemProperty -Path $uninstallKey -Name DisplayIcon -Value "$env:SystemRoot\System32\powercpl.dll"
    Set-ItemProperty -Path $uninstallKey -Name UninstallString -Value ('"' + $env:SystemRoot + '\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "' + (Join-Path $installDir 'uninstall.ps1') + '"')
    Set-ItemProperty -Path $uninstallKey -Name NoModify -Type DWord -Value 1
    Set-ItemProperty -Path $uninstallKey -Name NoRepair -Type DWord -Value 1
    Write-Host '[OK] 自動起動、デスクトップアイコン、アンインストール情報を設定しました。'
}

function Test-OwnedCollector([string]$AppDir) {
    $expected = [System.IO.Path]::GetFullPath((Join-Path $AppDir 'WattSeal.exe'))
    return [bool]@(Get-CimInstance Win32_Process -Filter "Name='WattSeal.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.ExecutablePath -eq $expected }).Count
}

function Start-DashboardCollector([string]$AppDir) {
    if (-not (Test-OwnedCollector $AppDir)) {
        Start-Process -FilePath "$env:SystemRoot\System32\wscript.exe" -ArgumentList ('"' + (Join-Path $AppDir 'background.vbs') + '"') -WindowStyle Hidden
    }
    for ($attempt = 0; $attempt -lt 15; $attempt++) {
        if (Test-OwnedCollector $AppDir) { return }
        Start-Sleep -Seconds 1
    }
    throw 'このインストール先のWattSealを起動できませんでした。Windowsの確認画面を確認してください。'
}
