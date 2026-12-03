<#
.SYNOPSIS
Runs the nightly test suites on this PC, in their own clone, instead of on GitHub Actions.

.DESCRIPTION
The scheduled task "Probanda nightly tests" (register-nightly-tests.ps1) runs this once a day. It
uses no GitHub Actions minutes. In order, it:

1. Creates or updates its own clone, $env:LOCALAPPDATA\probanda-nightly-tests\probanda-dev, and
   resets it to origin/main. Nothing else ever works in that clone, so the reset loses nothing.
   It is never the checkout Brahm and his sessions share, nor the local implementer's clone.
2. Creates or updates a Python virtual environment beside it with the packages the suites import,
   the list the two workflows installed, so nothing is installed for the whole machine.
3. Runs scripts/nightly-tests/run-nightly-tests.sh with Git for Windows' bash: each suite runs only
   when its inputs changed since the commit it last tested, and each failure is filed as an issue.

Needs git (with its bash), gh signed in, Node 22 or later and Python 3.13 (the py launcher's -3.13,
else python on PATH). No administrator rights. Logs go to
$env:LOCALAPPDATA\probanda-nightly-tests\logs, one file a run, the newest 30 kept.

.PARAMETER Force
Run both suites even when their inputs are unchanged.

.PARAMETER DryRun
Print the issues a failure would file, and file none.

.PARAMETER PrepareOnly
Create or update the clone and the virtual environment, then stop.
#>
[CmdletBinding()]
param(
    [switch]$Force,
    [switch]$DryRun,
    [switch]$PrepareOnly
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if (-not $env:LOCALAPPDATA) { throw 'LOCALAPPDATA is not set.' }
$Home_ = Join-Path $env:LOCALAPPDATA 'probanda-nightly-tests'
$Clone = Join-Path $Home_ 'probanda-dev'
$Venv = Join-Path $Home_ 'venv'
$State = Join-Path $Home_ 'state'
$Logs = Join-Path $Home_ 'logs'
$Temp = Join-Path $Home_ 'tmp'
foreach ($dir in @($Home_, $State, $Logs, $Temp)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }

$Log = Join-Path $Logs ('nightly-{0:yyyy-MM-dd_HHmm}.log' -f (Get-Date))
function Write-Log([string]$Text) {
    $line = '{0:HH:mm:ss} {1}' -f (Get-Date), $Text
    Write-Host $line
    Add-Content -LiteralPath $Log -Value $line
}
function Invoke-Logged([string]$Exe, [string[]]$Arguments) {
    Write-Log ("> {0} {1}" -f $Exe, ($Arguments -join ' '))
    $out = & $Exe @Arguments 2>&1
    $code = $LASTEXITCODE
    if ($out) { $out | ForEach-Object { Add-Content -LiteralPath $Log -Value "  $_" } }
    return $code
}
function Stop-Run([string]$Why) {
    Write-Log "Stopped: $Why"
    exit 2
}

# 1. The clone, at origin/main.
$git = (Get-Command git -ErrorAction SilentlyContinue)
if (-not $git) { Stop-Run 'git is not on PATH.' }
if (-not (Test-Path -LiteralPath (Join-Path $Clone '.git'))) {
    if ((Invoke-Logged 'git' @('clone', '--quiet', 'https://github.com/Mharbulous/probanda-dev.git', $Clone)) -ne 0) {
        Stop-Run 'git clone failed.'
    }
}
foreach ($step in @(
        @('-C', $Clone, 'config', 'core.longpaths', 'true'),
        @('-C', $Clone, 'fetch', '--quiet', 'origin', 'main'),
        @('-C', $Clone, 'checkout', '--quiet', '-B', 'main', 'origin/main'),
        @('-C', $Clone, 'reset', '--quiet', '--hard', 'origin/main'),
        @('-C', $Clone, 'clean', '-fdq', '-e', 'node_modules'))) {
    if ((Invoke-Logged 'git' $step) -ne 0) { Stop-Run "git $($step[2]) failed in the clone." }
}

# 2. The Python environment.
$py = $null
if (Get-Command py -ErrorAction SilentlyContinue) {
    & py -3.13 -c 'import sys' 2>$null
    if ($LASTEXITCODE -eq 0) { $py = @('py', '-3.13') }
}
if (-not $py) {
    if (Get-Command python -ErrorAction SilentlyContinue) { $py = @('python') } else { Stop-Run 'No Python 3.13 (py -3.13) or python on PATH.' }
}
$VenvPython = Join-Path $Venv 'Scripts\python.exe'
if (-not (Test-Path -LiteralPath $VenvPython)) {
    $pyArgs = @()
    if ($py.Count -gt 1) { $pyArgs = $py[1..($py.Count - 1)] }
    if ((Invoke-Logged $py[0] ($pyArgs + @('-m', 'venv', $Venv))) -ne 0) { Stop-Run 'Creating the virtual environment failed.' }
}
# The union of what data-mcp-tests.yml and skills-python-tests.yml installed.
$packages = @('pytest', 'pyyaml', 'pymupdf', 'lxml', 'numpy', 'scipy', 'python-docx', 'pdfplumber', 'pypdf', 'reportlab', 'tzdata')
if ((Invoke-Logged $VenvPython (@('-m', 'pip', 'install', '--quiet', '--upgrade') + $packages)) -ne 0) {
    Stop-Run 'pip install failed.'
}
if ($PrepareOnly) { Write-Log 'Prepared.'; exit 0 }

# 3. The suites, under Git for Windows' bash.
$bash = Join-Path (Split-Path (Split-Path $git.Source)) 'bin\bash.exe'
if (-not (Test-Path -LiteralPath $bash)) { Stop-Run "No bash at $bash (Git for Windows' bash)." }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Stop-Run 'node is not on PATH.' }
if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { Stop-Run 'gh is not on PATH.' }

# The venv's python first on PATH; a long-form temp folder, because the default sits under an 8.3
# short name that path-equality tests trip on (see data-mcp-tests.yml).
$env:PATH = (Join-Path $Venv 'Scripts') + ';' + $env:PATH
$env:TEMP = $Temp
$env:TMP = $Temp
Remove-Item Env:GH_TOKEN -ErrorAction SilentlyContinue

$shArgs = @('scripts/nightly-tests/run-nightly-tests.sh', '--state', ($State -replace '\\', '/'))
if ($Force) { $shArgs += '--force' }
if ($DryRun) { $shArgs += '--dry-run' }
Push-Location $Clone
try {
    $code = Invoke-Logged $bash $shArgs
} finally {
    Pop-Location
}
Write-Log "Finished with exit $code."

Get-ChildItem -LiteralPath $Logs -Filter 'nightly-*.log' | Sort-Object Name -Descending | Select-Object -Skip 30 |
    Remove-Item -Force -ErrorAction SilentlyContinue
exit $code
