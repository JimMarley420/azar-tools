[CmdletBinding()]
param(
    [string]$OutputDir = (Join-Path $PSScriptRoot '..\dist\windows-v2'),
    [string]$Architecture = 'x64',
    [string]$Iscc,
    [string]$Version = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'v2-version.txt') -Raw).Trim()
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

if ($Version -cnotmatch '^([2-9]|[1-9][0-9]{1,4})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\z') {
    throw 'Expected a canonical numeric release version.'
}
if (@($Version.Split('.') | Where-Object { [int]$_ -gt 65534 }).Count) { throw 'Windows version component exceeds 65534.' }
$Mapping = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'architectures.json') -Raw | ConvertFrom-Json
$Architecture = $Architecture.ToLowerInvariant()
if ($Architecture -eq 'all') {
    if (Test-Path -LiteralPath $OutputDir) { throw "Output already exists: $OutputDir" }
    foreach ($Target in $Mapping.PSObject.Properties.Name) {
        & $PSCommandPath -Architecture $Target -OutputDir (Join-Path $OutputDir $Target) -Iscc $Iscc -Version $Version
    }
    return
}
$Entry = $Mapping.PSObject.Properties[$Architecture]
if ($null -eq $Entry) { throw "Unsupported architecture: $Architecture" }
$Target = $Entry.Value
if (-not $PSBoundParameters.ContainsKey('OutputDir')) { $OutputDir += $Target.suffix }
$OutputDir = [IO.Path]::GetFullPath($OutputDir)
if (Test-Path -LiteralPath $OutputDir) { throw "Output already exists: $OutputDir" }
if (-not $Iscc) {
    $Iscc = @(
        [Environment]::GetFolderPath('ProgramFilesX86'), $env:ProgramFiles
    ) | Where-Object { $_ } | ForEach-Object {
        Join-Path $_ 'Inno Setup 6\ISCC.exe'
    } | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
}
if (-not $Iscc -or -not (Test-Path -LiteralPath $Iscc -PathType Leaf)) { throw 'Inno Setup 6 compiler not found.' }
$Iscc = (Resolve-Path -LiteralPath $Iscc).Path
if ($env:V2UpdatePublicKey -and [Convert]::FromBase64String($env:V2UpdatePublicKey).Length -lt 400) {
    throw 'Invalid public update key.'
}
$Project = Join-Path $PSScriptRoot '..\azarSkip.UI\azarSkip.UI\azarSkip.UI.csproj'
$PublishDir = Join-Path $OutputDir 'publish'
New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null
Write-Host "Publishing $Architecture ($($Target.rid))"
& dotnet publish $Project -c Release -r $Target.rid --self-contained true "-p:PlatformTarget=$($Target.platform)" "-p:Version=$Version" -o $PublishDir | Out-Host
if ($LASTEXITCODE -ne 0) { throw "dotnet publish failed ($LASTEXITCODE)" }
& (Join-Path $PSScriptRoot 'assert-payload.ps1') -Directory $PublishDir -Machine ([int]$Target.machine)
$Inspection = Join-Path $PSScriptRoot '..\tests\GuestSession.Integration\GuestSession.Integration.csproj'
& dotnet run --project $Inspection -c Release -- --inspect-payload $PublishDir $Architecture | Out-Host
if ($LASTEXITCODE -ne 0) { throw "Payload inspection failed for $Architecture." }
Set-Content -LiteralPath (Join-Path $PublishDir 'version.txt') -Value "Version=$Version" -Encoding ASCII
$SetupName = "AzarRemote-$Version-Setup$($Target.suffix)"
& $Iscc /Q "/DAppVersion=$Version" "/DPublishDir=$PublishDir" "/DBuildDir=$OutputDir" "/DSetupName=$SetupName" `
    "/DAllowedArchitectures=$($Target.allowed)" "/DInstall64=$($Target.install64)" `
    "/DTargetArchitecture=$Architecture" "/DTargetMachine=$($Target.machine.Replace('0x', '$'))" `
    (Join-Path $PSScriptRoot 'AzarRemotePreview.iss') | Out-Host
if ($LASTEXITCODE -ne 0) { throw "ISCC failed ($LASTEXITCODE)" }
$Setup = Join-Path $OutputDir "$SetupName.exe"
if (-not (Test-Path -LiteralPath $Setup -PathType Leaf) -or (Get-Item -LiteralPath $Setup).Length -le 0) {
    throw 'Expected setup artifact is missing or empty.'
}
$Hash = (Get-FileHash -LiteralPath $Setup -Algorithm SHA256).Hash.ToLowerInvariant()
Set-Content -LiteralPath "$Setup.sha256" -Value "$Hash  $([IO.Path]::GetFileName($Setup))" -Encoding ASCII
Write-Output $Setup
