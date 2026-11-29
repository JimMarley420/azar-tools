param(
    [Parameter(Mandatory)][ValidateSet('Initialize', 'Package', 'Smoke', 'Collect')][string]$Phase,
    [string]$Architecture
)
$ErrorActionPreference = 'Stop'
$env:PATH = "$env:USERPROFILE\.dotnet;$env:PATH"
$env:NuGetAudit = 'true'
$env:NuGetAuditMode = 'all'
$env:NuGetAuditLevel = 'low'
$env:WarningsAsErrors = 'NU1900;NU1903;NU1904;NU1905'
$Mapping = Get-Content Installer/architectures.json -Raw | ConvertFrom-Json
$PlanPath = 'release-workspace/release-plan.json'
$Candidate = Test-Path -LiteralPath $PlanPath
$Work = 'dist/windows-validation'
$Repo = 'JimMarley420/azar-tools'

if ($Phase -eq 'Initialize') {
    New-Item -ItemType Directory -Path $Work -Force | Out-Null
    $Version = (Get-Content Installer/v2-version.txt -Raw).Trim()
    try {
        $Baseline = Invoke-RestMethod -UseBasicParsing -TimeoutSec 30 -Uri "https://api.github.com/repos/$Repo/releases/latest"
        if ($Baseline.draft -or $Baseline.prerelease -or $Baseline.tag_name -cnotmatch '^v[0-9]+\.[0-9]+\.[0-9]+\z') {
            throw 'Unexpected Windows smoke baseline release.'
        }
        $Previous = [version]$Baseline.tag_name.Substring(1)
        if ([version]$Version -le $Previous) {
            $Version = if ($Previous.Build -lt 65534) {
                [version]::new($Previous.Major, $Previous.Minor, $Previous.Build + 1).ToString()
            } elseif ($Previous.Minor -lt 65534) {
                [version]::new($Previous.Major, $Previous.Minor + 1, 0).ToString()
            } else { [version]::new($Previous.Major + 1, 0, 0).ToString() }
        }
        $Baseline | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath "$Work/baseline.json" -Encoding UTF8
    } catch [Net.WebException] {
        if ($_.Exception.Response.StatusCode -ne [Net.HttpStatusCode]::NotFound) { throw }
        Write-Host 'No published stable Windows installer for upgrade coverage.'
    }
    if ($Candidate) { $Version = (Get-Content -LiteralPath $PlanPath -Raw | ConvertFrom-Json).version }
    Set-Content -LiteralPath "$Work/version.txt" -Value $Version -Encoding ASCII
    return
}

$Version = (Get-Content -LiteralPath "$Work/version.txt" -Raw).Trim()
if ($Phase -eq 'Package' -or $Phase -eq 'Smoke') {
    $Entry = $Mapping.PSObject.Properties[$Architecture]
    if ($null -eq $Entry) { throw "Unsupported architecture: $Architecture" }
    $Folder = "$Work/$Architecture"
    if ($Phase -eq 'Package') {
        & .\Installer\build-v2.ps1 -Architecture $Architecture -Iscc C:\InnoSetup6\ISCC.exe -OutputDir $Folder -Version $Version
        return
    }
    $PreviousSetup = $null
    $BaselinePath = "$Work/baseline.json"
    if (Test-Path -LiteralPath $BaselinePath) {
        $Baseline = Get-Content -LiteralPath $BaselinePath -Raw | ConvertFrom-Json
        $Previous = $Baseline.tag_name.Substring(1)
        $Name = "AzarRemote-$Previous-Setup$($Entry.Value.suffix).exe"
        $Assets = @($Baseline.assets | Where-Object { $_.name -ceq $Name })
        if ($Assets.Count -gt 1 -or ($Architecture -eq 'x64' -and $Assets.Count -ne 1)) {
            throw "Missing or ambiguous smoke baseline: $Name"
        }
        if ($Assets.Count -eq 1 -and ($Architecture -ne 'arm64' -or [Runtime.InteropServices.RuntimeInformation]::OSArchitecture -eq 'Arm64')) {
            $Asset = $Assets[0]
            $Url = "https://github.com/$Repo/releases/download/$($Baseline.tag_name)/$Name"
            if ($Asset.state -cne 'uploaded' -or $Asset.browser_download_url -cne $Url -or
                $Asset.size -le 0 -or $Asset.size -gt 512MB -or $Asset.digest -cnotmatch '^sha256:[0-9a-f]{64}\z') {
                throw "Invalid smoke baseline: $Name"
            }
            $PreviousSetup = Join-Path $Folder $Name
            Invoke-WebRequest -UseBasicParsing -TimeoutSec 180 -Uri $Url -OutFile $PreviousSetup
            if ((Get-Item -LiteralPath $PreviousSetup).Length -ne $Asset.size -or
                ('sha256:' + (Get-FileHash -LiteralPath $PreviousSetup).Hash.ToLowerInvariant()) -cne $Asset.digest) {
                throw "Smoke baseline digest mismatch: $Name"
            }
        }
    }
    $Conflict = if ($Architecture -ne 'arm64') {
        $Other = if ($Architecture -eq 'x86') { 'x64' } else { 'x86' }
        "$Work/$Other/AzarRemote-$Version-Setup$($Mapping.$Other.suffix).exe"
    }
    $Smoke = & .\Installer\smoke-v2.ps1 -Architecture $Architecture -OutputDir $Folder -Version $Version -PreviousSetup $PreviousSetup -ConflictSetup $Conflict
    Set-Content -LiteralPath "$Folder/smoke.txt" -Value $Smoke -Encoding ASCII
    return
}

$Commit = (git rev-parse HEAD).Trim()
if ($LASTEXITCODE -ne 0 -or $Commit -cnotmatch '^[0-9a-f]{40}\z') { throw 'Missing source commit' }
$PlanHash = if ($Candidate) { (Get-FileHash -LiteralPath $PlanPath).Hash.ToLowerInvariant() }
$KeyHash = $null
if ($env:V2UpdatePublicKey) {
    $Sha = [Security.Cryptography.SHA256]::Create()
    try {
        $KeyHash = ([BitConverter]::ToString($Sha.ComputeHash([Convert]::FromBase64String($env:V2UpdatePublicKey)))).Replace('-', '').ToLowerInvariant()
    } finally { $Sha.Dispose() }
}
foreach ($Entry in $Mapping.PSObject.Properties) {
    $Arch = $Entry.Name
    $Folder = "$Work/$Arch"
    $Name = "AzarRemote-$Version-Setup$($Entry.Value.suffix).exe"
    $Setup = Get-Item -LiteralPath "$Folder/$Name"
    $Output = "dist/installer-artifacts/$Arch"
    New-Item -ItemType Directory -Path $Output -Force | Out-Null
    Copy-Item -LiteralPath $Setup.FullName, "$($Setup.FullName).sha256" -Destination $Output
    Copy-Item -Path "$Folder/*.log" -Destination $Output
    [ordered]@{
        architecture = $Arch
        installer = $Name
        version = $Version
        commit = $Commit
        workflow = $env:CIRCLE_WORKFLOW_ID
        job = $env:CIRCLE_BUILD_NUM
        planSha256 = $PlanHash
        sha256 = (Get-FileHash -LiteralPath $Setup.FullName).Hash.ToLowerInvariant()
        size = $Setup.Length
        updateRepository = $Repo
        updateKeySha256 = $KeyHash
        peMachine = $Entry.Value.machine
        smoke = (Get-Content -LiteralPath "$Folder/smoke.txt" -Raw).Trim()
    } | ConvertTo-Json | Set-Content -LiteralPath "$Output/candidate.json" -Encoding ASCII
    if ($Candidate) {
        $Workspace = "release-workspace/windows/$Arch"
        New-Item -ItemType Directory -Path $Workspace -Force | Out-Null
        Copy-Item -LiteralPath "$Output/$Name", "$Output/$Name.sha256", "$Output/candidate.json" -Destination $Workspace
    }
}
