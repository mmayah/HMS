'use strict';
/* rollback.js — مساعد «الرجوع للنسخة السابقة»
   بيستنى البرنامج يقفل، بياخد نسخة أمان من البيانات الحالية (مش بيتمسح حاجة)،
   بيرجّع قاعدة البيانات اللي كانت قبل التحديث، بيرجّع ملفات البرنامج القديمة،
   وبعدين بيفتح البرنامج تاني على نفس البورت. */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

/* كل حاجة بتيجي في ملف JSON واحد — مفيش ترتيب أرقام يتلخبط */
const JOBF = process.argv[2] || '';
const JOB = JSON.parse(fs.readFileSync(JOBF, 'utf8'));
const PID = +JOB.pid || 0;
const ROOT = JOB.root;
const DATA = JOB.data;
const PROGBK = JOB.progBk;
const DATABK = JOB.dataBk;
const PORT = +JOB.port || 8080;
const LOGF = JOB.log || '';
const FROM = JOB.from || '?';
const TO = JOB.to || '?';

const SKIP = ['data', 'node.exe', 'node.exe.xz', 'node.7z', 'dist', 'backups', 'update'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
function log(msg) { try { fs.appendFileSync(LOGF, '[' + new Date().toISOString() + '] ' + msg + '\n'); } catch (_) {} }
function alive(pid) { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }

function copyTree(src, dst, skip) {
  skip = skip || [];
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (skip.includes(e.name)) continue;
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) copyTree(s, d, skip);
    else if (e.isFile()) fs.copyFileSync(s, d);
  }
}

function startServer() {
  const ch = spawn(process.execPath, ['server.js', '--port=' + PORT], { cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true });
  ch.unref();
  log('server started pid ' + ch.pid + ' port ' + PORT);
  return ch.pid;
}

/* قاعدة البيانات بس هي اللي بترجع — أي ملف تاني في data بيفضل زي ما هو */
/* اسم قاعدة البيانات بييجي من product.json (dbFile) — كل منتج ليه اسمه،
   ولو مش مكتوب بنرجع لاسم المنتج نفسه عشان منرجّعش ملف غلط. */
const DBFILE = (function () {
  try {
    const p = JSON.parse(fs.readFileSync(path.join(__dirname, 'product.json'), 'utf8'));
    if (p && p.dbFile) return String(p.dbFile);
  } catch (e) { }
  return 'nahhas.db';
})();
const DBFILES = [DBFILE, DBFILE + '-wal', DBFILE + '-shm'];

(async () => {
  log('rollback helper start: from ' + FROM + ' to ' + TO + ' root=' + ROOT + ' prog=' + PROGBK + ' data=' + DATABK + ' port=' + PORT);
  for (let i = 0; i < 20 && alive(PID); i++) await sleep(500);
  if (alive(PID)) {
    log('old process still alive after 10s — ending it');
    try { process.kill(PID); } catch (_) {}
    for (let i = 0; i < 12 && alive(PID); i++) await sleep(500);
  }
  await sleep(1200);
  log('old process gone (alive=' + alive(PID) + ')');

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const snap = path.join(DATA, 'backups', 'pre-rollback-' + FROM + '-' + stamp);
  let snapOk = false;
  try { copyTree(DATA, snap, ['backups', 'update']); snapOk = true; log('data snapshot: ' + snap); }
  catch (e) { log('data snapshot failed: ' + e.message); }

  try {
    /* 1) نشيل ملفات قاعدة البيانات الحالية ونحط اللي كانت قبل التحديث */
    for (const f of DBFILES) { try { fs.unlinkSync(path.join(DATA, f)); } catch (_) {} }
    let got = 0;
    for (const f of DBFILES) {
      const src = path.join(DATABK, f);
      if (fs.existsSync(src)) { fs.copyFileSync(src, path.join(DATA, f)); got++; }
    }
    if (!got) throw new Error('نسخة بيانات ما قبل التحديث فاضية');
    log('data restored from ' + DATABK + ' (' + got + ' files)');
    /* 2) ملفات البرنامج القديمة */
    copyTree(PROGBK, ROOT, SKIP);
    log('program files restored from ' + PROGBK);
    startServer();
    log('rollback done OK -> ' + TO);
  } catch (e) {
    log('rollback failed: ' + (e && e.message) + ' — putting current data back');
    if (snapOk) {
      try { copyTree(snap, DATA, ['backups', 'update']); log('current data put back'); }
      catch (e2) { log('data put back FAILED: ' + e2.message); }
    }
    try { startServer(); } catch (e3) { log('start after failed rollback: ' + e3.message); }
  }
  await sleep(500);
  process.exit(0);
})();
