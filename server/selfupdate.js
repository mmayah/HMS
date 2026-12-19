'use strict';
/* selfupdate.js — تبديل ملف الـEXE نفسه (للنسخة المحزومة pkg)
   بيتشغّل من نفس الملف التنفيذي بعلامة --apply-exe، بعد ما البرنامج القديم يقفل:
     --apply-exe <PID القديم> <مسار الملف الجديد> <البورت> <ملف السجل> <من نسخة> <إلى نسخة>
   الخطوات: نستنى القديم يخرج → ننسخ الجديد جنبه → نغيّر اسم القديم (.old) → نغيّر اسم الجديد
   لمكان القديم → نحرّك public/ القديمة جانبًا (عشان الجديد يستخدم اللي جواه) → نشغّل الجديد.
   لو أي خطوة فشلت: نرجّع القديم ونشغّله تاني. */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const NO_SPAWN = process.env.NH_NO_SPAWN === '1';   /* للاختبار بس: من غير ما يشغّل النسخة الجديدة */

function alive(pid) { if (!pid || pid <= 0) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }

module.exports.run = async function (argv) {
  const i = argv.indexOf('--apply-exe');
  const PID = +argv[i + 1] || 0;
  const NEWEXE = argv[i + 2];
  const PORT = +argv[i + 3] || 8080;
  const LOGF = argv[i + 4];
  const FROM = argv[i + 5] || '?';
  const TO = argv[i + 6] || '?';
  /* NH_SELF_DIR/NH_SELF_EXE للاختبار المحلي بس — في التشغيل الحقيقي بياخدهم من الملف نفسه */
  const ROOT = process.env.NH_SELF_DIR || path.dirname(process.execPath);
  const CUR = process.env.NH_SELF_EXE || process.execPath;
  const log = m => { try { fs.appendFileSync(LOGF, '[' + new Date().toISOString() + '] ' + m + '\n'); } catch (_) { } };

  const writeResult = o => {
    try {
      const d = path.join(ROOT, 'data', 'update');
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, 'last-result.json'), JSON.stringify(o, null, 2), 'utf8');
    } catch (_) { }
  };

  log('self-update start ' + FROM + ' -> ' + TO + ' exe=' + CUR + ' new=' + NEWEXE);

  /* 1) استنى البرنامج القديم يخرج */
  for (let k = 0; k < 30 && alive(PID); k++) await sleep(500);
  if (alive(PID)) { try { process.kill(PID); } catch (_) { } for (let k = 0; k < 12 && alive(PID); k++) await sleep(500); }
  await sleep(1500);

  const staged = path.join(ROOT, '.update-new.exe');
  const oldName = path.join(ROOT, '.update-old-' + Date.now() + '.exe');
  try {
    if (!fs.existsSync(NEWEXE)) throw new Error('الملف الجديد مش موجود: ' + NEWEXE);
    const want = fs.statSync(NEWEXE).size;
    fs.copyFileSync(NEWEXE, staged);
    if (fs.statSync(staged).size !== want) throw new Error('نسخة الملف الجديد ناقصة');
    log('new exe staged: ' + want + ' bytes');

    fs.renameSync(CUR, oldName);
    log('old exe renamed: ' + oldName);
    try { fs.renameSync(staged, CUR); }
    catch (e) { fs.renameSync(oldName, CUR); throw e; }
    log('new exe in place: ' + CUR);

    /* الواجهة القديمة على القرص هتحجب اللي جوّه الـEXE الجديد — نحرّكها جانبًا */
    /* package.json قديم على القرص هيحجب رقم النسخة اللي جوّه الـEXE الجديد — نحرّكه جانبًا */
    const pkgOld = path.join(ROOT, 'package.json');
    if (fs.existsSync(pkgOld)) {
      try { fs.renameSync(pkgOld, path.join(ROOT, 'package.old-' + Date.now() + '.json')); log('old package.json moved aside'); } catch (e) { log('package.json move failed: ' + e.message); }
    }
    const pub = path.join(ROOT, 'public');
    if (fs.existsSync(pub)) {
      try { fs.renameSync(pub, path.join(ROOT, 'public.old-' + Date.now())); log('old public/ moved aside'); } catch (e) { log('public move failed: ' + e.message); }
    }

    let newPid = 0;
    if (!NO_SPAWN) {
      const ch = spawn(CUR, ['--port=' + PORT], { cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true });
      ch.on('error', e => log('spawn new exe failed: ' + e.message));
      ch.unref();
      newPid = ch.pid;
      log('new version started pid ' + newPid);
    } else { log('NO_SPAWN: skipped starting the new exe'); }
    writeResult({ ok: true, from: FROM, to: TO, at: new Date().toISOString(), mode: 'exe', pid: newPid });

    await sleep(NO_SPAWN ? 200 : 12000);
    try { fs.unlinkSync(oldName); log('old exe deleted'); } catch (e) { log('old exe delete later: ' + e.message); }
    try { fs.unlinkSync(NEWEXE); } catch (_) { }
    return 0;
  } catch (e) {
    log('!! self-update failed: ' + (e && e.message));
    /* رجوع: لو الاسم القديم اتحرك نرجّعه */
    try { if (!fs.existsSync(CUR) && fs.existsSync(oldName)) fs.renameSync(oldName, CUR); } catch (_) { }
    try { fs.rmSync(staged, { force: true }); } catch (_) { }
    writeResult({ ok: false, from: FROM, to: TO, at: new Date().toISOString(), mode: 'exe', error: String(e && e.message) });
    if (!NO_SPAWN) {
      try {
        const ch = spawn(CUR, ['--port=' + PORT], { cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true });
        ch.on('error', e => log('spawn old exe failed: ' + e.message));
        ch.unref();
      } catch (_) { }
    }
    return 1;
  }
};
