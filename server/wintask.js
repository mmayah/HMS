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
    + '    <Command>wscript.exe</Command>\n'
    + '    <Arguments>"' + esc(vbs) + '"</Arguments>\n'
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
    'sh.Run q(exe) & " ' + String(args || '--no-open --service') + '", 0, False',
    ''
  ].join('\r\n');
}

function writeTaskXml(file, o) {
  const x = buildXml(o);
  fs.writeFileSync(file, Buffer.from('\ufeff' + x, 'utf16le'));
  return file;
}

module.exports = { TASK, buildXml, hiddenVbs, writeTaskXml, userId };
