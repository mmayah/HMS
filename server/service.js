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

  /* 0.36.188f: الحالة الحقيقية — مش مجرد وجود المهمة.
     بنقرا XML المهمة ونتأكد إن الأمر اللي هيتنفذ موجود فعلًا على القرص،
     وإن فيه Trigger (بداية تشغيل/دخول). مهمة قديمة بتشير لمسار مش موجود = «مش مفعّل». */
  function status() {
    if (!isWin) return { supported: false, installed: false, note: 'التشغيل التلقائي متاح على ويندوز بس.' };
    let xml = '';
    /* ممكن schtasks يرجّع XML بترميز UTF-16 — بنشيل النولات قبل القراءة */
    try { xml = String(sch(['/Query', '/TN', TASK, '/XML']) || '').replace(/\u0000/g, ''); }
    catch (e) {
      const msg = String((e && (e.stderr || e.message)) || '');
      if (/Access is denied|access denied|5\b/i.test(msg) && !/cannot find|not exist|غير موجود/i.test(msg)) {
        /* 0.36.188p: المهمة ممكن تكون موجودة — بس إحنا مش مسؤولين فمش قادرين نقراها.
           ده مش «فشل»، ده «مش قادر أتحقق». */
        return { supported: true, installed: null, unknown: true,
          reason: 'مش قادر أقرا حالة المهمة من غير صلاحيات مسؤول' };
      }
      return { supported: true, installed: false, reason: 'المهمة مش موجودة' };
    }
    const cmd = (/<Command>([\s\S]*?)<\/Command>/i.exec(xml) || [])[1] || '';
    const args = (/<Arguments>([\s\S]*?)<\/Arguments>/i.exec(xml) || [])[1] || '';
    const unesc = t => String(t).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').trim();
    const command = unesc(cmd);
    const arguments_ = unesc(args);
    const hasTrigger = /<BootTrigger|<LogonTrigger/i.test(xml);
    let st = '', nx = '';
    try {
      const out = sch(['/Query', '/TN', TASK, '/FO', 'LIST', '/V']);
      st = ((/Status:\s*(.+)/i.exec(out) || [])[1] || '').trim();
      nx = ((/Next Run Time:\s*(.+)/i.exec(out) || [])[1] || '').trim();
    } catch (_) { }
    /* 0.36.188p: الأمر ممكن يكون wscript.exe (المهمة المخفية) — ساعتها بنتأكد من ملف الـVBS اللي بيشغّله */
    const argPath = (arguments_.match(/"([^"]+)"/) || [])[1] || '';
    let exeOk;
    if (/wscript|cscript/i.test(command)) exeOk = !!argPath && fs.existsSync(argPath);
    else exeOk = !!command && (command === 'node.exe' || /^[a-zA-Z]+\.exe$/i.test(command) || fs.existsSync(command));
    const installed = exeOk && hasTrigger;
    return {
      supported: true, installed, state: st, next: nx, command, args: arguments_,
      reason: installed ? '' : (!command ? 'المهمة فاضية' : (!exeOk ? ('المهمة بتشير لملف مش موجود: ' + command) : 'المهمة مفيهاش تشغيل مع بداية الجهاز'))
    };
  }

  function userId() {
    const d = process.env.USERDOMAIN || process.env.COMPUTERNAME || '.';
    const u = process.env.USERNAME || '';
    return u ? (d + '\\' + u) : '';
  }

  /* إنشاء المهمة بصلاحية مسؤول: سكربت صغير يتشغّل مرفوع (UAC)، وبعدين نتأكد فعليًا */
  function elevatedCreate() {
    const ps1 = path.join(DATA, 'svc-install.ps1');
    const done = path.join(DATA, 'svc-install.done');
    try { fs.rmSync(done, { force: true }); } catch (_) { }
    const q = v => "'" + String(v).replace(/'/g, "''") + "'";
    const script = [
      "$ErrorActionPreference='Stop'",
      'try {',
      '  schtasks /Create /TN ' + TASK + ' /XML ' + q(xmlFile) + ' /F | Out-Null',
      '  if ($LASTEXITCODE -ne 0) { throw ("schtasks exit " + $LASTEXITCODE) }',
      "  'OK' | Set-Content -LiteralPath " + q(done) + " -Encoding ASCII",
      '} catch {',
      "  ('ERR ' + $_.Exception.Message) | Set-Content -LiteralPath " + q(done) + ' -Encoding UTF8',
      '}'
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
    /* 0.36.188p: نفس المهمة المخفية اللي المثبّت بيعملها — wscript + run-hidden.vbs */
    const vbs = path.join(ROOT, 'run-hidden.vbs');
    try {
      const exe = process.pkg ? process.execPath
        : (fs.existsSync(path.join(ROOT, 'node.exe')) ? path.join(ROOT, 'node.exe') : process.execPath);
      const args = process.pkg ? '--no-open --service' : '"server.js" --no-open --service';
      fs.writeFileSync(vbs, '\ufeff' + winTask.hiddenVbs(exe, args), 'utf16le');
      winTask.writeTaskXml(xmlFile, { vbs: vbs, workDir: ROOT });
    } catch (e) { throw new Error('مش قادر أجهّز ملف المهمة: ' + (e && e.message)); }
    let first = '';
    try { sch(['/Create', '/TN', TASK, '/XML', xmlFile, '/F']); }
    catch (e) { first = String((e && (e.stderr || e.message)) || '').slice(0, 300); log('service create (direct) failed:', first); }
    let st = status();
    if (st.installed !== true) {
      log('service: trying elevated create');
      const res = elevatedCreate();
      log('service elevated create ->', res.slice(0, 200));
      if (/^ERR/.test(res)) throw new Error('مش قادر يفعّل التشغيل التلقائي: ' + res.replace(/^ERR\s*/, '').slice(0, 200));
      st = status();
    }
    if (st.installed !== true) throw new Error('المهمة اتعملت بس التحقق فشل: ' + (st.reason || 'مش معروف'));
    log('service installed + verified: hidden task, cmd=', st.command || 'wscript');
    return st;
  }

  function remove() {
    if (!isWin) throw new Error('التشغيل التلقائي متاح على ويندوز بس');
    try { sch(['/Delete', '/TN', TASK, '/F']); } catch (e) { log('service delete:', String(e.message).slice(0, 200)); }
    log('service removed');
    return status();
  }

  return { status, install, remove, isWin, TASK };
}

module.exports = { makeService };
