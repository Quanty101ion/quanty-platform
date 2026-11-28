' Starts laptop-heartbeat.ps1 with no window at all (window style 0). ASCII only on purpose.
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
cmd = "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & dir & "\laptop-heartbeat.ps1"" -Once"
CreateObject("WScript.Shell").Run cmd, 0, False
