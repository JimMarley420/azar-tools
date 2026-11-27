[CmdletBinding()]
param([Parameter(Mandatory)][string]$OutputDir)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$Version = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'v2-version.txt') -Raw).Trim()
$OutputDir = (Resolve-Path -LiteralPath $OutputDir).Path
$Setup = Join-Path $OutputDir "AzarRemote-$Version-Setup.exe"
$InstallDir = Join-Path $env:LOCALAPPDATA ("AzarRemoteSmoke-" + [Guid]::NewGuid().ToString('N'))
$Registry = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{D52A9A84-82F3-4E65-BD87-00A8872DE260}_is1'
if (Test-Path -LiteralPath $Registry) { throw 'Use a clean Windows test user; the preview is already installed.' }
function Invoke-Installer([string]$File, [string]$Arguments) {
    $Process = Start-Process -FilePath $File -ArgumentList $Arguments -PassThru
    if (-not $Process.WaitForExit(300000)) {
        Stop-Process -Id $Process.Id -Force
        throw 'Installer timed out.'
    }
    if ($Process.ExitCode -ne 0) { throw "Installer exit code $($Process.ExitCode)." }
}
function Assert-Payload {
    $Installed = Join-Path $InstallDir 'AzarRemote.exe'
    $Published = Join-Path $OutputDir 'publish\AzarRemote.exe'
    if ((Get-FileHash -LiteralPath $Installed).Hash -ne (Get-FileHash -LiteralPath $Published).Hash) {
        throw 'Installed application does not match the published executable.'
    }
    if ((Get-Content -LiteralPath (Join-Path $InstallDir 'version.txt') -Raw).Trim() -cne "Version=$Version") {
        throw 'Wrong installed version.'
    }
    if ((Get-ItemProperty -LiteralPath $Registry).DisplayVersion -cne $Version) { throw 'Wrong uninstall registry version.' }
}
try {
    $Arguments = '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /DIR="{0}" /LOG="{1}"' -f $InstallDir, (Join-Path $OutputDir 'install.log')
    Invoke-Installer $Setup $Arguments
    Assert-Payload
    $Process = Start-Process -FilePath (Join-Path $InstallDir 'AzarRemote.exe') -WorkingDirectory $InstallDir -PassThru
    try {
        $Deadline = [DateTime]::UtcNow.AddSeconds(30)
        do {
            $Process.Refresh()
            if ($Process.HasExited) { throw "App exited during startup ($($Process.ExitCode))." }
            if ($Process.MainWindowHandle -ne [IntPtr]::Zero) { break }
            Start-Sleep -Milliseconds 250
        } while ([DateTime]::UtcNow -lt $Deadline)
        if ($Process.MainWindowHandle -eq [IntPtr]::Zero) { throw 'No application window appeared.' }
        if (-not $Process.CloseMainWindow() -or -not $Process.WaitForExit(15000)) { throw 'Application did not close normally.' }
    } finally {
        if (-not $Process.HasExited) { Stop-Process -Id $Process.Id -Force }
    }
    Invoke-Installer $Setup ($Arguments.Replace('install.log', 'reinstall.log'))
    Assert-Payload
} finally {
    $Uninstaller = Join-Path $InstallDir 'unins000.exe'
    if (Test-Path -LiteralPath $Uninstaller) {
        Invoke-Installer $Uninstaller ('/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /LOG="{0}"' -f (Join-Path $OutputDir 'uninstall.log'))
    }
}
if ((Test-Path -LiteralPath (Join-Path $InstallDir 'AzarRemote.exe')) -or (Test-Path -LiteralPath $Registry)) {
    throw 'Uninstall left application files or registration behind.'
}
Write-Output 'PASS: install, application startup, reinstall, uninstall.'
