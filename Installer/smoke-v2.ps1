[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$OutputDir,
    [string]$PreviousSetup,
    [string]$Version = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'v2-version.txt') -Raw).Trim()
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ($Version -cnotmatch '^([2-9]|[1-9][0-9]{1,4})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\z' -or @($Version.Split('.') | Where-Object { [int]$_ -gt 65534 }).Count) {
    throw 'Expected a canonical numeric release version.'
}
$OutputDir = (Resolve-Path -LiteralPath $OutputDir).Path
$Setup = Join-Path $OutputDir "AzarRemote-$Version-Setup.exe"
$PreviousVersion = $null
if ($PreviousSetup) {
    $PreviousSetup = (Resolve-Path -LiteralPath $PreviousSetup).Path
    $PreviousName = [IO.Path]::GetFileName($PreviousSetup)
    if (-not (Test-Path -LiteralPath $PreviousSetup -PathType Leaf) -or
        $PreviousName -cnotmatch '^AzarRemote-((?:[2-9]|[1-9][0-9]{1,4})\.(?:0|[1-9][0-9]{0,4})\.(?:0|[1-9][0-9]{0,4}))-Setup\.exe\z') {
        throw 'PreviousSetup must point to a numeric release installer.'
    }
    $PreviousVersion = $Matches[1]
    if (@($PreviousVersion.Split('.') | Where-Object { [int]$_ -gt 65534 }).Count) { throw 'Previous installer version component exceeds 65534.' }
    if ([version]$PreviousVersion -ge [version]$Version) {
        throw 'PreviousSetup must be older than the candidate.'
    }
}
if (-not (Test-Path -LiteralPath $Setup -PathType Leaf)) { throw 'Candidate setup is missing.' }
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
function Assert-Version([string]$ExpectedVersion) {
    if ((Get-Content -LiteralPath (Join-Path $InstallDir 'version.txt') -Raw).Trim() -cne "Version=$ExpectedVersion") {
        throw 'Wrong installed version.'
    }
    if ((Get-ItemProperty -LiteralPath $Registry).DisplayVersion -cne $ExpectedVersion) { throw 'Wrong uninstall registry version.' }
}
function Assert-Payload {
    $Installed = Join-Path $InstallDir 'AzarRemote.exe'
    $Published = Join-Path $OutputDir 'publish\AzarRemote.exe'
    if ((Get-FileHash -LiteralPath $Installed).Hash -ne (Get-FileHash -LiteralPath $Published).Hash) {
        throw 'Installed application does not match the published executable.'
    }
    $LicenseRoot = Join-Path $PSScriptRoot '..\azarSkip.UI\azarSkip.UI\licenses'
    $Expected = @{
        'AzarRemote.txt' = (Join-Path $PSScriptRoot '..\LICENSE.txt')
        'PROJECT-NOTICE.txt' = (Join-Path $PSScriptRoot '..\PROJECT-NOTICE.txt')
    }
    Get-ChildItem -LiteralPath $LicenseRoot -File -Filter '*.txt' | ForEach-Object {
        $Expected.Add($_.Name, $_.FullName)
    }
    foreach ($Name in $Expected.Keys) {
        $SourceHash = (Get-FileHash -LiteralPath $Expected[$Name] -Algorithm SHA256).Hash
        foreach ($Root in @((Join-Path $OutputDir 'publish'), $InstallDir)) {
            $File = Join-Path $Root "licenses\$Name"
            if (-not (Test-Path -LiteralPath $File -PathType Leaf) -or
                (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash -ne $SourceHash) {
                throw "Missing or altered distribution license: $File"
            }
        }
    }
    Assert-Version $Version
}
try {
    $Arguments = '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /DIR="{0}" /LOG="{1}"' -f $InstallDir, (Join-Path $OutputDir 'install.log')
    if ($PreviousSetup) {
        Invoke-Installer $PreviousSetup ($Arguments.Replace('install.log', 'previous-install.log'))
        Assert-Version $PreviousVersion
    }
    # Exercise the same silent setup switches as the in-app update host.
    $UpdateArguments = $Arguments + ' /SP- /NORESTARTAPPLICATIONS /RESTARTEXITCODE=3010'
    Invoke-Installer $Setup $UpdateArguments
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
if ($PreviousSetup) {
    Write-Output "PASS: installed $PreviousVersion and upgraded to $Version."
}
Write-Output 'PASS: candidate installation, application startup, reinstall, uninstall.'
