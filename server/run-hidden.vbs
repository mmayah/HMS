' El Nahas - hidden background supervisor. Closing any window does not stop the server.
Option Explicit
Dim sh, fso, app, node, entry, logf, extra, i, code, waitMs, cmd
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
app = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = app
If WScript.Arguments.Count < 3 Then WScript.Quit 2
node = WScript.Arguments(0) : entry = WScript.Arguments(1) : logf = WScript.Arguments(2)
extra = ""
For i = 3 To WScript.Arguments.Count - 1
  extra = extra & " " & Chr(34) & WScript.Arguments(i) & Chr(34)
Next
Function q(v) : q = Chr(34) & Replace(v, Chr(34), Chr(34) & Chr(34)) & Chr(34) : End Function
waitMs = 5000
Do
  cmd = "cmd /c " & q(q(node) & " " & q(entry) & extra & " >> " & q(logf) & " 2>&1")
  code = sh.Run(cmd, 0, True)
  If code = 0 Then Exit Do
  WScript.Sleep waitMs
  If waitMs < 60000 Then waitMs = waitMs * 2
Loop
