#Requires -Version 5.1
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# Regression 2026-12-31: T3 Desktop moved t3.cmd to a newer version than the running
# background service. T3 refuses that CLI, so a new workspace could not be registered.
# Run the real registration script; only the two T3 executables are substitutes.
$fixture = Join-Path $env:TEMP ('awg-project-' + [guid]::NewGuid().ToString('N'))
$t3Home = Join-Path $fixture 't3 home'
$desktopBin = Join-Path $fixture 'desktop-bin'
$workspace = Join-Path $fixture 'New workspace'
$runtime = Join-Path $t3Home 'runtime\versions\0.1.15'
$stateFile = Join-Path $t3Home 'userdata\server-runtime.json'
$powershellExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$script = Join-Path $PSScriptRoot 'Register-T3Project.ps1'
$originalPath = $env:PATH
$originalHome = $env:T3CODE_HOME

function Invoke-Registration {
    $output = & $powershellExe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $script -WorkspacePath $workspace -Title 'Marketing report'

    return @{ ExitCode = $LASTEXITCODE; Output = ($output | Out-String) }
}

New-Item -ItemType Directory -Path @($desktopBin, $workspace, $runtime, (Split-Path $stateFile)) -Force | Out-Null
try {
    $source = Join-Path $fixture 'ServiceCLI.cs'
    $serviceCode = @'
using System;
internal static class ServiceCLI
{
    public static int Main(string[] args)
    {
        Console.WriteLine("Added project 11111111-service-cli (" + string.Join("|", args) + ")");
        return 0;
    }
}
'@
    [IO.File]::WriteAllText($source, $serviceCode)
    $compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
    & $compiler /nologo ('/out:' + (Join-Path $runtime 't3.exe')) $source
    if ($LASTEXITCODE -ne 0) {
        throw 'The substitute service CLI could not be compiled.'
    }

    [IO.File]::WriteAllText((Join-Path $desktopBin 't3.cmd'), "@echo off`r`necho Added project 22222222-desktop-cli (desktop)`r`n")
    $env:PATH = $desktopBin + ';' + $originalPath
    $env:T3CODE_HOME = $t3Home

    [IO.File]::WriteAllText($stateFile, '{"version":1,"pid":1,"serviceManaged":true,"serverVersion":"0.1.15"}')
    $registered = Invoke-Registration
    if ($registered.ExitCode -ne 0 -or $registered.Output -notmatch '11111111-service-cli') {
        throw 'Regression: a new workspace must be registered by the CLI that matches the running T3 service.'
    }
    if (-not $registered.Output.Contains('project|add|' + $workspace + '|--title|Marketing report')) {
        throw 'The matching CLI must receive the exact workspace and title.'
    }

    [IO.File]::WriteAllText($stateFile, '{"version":1,"pid":1,"serviceManaged":true,"serverVersion":"0.1.99"}')
    $missing = Invoke-Registration
    if ($missing.ExitCode -eq 0 -or $missing.Output -match 'Added project') {
        throw 'A missing service runtime must stop registration instead of trying another version.'
    }

    [IO.File]::WriteAllText($stateFile, '{"version":1,"pid":1,"serverVersion":"0.1.18"}')
    $desktop = Invoke-Registration
    if ($desktop.ExitCode -ne 0 -or $desktop.Output -notmatch '22222222-desktop-cli') {
        throw 'A server owned by T3 Desktop must keep using the installed Desktop CLI.'
    }
} finally {
    $env:PATH = $originalPath
    $env:T3CODE_HOME = $originalHome
    Remove-Item -LiteralPath $fixture -Recurse -Force
}

Write-Host 'Workspace registration through the matching T3 CLI passed.'
