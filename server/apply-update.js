'use strict';
/* apply-update.js — المساعد اللي بيكمّل التحديث بعد ما البرنامج يقفل
   1) بيستنى العملية القديمة تخرج.
   2) بينسخ **كل** ملفات النسخة الجديدة (data ممنوعة تمامًا).
   3) بيتأكد إن كل ملف في النسخة الجديدة اتنقل فعلًا، وبيشيل الملفات اللي اتشالت من النسخة الجديدة.
   4) بيعمل فحص إقلاع حقيقي: بيشغّل النسخة الجديدة على بورت مؤقت بـ--selftest.
   5) لو أي خطوة فشلت: بيرجّع ملفات النسخة القديمة بالكامل، ويفتحها، ويكتب النتيجة في data/update/last-result.json
      عشان البرنامج يقول للمستخدم إنه رجع للنسخة السابقة.
   6) مفيش أي بيانات بتتمسح: فولدر data مش بيتلمس. */
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const A = process.argv.slice(2);
const PID = +A[0] || 0;
const ROOT = A[1];
const STAGE = A[2];
const BACKUP = A[3];
const PORT = +A[4] || 8080;
const LOGF = A[5];
const FROM = A[6] || '?';
const TO = A[7] || '?';

const SKIP = ['data', 'node.exe', 'node.exe.xz', 'node.7z', 'dist', 'backups', 'update'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
function log(msg) { try { fs.appendFileSync(LOGF, '[' + new Date().toISOString() + '] ' + msg + '\n'); } catch (_) {} }

function alive(pid) { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }

function copyTree(src, dst, tries) {
  tries = tries === undefined ? 20 : tries;
  /* Containment: never write outside the install root, never touch data/. */
  const _dstN = path.normalize(dst), _rootN = path.normalize(ROOT);
  if (_dstN !== _rootN && !_dstN.startsWith(_rootN + path.sep)) throw new Error('copy target escapes install root: ' + dst);
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (SKIP.includes(e.name)) continue;
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) copyTree(s, d, tries);
    else if (e.isFile()) {
      /* 0.36.188b: ممنوع استبدال أي ملف تنفيذي. البرنامج اللي شغّال ممكن يكون باسم غير
         ElNahas-Server.exe (زي Server2.exe)، والكتابة فوق exe أثناء العمل بتكسره —
         وكمان الـpkg بيلزق الـsnapshot في آخر الملف فأي إعادة كتابة بتقصه. */
      if (/\.exe$/i.test(e.name)) { log('skip exe (never overwrite): ' + path.join(src, e.name)); continue; }
      /* 0.36.188b: في النسخة المُحزَّمة (exe) الكود جوّه الملف نفسه — فمش بنرمي ملفات .js/.cmd
         في الفولدر جنبه. بنحدّث الواجهة (public/) و package.json بس. */
      if (process.pkg && path.dirname(src) === STAGE && !/\.(json)$/i.test(e.name)) {
        log('skip loose file in packaged install: ' + e.name); continue;
      }
      let last = null;
      for (let i = 0; i < tries; i++) {
        try { fs.copyFileSync(s, d); last = null; break; }
        catch (err) { last = err; if (!['EBUSY', 'EPERM', 'EACCES'].includes(err.code)) throw err; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400); }
      }
      if (last) throw last;
    }
  }
}

/* قائمة كل الملفات النسبية (من غير الفولدرات المستثناة) */
function listTree(root, out, pre) {
  out = out || new Set(); pre = pre || '';
  let ents = [];
  try { ents = fs.readdirSync(root, { withFileTypes: true }); } catch (e) { return out; }
  for (const e of ents) {
    if (!pre && SKIP.includes(e.name)) continue;
    const rel = pre ? pre + '/' + e.name : e.name;
    if (e.isDirectory()) listTree(path.join(root, e.name), out, rel);
    else if (e.isFile()) out.add(rel);
  }
  return out;
}

function dbCounts(file) {
  try {
    const { DatabaseSync } = require('node:sqlite');
    const d = new DatabaseSync(file, { readOnly: true });
    const r = { rows: d.prepare('SELECT COUNT(*) c FROM rec').get().c, users: d.prepare('SELECT COUNT(*) c FROM users').get().c };
    d.close(); return r;
  } catch (_) { return null; }
}
function bootCheck() {
  const port = 41000 + Math.floor(Math.random() * 15000);
  const r = spawnSync(process.execPath, ['server.js', '--port=' + port, '--no-open', '--selftest'],
    { cwd: ROOT, timeout: 60000, encoding: 'utf8', windowsHide: true });
  const out = ((r.stdout || '') + (r.stderr || '')).trim().split('\n').filter(l => !/ExperimentalWarning|trace-warnings/.test(l)).join(' | ');
  return { ok: r.status === 0, status: r.status, out: String(out).slice(-400) };
}

function writeResult(o) {
  try {
    const d = path.join(ROOT, 'data', 'update');
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'last-result.json'), JSON.stringify(o, null, 2), 'utf8');
  } catch (_) {}
}

function startServer() {
  /* 0.36.219: --no-open إجباري — التبويب المفتوح أصلًا بيحدّث نفسه، ممنوع تبويب جديد */
  const ch = spawn(process.execPath, ['server.js', '--port=' + PORT, '--no-open'], { cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true });
  ch.unref();
  log('server started pid ' + ch.pid + ' port ' + PORT);
  return ch.pid;
}

(async () => {
  log('helper start: from ' + FROM + ' to ' + TO + ' root=' + ROOT);
  /* 1) استنى العملية القديمة تخرج */
  for (let i = 0; i < 20 && alive(PID); i++) await sleep(500);
  if (alive(PID)) {
    log('old process still alive after 10s — ending it');
    try { process.kill(PID); } catch (_) {}
    for (let i = 0; i < 12 && alive(PID); i++) await sleep(500);
  }
  await sleep(1200);
  log('old process gone (alive=' + alive(PID) + ')');

  const oldList = listTree(BACKUP);
  /* 0.36.227: عدّ البيانات قبل الاستبدال — أي نقص بعد التحديث = رجوع تلقائي */
  const dbFile = path.join(ROOT, 'data', 'nahhas.db');
  const before = fs.existsSync(dbFile) ? dbCounts(dbFile) : null;
  log('data before update: ' + JSON.stringify(before));
  try {
    /* 2) نسخ كل ملفات النسخة الجديدة */
    copyTree(STAGE, ROOT);
    log('program files replaced (' + listTree(STAGE).size + ' files)');

    /* 3) تأكيد إن مفيش ملف ناقص */
    const missing = [];
    for (const rel of listTree(STAGE)) {
      const f = path.join(ROOT, rel);
      if (!fs.existsSync(f)) missing.push(rel);
    }
    if (missing.length) throw new Error('ملفات ناقصة بعد النسخ: ' + missing.slice(0, 6).join('، '));

    /* 3ب) شيل الملفات اللي اتشالت من النسخة الجديدة */
    const newList = listTree(STAGE);
    let removed = 0;
    for (const rel of oldList) {
      if (newList.has(rel)) continue;
      try { fs.unlinkSync(path.join(ROOT, rel)); removed++; } catch (_) {}
    }
    if (removed) log('removed stale files: ' + removed);

    /* 4) فحص إقلاع حقيقي */
    const boot = bootCheck();
    log('boot check: ok=' + boot.ok + ' status=' + boot.status + ' out=' + boot.out);
    if (!boot.ok) throw new Error('النسخة الجديدة مش بتقلع (' + (boot.out || ('exit ' + boot.status)) + ')');
    const after = fs.existsSync(dbFile) ? dbCounts(dbFile) : null;
    log('data after update: ' + JSON.stringify(after));
    if (before && before.rows > 0 && (!after || after.rows < before.rows || after.users < before.users))
      throw new Error('البيانات نقصت بعد التحديث (' + before.rows + ' -> ' + (after ? after.rows : 'مفيش قاعدة') + ') — رجوع للنسخة السابقة');

    writeResult({ ok: true, at: new Date().toISOString(), from: FROM, to: TO, rolledBack: false });
    try { fs.rmSync(STAGE, { recursive: true, force: true }); } catch (_) {}
    startServer();
    log('update done OK');
  } catch (e) {
    log('update failed: ' + (e && e.message) + ' — rolling back to ' + FROM);
    try {
      copyTree(BACKUP, ROOT);
      /* شيل أي ملف جديد جه من النسخة اللي فشلت */
      const now = listTree(ROOT);
      for (const rel of now) if (!oldList.has(rel) && /\.js$/.test(rel)) { try { fs.unlinkSync(path.join(ROOT, rel)); } catch (_) {} }
      const boot2 = bootCheck();
      log('rollback boot check: ok=' + boot2.ok + ' out=' + boot2.out);
      writeResult({ ok: false, at: new Date().toISOString(), from: FROM, to: TO, rolledBack: true, err: String((e && e.message) || ''), oldBoots: boot2.ok });
      startServer();
      log('rollback OK');
    } catch (e2) {
      log('rollback FAILED: ' + (e2 && e2.message));
      writeResult({ ok: false, at: new Date().toISOString(), from: FROM, to: TO, rolledBack: false, err: String((e2 && e2.message) || '') });
      try { startServer(); } catch (e3) { log('start after failed rollback: ' + (e3 && e3.message)); }
    }
  }
  await sleep(500);
  process.exit(0);
})();
