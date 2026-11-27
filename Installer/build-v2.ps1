[CmdletBinding()]
param(
    [string]$OutputDir = (Join-Path $PSScriptRoot '..\dist\windows-v2'),
    [string]$Iscc
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$Version = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'v2-version.txt') -Raw).Trim()
if ($Version -cnotmatch '^2\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})) {
    throw 'Expected a numeric v2 release candidate version in v2-version.txt.'
}
$OutputDir = [IO.Path]::GetFullPath($OutputDir)
if (Test-Path -LiteralPath $OutputDir) { throw "Output already exists: $OutputDir" }
if (-not $Iscc) {
    $Iscc = @(
        (Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'Inno Setup 6\ISCC.exe'),
        (Join-Path $env:ProgramFiles 'Inno Setup 6\ISCC.exe')
    ) | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
}
if (-not $Iscc -or -not (Test-Path -LiteralPath $Iscc -PathType Leaf)) { throw 'Inno Setup 6 compiler not found.' }
$Iscc = (Resolve-Path -LiteralPath $Iscc).Path
if ([bool]$env:V2UpdateBaseUrl -ne [bool]$env:V2UpdatePublicKey) {
    throw 'Both public update configuration values must be set, or neither.'
}
if ($env:V2UpdateBaseUrl) {
    $Uri = $null
    if (-not [Uri]::TryCreate($env:V2UpdateBaseUrl, [UriKind]::Absolute, [ref]$Uri) -or
        $Uri.Scheme -ne 'https' -or $Uri.UserInfo -or $Uri.Query -or $Uri.Fragment -or
        -not $Uri.AbsolutePath.EndsWith('/')) { throw 'Invalid update base URL.' }
    if ([Convert]::FromBase64String($env:V2UpdatePublicKey).Length -lt 400) { throw 'Invalid public update key.' }
}
$Project = Join-Path $PSScriptRoot '..\azarSkip.UI\azarSkip.UI\azarSkip.UI.csproj'
$PublishDir = Join-Path $OutputDir 'publish'
New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null
& dotnet publish $Project -c Release -r win-x64 --self-contained true "-p:Version=$Version" -p:V2Distribution=true -o $PublishDir
if ($LASTEXITCODE -ne 0) { throw "dotnet publish failed ($LASTEXITCODE)" }
$Exe = Join-Path $PublishDir 'AzarRemote.exe'
if (-not (Test-Path -LiteralPath $Exe -PathType Leaf)) { throw 'Published executable is missing.' }
Set-Content -LiteralPath (Join-Path $PublishDir 'version.txt') -Value "Version=$Version" -Encoding ASCII
& $Iscc "/DAppVersion=$Version" "/DPublishDir=$PublishDir" "/DBuildDir=$OutputDir" (Join-Path $PSScriptRoot 'AzarRemotePreview.iss')
if ($LASTEXITCODE -ne 0) { throw "ISCC failed ($LASTEXITCODE)" }
$Setup = Join-Path $OutputDir "AzarRemote-$Version-Setup.exe"
if (-not (Test-Path -LiteralPath $Setup -PathType Leaf) -or (Get-Item -LiteralPath $Setup).Length -le 0) {
    throw 'Expected setup artifact is missing or empty.'
}
$Hash = (Get-FileHash -LiteralPath $Setup -Algorithm SHA256).Hash.ToLowerInvariant()
Set-Content -LiteralPath "$Setup.sha256" -Value "$Hash  $([IO.Path]::GetFileName($Setup))" -Encoding ASCII
Write-Output $Setup
) {
    throw 'Expected a v2 preview version in v2-version.txt.'
}
$OutputDir = [IO.Path]::GetFullPath($OutputDir)
if (Test-Path -LiteralPath $OutputDir) { throw "Output already exists: $OutputDir" }
if (-not $Iscc) {
    $Iscc = @(
        (Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'Inno Setup 6\ISCC.exe'),
        (Join-Path $env:ProgramFiles 'Inno Setup 6\ISCC.exe')
    ) | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
}
if (-not $Iscc -or -not (Test-Path -LiteralPath $Iscc -PathType Leaf)) { throw 'Inno Setup 6 compiler not found.' }
$Iscc = (Resolve-Path -LiteralPath $Iscc).Path
$Project = Join-Path $PSScriptRoot '..\azarSkip.UI\azarSkip.UI\azarSkip.UI.csproj'
$PublishDir = Join-Path $OutputDir 'publish'
New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null
& dotnet publish $Project -c Release -r win-x64 --self-contained true "-p:Version=$Version" -p:V2Distribution=true -o $PublishDir
if ($LASTEXITCODE -ne 0) { throw "dotnet publish failed ($LASTEXITCODE)" }
$Exe = Join-Path $PublishDir 'AzarRemote.exe'
if (-not (Test-Path -LiteralPath $Exe -PathType Leaf)) { throw 'Published executable is missing.' }
Set-Content -LiteralPath (Join-Path $PublishDir 'version.txt') -Value "Version=$Version" -Encoding ASCII
& $Iscc "/DAppVersion=$Version" "/DPublishDir=$PublishDir" "/DBuildDir=$OutputDir" (Join-Path $PSScriptRoot 'AzarRemotePreview.iss')
if ($LASTEXITCODE -ne 0) { throw "ISCC failed ($LASTEXITCODE)" }
$Setup = Join-Path $OutputDir "AzarRemote-$Version-Setup.exe"
if (-not (Test-Path -LiteralPath $Setup -PathType Leaf) -or (Get-Item -LiteralPath $Setup).Length -le 0) {
    throw 'Expected setup artifact is missing or empty.'
}
$Hash = (Get-FileHash -LiteralPath $Setup -Algorithm SHA256).Hash.ToLowerInvariant()
Set-Content -LiteralPath "$Setup.sha256" -Value "$Hash  $([IO.Path]::GetFileName($Setup))" -Encoding ASCII
Write-Output $Setup
