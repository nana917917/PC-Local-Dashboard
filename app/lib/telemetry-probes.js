'use strict';

const { execFile, spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { execFileText, driveStatus, gpuStatus, readDriveReliability } = require('./system');
const { runLatencyCheck, runLatencyMonitor } = require('./latency');

const INPUT_SCRIPT = String.raw`
[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;

public static class SessionSample {
    [StructLayout(LayoutKind.Sequential)] struct LastInput { public uint Size; public uint Tick; }
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct SessionLevel {
        public int Id, State, Flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=33)] public string Station;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=21)] public string User;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=18)] public string Domain;
        public long Logon, Connect, Disconnect, LastInput, Current;
        public uint InBytes, OutBytes, InFrames, OutFrames, InCompressed, OutCompressed;
    }
    [StructLayout(LayoutKind.Sequential)] struct SessionInfo { public int Level; public SessionLevel Session; }
    [DllImport("wtsapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool WTSQuerySessionInformation(IntPtr server, int session, int kind, out IntPtr buffer, out int length);
    [DllImport("wtsapi32.dll")] static extern void WTSFreeMemory(IntPtr buffer);
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput info);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);

    public static string[] Read() {
        IntPtr buffer; int length;
        if (!WTSQuerySessionInformation(IntPtr.Zero, -1, 25, out buffer, out length)) return null;
        try {
            if (length < Marshal.SizeOf(typeof(SessionInfo))) return null;
            int offset = (int)Marshal.OffsetOf(typeof(SessionInfo), "Session");
            int state = Marshal.ReadInt32(buffer, offset + (int)Marshal.OffsetOf(typeof(SessionLevel), "State"));
            int flags = Marshal.ReadInt32(buffer, offset + (int)Marshal.OffsetOf(typeof(SessionLevel), "Flags"));
            if (Marshal.ReadInt32(buffer) != 1 || state != 0) return null;
            if (flags == 0) return new string[] { "locked", null };
            if (flags != 1) return null;
        } finally { WTSFreeMemory(buffer); }
        LastInput input = new LastInput { Size = (uint)Marshal.SizeOf(typeof(LastInput)) };
        if (!GetLastInputInfo(ref input)) return null;
        uint idle = unchecked((uint)Environment.TickCount - input.Tick);
        if (idle > 0x7fffffffU) return null;
        if (idle >= 120000) return new string[] { "away", null };
        uint pid;
        GetWindowThreadProcessId(GetForegroundWindow(), out pid);
        string app = null;
        try { using (Process process = Process.GetProcessById((int)pid)) app = process.ProcessName; } catch {}
        return new string[] { "active", app };
    }
}
'@
[Console]::WriteLine('ready')
while ($null -ne ($line=[Console]::ReadLine())) {
  try {
    $sample=[SessionSample]::Read()
    if ($null -eq $sample) { [Console]::WriteLine('null') }
    else {
      $record=[pscustomobject]@{state=$sample[0]; app=$sample[1]}
      [Console]::WriteLine((ConvertTo-Json -InputObject $record -Compress))
    }
  } catch { [Console]::WriteLine('null') }
}
`;

function createInputProbe() {
  let child = null;
  let ready = false;
  let reply = null;
  let unavailableUntil = 0;
  function close() {
    child?.kill();
    child = null;
    ready = false;
    reply?.(null);
  }

  function start() {
    const encoded = Buffer.from(INPUT_SCRIPT, 'utf16le').toString('base64');
    const worker = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
    });
    child = worker;
    worker.stdin.on('error', () => {});
    worker.on('error', unavailable);
    worker.on('exit', unavailable);
    function unavailable() {
      if (child !== worker) return;
      unavailableUntil = Date.now() + 60000;
      close();
    }
    createInterface({ input: worker.stdout }).on('line', (line) => {
      if (child !== worker) return;
      if (line === 'ready') ready = true;
      if (!reply) return;
      if (line === 'ready') worker.stdin.write('sample\n');
      else {
        try { reply(JSON.parse(line)); } catch { reply(null); }
      }
    });
  }

  async function sample() {
    if (process.platform !== 'win32' || Date.now() < unavailableUntil) return null;
    if (!child) start();
    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        unavailableUntil = Date.now() + 60000;
        close();
      }, 8000);
      reply = (result) => {
        clearTimeout(timeout);
        reply = null;
        const state = result?.state;
        if (!['active', 'away', 'locked'].includes(state)) { resolve(null); return; }
        const app = state === 'active' && typeof result.app === 'string' && /^[^\\/:\x00-\x1f]{1,100}$/u.test(result.app)
          ? result.app.toLowerCase().replace(/\.exe$/i, '') + '.exe' : null;
        resolve({ state, app });
      };
      if (ready) child.stdin.write('sample\n');
    });
  }

  return { sample, close };
}

async function powershellJson(script) {
  const output = await execFileText('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    "[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); " + script], { timeout: 12000 });
  return output ? JSON.parse(output) : null;
}

async function sensorSnapshot() {
  const gpu = await gpuStatus();
  const cpu = await powershellJson(`
    $processor=Get-CimInstance Win32_Processor -ErrorAction SilentlyContinue | Select-Object -First 1
    $perf=Get-CimInstance Win32_PerfFormattedData_Counters_ProcessorInformation -Filter "Name='_Total'" -ErrorAction SilentlyContinue
    $lm=@(Get-CimInstance -Namespace 'root/LibreHardwareMonitor' -ClassName Sensor -ErrorAction SilentlyContinue)
    $cpuTemp=$lm | Where-Object { $_.SensorType -eq 'Temperature' -and $_.Identifier -match '^/(intelcpu|amdcpu)/' -and $_.Name -match 'Package|Tctl|Tdie' } | Select-Object -First 1
    $cpuFan=$lm | Where-Object { $_.SensorType -eq 'Fan' -and $_.Name -match 'CPU' } | Select-Object -First 1
    $clock=if($processor.MaxClockSpeed -and $perf.PercentProcessorPerformance) { [math]::Round($processor.MaxClockSpeed * $perf.PercentProcessorPerformance / 100) }
    [pscustomobject]@{clock=$clock;temp=$cpuTemp.Value;fan=$cpuFan.Value} | ConvertTo-Json -Compress
  `);
  const number = (value) => Number.isFinite(value) ? value : null;
  const payload = { cpuTemp: number(cpu?.temp), cpuClock: number(cpu?.clock), cpuFan: number(cpu?.fan),
    gpuTemp: number(gpu.temperatureC), gpuClock: number(gpu.clockMhz), gpuFanPercent: number(gpu.fanPercent),
    gpuWatts: number(gpu.powerWatts), gpuUsage: number(gpu.usagePercent),
    gpuMemoryUsed: number(gpu.memoryUsedMb), gpuMemoryTotal: number(gpu.memoryTotalMb) };
  if (!Object.values(payload).some((value) => value != null)) return null;
  return { ...payload, gpuName: typeof gpu.name === 'string' ? gpu.name.slice(0, 150) : null };
}

function parseWifi(text) {
  const blocks = text.split(/\r?\n\s*\r?\n/);
  const metrics = [];
  for (const block of blocks) {
    const state = block.match(/^\s*(?:State|状態)\s*:\s*([^\r\n]+)/mi)?.[1]?.trim();
    if (!state) continue;
    if (/^(?:disconnected|切断|未接続)/i.test(state)) { metrics.push({ connected: false }); continue; }
    if (!/^(?:connected|接続)/i.test(state)) continue;
    const value = (re) => {
      const found = block.match(re)?.[1];
      return found ? Number(found.replace(',', '.')) : null;
    };
    const bandGHz = value(/^\s*(?:Band|バンド|帯域)\s*:\s*([\d.,]+)\s*GHz/im);
    metrics.push({
      connected: true, bandGHz,
      signalPercent: value(/^\s*(?:Signal|シグナル|信号)\s*:\s*(\d+)\s*%/im),
      receiveMbps: value(/^\s*(?:Receive rate|受信速度|受信レート)\s*\(Mbps\)\s*:\s*([\d.,]+)/im),
      sendMbps: value(/^\s*(?:Transmit rate|送信速度|送信レート)\s*\(Mbps\)\s*:\s*([\d.,]+)/im),
    });
  }
  return metrics.find(({ connected }) => connected) || metrics[0] || null;
}

async function wifiSnapshot() {
  return new Promise((resolve) => {
    execFile('netsh.exe', ['wlan', 'show', 'interfaces'], { encoding: 'buffer', timeout: 6000, windowsHide: true, maxBuffer: 65536 }, (error, output) => {
      if (error) { resolve(null); return; }
      const utf8 = output.toString('utf8');
      resolve(parseWifi(utf8.includes('\uFFFD') ? new TextDecoder('shift_jis').decode(output) : utf8));
    });
  });
}

async function driveSnapshot() {
  const result = await driveStatus();
  const drives = result.drives.filter((drive) => drive.kind === 'partition' && /^[A-Z]:\\$/i.test(drive.path)
    && Number.isFinite(drive.total) && Number.isFinite(drive.free) && drive.total > 0 && drive.free >= 0 && drive.free <= drive.total)
    .map((drive) => ({ drive: drive.path.slice(0, 2), total: drive.total, free: drive.free }));
  return drives.length ? { drives } : null;
}

async function inventorySnapshot() {
  return powershellJson(`
    $cpu=@(Get-CimInstance Win32_Processor -ErrorAction SilentlyContinue | ForEach-Object Name | Sort-Object)
    $gpu=@(Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue |
      Select-Object Name,DriverVersion,CurrentHorizontalResolution,CurrentVerticalResolution,CurrentRefreshRate | Sort-Object Name)
    $memory=(Get-CimInstance Win32_ComputerSystem -ErrorAction SilentlyContinue).TotalPhysicalMemory
    $monitors=@(Get-CimInstance -Namespace 'root/wmi' -ClassName WmiMonitorConnectionParams -ErrorAction SilentlyContinue |
      Where-Object Active | ForEach-Object VideoOutputTechnology | Sort-Object)
    $plan=[regex]::Match((powercfg.exe /getactivescheme | Out-String),'[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}').Value
    if($cpu.Count -and $gpu.Count -and $memory -and $plan) {
      [pscustomobject]@{cpu=$cpu;gpu=$gpu;memory=$memory;monitorPorts=$monitors;powerPlan=$plan} | ConvertTo-Json -Compress -Depth 4
    }
  `);
}

module.exports = { createInputProbe, parseWifi, wifiSnapshot, sensorSnapshot, driveSnapshot, inventorySnapshot, runLatencyCheck, runLatencyMonitor, readDriveReliability };
