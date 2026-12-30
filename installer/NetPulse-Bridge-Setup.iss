#define MyAppName "NetPulse Bridge"
#define MyAppVersion "1.2.0"
#define MyAppPublisher "NetPulse"
#define MyAppExeName "NetPulse Bridge.exe"

[Setup]
AppId={{8E4C7D21-6F3B-4B9E-9A55-2F1D7C4E9B01}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
DefaultDirName={autopf}\{#MyAppName}
DisableDirPage=no
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
OutputDir=..\release
OutputBaseFilename=NetPulse-Bridge-Setup-{#MyAppVersion}
SetupIconFile=..\assets\icon.ico
UninstallDisplayIcon={app}\{#MyAppExeName}
UninstallDisplayName={#MyAppName}
Compression=lzma2/normal
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
CloseApplications=yes
RestartApplications=no
VersionInfoVersion={#MyAppVersion}.0
VersionInfoProductName={#MyAppName}
VersionInfoProductVersion={#MyAppVersion}
VersionInfoCompany={#MyAppPublisher}
VersionInfoDescription={#MyAppName} Kurulum Sihirbazı

[Languages]
Name: "turkish"; MessagesFile: "compiler:Languages\Turkish.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "..\App\*"; DestDir: "{app}"; Excludes: "data\*,data"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\{#MyAppName}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; WorkingDir: "{app}"
Name: "{autoprograms}\{#MyAppName}\{#MyAppName}'i Kaldır"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; WorkingDir: "{app}"; Tasks: desktopicon

[Registry]
; Uygulamadaki "Windows ile başlat" ayarının kaydı; kurulum yazmaz, kaldırıcı temizler
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: none; ValueName: "com.netpulse.bridge"; Flags: uninsdeletevalue dontcreatekey

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "{cm:LaunchProgram,{#StringChange(MyAppName, '&', '&&')}}"; Flags: nowait postinstall skipifsilent

[UninstallRun]
; Arka planda çalışıyorsa düzgünce kapat (Windows proxy ayarı da eski haline döner)
Filename: "{app}\{#MyAppExeName}"; Parameters: "--quit"; Flags: runhidden waituntilterminated; RunOnceId: "QuitRunningApp"

[UninstallDelete]
Type: filesandordirs; Name: "{app}\data\electron-cache"

[Code]
var
  ForcedClose: Boolean;

function AppExe: String;
begin
  Result := ExpandConstant('{app}\{#MyAppExeName}');
end;

{ Güncellemede uygulama arka planda açık olabilir. 1.2.0 ve sonrası --quit ile düzgünce kapanır;
  eski sürümler bunu bilmediği için kapatılır ve Windows proxy ayarı kurulumdan sonra geri alınır. }
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Version: Int64;
  Code: Integer;
  Path: String;
begin
  Result := '';
  if not FileExists(AppExe) then
    Exit;
  if GetPackedVersion(AppExe, Version) and (ComparePackedVersion(Version, PackVersionComponents(1, 2, 0, 0)) >= 0) then
    Exec(AppExe, '--quit', '', SW_HIDE, ewWaitUntilTerminated, Code);

  Path := AppExe;
  StringChangeEx(Path, '''', '''''', True);
  if Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
    '-NoProfile -Command "$p = @(Get-Process | Where-Object { $_.Path -eq ''' + Path + ''' }); ' +
    'if ($p.Count) { $p | Stop-Process -Force; $p | Wait-Process -Timeout 5; exit 9 }"',
    '', SW_HIDE, ewWaitUntilTerminated, Code) then
    ForcedClose := Code = 9;
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  Code: Integer;
begin
  if (CurStep = ssPostInstall) and ForcedClose then
    Exec(AppExe, '--quit', '', SW_HIDE, ewWaitUntilTerminated, Code);
end;
