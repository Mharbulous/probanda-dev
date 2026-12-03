<#
.SYNOPSIS
Registers, or unregisters, the scheduled task that runs the nightly test suites on this PC.

.DESCRIPTION
Registers "Probanda nightly tests" for the current user only, with no administrator rights: it
runs as you, only while you are logged on, at limited rights, and starts a missed run once you next
log on. It runs once a day at a time picked at random between 03:01 and 03:59 (or -At), plus up to
10 minutes of random delay, and wakes the PC from sleep to run. It replaces the nightly GitHub
Actions runs of data-mcp-tests and skills-python-tests, so they use no Actions minutes.

Before registering, it runs run-nightly-tests.ps1 -PrepareOnly, which creates the clone
($env:LOCALAPPDATA\probanda-nightly-tests\probanda-dev) and its Python environment. The task runs
the copy of run-nightly-tests.ps1 inside that clone, so each run uses the version on main.

Run it again to change the time; it replaces the old task.

.PARAMETER At
The daily start time, as HH:mm. Default: a random minute from 03:01 to 03:59.

.PARAMETER Unregister
Remove the task instead. The clone, environment and logs are left in place.
#>
[CmdletBinding()]
param(
    [string]$At,
    [switch]$Unregister
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$TaskName = 'Probanda nightly tests'

if ($Unregister) {
    if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
        Write-Host "Unregistered '$TaskName'. The files under $env:LOCALAPPDATA\probanda-nightly-tests are left in place."
    } else {
        Write-Host "No task named '$TaskName' is registered."
    }
    exit 0
}

if (-not $env:LOCALAPPDATA) { throw 'LOCALAPPDATA is not set.' }
$Clone = Join-Path (Join-Path $env:LOCALAPPDATA 'probanda-nightly-tests') 'probanda-dev'
$CloneRun = Join-Path $Clone 'scripts\nightly-tests\run-nightly-tests.ps1'

if ($At) {
    $time = [datetime]::ParseExact($At, 'HH:mm', [Globalization.CultureInfo]::InvariantCulture)
} else {
    $time = [datetime]::Today.AddHours(3).AddMinutes((Get-Random -Minimum 1 -Maximum 60))
}

& powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'run-nightly-tests.ps1') -PrepareOnly
if ($LASTEXITCODE -ne 0) {
    throw "Preparing the clone failed (exit $LASTEXITCODE). See the newest log under $env:LOCALAPPDATA\probanda-nightly-tests\logs."
}
if (-not (Test-Path -LiteralPath $CloneRun)) { throw "The clone has no $CloneRun yet: main does not carry this script." }

$argLine = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}"' -f $CloneRun
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $argLine -WorkingDirectory $Clone
$trigger = New-ScheduledTaskTrigger -Daily -At $time -RandomDelay (New-TimeSpan -Minutes 10)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew `
    -ExecutionTimeLimit (New-TimeSpan -Hours 3) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -WakeToRun
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings `
    -Principal $principal -Force `
    -Description 'Runs the Probanda nightly test suites in their own clone, instead of on GitHub Actions.' | Out-Null
Write-Host ("Registered '{0}' for {1}: daily at {2:HH:mm}, plus up to 10 minutes. Runs {3}" -f $TaskName, $user, $time, $CloneRun)
