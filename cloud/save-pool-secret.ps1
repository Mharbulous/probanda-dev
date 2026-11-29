# Saves POOL_SECRET_KEY into Windows Credential Manager (Probanda/pool-secret-key),
# separate from the plugin's Probanda/cloud-key entry, so maintainer scripts run from
# a session can read it without a persistent user environment variable or chat paste.
#
# Run once in your own PowerShell terminal (works on Windows PowerShell 5.1 and 7+):
#   powershell -ExecutionPolicy Bypass -File cloud/save-pool-secret.ps1
#
# Never prints the key, and refuses empty input rather than removing an existing entry.

$ErrorActionPreference = 'Stop'

$secure = Read-Host 'POOL_SECRET_KEY (hidden)' -AsSecureString
$plain = $null
$trimmed = $null

try {
  if ($null -ne $secure) {
    $plain = (New-Object System.Net.NetworkCredential('', $secure)).Password
  }
  $trimmed = if ($null -ne $plain) { $plain.Trim() } else { '' }
  if (-not $trimmed) {
    Write-Error 'Refused: empty input. Existing entry (if any) was not changed.'
    exit 1
  }

  $node = Get-Command node -ErrorAction SilentlyContinue
  if (-not $node) {
    Write-Error 'Node.js was not found on PATH.'
    exit 1
  }
  $helper = Join-Path $PSScriptRoot 'pool-secret.mjs'
  if (-not (Test-Path $helper)) {
    Write-Error "Helper script not found: $helper"
    exit 1
  }

  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $node.Source
  $psi.Arguments = "`"$helper`" --write-stdin"
  $psi.UseShellExecute = $false
  $psi.RedirectStandardInput = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.CreateNoWindow = $true

  $proc = [System.Diagnostics.Process]::Start($psi)
  try {
    $proc.StandardInput.Write($trimmed)
    $proc.StandardInput.Close()
    $stdout = $proc.StandardOutput.ReadToEnd()
    $stderr = $proc.StandardError.ReadToEnd()
    $proc.WaitForExit()
    if ($stdout) { Write-Host $stdout.TrimEnd() }
    if ($proc.ExitCode -ne 0) {
      if ($stderr) { Write-Error $stderr.TrimEnd() }
      exit $proc.ExitCode
    }
  } finally {
    $proc.Dispose()
  }
} finally {
  $plain = $null
  $trimmed = $null
  if ($null -ne $secure) { $secure.Dispose() }
}
