$ErrorActionPreference = 'Stop'
$sourceDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$env:PSModulePath = (Join-Path $PSHOME 'Modules') + [System.IO.Path]::PathSeparator + $env:PSModulePath
$logPath = Join-Path $sourceDir 'setup-log.txt'

function Write-SetupLog {
    param([string]$Level, [string]$Message)
    $clean = [regex]::Replace([string]$Message, '\s+', ' ').Trim()
    if ($clean.Length -gt 240) { $clean = $clean.Substring(0, 237) + '...' }
    $line = '[{0}][{1}] {2}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Level, $clean
    try { Add-Content -LiteralPath $logPath -Value $line -Encoding UTF8 } catch {}
}

try { Set-Content -LiteralPath $logPath -Value '' -Encoding UTF8 } catch {}
Write-SetupLog 'INFO' 'セットアップを開始しました。'

trap {
    Write-Host ''
    $message = [regex]::Replace([string]$_.Exception.Message, '\s+', ' ').Trim()
    Write-SetupLog 'ERROR' $message
    Write-Host ('[エラー] ' + $message) -ForegroundColor Red
    Write-Host ('詳しいログ: ' + $logPath)
    exit 1
}

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$installDir = Join-Path $env:LOCALAPPDATA 'PCPowerHistory'
$appDir = Join-Path $installDir 'app'

. (Join-Path $sourceDir 'tools\windows-install.ps1')

function Stop-DashboardProcess {
    $pidPath = Join-Path $appDir 'dashboard.pid'
    if (-not (Test-Path -LiteralPath $pidPath)) {
        return
    }

    $dashboardPid = Get-Content -LiteralPath $pidPath -ErrorAction SilentlyContinue
    if ($dashboardPid -notmatch '^\d+$') {
        return
    }

    $dashboardProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$dashboardPid" -ErrorAction SilentlyContinue
    $scriptPattern = '(?i)(?:^|[\s"])' + [regex]::Escape((Join-Path $appDir 'server.js')) + '(?:"|\s|$)'
    if ($dashboardProcess -and $dashboardProcess.Name -eq 'node.exe' -and $dashboardProcess.CommandLine -match $scriptPattern) {
        & "$env:SystemRoot\System32\taskkill.exe" /PID $dashboardPid /T /F 2>$null | Out-Null
    }
}

function Stop-StorageProcess {
    $pidPath = Join-Path $appDir 'storage-map\storage-map.pid'
    if (-not (Test-Path -LiteralPath $pidPath)) {
        return
    }

    $storagePid = Get-Content -LiteralPath $pidPath -ErrorAction SilentlyContinue
    if ($storagePid -notmatch '^\d+$') {
        return
    }

    $storageProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$storagePid" -ErrorAction SilentlyContinue
    $scriptPattern = '(?i)(?:^|[\s"])' + [regex]::Escape((Join-Path $appDir 'storage-map\server.js')) + '(?:"|\s|$)'
    if ($storageProcess -and $storageProcess.Name -eq 'node.exe' -and $storageProcess.CommandLine -match $scriptPattern) {
        & "$env:SystemRoot\System32\taskkill.exe" /PID $storagePid /T /F 2>$null | Out-Null
    }
}

function Stop-WattSealProcess {
    $targetPath = [System.IO.Path]::GetFullPath((Join-Path $appDir 'WattSeal.exe'))
    $processIds = @(Get-CimInstance Win32_Process -Filter "Name='WattSeal.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.ExecutablePath -eq $targetPath } |
        Select-Object -ExpandProperty ProcessId)
    $processes = @($processIds | ForEach-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue })
    if ($processes.Count -eq 0) {
        return
    }

    $processIds = @($processes | ForEach-Object { $_.Id })
    $processes | Stop-Process -Force -ErrorAction SilentlyContinue

    # Stop-Processが返った直後でも、Windows側でEXEのハンドルが残る場合がある。
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        $remaining = @($processIds | Where-Object {
            Get-Process -Id $_ -ErrorAction SilentlyContinue
        })
        if ($remaining.Count -eq 0) {
            break
        }
        Start-Sleep -Milliseconds 200
    }

    $remaining = @($processIds | Where-Object {
        Get-Process -Id $_ -ErrorAction SilentlyContinue
    })
    foreach ($processId in $remaining) {
        & "$env:SystemRoot\System32\taskkill.exe" /PID $processId /T /F 2>$null | Out-Null
    }

    if ($remaining.Count -gt 0) {
        Start-Sleep -Milliseconds 500
    }
}

Write-Host 'PC Local Dashboardをセットアップします。'

$nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $nodeCommand) {
    throw 'Node.jsが見つかりません。Node.js 22.5以降をインストールしてから、もう一度実行してください。'
}

$nodeVersionText = (& $nodeCommand.Source --version).Trim().TrimStart('v')
$nodeVersion = [version]$nodeVersionText
if ($nodeVersion -lt [version]'22.5.0') {
    throw "Node.js 22.5以降が必要です。現在: $nodeVersionText"
}
Write-Host ("[OK] Node.js $nodeVersionText")
Write-SetupLog 'OK' ("Node.js " + $nodeVersionText + " を確認しました。")

# 更新もNode要件を検証し、登録をすべて復元する。記録エンジンは再取得しない。
if ((Test-Path -LiteralPath (Join-Path $appDir 'WattSeal.exe')) -and (Test-Path -LiteralPath (Join-Path $appDir 'server.js'))) {
    $hashTool = [System.Security.Cryptography.SHA256]::Create()
    $engineStream = [System.IO.File]::OpenRead((Join-Path $appDir 'WattSeal.exe'))
    try { $engineHash = [BitConverter]::ToString($hashTool.ComputeHash($engineStream)).Replace('-', '').ToLowerInvariant() }
    finally { $engineStream.Dispose(); $hashTool.Dispose() }
    if ($engineHash -ne 'd5b4f06020c8cb2eb8b0930d56a597787d0798234538deadc6f32b4a56d0d483') { throw '既存WattSealのSHA-256が固定値と一致しません。自動更新を中止しました。' }
    & (Join-Path $sourceDir 'tools\update-app.ps1') -TargetRoot $installDir -RegisterStartup -NoStart
    Start-DashboardCollector -AppDir $appDir
    Start-Process -FilePath "$env:SystemRoot\System32\wscript.exe" -ArgumentList ('"' + (Join-Path $appDir 'dashboard.vbs') + '"') -WindowStyle Hidden
    Write-SetupLog 'DONE' '既存データを保持し、更新とWindows登録を完了しました。'
    exit 0
}

$configPath = Join-Path $appDir 'config.json'
$savedConfig = $null
if (Test-Path -LiteralPath $configPath) {
    $savedConfig = Get-Content -LiteralPath $configPath -Raw
}

Stop-DashboardProcess
Stop-StorageProcess

New-Item -ItemType Directory -Path $appDir -Force | Out-Null
$sourceApp = Join-Path $sourceDir 'app'
foreach ($file in (Get-ChildItem -LiteralPath $sourceApp -File -Recurse)) {
    $relative = $file.FullName.Substring($sourceApp.Length + 1)
    if ($relative -match '^(logs|storage-map\\data)\\') { continue }
    if ($file.Extension -notin @('.js', '.css', '.html', '.vbs', '.svg', '.webmanifest') -and $relative -ne 'config.json') { continue }
    $destination = Join-Path $appDir $relative
    if ($relative -eq 'config.json' -and (Test-Path -LiteralPath $destination)) { continue }
    New-Item -ItemType Directory -Path (Split-Path -Parent $destination) -Force | Out-Null
    Copy-Item -LiteralPath $file.FullName -Destination $destination -Force
}

# 過去のバージョンで使っていた不要なファイルを片付ける（記録データには触れない）
$obsoleteFiles = @(
    (Join-Path $appDir 'public\app.js'),   # v0.12で app\public\js\ へ移動
    (Join-Path $appDir 'public\sw.js')     # v0.12でService Workerは登録しない
)
foreach ($obsolete in $obsoleteFiles) {
    if (Test-Path -LiteralPath $obsolete) {
        Remove-Item -LiteralPath $obsolete -Force -ErrorAction SilentlyContinue
        Write-SetupLog 'INFO' ('古いファイルを整理しました: ' + (Split-Path -Leaf $obsolete))
    }
}

Copy-Item -LiteralPath (Join-Path $sourceDir 'uninstall.ps1') -Destination (Join-Path $installDir 'uninstall.ps1') -Force
Copy-Item -LiteralPath (Join-Path $sourceDir 'アンインストール.cmd') -Destination (Join-Path $installDir 'アンインストール.cmd') -Force
[System.IO.File]::WriteAllText(
    (Join-Path $appDir 'node-path.txt'),
    $nodeCommand.Source,
    [System.Text.Encoding]::Unicode
)
$storageMapDir = Join-Path $appDir 'storage-map'
if (Test-Path -LiteralPath $storageMapDir) {
    [System.IO.File]::WriteAllText(
        (Join-Path $storageMapDir 'node-path.txt'),
        $nodeCommand.Source,
        [System.Text.Encoding]::Unicode
    )
}
Write-Host '[OK] アプリ本体を配置しました。'
Write-SetupLog 'OK' 'アプリ本体を配置しました。'

if ($null -ne $savedConfig) {
    Set-Content -LiteralPath $configPath -Value $savedConfig -Encoding UTF8
}
if (-not (Test-Path -LiteralPath $configPath)) {
    @{
        electricityRate = 31
        sensorFactor = 1.10
        baseWatts = 25
        monitorWatts = 0
        monthlyBudget = 0
        lanAccess = $false
        gameKeywords = @('steam', 'epicgames', 'riotclient', 'valorant', 'apex', 'genshin', 'terraria', 'edf', 'earthdefenseforce', 'darkanddarker', 'mgs', 'metalgear')
    } | ConvertTo-Json | Set-Content -LiteralPath $configPath -Encoding UTF8
}

$wattSealPath = Join-Path $appDir 'WattSeal.exe'
Write-Host '検証済みの計測エンジン WattSeal v1.0.2を公式GitHubから取得しています...'
Write-SetupLog 'INFO' 'WattSeal v1.0.2の公式配布ファイルを確認しています。'
$headers = @{ 'User-Agent' = 'PCPowerHistory-Setup' }
$downloadUrl = 'https://github.com/Daminoup88/WattSeal/releases/download/v1.0.2/WattSeal-windows.exe'
$expectedHash = 'd5b4f06020c8cb2eb8b0930d56a597787d0798234538deadc6f32b4a56d0d483'
$apiFailed = $false
$apiDigestMismatch = $false
try {
    $release = Invoke-RestMethod -UseBasicParsing -Uri 'https://api.github.com/repos/Daminoup88/WattSeal/releases/tags/v1.0.2' -Headers $headers
    $asset = $release.assets |
        Where-Object { $_.name -match '(?i)windows.*\.exe$' } |
        Select-Object -First 1
    if ($asset) {
        if ($asset.digest -and $asset.digest -match '^sha256:(.+)$' -and $Matches[1].ToLowerInvariant() -ne $expectedHash) {
            $apiDigestMismatch = $true
        } else {
            $downloadUrl = $asset.browser_download_url
            Write-Host ('[OK] Release asset: ' + $asset.name)
            Write-SetupLog 'OK' ('公式Releaseの配布名を確認しました: ' + $asset.name)
        }
    }
} catch {
    $apiFailed = $true
}
if ($apiDigestMismatch) {
    throw '公式ReleaseのSHA-256が固定値と一致しません。'
}
if ($apiFailed) {
    Write-Host '[注意] GitHub APIを取得できないため、公式の固定URLから取得します。'
    Write-SetupLog 'WARN' 'GitHub APIに接続できないため、固定URLを使用します。固定SHA-256は引き続き検証します。'
}

$downloadPath = Join-Path $env:TEMP ('PCPowerHistory-' + [guid]::NewGuid().ToString('N') + '.exe')
try {
    Invoke-WebRequest -UseBasicParsing -Uri $downloadUrl -Headers $headers -OutFile $downloadPath
    if ((Get-Item -LiteralPath $downloadPath).Length -lt 100000) {
        throw 'ダウンロードしたファイルが小さすぎます。'
    }
    $downloadHash = (Get-FileHash -LiteralPath $downloadPath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($downloadHash -ne $expectedHash) {
        throw 'WattSealのSHA-256が一致しません。'
    }
    Write-SetupLog 'OK' 'WattSealのSHA-256検証に成功しました。'

    $installed = $false
    if (Test-Path -LiteralPath $wattSealPath) {
        try {
            $installedHash = (Get-FileHash -LiteralPath $wattSealPath -Algorithm SHA256).Hash.ToLowerInvariant()
            if ($installedHash -eq $downloadHash) {
                $installed = $true
                Write-Host '[OK] 既存の計測エンジンは同じv1.0.2のため、そのまま使用します。'
            }
        } catch {}
    }

    if (-not $installed) {
        Stop-WattSealProcess
        for ($copyAttempt = 1; $copyAttempt -le 15; $copyAttempt++) {
            try {
                [System.IO.File]::Copy($downloadPath, $wattSealPath, $true)
                $installed = $true
                break
            } catch [System.IO.IOException] {
                if ($copyAttempt -eq 15) { throw }
                Start-Sleep -Milliseconds 400
            } catch [System.UnauthorizedAccessException] {
                if ($copyAttempt -eq 15) { throw }
                Start-Sleep -Milliseconds 400
            }
        }
    }
    if (-not $installed) {
        throw 'WattSeal.exeを配置できませんでした。'
    }
    if (Test-Path -LiteralPath $wattSealPath) {
        $finalHash = (Get-FileHash -LiteralPath $wattSealPath -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($finalHash -ne $downloadHash) {
            throw '配置後のWattSeal.exeを検証できませんでした。'
        }
    } else {
        throw '配置後のWattSeal.exeが見つかりません。'
    }
    Write-Host '[OK] 計測エンジンを取得しました。'
    Write-SetupLog 'OK' 'WattSeal v1.0.2を配置しました。'
}
finally {
    Remove-Item -LiteralPath $downloadPath -Force -ErrorAction SilentlyContinue
}

Register-Dashboard -InstallDir $installDir

Start-DashboardCollector -AppDir $appDir
Write-Host '[OK] 自動記録プロセスが動作しています。'
Write-SetupLog 'OK' '自動記録プロセスが動作しています。'

Start-Process -FilePath "$env:SystemRoot\System32\wscript.exe" -ArgumentList ('"' + (Join-Path $appDir 'dashboard.vbs') + '"') -WindowStyle Hidden

Write-Host ''
Write-Host 'セットアップ完了。以後はWindows起動時に自動記録されます。'
Write-Host '確認するときは、デスクトップの「PC Local Dashboard」を開いてください。'
Write-SetupLog 'DONE' 'セットアップが完了しました。'
exit 0
