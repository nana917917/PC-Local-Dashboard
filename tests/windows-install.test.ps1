$ErrorActionPreference = 'Stop'
$env:PSModulePath = (Join-Path $PSHOME 'Modules') + [IO.Path]::PathSeparator + $env:PSModulePath
$repo = Split-Path -Parent $PSScriptRoot
. (Join-Path $repo 'tools\windows-install.ps1')
$fixture = Join-Path $repo ('_scratch\windows-install-' + [guid]::NewGuid().ToString('N'))
$target = Join-Path $fixture 'PCPowerHistory'
$desktop = Join-Path $fixture 'Desktop'
$startup = Join-Path $fixture 'Startup'
$key = 'HKCU:\Software\PCLocalDashboard-Tests-' + [guid]::NewGuid().ToString('N')
function Assert($condition, $message) { if (-not $condition) { throw $message } }
New-Item -ItemType Directory -Path $target, $desktop, $startup -Force | Out-Null
try {
    # 実COMショートカットと専用の一時HKCUキーで初回・再登録を確認する。
    foreach ($attempt in 1..2) {
        Register-Dashboard -InstallDir $target -DesktopDir $desktop -StartupDir $startup -UninstallKey $key
        $shell = New-Object -ComObject WScript.Shell
        foreach ($name in @('PC Local Dashboard 自動記録.lnk', 'PC Local Dashboard スマホ閲覧.lnk')) {
            Assert (Test-Path -LiteralPath (Join-Path $startup $name)) 'Startup link missing'
        }
        $link = $shell.CreateShortcut((Join-Path $desktop 'PC Local Dashboard.lnk'))
        Assert ($link.Arguments -eq ('"' + (Join-Path $target 'app\dashboard.vbs') + '"')) 'Incorrect desktop link target'
        $expectedVersion = (Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\VERSION') -Raw).Trim()
        Assert ((Get-ItemProperty -LiteralPath $key).DisplayVersion -eq $expectedVersion) 'Incorrect app registry version'
        Assert ((Get-ItemProperty -LiteralPath $key).UninstallString.Contains((Join-Path $target 'uninstall.ps1'))) 'Incorrect uninstall command'
        # データ保持アンインストール後の登録欠落を再現。
        if ($attempt -eq 1) {
            Remove-Item -LiteralPath $key -Recurse -Force
            Get-ChildItem -LiteralPath $startup, $desktop -File | Remove-Item -Force
        }
    }
    # 別の場所の同名エンジンを「起動成功」と誤認しない。
    function Get-CimInstance { [pscustomobject]@{ ExecutablePath = 'Z:\other\WattSeal.exe' } }
    Assert (-not (Test-OwnedCollector (Join-Path $target 'app'))) 'Foreign collector accepted'
    function Get-CimInstance { [pscustomobject]@{ ExecutablePath = (Join-Path $target 'app\WattSeal.exe') } }
    Assert (Test-OwnedCollector (Join-Path $target 'app')) 'Owned collector not recognized'
    Remove-Item Function:\Get-CimInstance
    # 実アンインストーラー本文の保存先だけを一時領域へ差し替える。
    $uninstallText = [IO.File]::ReadAllText((Join-Path $repo 'uninstall.ps1'))
    $uninstallText = $uninstallText.Replace("[Environment]::GetFolderPath('Startup')", ("'" + $startup.Replace("'", "''") + "'"))
    $uninstallText = $uninstallText.Replace("[Environment]::GetFolderPath('Desktop')", ("'" + $desktop.Replace("'", "''") + "'"))
    $uninstallText = $uninstallText.Replace('HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\PCLocalDashboard', $key)
    Assert (-not $uninstallText.Contains('GetFolderPath')) 'Unisolated shell directory'
    Assert (-not $uninstallText.Contains('CurrentVersion\Uninstall\PCLocalDashboard')) 'Unisolated registry'
    Assert ([IO.Path]::GetFullPath($target).StartsWith([IO.Path]::GetFullPath($fixture) + '\')) 'Unsafe fixture target'
    $oldLocalAppData = $env:LOCALAPPDATA
    try {
        $env:LOCALAPPDATA = $fixture
        $app = Join-Path $target 'app'
        New-Item -ItemType Directory -Path $app -Force | Out-Null
        [IO.File]::WriteAllText((Join-Path $app 'power_monitoring.db'), 'retained-db')
        [IO.File]::WriteAllText((Join-Path $app 'config.json'), '{"keep":true}')
        function Read-Host { return 'n' }
        & ([scriptblock]::Create($uninstallText))
        Assert (Test-Path -LiteralPath (Join-Path $app 'power_monitoring.db')) 'Retained DB deleted'
        Assert (-not (Test-Path -LiteralPath $key)) 'Uninstall registry remains'
        Assert (-not (Test-Path -LiteralPath (Join-Path $startup 'PC Local Dashboard 自動記録.lnk'))) 'Startup remains'
        Register-Dashboard -InstallDir $target -DesktopDir $desktop -StartupDir $startup -UninstallKey $key
        Assert ([IO.File]::ReadAllText((Join-Path $app 'config.json')) -eq '{"keep":true}') 'Reinstall changed config'
        function Read-Host { return 'yes' }
        & ([scriptblock]::Create($uninstallText))
        Assert (-not (Test-Path -LiteralPath $target)) 'Confirmed fixture data deletion failed'
        Remove-Item Function:\Read-Host
    } finally { $env:LOCALAPPDATA = $oldLocalAppData }
    Write-Output 'Isolated uninstall: PASS (keep DB, re-register, confirmed data deletion; no personal data touched)'
    Write-Output 'Windows installation registration: PASS (fresh, retained-data reinstall, exact collector identity)'
} finally {
    if (Test-Path -LiteralPath $key) { Remove-Item -LiteralPath $key -Recurse -Force }
    $archive = Join-Path $repo '..\_archive\PC-Local-Dashboard-tests'
    New-Item -ItemType Directory -Path $archive -Force | Out-Null
    Move-Item -LiteralPath $fixture -Destination $archive
}
