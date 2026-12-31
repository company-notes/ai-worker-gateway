#Requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$WorkspacePath,
    [Parameter(Mandatory = $true)][string]$Title
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $WorkspacePath -PathType Container)) {
    throw 'The managed worker workspace directory must already exist.'
}

function Resolve-T3Command {
    # T3 Desktop updates t3.cmd without the background service, and T3 refuses a CLI
    # that would migrate the running server's database. Use the service's own runtime.
    $t3Home = if ($env:T3CODE_HOME) { $env:T3CODE_HOME } else { Join-Path $env:USERPROFILE '.t3' }
    $stateFile = Join-Path $t3Home 'userdata\server-runtime.json'

    if (Test-Path -LiteralPath $stateFile -PathType Leaf) {
        $state = Get-Content -LiteralPath $stateFile -Raw -Encoding UTF8 | ConvertFrom-Json

        if ($null -ne $state.PSObject.Properties['serviceManaged'] -and $state.serviceManaged -eq $true) {
            $version = [string]$state.serverVersion
            if ($version -notmatch '^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$') {
                throw 'The T3 background service did not report a valid version.'
            }

            $runtime = Join-Path $t3Home ('runtime\versions\' + $version + '\t3.exe')
            if (-not (Test-Path -LiteralPath $runtime -PathType Leaf)) {
                throw ('The T3 ' + $version + ' runtime used by the background service is missing.')
            }

            return $runtime
        }
    }

    $installed = Get-Command t3.cmd -ErrorAction SilentlyContinue
    if ($null -eq $installed) {
        $installed = Get-Command t3.exe -ErrorAction Stop
    }

    return $installed.Source
}

# Always use an installed T3 CLI of the current Windows user. Do not bypass
# the running server by editing the T3 SQLite data or its service lock.
$t3Command = Resolve-T3Command
& $t3Command project add $WorkspacePath --title $Title
exit $LASTEXITCODE
