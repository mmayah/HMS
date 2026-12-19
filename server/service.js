'use strict';
/* service.js — تشغيل السيرفر تلقائيًا مع الويندوز
   بيعمل مهمة مجدولة (Scheduled Task) باسم ElNahasServer بتشتغل مع بداية تشغيل الجهاز
   بحساب SYSTEM (من غير ما الجهاز يطلب باسورد)، ولو البرنامج وقع بترجعه لوحدها.
   على غير ويندوز بيرجع supported:false (الاختبار على لينكس بيمشي عادي). */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const TASK = 'ElNahasServer';

function makeService(ctx) {
  const { ROOT, DATA, log } = ctx;
  const isWin = process.platform === 'win32';
  const xmlFile = path.join(DATA, 'service-task.xml');

  function sch(args) {
    return execFileSync('schtasks', args, { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  }

  /* الحالة الحقيقية — مش مجرد وجود المهمة. بنقرا XML المهمة ونتأكد إن الأمر
     موجود فعلًا على القرص وإن فيه BootTrigger تحديدًا: مهمة LogonTrigger بس
     (النسخ القديمة) ما بتقومش بعد ريستارت من غير تسجيل دخول = «محتاجة إعادة تفعيل». */
  function assessTaskXml(xml, exists) {
    exists = exists || fs.existsSync;
    const cmd = (/<Command>([\s\S]*?)<\/Command>/i.exec(xml) || [])[1] || '';
    const args = (/<Arguments>([\s\S]*?)<\/Arguments>/i.exec(xml) || [])[1] || '';
    const unesc = x => String(x).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').trim();
    const command = unesc(cmd);
    const arguments_ = unesc(args);
    const bootTrigger = /<BootTrigger[\s>]/i.test(xml);
    const logonTrigger = /<LogonTrigger[\s>]/i.test(xml);
    const argPath = (arguments_.match(/"([^"]+)"/) || [])[1] || '';
    let exeOk;
    if (/wscript|cscript/i.test(command)) exeOk = !!argPath && exists(argPath);
    else exeOk = !!command && (command === 'node.exe' || /^[a-zA-Z]+\.exe$/i.test(command) || exists(command));
    const directExe = !!command && !/wscript|cscript/i.test(command);
    const mode = bootTrigger ? 'boot' : (logonTrigger && directExe ? 'logon' : '');
    const installed = exeOk && !!mode;
    const reason = installed ? '' : (!command ? 'المهمة فاضية'
      : (!exeOk ? ('المهمة بتشير لملف مش موجود: ' + command)
      : (logonTrigger ? 'المهمة القديمة بتشتغل عند تسجيل الدخول بس، مش مع إقلاع الجهاز — فعّل التشغيل التلقائي من جديد (هيطلب صلاحية مسؤول) عشان السيرفر يقوم بعد الريستارت من غير ما حد يدخل'
      : 'المهمة مفيهاش تشغيل مع إقلاع الجهاز — فعّل التشغيل التلقائي من جديد')));
    return { installed, bootTrigger, logonTrigger, mode, command, args: arguments_, reason: installed ? '' : reason };
  }

  function status() {
    if (!isWin) return { supported: false, installed: false, note: 'التشغيل التلقائي متاح على ويندوز بس.' };
    let xml = '';
    /* ممكن schtasks يرجّع XML بترميز UTF-16 — بنشيل النولات قبل القراءة */
    try { xml = String(sch(['/Query', '/TN', TASK, '/XML']) || '').replace(/\u0000/g, ''); }
    catch (e) {
      const msg = String((e && (e.stderr || e.message)) || '');
      if (/Access is denied|access denied|5\b/i.test(msg) && !/cannot find|not exist|غير موجود/i.test(msg)) {
        return { supported: true, installed: null, unknown: true,
          reason: 'مش قادر أقرا حالة المهمة من غير صلاحيات مسؤول' };
      }
      return { supported: true, installed: false, reason: 'المهمة مش موجودة — فعّل التشغيل التلقائي من الإعدادات (هيطلب صلاحية مسؤول)' };
    }
    let st = '', nx = '';
    try {
      const out = sch(['/Query', '/TN', TASK, '/FO', 'LIST', '/V']);
      st = ((/Status:\s*(.+)/i.exec(out) || [])[1] || '').trim();
      nx = ((/Next Run Time:\s*(.+)/i.exec(out) || [])[1] || '').trim();
    } catch (_) { }
    const a = assessTaskXml(xml);
    return {
      supported: true, installed: a.installed, bootTrigger: a.bootTrigger, logonTrigger: a.logonTrigger, mode: a.mode,
      state: st, next: nx, command: a.command, args: a.args, reason: a.reason
    };
  }

  function userId() {
    const d = process.env.USERDOMAIN || process.env.COMPUTERNAME || '.';
    const u = process.env.USERNAME || '';
    return u ? (d + '\\' + u) : '';
  }

  /* إنشاء المهمة بصلاحية مسؤول: سكربت صغير يتشغّل مرفوع (UAC)، وبعدين نتأكد فعليًا */
  function elevatedCreate(xmlPath) {
    xmlPath = xmlPath || xmlFile;
    const ps1 = path.join(DATA, 'svc-install.ps1');
    const done = path.join(DATA, 'svc-install.done');
    try { fs.rmSync(done, { force: true }); } catch (_) { }
    const q = v => "'" + String(v).replace(/'/g, "''") + "'";
    const logFile = path.join(DATA, 'autostart.log');
    const script = [
      "$ErrorActionPreference='Continue'",
      '$out = & schtasks.exe /Create /TN ' + TASK + ' /XML ' + q(xmlPath) + ' /F 2>&1 | Out-String',
      '$code = $LASTEXITCODE',
      "('[' + (Get-Date -Format o) + '] schtasks exit ' + $code + [Environment]::NewLine + $out) | Add-Content -LiteralPath " + q(logFile) + ' -Encoding UTF8',
      'if ($code -eq 0) { ' + "'OK' | Set-Content -LiteralPath " + q(done) + " -Encoding ASCII }",
      "else { ('ERR schtasks exit ' + $code + ': ' + ($out -replace '\s+',' ').Trim()) | Set-Content -LiteralPath " + q(done) + ' -Encoding UTF8 }'
    ].join('\r\n');
    fs.writeFileSync(ps1, '\ufeff' + script, 'utf8');
    const psCmd = "Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File'," + "'" + ps1.replace(/'/g, "''") + "'" + ')';
    try {
      execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psCmd], { windowsHide: true, timeout: 180000 });
    } catch (e) {
      return 'ERR مش قادر يفتح نافذة الصلاحيات: ' + String((e && (e.message || e.code)) || '').slice(0, 160);
    }
    let res = '';
    try { res = fs.readFileSync(done, 'utf8').trim(); } catch (_) { res = 'ERR مفيش نتيجة'; }
    return res;
  }

  function install(port) {
    if (!isWin) throw new Error('التشغيل التلقائي متاح على ويندوز بس');
    const winTask = require('./wintask.js');
    /* Task action = server exe directly (RestartOnFailure supervises the server,
       not a wscript that exits immediately). No --port is baked in: on every boot
       the server prefers 8080 and falls back automatically if it is busy. */
    const portN = Math.floor(+port) || 0;
    try {
      const exe = process.pkg ? process.execPath
        : (fs.existsSync(path.join(ROOT, 'node.exe')) ? path.join(ROOT, 'node.exe') : process.execPath);
      let args = process.pkg ? '--no-open --service' : ('"' + path.join(ROOT, 'server.js') + '" --no-open --service');
      const xml = winTask.buildXml({ exe: exe, args: args, workDir: ROOT });
      const errs = winTask.validateXml(xml);
      if (errs.length) throw new Error('ملف المهمة غير صالح: ' + errs.join('; '));
      winTask.writeTaskXml(xmlFile, { exe: exe, args: args, workDir: ROOT });
      try { fs.writeFileSync(path.join(DATA, 'service-port.json'),
        JSON.stringify({ port: portN || null, exe: exe, args: args, at: new Date().toISOString() }, null, 2), 'utf8'); } catch (_) {}
    } catch (e) { throw new Error('مش قادر أجهّز ملف المهمة: ' + (e && e.message)); }
    let first = '';
    try { sch(['/Create', '/TN', TASK, '/XML', xmlFile, '/F']); }
    catch (e) { first = String((e && (e.stderr || e.message)) || '').slice(0, 300); log('service create (direct) failed:', first); }
    let st = status();
    if (st.installed !== true) {
      log('service: trying elevated create (SYSTEM/boot)');
      const res = elevatedCreate(xmlFile);
      log('service elevated create ->', res.slice(0, 300));
      st = status();
      if (st.installed !== true) {
        /* Fallback: current-user logon task (no SYSTEM). Server still starts
           hidden after logon; report mode honestly instead of failing. */
        log('service: SYSTEM task failed (' + res.slice(0, 160) + '), trying user logon fallback');
        try {
          const exe2 = process.pkg ? process.execPath
            : (fs.existsSync(path.join(ROOT, 'node.exe')) ? path.join(ROOT, 'node.exe') : process.execPath);
          const args2 = process.pkg ? '--no-open --service' : ('"' + path.join(ROOT, 'server.js') + '" --no-open --service');
          const userXml = path.join(DATA, 'service-task-user.xml');
          const xml2 = winTask.buildXml({ exe: exe2, args: args2, workDir: ROOT, mode: 'user' });
          const errs2 = winTask.validateXml(xml2);
          if (!errs2.length) {
            winTask.writeTaskXml(userXml, { exe: exe2, args: args2, workDir: ROOT, mode: 'user' });
            try { sch(['/Create', '/TN', TASK, '/XML', userXml, '/F']); } catch (e) { log('service user create direct:', String((e && (e.stderr || e.message)) || '').slice(0, 200)); }
            st = status();
            if (st.installed !== true) { const r2 = elevatedCreate(userXml); log('service user elevated ->', r2.slice(0, 300)); st = status(); }
          }
        } catch (e) { log('service fallback error:', String((e && e.message) || e).slice(0, 200)); }
      }
      if (st.installed !== true) throw new Error('مش قادر يفعّل التشغيل التلقائي: ' + res.replace(/^ERR\s*/, '').slice(0, 300) + ' (التفاصيل في data\\autostart.log)');
    }
    if (st.installed !== true) throw new Error('المهمة اتعملت بس التحقق فشل: ' + (st.reason || 'مش معروف'));
    log('service installed + verified: direct exe task, cmd=', st.command || '');
    return Object.assign({}, st, { port: portN || null });
  }

  function remove() {
    if (!isWin) throw new Error('التشغيل التلقائي متاح على ويندوز بس');
    let err = '';
    try { sch(['/End', '/TN', TASK]); } catch (_) {}
    try { sch(['/Delete', '/TN', TASK, '/F']); } catch (e) { err = String((e && (e.stderr || e.message)) || '').slice(0, 200); log('service delete:', err); }
    let st = status();
    if (st.installed === true) {
      /* Direct delete failed (usually permissions): try elevated, then VERIFY. */
      log('service: trying elevated delete');
      const ps1 = path.join(DATA, 'svc-remove.ps1');
      const done = path.join(DATA, 'svc-remove.done');
      try { fs.rmSync(done, { force: true }); } catch (_) {}
      const q = v => "'" + String(v).replace(/'/g, "''") + "'";
      const script = ["$ErrorActionPreference='SilentlyContinue'",
        'schtasks /End /TN ' + TASK + ' | Out-Null',
        'schtasks /Delete /TN ' + TASK + ' /F | Out-Null',
        "if ($LASTEXITCODE -eq 0) { 'OK' | Set-Content -LiteralPath " + q(done) + " -Encoding ASCII }",
        "else { ('ERR ' + $LASTEXITCODE) | Set-Content -LiteralPath " + q(done) + ' -Encoding ASCII }'].join('\r\n');
      try {
        fs.writeFileSync(ps1, '\ufeff' + script, 'utf8');
        const psCmd = "Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File'," + q(ps1) + ')';
        execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psCmd], { windowsHide: true, timeout: 180000 });
      } catch (e) { err = String((e && e.message) || '').slice(0, 200); }
      st = status();
    }
    const removed = st.installed === false;
    log('service remove verified=' + removed + (err ? ' err=' + err : ''));
    /* Honest result: never claim removal that verification cannot confirm. */
    return Object.assign({}, st, { removed: removed, error: removed ? '' : (err || st.reason || 'المهمة لسه موجودة — شيلها بصلاحية مسؤول') });
  }

  return { status, install, remove, isWin, TASK, assessTaskXml };
}

module.exports = { makeService };
