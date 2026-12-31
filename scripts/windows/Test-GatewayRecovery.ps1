#Requires -Version 5.1
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'WindowlessStartup.ps1')

# Regression 2026-12-25: another program terminated both Gateway Node processes with
# status 15. Their logon-only tasks stayed Ready, so dispatch was down until the next
# sign-in. Use the real scheduler, launcher and Node process with an isolated entrypoint.
function Wait-ProbeProcess([string]$PidFile, [int]$PreviousId, [int]$TimeoutSeconds) {
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        if (Test-Path -LiteralPath $PidFile) {
            $currentId = [int][IO.File]::ReadAllText($PidFile)
            if ($currentId -ne $PreviousId) {
                return $currentId
            }
        }

        Start-Sleep -Milliseconds 250
    }

    return $null
}

$fixture = Join-Path $env:TEMP ('awg-recovery-' + [guid]::NewGuid().ToString('N'))
$taskName = 'AWG-Test-' + [guid]::NewGuid().ToString('N')
$pidFile = Join-Path $fixture 'pid.txt'
New-Item -ItemType Directory -Path $fixture | Out-Null
try {
    $node = (Get-Command node.exe -ErrorAction Stop).Source
    $launcher = Initialize-WindowlessLauncher -StateRoot $fixture
    $entrypoint = Join-Path $fixture 'gateway.js'
    $runner = Join-Path $fixture 'Start-Probe.ps1'
    $log = Join-Path $fixture 'gateway.log'

    $nodeCode = @'
const fs = require('node:fs');
const path = require('node:path');
const pidFile = path.join(__dirname, 'pid.txt');
fs.writeFileSync(pidFile + '.new', String(process.pid));
fs.renameSync(pidFile + '.new', pidFile);
setTimeout(() => {}, 300000);
'@
    [IO.File]::WriteAllText($entrypoint, $nodeCode)

    $runnerCode = @'
param([string]$NodePath)
[Reflection.Assembly]::LoadFrom($env:AWG_WINDOWLESS_LAUNCHER) | Out-Null
$entrypoint = Join-Path $PSScriptRoot 'gateway.js'
exit [AIWorkerGateway.Windows.WindowlessProcess]::run($NodePath, ('"' + $entrypoint + '"'), $PSScriptRoot, (Join-Path $PSScriptRoot 'gateway.log'))
'@
    [IO.File]::WriteAllText($runner, $runnerCode)

    $action = New-WindowlessTaskAction -LauncherPath $launcher -RunnerPath $runner -LogPath (Join-Path $fixture 'launcher.log') -RunnerArguments @($node)
    Register-WindowlessGatewayTask -TaskName $taskName -Action $action
    Start-ScheduledTask -TaskName $taskName

    $firstId = Wait-ProbeProcess -PidFile $pidFile -PreviousId 0 -TimeoutSeconds 30
    if ($null -eq $firstId) {
        throw 'The registered task did not start its Gateway process.'
    }

    # Node's SIGTERM ends a Windows process with the exit status seen in the incident.
    & $node -e 'process.kill(Number(process.argv[1]), ''SIGTERM'')' $firstId

    $recoveredId = Wait-ProbeProcess -PidFile $pidFile -PreviousId $firstId -TimeoutSeconds 100
    if ($null -eq $recoveredId) {
        $state = (Get-ScheduledTask -TaskName $taskName).State
        throw "Regression: a terminated Gateway must start again without a new sign-in (task state: $state)."
    }

    # The recovered launcher keeps this log open for writing; Get-Content shares it.
    if ((Get-Content -LiteralPath $log -Raw) -notmatch 'Process exited with status 15\.') {
        throw 'The unexpected exit must remain in the Gateway log after recovery.'
    }

    # A healthy Gateway must not be duplicated or restarted by later recovery checks.
    if ($null -ne (Wait-ProbeProcess -PidFile $pidFile -PreviousId $recoveredId -TimeoutSeconds 75)) {
        throw 'A recovery check must leave the running Gateway untouched.'
    }
} finally {
    if ($null -ne (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue)) {
        Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
    }

    if (Test-Path -LiteralPath $pidFile) {
        Stop-Process -Id ([int][IO.File]::ReadAllText($pidFile)) -Force -ErrorAction SilentlyContinue
        Start-Sleep -Seconds 2
    }

    Remove-Item -LiteralPath $fixture -Recurse -Force
}

Write-Host 'Terminated Gateway recovery through the real Windows scheduler passed.'
