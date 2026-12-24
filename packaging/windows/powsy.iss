; The installer. packaging/build.mjs passes AppVersion, StageDir, OutDir and RootDir.
;
; It installs for one person, without admin rights. Installing and uninstalling change the
; program folder only. The data and log folder, in %LOCALAPPDATA%\Powsy Automation Bot,
; is never deleted or moved: it holds the person's videos and Claude sign-in.

#define AppName "Powsy Automation Bot"

[Setup]
; Never change this: it is how a new version finds the installed one.
AppId={{A426DFDD-0079-401F-8342-60414D8A2A73}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher=powsyjowlsy
VersionInfoVersion={#AppVersion}
PrivilegesRequired=lowest
DefaultDirName={localappdata}\Programs\Powsy Automation Bot
DisableDirPage=yes
DisableProgramGroupPage=yes
; Includes Windows on ARM, which runs x64 programs.
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
LicenseFile={#RootDir}\LICENSE
; Powsy is asked to quit by its own --quit instead.
CloseApplications=no
RestartApplications=no
OutputDir={#OutDir}
OutputBaseFilename=Powsy-Setup-{#AppVersion}
SetupIconFile={#RootDir}\packaging\windows\powsy.ico
UninstallDisplayIcon={app}\Powsy.exe
UninstallDisplayName={#AppName}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; Flags: unchecked

[InstallDelete]
; So that files of the old version don't stay.
Type: filesandordirs; Name: "{app}\app"
Type: filesandordirs; Name: "{app}\node"

[Files]
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs

[Icons]
Name: "{autoprograms}\{#AppName}"; Filename: "{app}\Powsy.exe"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\Powsy.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\Powsy.exe"; Description: "Open Powsy"; Flags: nowait postinstall skipifsilent

[Code]
const
  // The launcher holds this while it runs.
  RunningMutex = 'Local\PowsyAutomationBot.Running';
  StillOpen = 'Powsy is still open, so nothing was changed. Quit it with its icon by the clock, then try again.';

function PowsyIsOpen(): Boolean;
begin
  Result := CheckForMutexes(RunningMutex);
end;

// Closes Powsy and waits for the app behind it. False when something of it still runs.
function QuitPowsy(): Boolean;
var
  Code: Integer;
  Launcher: String;
begin
  Launcher := ExpandConstant('{app}\Powsy.exe');
  if FileExists(Launcher) and Exec(Launcher, '--quit', '', SW_HIDE, ewWaitUntilTerminated, Code) then
    Result := Code = 0
  else
    Result := not PowsyIsOpen();
end;

function MayClose(): Boolean;
begin
  Result := MsgBox('Powsy is open and has to be closed first. Work that is running goes on the next time you open Powsy.' + #13#10#13#10 + 'Close it now?', mbConfirmation, MB_YESNO) = IDYES;
end;

// Runs before any file is touched. A text stops the install and is shown.
function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if PowsyIsOpen() and not WizardSilent() then
    if not MayClose() then
    begin
      Result := StillOpen;
      exit;
    end;
  if not QuitPowsy() then
    Result := StillOpen;
end;

function InitializeUninstall(): Boolean;
begin
  Result := True;
  if PowsyIsOpen() and not UninstallSilent() then
    if not MayClose() then
    begin
      Result := False;
      exit;
    end;
  if not QuitPowsy() then
  begin
    Result := False;
    if not UninstallSilent() then
      MsgBox(StillOpen, mbError, MB_OK);
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if (CurUninstallStep = usPostUninstall) and not UninstallSilent() then
    MsgBox('Your videos, your settings and the Claude sign-in are still on this PC, in this folder:' + #13#10 + ExpandConstant('{localappdata}\Powsy Automation Bot') + #13#10#13#10 + 'If this PC goes to someone else, sign out first: install Powsy again, open AI Engines and press Disconnect.', mbInformation, MB_OK);
end;
