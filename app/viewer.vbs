Option Explicit
Dim fso, shell, appDir, nodePath, stream, nodeFile
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
appDir = fso.GetParentFolderName(WScript.ScriptFullName)
nodeFile = fso.BuildPath(appDir, "node-path.txt")
nodePath = shell.ExpandEnvironmentStrings("%ProgramFiles%\nodejs\node.exe")
If fso.FileExists(nodeFile) Then
  Set stream = fso.OpenTextFile(nodeFile, 1, False, -1)
  nodePath = Replace(Replace(Replace(stream.ReadAll, vbCr, ""), vbLf, ""), ChrW(&HFEFF), "")
  stream.Close
End If
If Not fso.FileExists(nodePath) Then WScript.Quit 2
shell.CurrentDirectory = appDir
shell.Run Chr(34) & nodePath & Chr(34) & " " & Chr(34) & fso.BuildPath(appDir, "server.js") & Chr(34) & " --viewer-if-enabled", 0, False
