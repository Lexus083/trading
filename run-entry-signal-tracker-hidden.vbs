Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = scriptDir
batPath = scriptDir & "\run-entry-signal-tracker.bat"
shell.Run "cmd.exe /c """ & batPath & """", 0, False
