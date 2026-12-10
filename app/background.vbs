Option Explicit
Dim fso, shell, appDir, exePath, nodePath, nodeFile, stream, worker
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
appDir = fso.GetParentFolderName(WScript.ScriptFullName)
exePath = fso.BuildPath(appDir, "WattSeal.exe")
If fso.FileExists(exePath) Then
  shell.CurrentDirectory = appDir
  shell.Run Chr(34) & exePath & Chr(34) & " --background", 0, False
End If
worker = fso.BuildPath(appDir, "telemetry-watch.vbs")
If Not fso.FileExists(worker) Then WScript.Quit 0
nodeFile = fso.BuildPath(appDir, "node-path.txt")
nodePath = shell.ExpandEnvironmentStrings("%ProgramFiles%\nodejs\node.exe")
If fso.FileExists(nodeFile) Then
  Set stream = fso.OpenTextFile(nodeFile, 1, False, -1)
  nodePath = Replace(Replace(Replace(stream.ReadAll, vbCr, ""), vbLf, ""), ChrW(&HFEFF), "")
  stream.Close
End If
If fso.FileExists(nodePath) Then
  shell.Run Chr(34) & WScript.FullName & Chr(34) & " " & Chr(34) & worker & Chr(34) & " " & Chr(34) & nodePath & Chr(34), 0, False
End If
