'use strict';

const { execFileText } = require('./system');

function summarizeLatency(samples) {
  const valid = samples.filter((value) => Number.isFinite(value) && value >= 0);
  const sorted = valid.slice().sort((a, b) => a - b);
  const percentile = (fraction) => sorted[Math.ceil(sorted.length * fraction) - 1] ?? null;
  const changes = [];
  for (let index = 1; index < samples.length; index += 1) {
    if (Number.isFinite(samples[index]) && Number.isFinite(samples[index - 1])) {
      changes.push(Math.abs(samples[index] - samples[index - 1]));
    }
  }
  return {
    sent: samples.length,
    received: valid.length,
    lossPercent: samples.length ? (samples.length - valid.length) * 100 / samples.length : null,
    medianMs: percentile(.5),
    p95Ms: percentile(.95),
    jitterMs: changes.length ? changes.reduce((a, b) => a + b, 0) / changes.length : null,
  };
}

let pending = null;
let pendingMonitor = null;
function runLatencyCheck() {
  if (!pending) pending = collect().finally(() => { pending = null; });
  return pending;
}

function runLatencyMonitor() {
  if (!pendingMonitor) pendingMonitor = collect(2).finally(() => { pendingMonitor = null; });
  return pendingMonitor;
}

async function collect(count = 8) {
  const script = `
    $external = '1.1.1.1'
    $route = Find-NetRoute -RemoteIPAddress $external -ErrorAction SilentlyContinue |
      Where-Object { $_.NextHop } | Select-Object -First 1
    $router = if ($route.NextHop -ne '0.0.0.0') { $route.NextHop }
    function Get-Samples($destination) {
      if (!$destination) { return }
      $ping = [System.Net.NetworkInformation.Ping]::new()
      try {
        foreach ($i in 1..${count}) {
          try {
            $response = $ping.Send($destination, 450)
            if ($response.Status -eq 'Success') { $response.RoundtripTime } else { $null }
          } catch { $null }
          Start-Sleep -Milliseconds 120
        }
      } finally { $ping.Dispose() }
    }
    [pscustomobject]@{ router=@(Get-Samples $router); external=@(Get-Samples $external) } | ConvertTo-Json -Compress
  `;
  const output = await execFileText('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 14000 });
  if (!output) return { available: false };
  const raw = JSON.parse(output);
  const result = { available: true, router: summarizeLatency(raw.router), external: summarizeLatency(raw.external) };
  if (count === 2) result.samples = { router: raw.router, external: raw.external };
  return result;
}

module.exports = { runLatencyCheck, runLatencyMonitor, summarizeLatency };
