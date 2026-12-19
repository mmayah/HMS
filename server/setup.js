'use strict';
/* 0.36.182 — المثبّت المدمج: نفس ملف الـEXE بيقدر يثبّت نفسه.
   التشغيل:  ElNahas-Setup.exe --install [--dir=C:\ElNahas] [--exclude] [--client=URL]
   الملفات كلها جوّه الـEXE (public + package.json + product.json + دليلين PDF) — مفيش ZIP ولا خطوة يدوية. */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync, spawn } = require('child_process');

const SNAP = __dirname;                       /* جوّه الـpkg: مجلد اللقطة */
const TARGET_DEF = 'C:\\ElNahas';
const PORT = 8080;
const DATA = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'ElNahas', 'setup-data'); /* HMS: كان غير معرّف وبيكسر المثبت */

/* 0.36.188i: سجل دائم من أول سطر — النافذة ممكن تقفل في أي لحظة، والسبب لازم يفضل مكتوب */
const LOGFILE = (() => {
  const cands = [];
  try { if (process.env.LOCALAPPDATA) cands.push(path.join(process.env.LOCALAPPDATA, 'ElNahas')); } catch (_) { }
  try { cands.push(require('os').tmpdir()); } catch (_) { }
  for (const d of cands) { try { fs.mkdirSync(d, { recursive: true }); return path.join(d, 'setup-log.txt'); } catch (_) { } }
  return null;
})();
function log(m) {
  const line = String(m);
  try { if (LOGFILE) fs.appendFileSync(LOGFILE, '[' + new Date().toISOString() + '] ' + line + '\r\n'); } catch (_) { }
  try { console.log(line); } catch (_) { }
}
/* 0.36.188j: نهاية موحدة — سبب واضح + مسار السجل + استنى Enter */
async function finishFail(code, why) {
  log('');
  log('!! التثبيت ما اكتملش: ' + why);
  log('سجل التثبيت: ' + LOGFILE);
  await holdWindow();
  return code;
}
async function holdWindow() {
  try {
    if (!process.stdin || !process.stdin.isTTY) return;
    if (process.argv.includes('--silent')) return;
    await ask('اضغط Enter للخروج', '');
  } catch (_) { }
}
function logReset() { try { if (LOGFILE) fs.writeFileSync(LOGFILE, ''); } catch (_) { } }
/* 0.36.188j: أي عطل غير متوقع بيتكتب في السجل، والنافذة بتستنى عشان السبب يبان */
async function holdAndExit(code) { try { await holdWindow(); } catch (_) { } process.exit(code); }
process.on('uncaughtException', e => {
  try { log('!! خطأ غير متوقع: ' + ((e && (e.stack || e.message)) || e)); } catch (_) { }
  holdAndExit(1);
});
process.on('unhandledRejection', e => {
  try { log('!! وعد مرفوض: ' + ((e && (e.stack || e.message)) || e)); } catch (_) { }
  holdAndExit(1);
});

function argVal(name, def) {
  const a = process.argv.find(x => x.startsWith('--' + name + '='));
  return a ? a.split('=').slice(1).join('=') : def;
}

function isWin() { return process.platform === 'win32'; }

/* 0.36.182: التحقق من مجلد التثبيت — ممنوع الشبكة أو مجلدات المزامنة، ولازم يكون قابل للكتابة */
const BAD_SYNC = ['onedrive', 'google drive', 'googledrive', 'dropbox', 'box sync', 'icloud', 'sharepoint', 'pcloud', 'mega'];
function validateDir(raw, opts) {
  opts = opts || {};
  const out = { ok: false, dir: '', why: '', hint: '' };
  let d = String(raw == null ? '' : raw).trim().replace(/^"|"$/g, '');
  if (!d) { out.why = 'مفيش مسار.'; out.hint = 'C:\\ElNahas'; return out; }
  if (isWin()) d = d.replace(/\//g, '\\').replace(/\\+$/, '');
  else d = d.replace(/\/+$/, '');
  out.dir = d;
  if (/^\\\\/.test(d)) { out.why = 'المسار على الشبكة (' + d + ').'; out.hint = 'قاعدة البيانات لازم تكون على قرص محلي جوه جهاز السيرفر — مش على مشاركة شبكة. اختار C:\\ElNahas أو D:\\ElNahas.'; return out; }
  const low = d.toLowerCase();
  const bad = BAD_SYNC.filter(k => low.indexOf(k) >= 0)[0];
  if (bad) { out.why = 'المسار جوه مجلد مزامنة سحابية (' + bad + ').'; out.hint = 'المزامنة السحابية بتقفل ملف قاعدة البيانات وتفسده. اختار مسار محلي برّه المزامنة، زي C:\\ElNahas أو D:\\ElNahas.'; return out; }
  if (isWin() && !/^[a-zA-Z]:\\/.test(d)) { out.why = 'المسار لازم يبدأ بحرف قرص، زي C:\\ElNahas.'; out.hint = 'C:\\ElNahas'; return out; }
  /* System locations are refused: installing into Windows/Program Files breaks
     ACLs, updates and the SYSTEM task, and a drive root is never an install dir. */
  if (isWin()) {
    const norm = low.replace(/\\+$/, '');
    const sysDirs = ['windows', 'program files', 'program files (x86)', 'programdata',
      'system volume information', '$recycle.bin', 'recovery', 'perflogs', 'msocache', 'config.msi'];
    const parts = norm.split('\\');
    if (/^[a-z]:$/.test(norm) || sysDirs.includes(parts[1] || '') ||
        /\\(system32|syswow64|winsxs)(\\|$)/.test(norm) ||
        /^[a-z]:\\users\\[^\\]+\\appdata(\\|$)/.test(norm)) {
      out.why = 'المسار ده مكان نظام (' + d + ') — التثبيت هناك بيكسر الصلاحيات والتحديث.';
      out.hint = 'اختار مجلد خاص بالبرنامج زي C:\\ElNahas أو D:\\ElNahas.';
      return out;
    }
  }
  if (!opts.skipWrite && opts.testWrite !== false) {
    try {
      fs.mkdirSync(d, { recursive: true });
      const probe = path.join(d, '.nh-write-test');
      fs.writeFileSync(probe, 'ok');
      fs.unlinkSync(probe);
    } catch (e) {
      out.why = 'مش قادر أكتب في المكان ده (' + d + ').';
      out.hint = 'السبب: ' + (e && e.message ? e.message : 'صلاحيات') + ' — اختار مكان تاني أو شغّل المثبّت كمسؤول. جرّب C:\\ElNahas.';
      return out;
    }
  }
  out.ok = true;
  return out;
}

/* أقترح مسار محلي بديل: نفس المسار على قرص تاني موجود، وإلا C:\ElNahas */
function suggestLocal(dir) {
  const m = /^([a-zA-Z]):\\(.*)$/.exec(String(dir || ''));
  const cands = [];
  if (m) cands.push(m[2]);
  cands.push('ElNahas');
  if (isWin()) {
    const letters = 'CDEFGH'.split('');
    for (const L of letters) { try { if (fs.existsSync(L + ':\\')) return L + ':\\' + (m ? m[2] : 'ElNahas'); } catch (_) { } }
    return 'C:\\' + (m ? m[2] : 'ElNahas');
  }
  return path.join(require('os').tmpdir(), 'ElNahas');
}

function ask(question, def) {
  return new Promise(resolve => {
    const rl = require('readline').createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question + (def ? ' [' + def + ']: ' : ': '), a => { rl.close(); resolve(String(a || '').trim() || def || ''); });
  });
}

/* 0.36.188: PowerShell بالـEncodedCommand — أي مسار أو اسم عربي بيوصل سليم مهما كانت لغة الويندوز */
/* PowerShell single-quoted string literal — every interpolated path/name goes
   through this (a quote in --dir/--exclude values was a command injection). */
function psQuote(v) { return "'" + String(v == null ? '' : v).replace(/'/g, "''") + "'"; }
function psEncoded(cmd) {
  return Buffer.from(String(cmd), 'utf16le').toString('base64');
}
function ps(cmd, opts) {
  if (!isWin()) return '';
  opts = opts || {};
  try {
    return execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', psEncoded(cmd)],
      { encoding: 'utf8', windowsHide: opts.show ? false : true, timeout: opts.timeout || 60000 });
  } catch (e) {
    if (opts.quiet) return '';
    log('!! powershell: ' + (e && e.message));
    return '';
  }
}
/* 0.36.188: هل إحنا شغالين كمسؤول؟ (بدون PowerShell عشان أسرع) */
function isElevated() {
  if (!isWin()) return true;
  try {
    execFileSync('net', ['session'], { stdio: 'ignore', windowsHide: true, timeout: 8000 });
    return true;
  } catch (e) { return false; }
}
/* 0.36.188i: نرفع نفسنا بطلب موافقة إدارية. بترجّع {ok, code} — ok=false يعني الطلب اترفض
   أو ما اتفتحش، وساعتها بنكمّل بصلاحيات عادية بدل ما نقفل بصمت. */
function elevateSelf() {
  try {
    const exe = process.execPath;
    const args = process.argv.slice(1)
      .filter(a => a !== '--no-elevate')
      .filter(a => !/snapshot/i.test(a))
      .filter(a => !/^--apply-exe$/.test(a));
    if (!args.includes('--install')) args.unshift('--install');
    const q = v => "'" + String(v).replace(/'/g, "''") + "'";
    const list = args.map(q).join(',');
    const cmd = 'Start-Process -FilePath ' + q(exe) + (list ? ' -ArgumentList ' + list : '') +
      ' -Verb RunAs -Wait -PassThru | ForEach-Object { $_.ExitCode }';
    const out = ps(cmd, { quiet: true, timeout: 1800000 });
    const code = String(out || '').trim();
    if (!code) return { ok: false, code: '' };
    return { ok: true, code: code };
  } catch (e) { return { ok: false, code: '', err: String(e && e.message) }; }
}

/* نسخ ملف من لقطة الـEXE (أو من القرص لو شغالين من السورس) */
function copyOut(rel, dest) {
  const srcs = [path.join(SNAP, rel), path.join(process.pkg ? path.dirname(process.execPath) : SNAP, rel)];
  for (const s of srcs) {
    try {
      if (!fs.existsSync(s)) continue;
      const buf = fs.readFileSync(s);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, buf);
      return buf.length;
    } catch (_) { }
  }
  return 0;
}

/* 0.36.188h: تشغيل عملية مستقلة — من غير cmd ولا start ولا أي علامات تنصيص بنكتبها بإيدينا.
   detached + windowsHide:false = كونسول خاص بالعملية على ويندوز. */
function launchDetached(exe, args, cwd, opts) {
  const o = opts || {};
  const ch = spawn(exe, args || [], { cwd: cwd, detached: true, stdio: 'ignore', windowsHide: o.hidden === true });
  ch.on('error', e => { try { if (o.onError) o.onError(e); } catch (_) { } });
  ch.unref();
  return ch;
}

/* 0.36.188h: بناء ملف الاختصارات (VBScript) — دالة مستقلة عشان تتختبر */
function shortcutVbs(entries) {
  const vq = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
  const lines = [
    'Option Explicit',
    'Dim ws, fso',
    'Set ws = CreateObject("WScript.Shell")',
    'Set fso = CreateObject("Scripting.FileSystemObject")',
    'Sub Mk(p, t, w, a, i)',
    '  Dim s',
    '  Set s = ws.CreateShortcut(p)',
    '  s.TargetPath = t',
    '  If Len(w) > 0 Then s.WorkingDirectory = w',
    '  If Len(a) > 0 Then s.Arguments = a',
    '  If fso.FileExists(i) Then s.IconLocation = i',
    '  s.Description = "El Nahas Hospital"',
    '  s.Save',
    'End Sub'
  ];
  for (const e of entries) lines.push('Mk ' + [e.lnk, e.target, e.workDir, e.args, e.icon].map(vq).join(', '));
  return lines.join('\r\n');
}

function walk(dir, base, out) {
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    const r = base ? base + '/' + e.name : e.name;
    if (e.isDirectory()) walk(p, r, out); else out.push(r);
  }
  return out;
}

/* 0.36.188q: قبل ما ننسخ أي ملف — نقفل أي نسخة قديمة شغالة ونشيل أي تشغيل تلقائي قديم.
   ده اللي عمل «port 8080 busy - trying 8081»: نسخة قديمة كانت واخدة البورت، والجديدة اتزحلقت.
   كمان الملف المقفول (EXE شغال) مش بيتنسخ فوقه — فالتنضيف لازم يبقى الأول. */
function stopOldCopies() {
  const res = { killed: [], tasks: [], startups: [], services: [], serviceDel: [], portKill: [], notes: [] };
  if (!isWin()) return res;
  /* 0.36.188r: خدمة ويندوز قديمة — لازم تتشال قبل أي نسخ ملفات.
     الـtaskkill لوحده مش كفاية: الـSCM بيرجّع الخدمة تقوم تاني بعد ثانية، فالبورت بيفضل محجوز
     والملف ElNahas-Server.exe بيفضل مفتوح فمينفعش يتكتب فوقه. */
  try {
    const out = ps([
      "$ErrorActionPreference='SilentlyContinue'",
      "$svc = Get-CimInstance Win32_Service | Where-Object { ($_.Name + ' ' + $_.DisplayName + ' ' + $_.PathName) -match 'nahhas' }",
      "foreach ($s in $svc) {",
      "  Write-Output ('SVC ' + $s.Name + ' | ' + $s.State + ' | ' + $s.PathName)",
      "  Stop-Service -Name $s.Name -Force -ErrorAction SilentlyContinue",
      "  $r = & sc.exe delete $s.Name 2>&1",
      "  Write-Output ('DEL ' + $s.Name + ' -> ' + ($r -join ' '))",
      "}",
      "if (-not $svc) { Write-Output 'SVC none' }"
    ].join('; '), { quiet: true, timeout: 90000 });
    for (const line of String(out || '').split(/\r?\n/)) {
      const t = line.trim();
      if (!t) continue;
      if (t.startsWith('SVC ') && t !== 'SVC none') { res.services.push(t.slice(4)); }
      else if (t.startsWith('DEL ')) { res.serviceDel.push(t.slice(4)); }
    }
  } catch (e) { res.notes.push('service cleanup: ' + String((e && e.message) || e).slice(0, 80)); }

  /* Kill ONLY verified own processes: image name alone (Server2.exe!) or merely
     owning the port is not proof — another hospital system must never be killed.
     Verified = our distinctive exe names, or a path under an ElNahas/nahhas folder. */
  const selfPid = process.pid;
  try {
    const outK = ps([
      "$ErrorActionPreference='SilentlyContinue'",
      "$names = @('ElNahas-Server','ElNahas-Server2','ElNahas-Server3','ElNahas','Server2')",
      "foreach ($p in (Get-Process | Where-Object { $names -contains $_.ProcessName })) {",
      "  $path = ''; try { $path = $p.Path } catch {}",
      "  $own = ($p.ProcessName -like 'ElNahas*') -or ($path -match '(?i)elnahas|nahhas')",
      "  if ($own -and $p.Id -ne " + selfPid + ") { Write-Output ('KILL ' + $p.Id + ' | ' + $p.ProcessName + ' | ' + $path); Stop-Process -Id $p.Id -Force }",
      "  elseif ($p.Id -ne " + selfPid + ") { Write-Output ('SKIP ' + $p.Id + ' | ' + $p.ProcessName + ' | ' + $path) }",
      "}"
    ].join('; '), { quiet: true, timeout: 60000 });
    for (const line of String(outK || '').split(/\r?\n/)) {
      const t = line.trim();
      if (t.startsWith('KILL ')) res.killed.push(t.slice(5));
      else if (t.startsWith('SKIP ')) res.notes.push('not killed (unverified): ' + t.slice(5));
    }
  } catch (e) { res.notes.push('verified kill: ' + String((e && e.message) || e).slice(0, 80)); }
  /* Port owner: kill only if verified ours (name/path), otherwise report and stop. */
  try {
    const out2 = ps([
      "$ErrorActionPreference='SilentlyContinue'",
      "$c = Get-NetTCPConnection -LocalPort " + PORT + " -State Listen",
      "foreach ($x in $c) { $p = Get-Process -Id $x.OwningProcess; $path=''; try { $path=$p.Path } catch {}; " +
      "$own = ($p.ProcessName -like 'ElNahas*') -or ($path -match '(?i)elnahas|nahhas'); " +
      "if ($own -and $p.Id -ne " + selfPid + ") { Write-Output ('PORT ' + $x.OwningProcess + ' | ' + $p.ProcessName + ' | ' + $path); Stop-Process -Id $x.OwningProcess -Force } " +
      "else { Write-Output ('PORTOTHER ' + $x.OwningProcess + ' | ' + $p.ProcessName + ' | ' + $path) } }",
      "if (-not $c) { Write-Output 'PORT none' }"
    ].join('; '), { quiet: true, timeout: 60000 });
    for (const line of String(out2 || '').split(/\r?\n/)) {
      const t = line.trim();
      if (t.startsWith('PORT ') && t !== 'PORT none') res.portKill.push(t.slice(5));
      else if (t.startsWith('PORTOTHER ')) res.notes.push('port held by another program (not killed): ' + t.slice(10));
    }
  } catch (e) { res.notes.push('port owner: ' + String((e && e.message) || e).slice(0, 80)); }

  /* مهام تشغيل تلقائي قديمة (أسماء من النسخ اللي فاتت) */
  for (const t of ['ElNahasServer', 'ElNahasServer2', 'ElNahas', 'ElNahasServerTask']) {
    try { execFileSync('schtasks', ['/End', '/TN', t], { windowsHide: true, timeout: 15000, stdio: 'ignore' }); } catch (_) { }
    try { execFileSync('schtasks', ['/Delete', '/TN', t, '/F'], { windowsHide: true, timeout: 15000, stdio: 'ignore' }); res.tasks.push(t); } catch (_) { }
  }
  /* اختصارات Startup قديمة (Server2 / ElNahas) */
  const dirs = [];
  try { if (process.env.APPDATA) dirs.push(path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup')); } catch (_) { }
  try { if (process.env.ProgramData) dirs.push(path.join(process.env.ProgramData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup')); } catch (_) { }
  for (const d of dirs) {
    let ents = [];
    try { ents = fs.readdirSync(d); } catch (_) { continue; }
    for (const f of ents) {
      if (!/\.lnk$/i.test(f)) continue;
      if (!/(elnahas|server2|النباس|النحاس)/i.test(f)) continue;
      try { fs.rmSync(path.join(d, f), { force: true }); res.startups.push(f); } catch (_) { }
    }
  }
  return res;
}
/* حالة البورت: فاضي / بتاعنا / بتاع برنامج تاني */
function probePort(port) {
  return new Promise(resolve => {
    let done = false;
    const fin = v => { if (!done) { done = true; resolve(v); } };
    try {
      const req = require('http').get({ host: '127.0.0.1', port: port, path: '/api/hello', timeout: 1000 }, r => {
        let b = ''; r.setEncoding('utf8');
        r.on('data', d => { b += d; if (b.length > 4000) req.destroy(); });
        r.on('end', () => { let ours = false; try { const j = JSON.parse(b); ours = !!(j && j.app === 'nahhas-server'); } catch (_) { } fin(ours ? 'ours' : 'other'); });
      });
      req.on('timeout', () => { req.destroy(); fin('other'); });
      req.on('error', e => fin(e && e.code === 'ECONNREFUSED' ? 'free' : 'other'));
    } catch (_) { fin('other'); }
  });
}

async function runInstall() {
  const doExcl = process.argv.includes('--exclude');
  const clientUrl = argVal('client', '');
  const APPNAME = String(argVal('appname', 'برنامج المستشفى')).trim().slice(0, 60) || 'برنامج المستشفى';
  logReset();
  log('=== El Nahas Hospital — setup ===');
  log('سجل التثبيت: ' + LOGFILE);
  /* 0.36.188: التثبيت محتاج صلاحيات إدارية (اختصارات · تشغيل تلقائي · فايروول · Defender) */
  const elevated = isElevated();
  if (isWin() && !elevated && !process.argv.includes('--no-elevate')) {
    log('');
    log('التثبيت محتاج موافقة إدارية (عشان الاختصارات والتشغيل التلقائي والفايروول).');
    log('الويندوز هيسألك دلوقتي «هل تسمح للتطبيق ده يعمل تغييرات؟» — اضغط «نعم».');
    log('لو رفضت، التثبيت هيكمل بس من غير تشغيل تلقائي ومن غير فتح البورت للأجهزة التانية.');
    const relaunched = elevateSelf();
    if (relaunched.ok) {
      log('');
      log('التثبيت اتنفذ في النافذة الإدارية (كود الخروج ' + relaunched.code + ').');
      log('سجل التثبيت: ' + LOGFILE);
      return 0;
    }
    log('');
    log('!! التثبيت ما اتنفذش بصلاحيات إدارية (الطلب اترفض أو ما ظهرش).');
    log('   هكمّل دلوقتي بصلاحيات عادية: الملفات والسيرفر هيتظبطوا،');
    log('   بس الاختصارات والتشغيل التلقائي وفايروول الشبكة ممكن ما يشتغلوش.');
    log('   لو عايزهم: اقفل البرنامج، وافتح الملف بزر اليمين ← «تشغيل كمسؤول».');
  }
  if (isWin() && elevated) log('الصلاحيات: مسؤول ✓');
  /* 0) تنضيف: أي نسخة قديمة شغالة أو تشغيل تلقائي قديم — قبل أي نسخ ملفات */
  if (isWin()) {
    log('بشوف فيه نسخة قديمة شغالة...');
    const cl = stopOldCopies();
    if (cl.services.length) log('لقيت خدمة ويندوز قديمة: ' + cl.services.join(' · '));
    if (cl.serviceDel.length) log('اتشالت الخدمة القديمة: ' + cl.serviceDel.join(' · '));
    if (cl.killed.length) log('اتقفلت نسخ شغالة: ' + cl.killed.join(' · '));
    if (cl.portKill.length) log('اتقفل اللي كان واخد البورت: ' + cl.portKill.join(' · '));
    if (cl.tasks.length) log('اتشالت مهام تشغيل تلقائي قديمة: ' + cl.tasks.join(' · '));
    if (cl.startups.length) log('اتشالت اختصارات Startup قديمة: ' + cl.startups.join(' · '));
    for (const n of cl.notes) log('ملاحظة: ' + n);
    await new Promise(r => setTimeout(r, 700));
    const st = await probePort(PORT);
    if (st === 'free') log('البورت ' + PORT + ' فاضي ✓');
    else if (st === 'ours') log('لسه فيه نسخة من البرنامج على ' + PORT + ' — هحاول أقفلها تاني.');
    else {
      log('!! البورت ' + PORT + ' مشغول ببرنامج تاني (مش برنامج المستشفى).');
      log('   البرنامج مش بيشتغل على بورت تاني — اقفل البرنامج اللي واخد ' + PORT + ' الأول.');
    }
  }
  let TARGET = argVal('dir', '');
  if (!TARGET) {
    log('مجلد التثبيت الافتراضي: ' + TARGET_DEF);
    if (process.stdin && process.stdin.isTTY && !process.argv.includes('--silent')) {
      const a = await ask('اكتب مجلد التثبيت (Enter = الافتراضي)', TARGET_DEF);
      TARGET = a || TARGET_DEF;
    } else { TARGET = TARGET_DEF; }
  }
  const chk = validateDir(TARGET);
  if (!chk.ok) {
    log('');
    log('!! ' + chk.why);
    log('   ' + chk.hint);
    const alt = suggestLocal(TARGET);
    log('   المسار المقترح: ' + alt);
    if (process.stdin && process.stdin.isTTY && !process.argv.includes('--silent')) {
      const a2 = await ask('اكتب مسار محلي تاني (Enter = ' + alt + ')', alt);
      const chk2 = validateDir(a2 || alt);
      if (!chk2.ok) { log('!! ' + chk2.why + ' ' + chk2.hint); return await finishFail(2, chk2.why + ' ' + chk2.hint); }
      TARGET = chk2.dir;
    } else { return await finishFail(2, chk.why + ' ' + chk.hint); }
  } else { TARGET = chk.dir; }
  log('target: ' + TARGET);
  log('هيثبت في: ' + TARGET);
  log('الخطوات: نسخ الملفات → اختصارات → تشغيل تلقائي → تشغيل البرنامج. خد دقيقة تقريبًا.');

  /* 1) الملفات */
  fs.mkdirSync(path.join(TARGET, 'data'), { recursive: true });
  let n = 0;
  const pubFiles = walk(path.join(SNAP, 'public'), 'public', []);
  for (const rel of pubFiles) { if (copyOut(rel, path.join(TARGET, rel))) n++; }
  ['package.json', 'product.json', 'README-AR.txt'].forEach(f => { if (copyOut(f, path.join(TARGET, f))) n++; });
  /* 0.36.182: أيقونة النحاس (NH) — .ico متعدد المقاسات + أداة تثبيتها على الملف التنفيذي */
  const iconDst = path.join(TARGET, 'icon.ico');
  if (copyOut('icon.ico', iconDst)) n++;
  const rceDst = path.join(TARGET, 'rcedit.exe');
  if (copyOut('rcedit.exe', rceDst)) n++;
  /* 0.36.182: عميل ويندوز (WebView2) — نافذة البرنامج بدون متصفح */
  const clientDir = path.join(TARGET, 'client');
  const clientFiles = walk(path.join(SNAP, 'client'), 'client', []);
  for (const rel of clientFiles) { if (copyOut(rel, path.join(TARGET, rel))) n++; }
  const clientExe = path.join(clientDir, 'ElNahas.exe');
  log('client files: ' + clientFiles.length);
  try {
    fs.writeFileSync(path.join(clientDir, 'server-url.txt'), (clientUrl || ('http://localhost:' + PORT + '/')), 'utf8');
    fs.writeFileSync(path.join(clientDir, 'app-name.txt'), APPNAME, 'utf8');
    fs.writeFileSync(path.join(TARGET, 'app-name.txt'), APPNAME, 'utf8');
  } catch (_) { }
  ['دليل-تثبيت-السيرفر.pdf', 'اهم-20-خطوة-يومية.pdf'].forEach(f => { if (copyOut('docs/' + f, path.join(TARGET, f))) n++; });
  /* 0.36.188: أدوات التشخيص — start.cmd بيفضل مفتوح ويعرض آخر ٢٠ سطر لو السيرفر وقع */
  ['start.cmd', 'diagnose.cmd', 'check.cmd', 'network-setup.cmd', 'rollback.cmd'].forEach(f => { if (copyOut(f, path.join(TARGET, f))) n++; });
  log('files copied: ' + n);

  /* 2) نسخة السيرفر نفسها */
  const self = process.execPath;
  const srvExe = path.join(TARGET, isWin() ? 'ElNahas-Server.exe' : 'ElNahas-Server');
  /* 0.36.188b: نسخة موثّقة. ممنوع أي أداة تعدّل الـEXE بعد النسخ (rcedit/UPX/توقيع):
     دي بتعيد كتابة PE وتقص الـsnapshot الملزوق في آخر الملف، فيطلع «pkg: Error reading from file». */
  try {
    if (process.pkg && path.resolve(self).toLowerCase() !== path.resolve(srvExe).toLowerCase()) {
      const want = fs.statSync(self).size;
      let got = -1;
      for (let attempt = 1; attempt <= 4; attempt++) {
        try {
          fs.copyFileSync(self, srvExe);
          got = fs.existsSync(srvExe) ? fs.statSync(srvExe).size : -1;
          if (got === want) { log('server copied: ' + srvExe + ' (' + got + ' bytes)'); break; }
          log('!! server copy size mismatch ' + got + '/' + want + ' (attempt ' + attempt + ')');
        } catch (e) { log('!! copy attempt ' + attempt + ' failed: ' + (e && e.message)); }
        /* 0.36.188r: الملف مقفول = نسخة/خدمة قديمة لسه شغالة. ننضّف تاني وبعدين نعيد المحاولة. */
        try { const again = stopOldCopies(); if (again.serviceDel.length || again.portKill.length) log('تنضيف تاني قبل إعادة النسخ: ' + again.serviceDel.concat(again.portKill).join(' · ')); } catch (_) { }
        await new Promise(r => setTimeout(r, 1200));
        try { fs.rmSync(srvExe, { force: true }); } catch (_) { }
      }
      if (got !== want) {
        log('!! SERVER EXE INCOMPLETE: ' + got + ' of ' + want + ' bytes — التثبيت مش سليم');
        log('');
        log('  الملف الجديد مش اتنسخ كامل، غالبًا لأن نسخة قديمة من البرنامج أو خدمة ويندوز كانت شغالة ومانعة الكتابة فوقه.');
        log('  اقفل أي نسخة قديمة (أو شيل الخدمة القديمة) وشغّل ملف التثبيت تاني — التثبيت مش هيعتبر نفسه ناجح غلط.');
        return await finishFail(4, 'ملف السيرفر ما اتنسخش كامل (' + got + ' من ' + want + ' بايت) — غالبًا نسخة أو خدمة قديمة شغالة');
      }
      log('server exe verified: ' + got + ' bytes');
    }
  } catch (e) { log('!! could not copy server exe: ' + e.message); }

  /* 3) اختصارات + تشغيل تلقائي + استثناءات (ويندوز بس) */
  if (isWin()) {
    /* 0.36.188h: أسماء إنجليزي على القرص (عربي في العنوان جوه البرنامج بس).
       الاختصارات بتتعمل بـVBScript (cscript) مكتوب UTF-16LE — من غير PowerShell -Command. */
    const SHORT = 'ElNahas';                       /* مجلد قائمة ابدأ */
    const LNK_APP = 'ElNahas Hospital.lnk';        /* يفتح نافذة البرنامج */
    const LNK_SRV = 'ElNahas Server.lnk';          /* يفتح نافذة السيرفر */
    const smRoot = path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs');
    const smDir = path.join(smRoot, SHORT);
    let smOk = true;
    try { fs.mkdirSync(smDir, { recursive: true }); } catch (e) { smOk = false; log('تعذّر عمل مجلد قائمة ابدأ: ' + (e && e.message)); }
    const desk = path.join(process.env.USERPROFILE || '', 'Desktop', LNK_APP);
    const smLnk = path.join(smDir, LNK_APP);
    const smSrv = path.join(smDir, LNK_SRV);
    const useClient = fs.existsSync(clientExe);
    const target = useClient ? clientExe : srvExe;
    const workDir = useClient ? clientDir : TARGET;
    const argLine = useClient ? '' : '--open';
    const icon = path.join(TARGET, 'icon.ico');

    const vbs = shortcutVbs([
      { lnk: desk, target: target, workDir: workDir, args: argLine, icon: icon },
      { lnk: smLnk, target: target, workDir: workDir, args: argLine, icon: icon },
      { lnk: smSrv, target: srvExe, workDir: TARGET, args: '--no-open --service', icon: icon }
    ]);
    let shortErr = '';
    const vbsFile = path.join(DATA, 'mk-shortcuts.vbs');
    try {
      fs.mkdirSync(DATA, { recursive: true });
      fs.writeFileSync(vbsFile, '\ufeff' + vbs, 'utf16le');
      execFileSync('cscript', ['//nologo', vbsFile], { windowsHide: true, timeout: 60000 });
    } catch (e) {
      shortErr = String((e && (e.message || e.code)) || '').slice(0, 200);
      log('shortcut FAILED: ' + shortErr);
    }
    const haveDesk = fs.existsSync(desk), haveSm = fs.existsSync(smLnk);
    if (haveDesk) log('shortcut ok: ' + desk); else log('shortcut FAILED: ' + desk + ' — ' + (shortErr || 'مش معروف'));
    if (haveSm) log('shortcut ok: ' + smLnk); else log('shortcut FAILED: ' + smLnk + ' — ' + (shortErr || 'مش معروف'));
    if (fs.existsSync(smSrv)) log('shortcut ok: ' + smSrv); else log('shortcut FAILED: ' + smSrv + ' — ' + (shortErr || 'مش معروف'));
    if (!haveDesk && !haveSm) {
      log('');
      log('  ملاحظة: الاختصارات ما اتعملتش، بس البرنامج شغال عادي.');
      log('  تفتحه من هنا: ' + (useClient ? clientExe : srvExe));
      log('');
    }
    try {
      execFileSync('schtasks', ['/End', '/TN', 'ElNahasServer'], { windowsHide: true, timeout: 20000 });
    } catch (_) { }
    try {
      execFileSync('schtasks', ['/Delete', '/TN', 'ElNahasServer', '/F'], { windowsHide: true, timeout: 20000 });
    } catch (_) { }
    /* 0.36.188p: مهمة مخفية (wscript + run-hidden.vbs) بحساب SYSTEM وBootTrigger + إعادة تشغيل تلقائي عند الفشل.
       بنكتب run-hidden.vbs جنب السيرفر، والمهمة بتشغّله — يعني مفيش أي نافذة كونسول. */
    const winTask = require('./wintask.js');
    let taskOk = false, taskWhy = '';
    try {
      /* Direct exe action: RestartOnFailure supervises the server itself. */
      const xmlFile = winTask.writeTaskXml(path.join(DATA, 'task.xml'),
        { exe: srvExe, args: '--no-open --service --port=' + PORT, workDir: TARGET });
      try { execFileSync('schtasks', ['/End', '/TN', winTask.TASK], { windowsHide: true, timeout: 20000 }); } catch (_) { }
      try { execFileSync('schtasks', ['/Delete', '/TN', winTask.TASK, '/F'], { windowsHide: true, timeout: 20000 }); } catch (_) { }
      execFileSync('schtasks', ['/Create', '/TN', winTask.TASK, '/XML', xmlFile, '/F'], { windowsHide: true, timeout: 30000 });
    } catch (e) {
      taskWhy = String((e && (e.stderr || e.message)) || '').replace(/\s+/g, ' ').slice(0, 160);
    }
    try {
      const q = execFileSync('schtasks', ['/Query', '/TN', winTask.TASK, '/XML'], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
      const hasExe = /ElNahas-Server\.exe/i.test(q);
      const hasTrigger = /<BootTrigger[\s>]/i.test(q); /* Boot بس: Logon ما بيقومش من غير دخول */
      const hasRestart = /RestartOnFailure/i.test(q);
      if (hasExe && hasTrigger) { taskOk = true; if (!hasRestart) log('ملاحظة: إعادة التشغيل التلقائي مش متسجلة في المهمة'); }
      else taskWhy = hasExe ? 'المهمة مفيهاش تشغيل مع إقلاع الجهاز (BootTrigger)' : 'المهمة مش بتشغّل ملف السيرفر';
    } catch (e) {
      if (!taskWhy) taskWhy = 'المهمة مش موجودة بعد الإنشاء (صلاحيات)';
    }
    if (taskOk) log('task ok: ' + winTask.TASK + ' — مخفي + SYSTEM + يقوم مع إقلاع الجهاز من غير دخول + يرجع لوحده لو وقع');
    else log('task FAILED: ' + (taskWhy || 'مش معروف'));

    /* مفيش بديل Startup: الاختصار بيشتغل عند تسجيل الدخول بس، فمش تشغيل تلقائي حقيقي
       بعد ريستارت/رجوع كهربا من غير دخول. لو المهمة فشلت نقولها صريحة. */
    if (!taskOk) log('التشغيل التلقائي مش مفعّل — فعّله من إعدادات البرنامج بصلاحية مسؤول، والسيرفر هيقوم مع إقلاع الجهاز من غير تسجيل دخول.');

    /* ACL hardening (elevated installs): only SYSTEM/Admins may WRITE the install
       dir — a standard user (or malware running as one) cannot replace the exe or
       read the database. Users keep read/execute so the client still opens. */
    if (elevated) {
      try {
        execFileSync('icacls', [TARGET, '/inheritance:r',
          '/grant:r', 'SYSTEM:(OI)(CI)F', 'Administrators:(OI)(CI)F', 'Users:(OI)(CI)RX'],
          { windowsHide: true, timeout: 60000, stdio: 'ignore' });
        log('ACL: install dir write = SYSTEM/Admins only');
      } catch (e) { log('!! ACL hardening failed: ' + String((e && e.message) || e).slice(0, 120)); }
    }
    if (doExcl) {
      ps('Add-MpPreference -ExclusionPath ' + psQuote(TARGET));
      /* Firewall: Private profile ONLY (hospital LAN), single fixed port.
         An existing Any-profile rule is tightened to Private. */
      ps("if (Get-NetFirewallRule -DisplayName 'El-Nahas-Server' -ErrorAction SilentlyContinue) { " +
         "Set-NetFirewallRule -DisplayName 'El-Nahas-Server' -Profile Private } else { " +
         "New-NetFirewallRule -DisplayName 'El-Nahas-Server' -Direction Inbound -Action Allow -Protocol TCP -LocalPort '8080-8099' -Profile Private | Out-Null }");
      log('exclusions: Defender folder + firewall TCP 8080-8099 (Private profile)');
    }
  } else {
    log('(non-Windows: shortcuts/task/firewall skipped)');
  }

  /* 4) تشغيل السيرفر والانتظار لحد ما يرد فعلًا — البورت ممكن يتغير لو 8080 مشغول */
  log('');
  log('--- تشغيل السيرفر ---');
  let url = clientUrl || ('http://localhost:' + PORT + '/');
  if (!clientUrl) {
    try {
      if (fs.existsSync(srvExe)) {
        if (isWin()) {
          /* 0.36.188g: من غير cmd/start خالص — أي تمرير لعلامات تنصيص جوّه start
             كان بيتفسّر غلط ويطلع «Windows cannot find 'Server\'». detached+windowsHide:false
             بيدي العملية كونسول خاص بيها فيها بانر السيرفر وأي خطأ. */
          launchDetached(srvExe, ['--no-open', '--service'], TARGET, { hidden: true, onError: e => log('تعذّر تشغيل السيرفر: ' + (e && e.message)) });
          log('السيرفر بدأ مخفي — بستنى يرد… (أي خطأ بيتكتب في data\\log.txt)');
        } else {
          const child = spawn(srvExe, ['--no-open', '--service'], { detached: true, stdio: 'ignore', cwd: TARGET, windowsHide: true });
          child.on('error', e => log('!! could not start server: ' + (e && e.message)));
          child.unref();
          log('السيرفر بدأ — بستنى يرد…');
        }
      } else {
        log('(dev mode: no server exe to start — running from source)');
      }
    } catch (e) { log('!! could not start server: ' + e.message); }
  } else {
    log('client mode — server address: ' + clientUrl);
    try { fs.writeFileSync(path.join(TARGET, 'server-url.txt'), clientUrl, 'utf8'); } catch (_) { }
  }
  /* 0.36.188: بنسأل كل بورت في المدى — أول واحد بيرد بـ/api/hello هو السيرفر بتاعنا */
  if (!clientUrl) {
    const found = await waitServer(PORT, 8099, 30000);
    if (found) {
      url = 'http://localhost:' + found.port + '/';
      log('السيرفر رد على البورت ' + found.port);
      if (found.port !== PORT) log('!! البورت ' + PORT + ' مشغول ببرنامج تاني — البرنامج شغال على ' + found.port);
      try { fs.writeFileSync(path.join(TARGET, 'server-url.txt'), url, 'utf8'); } catch (_) { }
      try { fs.mkdirSync(clientDir, { recursive: true }); fs.writeFileSync(path.join(clientDir, 'server-url.txt'), url, 'utf8'); } catch (_) { }
      try { fs.writeFileSync(path.join(TARGET, 'data', 'server-url.json'), JSON.stringify({ port: found.port, url: url, at: new Date().toISOString() }, null, 2), 'utf8'); } catch (_) { }
    } else {
      log('');
      log('!! السيرفر مافتحش على البورت ' + PORT);
      try {
        const lf = path.join(TARGET, 'data', 'log.txt');
        if (fs.existsSync(lf)) {
          const lines = fs.readFileSync(lf, 'utf8').split(/\r?\n/).filter(Boolean).slice(-20);
          if (lines.length) { log('--- آخر ٢٠ سطر من سجل السيرفر ---'); lines.forEach(l => log('   ' + l)); }
        } else { log('   (مفيش سجل للسيرفر — يعني ماقدرش يبدأ أصلًا)'); }
      } catch (e) { }
      log('');
      log('شوف نافذة «El-Nahas Server» اللي فتحت — لو فيها رسالة حمرا، صوّرها وابعتها.');
      log('أو شغّله بإيدك من: ' + srvExe);
      return await finishFail(3, 'السيرفر ما ردّش على البورت ' + PORT + ' — الملفات اتنسخت، بس البرنامج مش شغال');
    }
  }
  log('فتح البرنامج على: ' + url);
  /* 0.36.188: نفتح العميل (نافذة البرنامج) — والمتصفح بديل بس لو العميل مش موجود */
  let opened = false;
  if (isWin()) {
    try {
      if (fs.existsSync(clientExe)) {
        launchDetached(clientExe, ['--url=' + url], clientDir, { hidden: false, onError: e => log('تعذّر فتح نافذة البرنامج: ' + (e && e.message)) });
        opened = true;
        log('البرنامج اتفتح في نافذته (ElNahas.exe)');
      }
    } catch (e) { log('!! client open failed: ' + (e && e.message)); }
    if (!opened) {
      /* 0.36.188h: من غير cmd/start — rundll32 بيفتح العنوان في المتصفح الافتراضي مباشرة */
      try { execFileSync('rundll32', ['url.dll,FileProtocolHandler', url], { windowsHide: true, timeout: 20000 }); opened = true; log('البرنامج اتفتح في المتصفح (العميل مش موجود)'); } catch (_) { }
    }
  }
  log('');
  log('================= تم التثبيت =================');
  log('البرنامج: ' + (fs.existsSync(clientExe) ? clientExe : srvExe));
  log('الاختصار: ElNahas Hospital على الديسكتوب');
  log('العنوان: ' + url);
  log('سجل التثبيت: ' + LOGFILE);
  log('==============================================');
  await holdWindow();
  return 0;
}

/* 0.36.188: بنستنى السيرفر يرد على /api/hello في أي بورت من المدى */
function probeHello(port) {
  return new Promise(resolve => {
    try {
      const req = require('http').get({ host: '127.0.0.1', port: port, path: '/api/hello', timeout: 1200 }, res => {
        let b = ''; res.setEncoding('utf8');
        res.on('data', d => { b += d; if (b.length > 4000) req.destroy(); });
        res.on('end', () => { try { const j = JSON.parse(b); resolve(!!(j && (j.app === 'nahhas-server' || j.product === 'nahhas' || (j.ok && j.ver)))); } catch (e) { resolve(false); } });
      });
      req.on('timeout', () => { req.destroy(); resolve(false); });
      req.on('error', () => resolve(false));
    } catch (e) { resolve(false); }
  });
}
async function waitServer(from, to, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    for (let p = from; p <= to; p++) if (await probeHello(p)) return { port: p };
    await new Promise(r => setTimeout(r, 700));
  }
  return null;
}

module.exports = { runInstall, launchDetached, shortcutVbs, validateDir, suggestLocal, probeHello, waitServer, psEncoded, psQuote, isElevated, elevateSelf };
