#ifndef Payload
  #error Payload is required
#endif
#ifndef BuildOutput
  #error BuildOutput is required
#endif
#ifndef AppVersion
  #define AppVersion "0.1.0"
#endif
[Setup]
AppId={{4E5D0A49-BA7D-4FD1-AE25-00EDDBE87AC8}
AppName=CodeFlow Atlas
AppVersion={#AppVersion}
DefaultDirName={localappdata}\Programs\CodeFlowAtlas
DefaultGroupName=CodeFlow Atlas
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.17763
WizardStyle=modern
DisableProgramGroupPage=yes
OutputDir={#BuildOutput}
OutputBaseFilename=CodeFlowAtlas-Setup-{#AppVersion}-win-x64
Compression=lzma2
SolidCompression=yes
ChangesEnvironment=yes
UninstallDisplayName=CodeFlow Atlas
UninstallDisplayIcon={app}\bin\codeflow.exe
CloseApplications=yes
RestartApplications=no

[Types]
Name: "full"; Description: "Desktop and CLI (recommended)"
Name: "cli"; Description: "CLI only"
Name: "custom"; Description: "Custom"; Flags: iscustom

[Components]
Name: "core"; Description: "CLI, local web explorer and analysis engine"; Types: full cli custom; Flags: fixed
Name: "desktop"; Description: "Desktop workspace launcher"; Types: full

[Tasks]
Name: "addpath"; Description: "Add codeflow to your user PATH"; GroupDescription: "Command line:"
Name: "desktopicon"; Description: "Create a desktop shortcut"; Components: desktop; Flags: unchecked

[Files]
Source: "{#Payload}\core\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#Payload}\desktop\*"; DestDir: "{app}"; Components: desktop; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\CodeFlow Atlas"; Filename: "{app}\CodeFlowAtlas.exe"; Components: desktop
Name: "{autodesktop}\CodeFlow Atlas"; Filename: "{app}\CodeFlowAtlas.exe"; Components: desktop; Tasks: desktopicon
Name: "{group}\Uninstall CodeFlow Atlas"; Filename: "{uninstallexe}"

[InstallDelete]
Type: files; Name: "{app}\CodeFlowAtlas.exe"; Check: not WizardIsComponentSelected('desktop')
Type: files; Name: "{group}\CodeFlow Atlas.lnk"; Check: not WizardIsComponentSelected('desktop')
Type: files; Name: "{autodesktop}\CodeFlow Atlas.lnk"; Check: not WizardIsComponentSelected('desktop')

[UninstallRun]
Filename: "{app}\path-helper.exe"; Parameters: "remove"; Flags: runhidden waituntilterminated; RunOnceId: "AtlasPath"

[Code]
procedure CurStepChanged(CurStep: TSetupStep);
var
  Operation: String;
  ResultCode: Integer;
begin
  if CurStep = ssPostInstall then begin
    if WizardIsTaskSelected('addpath') then Operation := 'add'
    else Operation := 'remove';
    if (not Exec(ExpandConstant('{app}\path-helper.exe'), Operation, '', SW_HIDE, ewWaitUntilTerminated, ResultCode)) or (ResultCode <> 0) then
      RaiseException('Unable to update the user PATH. Please repair the installation or add the bin directory manually.');
  end;
end;
