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
AppName=Azar Remote v2
AppVersion={#AppVersion}
AppPublisher=Azar Remote
DefaultDirName={localappdata}\Programs\AzarRemotePreview
DefaultGroupName=Azar Remote v2
DisableProgramGroupPage=yes
DisableDirPage=yes
OutputDir={#BuildDir}
OutputBaseFilename={#SetupName}
SetupIconFile=..\azarSkip.UI\azarSkip.UI\azar-skip-logo.ico
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
PrivilegesRequired=lowest
ArchitecturesAllowed={#AllowedArchitectures}
ArchitecturesInstallIn64BitMode={#Install64}
SetupMutex=AzarRemoteSetup
MinVersion=10.0.17763
CloseApplications=yes
RestartApplications=no
UninstallDisplayIcon={app}\AzarRemote.exe
UninstallDisplayName=Azar Remote v2

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"
Name: "french"; MessagesFile: "compiler:Languages\French.isl"

[CustomMessages]
english.ArchitectureConflict=Uninstall the existing Azar Remote installation before changing architecture or installation folder. Your preferences and application data will be kept.
french.ArchitectureConflict=Désinstallez Azar Remote avant de changer d’architecture ou de dossier d’installation. Vos préférences et données seront conservées.

[Registry]
Root: HKCU; Subkey: "Software\AzarRemote\Installation"; ValueType: string; ValueName: "Architecture"; ValueData: "{#TargetArchitecture}"; Flags: uninsdeletekey

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Files]
Source: "{#PublishDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\Azar Remote v2"; Filename: "{app}\AzarRemote.exe"; WorkingDir: "{app}"
Name: "{group}\{cm:UninstallProgram,Azar Remote v2}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\Azar Remote v2"; Filename: "{app}\AzarRemote.exe"; WorkingDir: "{app}"; Tasks: desktopicon

[Run]
Filename: "{app}\AzarRemote.exe"; Description: "{cm:LaunchProgram,Azar Remote v2}"; Flags: nowait postinstall skipifsilent

[Code]
const
  UninstallKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{D52A9A84-82F3-4E65-BD87-00A8872DE260}_is1';
  InstallationKey = 'Software\AzarRemote\Installation';

function PayloadMachine(Path: String): Integer;
var
  Stream: TFileStream;
  Buffer: AnsiString;
  Offset: Integer;
begin
  Result := 0;
  try
    Stream := TFileStream.Create(Path, fmOpenRead or fmShareDenyNone);
    try
      SetLength(Buffer, 2);
      Stream.ReadBuffer(Buffer, 2);
      if Buffer <> 'MZ' then Exit;
      Stream.Position := $3C;
      SetLength(Buffer, 4);
      Stream.ReadBuffer(Buffer, 4);
      Offset := Ord(Buffer[1]) or (Ord(Buffer[2]) shl 8) or
        (Ord(Buffer[3]) shl 16) or (Ord(Buffer[4]) shl 24);
      if (Offset < $40) or (Offset > Stream.Size - 6) then Exit;
      Stream.Position := Offset;
      Stream.ReadBuffer(Buffer, 4);
      if Buffer <> 'PE'#0#0 then Exit;
      SetLength(Buffer, 2);
      Stream.ReadBuffer(Buffer, 2);
      Result := Ord(Buffer[1]) or (Ord(Buffer[2]) shl 8);
    finally
      Stream.Free;
    end;
  except
    Log('Unable to read installed application architecture: ' + Path);
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Existing, Marker, Target, Exe: String;
begin
  Result := CustomMessage('ArchitectureConflict');
  Target := RemoveBackslashUnlessRoot(ExpandConstant('{app}'));
  Exe := AddBackslash(Target) + 'AzarRemote.exe';
  { Both per-user keys are shared between registry views on supported Windows versions. }
  if RegQueryStringValue(HKCU, InstallationKey, 'Architecture', Marker) and
     (Marker <> '{#TargetArchitecture}') then Exit;
  if RegKeyExists(HKCU, UninstallKey) then begin
    if not RegQueryStringValue(HKCU, UninstallKey, 'Inno Setup: App Path', Existing) then Exit;
    if CompareText(RemoveBackslashUnlessRoot(Existing), Target) <> 0 then Exit;
    if Marker = '' then begin
      if '{#TargetArchitecture}' <> 'x64' then Exit;
      if PayloadMachine(Exe) <> {#TargetMachine} then Exit;
    end;
  end;
  if FileExists(Exe) and (PayloadMachine(Exe) <> {#TargetMachine}) then Exit;
  Result := '';
end;
