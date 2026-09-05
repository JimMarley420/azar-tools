# build.ps1 — Build + InnoSetup pour Azar Remote
# Usage: .\build.ps1

try {
    $ErrorActionPreference = "Stop"

    # Chemins
    $ProjectDir = Join-Path $PSScriptRoot "..\azarSkip.UI\azarSkip.UI"
    $PublishDir = Join-Path $ProjectDir "bin\Release\net10.0-windows\win-x64\publish"
    $IssFile = Join-Path $PSScriptRoot "AzarRemote.iss"

    # 1. Publish
    Write-Host "=== Publish ===" -ForegroundColor Cyan
    dotnet publish $ProjectDir `
        -c Release `
        --self-contained true `
        -r win-x64 `
        -p:WindowsPackageType=None `
        -p:PublishReadyToRun=true

    if ($LASTEXITCODE -ne 0) { throw "dotnet publish a échoué" }

    # Vérifier l'exe
    $ExePath = Join-Path $PublishDir "AzarRemote.exe"
    if (!(Test-Path $ExePath)) { throw "Exe non trouvé: $ExePath" }
    $Size = (Get-Item $ExePath).Length / 1MB
    Write-Host "Exe: $ExePath ($([math]::Round($Size, 1)) MB)" -ForegroundColor Green

    # 2. InnoSetup
    Write-Host "`n=== InnoSetup ===" -ForegroundColor Cyan

    # Chercher ISCC.exe
    $IsccPaths = @(
        "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
        "$env:ProgramFiles\Inno Setup 6\ISCC.exe",
        "C:\Program Files (x86)\Inno Setup 6\ISCC.exe"
    )
    $Iscc = $IsccPaths | Where-Object { Test-Path $_ } | Select-Object -First 1

    if (!$Iscc) { throw "Inno Setup 6 non trouvé. Installer depuis: https://jrsoftware.org/isinfo.php" }

    & $Iscc $IssFile
    if ($LASTEXITCODE -ne 0) { throw "InnoSetup a échoué" }

    # 3. Résultat
    $Setup = Get-ChildItem (Join-Path $PSScriptRoot "..\dist") -Filter "AzarRemote-*-Setup.exe" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if ($Setup) {
        Write-Host "`n=== Installer créé ===" -ForegroundColor Green
        Write-Host "$($Setup.FullName) ($([math]::Round($Setup.Length / 1MB, 1)) MB)"
    } else {
        Write-Host "Installer non trouvé dans dist/" -ForegroundColor Yellow
    }
}
catch {
    Write-Host "`nERREUR: $($_.Exception.Message)" -ForegroundColor Red
}
finally {
    Write-Host "`nAppuyez sur Entrée pour fermer..." -ForegroundColor Gray
    Read-Host
}
