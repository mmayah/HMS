'use strict';
/* wintask.js — تعريف مهمة ويندوز واحدة للتشغيل التلقائي (0.36.188p)
   المهمة بتشغّل wscript على run-hidden.vbs — يعني السيرفر بيقوم **من غير أي نافذة**.
   وعند إقلاع الجهاز بحساب SYSTEM من غير تسجيل دخول (مفتاح النسخ محمي بـDPAPI على مستوى الجهاز).
   BootTrigger بس — من غير LogonTrigger: الـVBS بيطلق node منفصل وبيخرج فورًا، فـIgnoreNew
   ما بيمنعش نسخة تانية عند الدخول (ممكن تقوم على بورت تاني). الإقلاع هو المطلوب. */
const fs = require('fs');
const path = require('path');

const TASK = 'ElNahasServer';
const esc = s => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function userId() {
  const d = process.env.USERDOMAIN || process.env.COMPUTERNAME || '.';
  const u = process.env.USERNAME || '';
  return u ? (d + '\\' + u) : '';
}

function buildXml(o) {
  o = o || {};
  const vbs = o.vbs || '';
  const wd = o.workDir || '';
  const user = o.user || userId();
  /* Preferred: task action IS the server exe, so RestartOnFailure actually
     supervises the server. The old wscript action exited instantly (detached
     launch), making RestartOnFailure dead and crashes permanent until reboot.
     SYSTEM/boot session has no visible console, so no VBS hiding is needed.
     vbs form kept only for legacy callers. */
  const cmd = o.exe ? String(o.exe) : 'wscript.exe';
  const args = o.exe ? String(o.args || '--no-open --service') : ('"' + vbs + '"');
  return '<?xml version="1.0" encoding="UTF-16"?>\n'
    + '<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">\n'
    + '  <RegistrationInfo><Author>El-Nahas</Author><Description>El Nahas Hospital Server (hidden)</Description></RegistrationInfo>\n'
    + '  <Triggers><BootTrigger><Enabled>true</Enabled><Delay>PT30S</Delay></BootTrigger></Triggers>\n'
    + '  <Principals><Principal id="Author"><UserId>S-1-5-18</UserId>'
    + '<LogonType>ServiceAccount</LogonType><RunLevel>HighestAvailable</RunLevel></Principal></Principals>\n'
    + '  <Settings>\n'
    + '    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>\n'
    + '    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>\n'
    + '    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>\n'
    + '    <AllowHardTerminate>true</AllowHardTerminate>\n'
    + '    <StartWhenAvailable>true</StartWhenAvailable>\n'
    + '    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>\n'
    + '    <IdleSettings><StopOnIdleEnd>false</StopOnIdleEnd><RestartOnIdle>false</RestartOnIdle></IdleSettings>\n'
    + '    <AllowStartOnDemand>true</AllowStartOnDemand>\n'
    + '    <Enabled>true</Enabled><Hidden>true</Hidden><RunOnlyIfIdle>false</RunOnlyIfIdle><WakeToRun>false</WakeToRun>\n'
    + '    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit><Priority>7</Priority>\n'
    + '    <RestartOnFailure><Interval>PT1M</Interval><Count>999</Count></RestartOnFailure>\n'
    + '  </Settings>\n'
    + '  <Actions Context="Author"><Exec>\n'
    + '    <Command>' + esc(cmd) + '</Command>\n'
    + '    <Arguments>' + esc(args) + '</Arguments>\n'
    + '    <WorkingDirectory>' + esc(wd) + '</WorkingDirectory>\n'
    + '  </Exec></Actions>\n'
    + '</Task>\n';
}

/* محتوى run-hidden.vbs: يشغّل السيرفر مخفي تمامًا */
function hiddenVbs(exe, args) {
  const q = v => '"' + String(v).replace(/"/g, '""') + '"';
  return [
    "' El Nahas — تشغيل السيرفر مخفي تمامًا (مفيش نافذة)",
    'Option Explicit',
    'Dim fso, sh, app, exe',
    'Function q(v) : q = Chr(34) & Replace(v, Chr(34), Chr(34) & Chr(34)) & Chr(34) : End Function',
    'Set fso = CreateObject("Scripting.FileSystemObject")',
    'Set sh  = CreateObject("WScript.Shell")',
    'app = fso.GetParentFolderName(WScript.ScriptFullName)',
    'sh.CurrentDirectory = app',
    'exe = ' + q(exe),
    'If Not fso.FileExists(exe) Then WScript.Quit 1',
    "' Supervise: wait for the server and restart it on crash (backoff to 60s).",
    "' Exit code 0 = intentional stop/update handoff, do not restart.",
    'Dim code, waitMs',
    'waitMs = 5000',
    'Do',
    '  code = sh.Run(q(exe) & " ' + String(args || '--no-open --service') + '", 0, True)',
    '  If code = 0 Then Exit Do',
    '  WScript.Sleep waitMs',
    '  If waitMs < 60000 Then waitMs = waitMs * 2',
    'Loop',
    ''
  ].join('\r\n');
}

function writeTaskXml(file, o) {
  const x = buildXml(o);
  fs.writeFileSync(file, Buffer.from('\ufeff' + x, 'utf16le'));
  return file;
}

module.exports = { TASK, buildXml, hiddenVbs, writeTaskXml, userId };
