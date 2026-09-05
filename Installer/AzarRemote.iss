; Azar Remote — InnoSetup Installer
; Compiler avec ISCC.exe ou via build.ps1

#define AppName "Azar Remote"
#define AppExeName "AzarRemote.exe"
#define AppVersion "1.3.1"
#define AppPublisher "Jimmy Marley"
#define AppURL "https://azar.multichat.cloud"
#define AppDescription "Contrôle à distance de la page Azar"

[Setup]
AppId={{A1B2C3D4-E5F6-7890-ABCD-EF1234567890}
AppName={#AppName}
AppVersion={#AppVersion}
AppPublisher={#AppPublisher}
AppPublisherURL={#AppURL}
AppSupportURL={#AppURL}
DefaultDirName={localappdata}\Programs\AzarRemote
DefaultGroupName={#AppName}
OutputDir=..\dist
OutputBaseFilename=AzarRemote-{#AppVersion}-Setup
SetupIconFile=..\azarSkip.UI\azarSkip.UI\azar-skip-logo.ico
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
WizardSizePercent=110
WizardSmallImageFile=..\azarSkip.UI\azarSkip.UI\azar-skip-logo.png
PrivilegesRequired=lowest
ArchitecturesAllowed=x64
ArchitecturesInstallIn64BitMode=x64
MinVersion=10.0.17763
DisableProgramGroupPage=yes
LicenseFile=
UninstallDisplayIcon={app}\{#AppExeName}
UninstallDisplayName={#AppName}

[Languages]
Name: "french"; MessagesFile: "compiler:Languages\French.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Files]
Source: "..\azarSkip.UI\azarSkip.UI\bin\Release\net10.0-windows\win-x64\publish\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\{#AppName}"; Filename: "{app}\{#AppExeName}"
Name: "{group}\{cm:UninstallProgram,{#AppName}}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExeName}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#AppExeName}"; Description: "{cm:LaunchProgram,{#AppName}}"; Flags: nowait postinstall skipifsilent
Filename: "powershell.exe"; Parameters: "-NoProfile -Command ""Set-Content -Path '{app}\version.txt' -Value 'Version={#AppVersion}' -Force"""; Flags: runhidden
