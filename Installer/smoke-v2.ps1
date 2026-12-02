[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$OutputDir,
    [string]$PreviousSetup,
    [string]$ConflictSetup,
    [string]$Architecture = 'x64',
    [string]$Version = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'v2-version.txt') -Raw).Trim()
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ($Version -cnotmatch '^([2-9]|[1-9][0-9]{1,4})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\z' -or @($Version.Split('.') | Where-Object { [int]$_ -gt 65534 }).Count) {
    throw 'Expected a canonical numeric release version.'
}
$OutputDir = (Resolve-Path -LiteralPath $OutputDir).Path
$Mapping = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'architectures.json') -Raw | ConvertFrom-Json
$Entry = $Mapping.PSObject.Properties[$Architecture]
if ($null -eq $Entry) { throw "Unsupported architecture: $Architecture" }
$Target = $Entry.Value
$SetupName = "AzarRemote-$Version-Setup$($Target.suffix).exe"
$Setup = Join-Path $OutputDir $SetupName
$Checksum = (Get-Content -LiteralPath "$Setup.sha256" -Raw).Trim()
if ($Checksum -cne "$((Get-FileHash -LiteralPath $Setup).Hash.ToLowerInvariant())  $SetupName") {
    throw 'Candidate checksum mismatch.'
}

$PreviousVersion = $null
if ($PreviousSetup) {
    $PreviousSetup = (Resolve-Path -LiteralPath $PreviousSetup).Path
    $PreviousName = [IO.Path]::GetFileName($PreviousSetup)
    if (-not (Test-Path -LiteralPath $PreviousSetup -PathType Leaf) -or
        $PreviousName -cnotmatch ('^AzarRemote-((?:[2-9]|[1-9][0-9]{1,4})\.(?:0|[1-9][0-9]{0,4})\.(?:0|[1-9][0-9]{0,4}))-Setup' + [regex]::Escape($Target.suffix) + '\.exe\z')) {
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
$Marker = 'HKCU:\Software\AzarRemote\Installation'
$Preferences = Join-Path $env:LOCALAPPDATA 'AzarRemotePreview\v2-preferences.json'
$Arguments = '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /LANG=english /DIR="{0}" /LOG="{1}"' -f $InstallDir, (Join-Path $OutputDir 'install.log')
function Invoke-Installer([string]$File, [string]$Arguments) {
    $Process = Start-Process -FilePath $File -ArgumentList $Arguments -PassThru
    if (-not $Process.WaitForExit(300000)) {
        Stop-Process -Id $Process.Id -Force
        throw 'Installer timed out.'
    }
    try { return $Process.ExitCode } finally { $Process.Dispose() }
}
function Install([string]$File, [string]$Arguments) {
    $Code = Invoke-Installer $File $Arguments
    if ($Code -ne 0) {
        $Log = [regex]::Match($Arguments, '/LOG="([^"]+)"').Groups[1].Value
        if ($Log -and (Test-Path -LiteralPath $Log)) { Get-Content -LiteralPath $Log -Tail 30 | Out-Host }
        throw "Installer exit code $Code."
    }
}
if ($Architecture -eq 'arm64' -and [Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne 'Arm64') {
    & (Join-Path $PSScriptRoot 'assert-payload.ps1') -Directory (Join-Path $OutputDir 'publish') -Machine ([int]$Target.machine)
    $Code = Invoke-Installer $Setup $Arguments
    if ($Code -ne 1 -or (Test-Path -LiteralPath $InstallDir) -or
        (Get-Content -LiteralPath (Join-Path $OutputDir 'install.log') -Raw) -notmatch 'does not support the version of Windows') {
        throw 'ARM64 setup did not reject the incompatible Windows host at initialization.'
    }
    Write-Host 'PASS: ARM64 package integrity and incompatible host rejection. Native ARM64 execution remains to be tested.'
    return 'incompatible-host-rejected'
}
if ((Test-Path -LiteralPath $Registry) -or (Test-Path -LiteralPath $Marker) -or
    (Test-Path -LiteralPath $Preferences) -or (Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA 'Programs\AzarRemotePreview'))) {
    throw 'Use a clean Windows test user; existing Azar Remote installation or preferences found.'
}
if (-not ('AzarSmoke.ProcessMachine' -as [type])) {
    Add-Type -Namespace AzarSmoke -Name ProcessMachine -MemberDefinition @"
[System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError = true)]
public static extern bool IsWow64Process2(System.IntPtr process, out ushort machine, out ushort nativeMachine);
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern bool ShowWindowAsync(System.IntPtr window, int command);
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern bool IsIconic(System.IntPtr window);
"@

}

function Assert-SingleInstance([Diagnostics.Process]$Primary) {
    $Primary.Refresh()
    $Handle = $Primary.MainWindowHandle
    [void][AzarSmoke.ProcessMachine]::ShowWindowAsync($Handle, 6)
    $Timer = [Diagnostics.Stopwatch]::StartNew()
    while (-not [AzarSmoke.ProcessMachine]::IsIconic($Handle)) {
        if ($Primary.HasExited -or $Timer.Elapsed.TotalSeconds -ge 5) { throw 'Could not minimize the primary window.' }
        Start-Sleep -Milliseconds 50
    }

    $Children = [Collections.Generic.List[Diagnostics.Process]]::new()
    try {
        $Timer.Restart()
        foreach ($i in 1..4) {
            $Children.Add((Start-Process -FilePath (Join-Path $InstallDir 'AzarRemote.exe') -WorkingDirectory $InstallDir -PassThru))
        }
        foreach ($Child in $Children) {
            $Remaining = [Math]::Max(0, 20000 - [int]$Timer.ElapsedMilliseconds)
            if (-not $Child.WaitForExit($Remaining)) { throw "Duplicate instance $($Child.Id) did not exit." }
            if ($Child.ExitCode -ne 0) { throw "Redirected instance exited with $($Child.ExitCode)." }
        }
        while ([AzarSmoke.ProcessMachine]::IsIconic($Handle)) {
            if ($Primary.HasExited -or $Timer.Elapsed.TotalSeconds -ge 25) { throw 'Existing window was not restored.' }
            Start-Sleep -Milliseconds 50
        }
        $Primary.Refresh()
        if ($Primary.HasExited -or $Primary.MainWindowHandle -ne $Handle) { throw 'Original window was replaced.' }
        Write-Host 'PASS: concurrent relaunches exited and restored the original window.'
    } finally {
        foreach ($Child in $Children) {
            if (-not $Child.HasExited) { Stop-Process -InputObject $Child -Force }
            $Child.WaitForExit()
            $Child.Dispose()
        }
    }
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
    & (Join-Path $PSScriptRoot 'assert-payload.ps1') -Directory $InstallDir -Machine ([int]$Target.machine)
    if ((Get-ItemPropertyValue -LiteralPath $Marker -Name Architecture) -cne $Architecture) {
        throw 'Wrong installed architecture marker.'
    }
    Assert-Version $Version
}
function Assert-Conflict([string]$Installer, [string]$LogName) {
    if (-not $Installer) { return }
    $Code = Invoke-Installer $Installer ($Arguments.Replace('install.log', $LogName))
    $Log = Join-Path $OutputDir $LogName
    if ($Code -eq 0 -or (Get-Content -LiteralPath $Log -Raw) -notmatch 'Uninstall the existing Azar Remote installation') {
        Get-Content -LiteralPath $Log -Tail 30 | Out-Host
        throw 'Expected architecture conflict.'
    }
}
$PreferenceDirectory = Split-Path -Parent $Preferences
New-Item -ItemType Directory -Path $PreferenceDirectory -Force | Out-Null
Set-Content -LiteralPath $Preferences -Value '{"AlwaysOnTop":true,"Language":"en","Theme":"light"}' -Encoding ASCII
$PreferenceHash = (Get-FileHash -LiteralPath $Preferences).Hash
try {
    if ($PreviousSetup) {
        Install $PreviousSetup ($Arguments.Replace('install.log', 'previous-install.log'))
        Assert-Version $PreviousVersion
        if (-not (Test-Path -LiteralPath $Marker)) {
            Assert-Conflict $ConflictSetup 'legacy-conflict.log'
            Assert-Version $PreviousVersion
        }
    }
    $UpdateArguments = $Arguments + ' /SP- /NORESTARTAPPLICATIONS /RESTARTEXITCODE=3010'
    Install $Setup $UpdateArguments
    Assert-Payload
    Assert-Conflict $ConflictSetup 'architecture-conflict.log'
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
        [uint16]$ProcessMachine = 0
        [uint16]$NativeMachine = 0
        if (-not [AzarSmoke.ProcessMachine]::IsWow64Process2($Process.Handle, [ref]$ProcessMachine, [ref]$NativeMachine)) {
            throw 'Unable to determine the running application architecture.'
        }
        $Machine = if ($ProcessMachine) { $ProcessMachine } else { $NativeMachine }
        if ($Machine -ne [int]$Target.machine) { throw 'Wrong running application architecture.' }

        Assert-SingleInstance $Process
        if (-not $Process.CloseMainWindow() -or -not $Process.WaitForExit(15000)) { throw 'Application did not close normally.' }
    } finally {
        if (-not $Process.HasExited) { Stop-Process -Id $Process.Id -Force }
    }
    Install $Setup ($Arguments.Replace('install.log', 'reinstall.log'))
    Assert-Payload
} finally {
    $Uninstaller = Join-Path $InstallDir 'unins000.exe'
    try {
        if (Test-Path -LiteralPath $Uninstaller) {
            Install $Uninstaller ('/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /LOG="{0}"' -f (Join-Path $OutputDir 'uninstall.log'))
        }
        if ((Get-FileHash -LiteralPath $Preferences).Hash -cne $PreferenceHash) { throw 'Preferences changed.' }
    } finally {
        if (Test-Path -LiteralPath $Preferences) { Remove-Item -LiteralPath $Preferences }
    }
}
if ((Test-Path -LiteralPath (Join-Path $InstallDir 'AzarRemote.exe')) -or (Test-Path -LiteralPath $Registry) -or (Test-Path -LiteralPath $Marker)) {
    throw 'Uninstall left application files or registration behind.'
}
if ($PreviousSetup) {
    Write-Host "PASS: installed $PreviousVersion and upgraded to $Version."
}
Write-Host "PASS: $Architecture installation, process architecture, startup, preferences, reinstall and uninstall."
return 'native-startup'
