Option Explicit
Dim fs, shell, nodePath, worker, command, result, delay, started
If WScript.Arguments.Count <> 1 Then WScript.Quit 2
Set fs = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
nodePath = WScript.Arguments(0)
worker = fs.BuildPath(fs.GetParentFolderName(WScript.ScriptFullName), "telemetry.js")
command = Chr(34) & nodePath & Chr(34) & " " & Chr(34) & worker & Chr(34)
delay = 5000
Do While fs.FileExists(nodePath) And fs.FileExists(worker)
  started = Now
  result = shell.Run(command, 0, True)
  ' A disabled recorder or a duplicate exits normally.
  If result = 0 Then WScript.Quit 0
  If DateDiff("s", started, Now) >= 120 Then delay = 5000
  WScript.Sleep delay
  If delay < 60000 Then delay = delay * 2
  If delay > 60000 Then delay = 60000
Loop
