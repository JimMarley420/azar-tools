; Private v2 preview. Build through build-v2.ps1.
#ifndef AppVersion
  #error AppVersion must be provided by build-v2.ps1
#endif
#ifndef PublishDir
  #error PublishDir must be provided by build-v2.ps1
#endif
#ifndef BuildDir
  #error BuildDir must be provided by build-v2.ps1
#endif

[Setup]
AppId={{D52A9A84-82F3-4E65-BD87-00A8872DE260}
AppName=Azar Remote Preview
AppVersion={#AppVersion}
AppPublisher=Azar Remote
DefaultDirName={localappdata}\Programs\AzarRemotePreview
DefaultGroupName=Azar Remote Preview
DisableProgramGroupPage=yes
DisableDirPage=yes
OutputDir={#BuildDir}
OutputBaseFilename=AzarRemote-{#AppVersion}-Setup
SetupIconFile=..\azarSkip.UI\azarSkip.UI\azar-skip-logo.ico
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
PrivilegesRequired=lowest
ArchitecturesAllowed=x64os
ArchitecturesInstallIn64BitMode=x64os
MinVersion=10.0.17763
CloseApplications=yes
RestartApplications=no
UninstallDisplayIcon={app}\AzarRemote.exe
UninstallDisplayName=Azar Remote Preview

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"
Name: "french"; MessagesFile: "compiler:Languages\French.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Files]
Source: "{#PublishDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\Azar Remote Preview"; Filename: "{app}\AzarRemote.exe"; WorkingDir: "{app}"
Name: "{group}\{cm:UninstallProgram,Azar Remote Preview}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\Azar Remote Preview"; Filename: "{app}\AzarRemote.exe"; WorkingDir: "{app}"; Tasks: desktopicon

[Run]
Filename: "{app}\AzarRemote.exe"; Description: "{cm:LaunchProgram,Azar Remote Preview}"; Flags: nowait postinstall skipifsilent
