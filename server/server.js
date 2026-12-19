'use strict';
/* مستشفى النحاس التخصصي — سيرفر محلي
   Node + SQLite (بدون أي مكتبات خارجية).
   البرنامج نفسه (public/) هو نسخة الويب المولّدة من docs/nahhas، بس الحفظ هنا على السيرفر. */
/* 0.36.188e: تبديل ملف الـEXE نفسه (تحديث النسخة المحزومة) — لازم يكون أول حاجة قبل أي إعداد */
if (process.argv.includes('--apply-exe')) {
  require('./selfupdate.js').run(process.argv).then(c => process.exit(c || 0)).catch(e => { console.error('self-update failed:', e && e.message); process.exit(1); });
  return;
}
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const { makeCloud } = require('./cloud.js');
const { makeUpdater } = require('./updater.js');
const { makeService } = require('./service.js');
const { runInstall } = require('./setup.js');
const { makeSite } = require('./site-public.js');

/* 0.36.182: نسخة EXE واحدة — الجذر هو فولدر الملف التنفيذي، وإلا فولدر السكربت */
const ROOT = process.pkg ? path.dirname(process.execPath) : __dirname;
/* 0.36.182: نفس الـEXE هو المثبّت — ElNahas-Setup.exe --install */
const _isSetupExe = /setup/i.test(path.basename(process.execPath || ''));
if (process.argv.includes('--install') || (_isSetupExe && !process.argv.includes('--server') && !process.argv.includes('--no-install'))) {
  Promise.resolve(runInstall()).then(c => process.exit(c || 0)).catch(e => { console.error('setup failed:', e && e.message); process.exit(1); });
  return;
}
/* 0.36.182: لو مفيش فولدر public جنب الـEXE، بنقرأ الواجهة المدمجة جوّه الملف نفسه */
const PUB_EXT = path.join(ROOT, 'public');
const PUB_SNAP = path.join(__dirname, 'public');
const PUB = fs.existsSync(path.join(PUB_EXT, 'index.html')) ? PUB_EXT
  : (fs.existsSync(path.join(PUB_SNAP, 'index.html')) ? PUB_SNAP : PUB_EXT);
const DATA = process.env.NH_DATA_DIR ? path.resolve(process.env.NH_DATA_DIR) : path.join(ROOT, 'data');
/* 0.36.182: package.json من جنب الـEXE، ولو مش موجود فالمدمج جوّه الملف */
const PKG = (() => {
  for (const f of [path.join(ROOT, 'package.json'), path.join(__dirname, 'package.json')]) {
    try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); } catch (_) { }
  }
  return { version: '0.0.0' };
})();
const APP_VER = PKG.version;
const HITER = 150000;                 // نفس عدد تكرارات التشفير اللي في البرنامج
const SESSION_HOURS = 12; /* HMS: جلسة 12 ساعة كحد أقصى */
const SESSION_IDLE_MS = 60 * 60 * 1000; /* وخمول ساعة */
const PORT_ARG = (process.argv.find(a => /^--port=/.test(a)) || '').split('=')[1];
const PORT0 = +(PORT_ARG || process.env.PORT || 8080);
const OPEN_BROWSER = !process.argv.includes('--no-open');

fs.mkdirSync(DATA, { recursive: true });
/* HMS identity: بصمة ثابتة لنسخة البيانات دي — بتفرّق سيرفر HMS الجديد
   عن أي سيرفر قديم (salesflow) شغال على نفس البورت، وعن نسخة HMS تانية
   في مجلد تاني. إعادة الاستخدام بتحصل بس لو البصمة دي مطابقة. */
const INSTANCE_ID = (() => {
  const f = path.join(DATA, 'instance-id.txt');
  try {
    const v = fs.readFileSync(f, 'utf8').trim();
    if (/^[a-f0-9-]{16,64}$/i.test(v)) return v;
  } catch (_) { }
  const v = crypto.randomUUID();
  try { fs.writeFileSync(f, v + '\n', 'utf8'); } catch (_) { }
  return v;
})();
/* HMS audit fix: log + bkkey defined before auto-restore/DB-open — both were TDZ
   references there (log in the DB-open catch crashed the crash-recovery path itself,
   and bkkey in AUTORESTORE silently skipped every encrypted backup candidate). */
const LOGF = path.join(DATA, 'log.txt');
const asciiOnly = s => String(s).replace(/[^\x20-\x7E\r\n\t]/g, '?');
const log = (...a) => {
  const line = '[' + new Date().toLocaleTimeString('en-GB') + '] ' + a.map(x => (x && x.message) ? x.message : String(x)).join(' ');
  try { fs.appendFileSync(LOGF, asciiOnly(line) + '\n', 'utf8'); } catch (_) {}
  console.log(asciiOnly(line));
};
/* Corrupt backup-key file fails CLOSED (bkkey throws): backups refuse to seal/open,
   but the server still starts so hospital data stays reachable. Never silently regen. */
let bkkey;
try { bkkey = require('./bkkey.js').makeKeys(DATA); bkkey.status(); }
catch (e) {
  log('!! BACKUP KEY UNUSABLE: ' + e.message + ' — backups disabled until the key file/recovery key is restored');
  const _err = () => { throw new Error('مفتاح النسخ الاحتياطية تالف — النسخ متوقفة لحد ما يتصلح ملف المفتاح أو مفتاح الاسترجاع'); };
  bkkey = { status: () => ({ exists: false, error: e.message, count: 0 }), showOnce: () => ({ ok: false, error: e.message }),
    regen: _err, passes: () => [], seal: _err, open: () => null, isEnc: require('./bk.js').isEnc };
}
let DBF = path.join(DATA, 'nahhas.db');
/* 0.36.91: «افتح القاعدة دي» بيسجّل مسار القاعدة — السيرفر يفتحها مكان قاعدة فولدره بدون نسخ ولا لمس أي ملف */
try {
  const _pj = JSON.parse(fs.readFileSync(path.join(DATA, 'dbpath.json'), 'utf8'));
  if (_pj && _pj.file && fs.existsSync(_pj.file)) { DBF = String(_pj.file); console.log('db path override:', DBF); }
} catch (_) { }
/* 0.36.88: لو التحديث ساب قاعدة فاضية، بنرجّع بيانات ما قبل التحديث تلقائيًا قبل أي فتح */
let AUTORESTORE = null;
try {
  const expF = path.join(DATA, 'update', 'expect.json');
  if (fs.existsSync(expF)) {
    let exp = null; try { exp = JSON.parse(fs.readFileSync(expF, 'utf8')); } catch (_) { }
    const cur = fs.existsSync(DBF) ? dbCountsOf(DBF) : { rows: 0, users: 0 };
    if (exp && +exp.rows > 0 && cur && cur.rows < +exp.rows) {
      const cands = [];
      try {
        for (const f of fs.readdirSync(path.join(DATA, 'backups'))) {
          const q = path.join(DATA, 'backups', f, 'nahhas.db');
          if (fs.existsSync(q)) cands.push(q);
          if (/\.db\.nhbak$/i.test(f)) {
            try {
              const p = bkkey.open(fs.readFileSync(path.join(DATA, 'backups', f)));
              if (p && p.length > 16) { const t = path.join(DATA, 'backups', '.auto-' + f + '.db'); fs.writeFileSync(t, p); cands.push(t); }
            } catch (_) { }
          }
        }
      } catch (_) { }
      cands.sort((x, y) => { try { return fs.statSync(y).mtimeMs - fs.statSync(x).mtimeMs; } catch (_) { return 0; } });
      for (const q of cands) {
        const c = dbCountsOf(q);
        if (!c || c.rows < +exp.rows) continue;
        try { if (fs.existsSync(DBF)) fs.copyFileSync(DBF, DBF + '.empty-' + Date.now()); } catch (_) { }
        fs.copyFileSync(q, DBF);
        try { fs.rmSync(DBF + '-wal', { force: true }); } catch (_) { }
        try { fs.rmSync(DBF + '-shm', { force: true }); } catch (_) { }
        AUTORESTORE = { from: q, rows: c.rows, expected: +exp.rows, at: new Date().toISOString() };
        break;
      }
    }
  }
} catch (e) { console.error('auto-restore failed:', e.message); }
/* 0.36.112: لو ملف القاعدة تالف (قطع كهرباء/قرص)، بنرجّع آخر نسخة سليمة قبل الفتح — عشان البرنامج يقوم مش يقف */
function dbHeaderOk() {
  try {
    const fd = fs.openSync(DBF, 'r');
    const b = Buffer.alloc(16); const n = fs.readSync(fd, b, 0, 16, 0); fs.closeSync(fd);
    if (!n) return true;                                  /* ملف جديد فاضي */
    return b.slice(0, 15).toString('latin1') === 'SQLite format 3';
  } catch (e) { return true; }
}
function restoreFromNewestBackup(why) {
  try {
    const cands = fs.readdirSync(path.join(DATA, 'backups')).filter(f => /^(nahhas-\d{4}-\d{2}-\d{2}|startup-\d{4}-\d{2}-\d{2}-\d+|hour-\d{4}-\d{2}-\d{2}-\d{6})\.db\.nhbak$/.test(f))
      .map(f => ({ f: f, m: fs.statSync(path.join(DATA, 'backups',  f)).mtimeMs })).sort((a, b) => b.m - a.m);
    for (const c of cands) {
      const plain = require('./bkkey.js').makeKeys(DATA).open(fs.readFileSync(path.join(DATA, 'backups',  c.f)));
      if (!plain || plain.length < 100) continue;
      const tmp = path.join(DATA, 'backups',  '.recover-' + Date.now() + '.db');
      fs.writeFileSync(tmp, plain);
      const cnt = dbCountsOf(tmp);
      if (!cnt || !cnt.rows) { try { fs.rmSync(tmp, { force: true }); } catch (_) { } continue; }
      try { fs.copyFileSync(DBF, DBF + '.corrupt-' + Date.now()); } catch (_) { }
      fs.copyFileSync(tmp, DBF);
      try { fs.rmSync(tmp, { force: true }); } catch (_) { }
      try { fs.rmSync(DBF + '-wal', { force: true }); } catch (_) { }
      try { fs.rmSync(DBF + '-shm', { force: true }); } catch (_) { }
      console.log('!! DB recovered from backup (' + why + '): ' + c.f + ' rows=' + cnt.rows);
      return { file: c.f, rows: cnt.rows, why: why };
    }
  } catch (e) { console.log('recover failed: ' + e.message); }
  return null;
}
let _recovered = null;
/* HMS audit fix: a failed integrity check (read-only, below) leaves this marker and
   restarts; the restore happens HERE, before the DB is opened — never by copying a
   backup over a live WAL. Marker is consumed either way so we cannot restart-loop. */
try {
  const _im = path.join(DATA, 'integrity-restore.json');
  if (fs.existsSync(_im)) {
    fs.rmSync(_im, { force: true });
    _recovered = restoreFromNewestBackup('integrity-check');
    if (!_recovered) log('!! integrity restore: no usable backup found — starting with current DB, health will report NOT ok');
  }
} catch (e) { log('integrity restore failed: ' + e.message); }
if (!dbHeaderOk()) { _recovered = _recovered || restoreFromNewestBackup('header-bad'); }
let db;
try { db = new DatabaseSync(DBF); }
catch (e) {
  log('!! DB open failed: ' + e.message);
  _recovered = _recovered || restoreFromNewestBackup('open-failed');
  try { db = new DatabaseSync(DBF); } catch (e2) { log('!! DB still unreadable — starting a new file'); try { fs.renameSync(DBF, DBF + '.bad-' + Date.now()); } catch (_) { } db = new DatabaseSync(DBF); }
}
try {
  db.exec('PRAGMA journal_mode=WAL');
  db.exec('PRAGMA synchronous=FULL');
  db.exec('PRAGMA busy_timeout=8000');
} catch (e) {
  console.log('!! DB unusable (' + e.message + ') — starting a fresh file, old kept aside');
  try { db.close(); } catch (_) { }
  try { fs.renameSync(DBF, DBF + '.bad-' + Date.now()); } catch (_) { }
  try { fs.rmSync(DBF + '-wal', { force: true }); } catch (_) { }
  try { fs.rmSync(DBF + '-shm', { force: true }); } catch (_) { }
  db = new DatabaseSync(DBF);
  db.exec('PRAGMA journal_mode=WAL');
  db.exec('PRAGMA synchronous=FULL');
  db.exec('PRAGMA busy_timeout=8000');
  _recovered = _recovered || { file: '', why: 'unrecoverable:' + e.message, fresh: true };
}
db.exec(`CREATE TABLE IF NOT EXISTS rec(coll TEXT NOT NULL,id INTEGER NOT NULL,json TEXT NOT NULL,PRIMARY KEY(coll,id))`);
db.exec(`CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY,v TEXT NOT NULL)`);
/* 0.36.235 phase-2: expression indexes so paginated list/search/agg queries
   stay fast as history grows (browser never holds heavy collections). */
for (const _ix of [
  "CREATE INDEX IF NOT EXISTS rec_date ON rec(coll, substr(COALESCE(json_extract(json,'$.date'),''),1,10), id)",
  "CREATE INDEX IF NOT EXISTS rec_status ON rec(coll, json_extract(json,'$.status'), id)",
  "CREATE INDEX IF NOT EXISTS rec_patient ON rec(coll, CAST(json_extract(json,'$.patient') AS INTEGER), id)",
  "CREATE INDEX IF NOT EXISTS rec_invoice ON rec(coll, CAST(json_extract(json,'$.invoice') AS INTEGER), id)",
  "CREATE INDEX IF NOT EXISTS rec_emp ON rec(coll, CAST(json_extract(json,'$.emp') AS INTEGER), id)",
]) { try { db.exec(_ix); } catch (_) {} }
/* 0.36.143: عدّاد ترقيم المستندات — ذري لكل (نوع، سنة) عشان ١٤ جهاز ما يطلعوش نفس الرقم */
db.exec(`CREATE TABLE IF NOT EXISTS docno(code TEXT NOT NULL,year INTEGER NOT NULL,last INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(code,year))`);
db.exec(`CREATE TABLE IF NOT EXISTS users(u TEXT PRIMARY KEY COLLATE NOCASE,json TEXT NOT NULL)`);
db.exec(`CREATE TABLE IF NOT EXISTS saves(save_id TEXT PRIMARY KEY,at TEXT NOT NULL)`);
db.exec(`CREATE TABLE IF NOT EXISTS sessions(tok TEXT PRIMARY KEY,u TEXT NOT NULL,at TEXT NOT NULL,exp INTEGER NOT NULL)`);
/* 0.36.83: سجل الأجهزة — حد أقصى 14 جهاز، بصمة جهاز مش IP، وحجب/طرد */
db.exec(`CREATE TABLE IF NOT EXISTS dev_reg(fp TEXT PRIMARY KEY,name TEXT,ip TEXT,user TEXT,first_at TEXT,last_at TEXT,blocked INTEGER DEFAULT 0,agent TEXT)`);
db.exec(`CREATE TABLE IF NOT EXISTS sess_dev(tok TEXT PRIMARY KEY,fp TEXT,at TEXT)`);
db.exec(`CREATE TABLE IF NOT EXISTS admin_bind(u TEXT PRIMARY KEY,fp TEXT,at TEXT)`);
db.exec(`CREATE TABLE IF NOT EXISTS devices(slot INTEGER PRIMARY KEY,at TEXT NOT NULL,note TEXT)`);
db.exec(`CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY AUTOINCREMENT,at TEXT,u TEXT,kind TEXT,detail TEXT)`);
/* HMS delta sync: trigger-fed change log. Every rec write (save, ei issue, site,
   invoice-number fix, direct SQL) and every cfg/govs/_id meta write lands here in
   the SAME transaction, so a client cursor can never skip a committed change.
   Restore sets meta chgOff (triggers pause), clears chg and bumps the epoch, which
   forces every client back to a full state. Pruned to 7 days / 200k rows. */
db.exec(`CREATE TABLE IF NOT EXISTS chg(seq INTEGER PRIMARY KEY AUTOINCREMENT,coll TEXT NOT NULL,id INTEGER NOT NULL,kind TEXT NOT NULL,json TEXT,at INTEGER NOT NULL DEFAULT 0)`);
db.exec(`CREATE INDEX IF NOT EXISTS chg_at ON chg(at)`);
db.exec(`CREATE TRIGGER IF NOT EXISTS chg_rec_i AFTER INSERT ON rec
  WHEN NOT EXISTS (SELECT 1 FROM meta WHERE k='chgOff')
  BEGIN INSERT INTO chg(coll,id,kind,json,at) VALUES(NEW.coll,NEW.id,'up',NEW.json,CAST(strftime('%s','now') AS INTEGER)*1000); END`);
db.exec(`CREATE TRIGGER IF NOT EXISTS chg_rec_u AFTER UPDATE ON rec
  WHEN NOT EXISTS (SELECT 1 FROM meta WHERE k='chgOff')
  BEGIN INSERT INTO chg(coll,id,kind,json,at) VALUES(NEW.coll,NEW.id,'up',NEW.json,CAST(strftime('%s','now') AS INTEGER)*1000); END`);
/* حذف الشات بيحتفظ بالصف القديم في سجل التغييرات عشان الدلتا تفلتر الحذف
   على الطرف/العضو بس (بيتشال مع تقليم chg بعد ٧ أيام زي باقي السجل). */
db.exec(`DROP TRIGGER IF EXISTS chg_rec_d`);
db.exec(`CREATE TRIGGER chg_rec_d AFTER DELETE ON rec
  WHEN NOT EXISTS (SELECT 1 FROM meta WHERE k='chgOff')
  BEGIN INSERT INTO chg(coll,id,kind,json,at) VALUES(OLD.coll,OLD.id,'del',
    CASE WHEN OLD.coll IN ('msgs','chatGroups','instrs') THEN OLD.json END,
    CAST(strftime('%s','now') AS INTEGER)*1000); END`);
db.exec(`CREATE TRIGGER IF NOT EXISTS chg_meta_i AFTER INSERT ON meta
  WHEN NEW.k IN ('cfg','govs','_id') AND NOT EXISTS (SELECT 1 FROM meta WHERE k='chgOff')
  BEGIN INSERT INTO chg(coll,id,kind,json,at) VALUES('meta',0,'meta',json_object('k',NEW.k,'v',NEW.v),CAST(strftime('%s','now') AS INTEGER)*1000); END`);
db.exec(`CREATE TRIGGER IF NOT EXISTS chg_meta_u AFTER UPDATE ON meta
  WHEN NEW.k IN ('cfg','govs','_id') AND NOT EXISTS (SELECT 1 FROM meta WHERE k='chgOff')
  BEGIN INSERT INTO chg(coll,id,kind,json,at) VALUES('meta',0,'meta',json_object('k',NEW.k,'v',NEW.v),CAST(strftime('%s','now') AS INTEGER)*1000); END`);
db.exec(`CREATE TRIGGER IF NOT EXISTS chg_meta_d AFTER DELETE ON meta
  WHEN OLD.k IN ('cfg','govs','_id') AND NOT EXISTS (SELECT 1 FROM meta WHERE k='chgOff')
  BEGIN INSERT INTO chg(coll,id,kind,json,at) VALUES('meta',0,'meta',json_object('k',OLD.k,'v',NULL),CAST(strftime('%s','now') AS INTEGER)*1000); END`);
try { db.exec(`INSERT INTO meta(k,v) SELECT 'chgEpoch','"'||hex(randomblob(8))||'"' WHERE NOT EXISTS (SELECT 1 FROM meta WHERE k='chgEpoch')`); } catch (_) {}
/* HMS hardening migrations */
try { db.exec("ALTER TABLE dev_reg ADD COLUMN status TEXT DEFAULT 'approved'"); } catch (_) {}
try { db.exec('ALTER TABLE sessions ADD COLUMN last INTEGER DEFAULT 0'); } catch (_) {}

const PS = new Map();
const st = sql => { let p = PS.get(sql); if (!p) { p = db.prepare(sql); PS.set(sql, p); } return p; };
const tx = fn => {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { try { db.exec('ROLLBACK'); } catch (_) {} throw e; }
};
const nowISO = () => new Date().toISOString();

/* ---------- الحالة ---------- */
const metaGet = k => { const r = st('SELECT v FROM meta WHERE k=?').get(k); return r ? JSON.parse(r.v) : null; };
const metaSet = (k, v) => st('INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, JSON.stringify(v));
const getVer = () => +metaGet('version') || 0;
const bumpVer = () => { const v = getVer() + 1; metaSet('version', v); return v; };
/* HMS: التوكنات القديمة كانت نصًا صريحًا — أول إقلاع بعد التقوية يقفل كل الجلسات مرة واحدة */
try { if (!metaGet('sessionsHashedV1')) { db.exec('DELETE FROM sessions'); db.exec('DELETE FROM sess_dev'); metaSet('sessionsHashedV1', 1); } } catch (_) {}
/* 0.36.191: الموقع العام والحجز الأونلاين — وحدة مستقلة (site-public.js) */
const sitePub = makeSite({
  st: st, tx: tx, metaGet: metaGet, metaSet: metaSet, fullState: fullState, bumpVer: bumpVer,
  nowISO: nowISO, log: log, DATA: DATA, send: send, readBody: readBody,
  isAdmin: (u) => isAdmin(u), me: (req) => { const x = auth(req); return x ? x.u : null; },
  appVer: () => APP_VER
});

/* ---------- النسخة المحلية اليومية (VACUUM INTO) ---------- */
const BKD = path.join(DATA, 'backups');
/* 0.36.107: مفتاح تشفير النسخ الاحتياطية + مفتاح الاسترجاع (bkkey معرّف فوق قبل فتح القاعدة) */
fs.mkdirSync(BKD, { recursive: true });
const BK_KEEP = 14;
const BKRE = /^nahhas-\d{4}-\d{2}-\d{2}\.db$/;
const ymd = (d) => { const x = d || new Date(); return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); };
const lbCfg = () => {
  const c = metaGet('localBackup') || {};
  const t = /^([0-2]?\d):([0-5]\d)$/.test(String(c.time || '')) ? String(c.time) : '23:00';
  return { dir: String(c.dir || ''), keep: Math.max(1, Math.min(60, +c.keep || BK_KEEP)), time: t };
};
/* 0.36.92: وضع اختبار للنسخة اليومية — يتخطى شرط الساعة عشان يتجرّب من غير انتظار يوم */
const BK_TEST = (process.env.NH_BK_TEST === '1') || process.argv.includes('--bk-test');
/* وقت النسخة المحلية اليومي */
function bkTime() { const t = lbCfg().time.split(':'); return { h: +t[0] || 0, m: +t[1] || 0 }; }
function bkDueNow() {
  const day = ymd();
  const last = metaGet('lbLast') || {};
  if (last.day === day) return false;                 /* عملنا نسخة النهاردة خلاص */
  const t = bkTime(), n = new Date();
  if (BK_TEST) { log('bk test mode: treating scheduled time as due'); return true; }
  const passed = n.getHours() > t.h || (n.getHours() === t.h && n.getMinutes() >= t.m);
  if (passed) return true;
  if (!last.at) return true;                          /* أول مرة */
  return (Date.now() - new Date(last.at).getTime()) > 24 * 3600 * 1000; /* الجهاز كان مقفول وقت الميعاد */
}
/* التشفير بكلمة سر: الإعداد بيتخزن مشفر بـDPAPI، والباسورد نفسه مش بيتسجل في أي مكان ظاهر */
function bkSealPass(pw) {
  const s = String(pw || '');
  if (!s) return null;
  /* No plaintext/base64 fallback: if DPAPI cannot protect it, we refuse to store
     the backup password at all (legacy 'plain:' values are still read, never written). */
  return dpapi.protect(s);
}
function bkOpenPass(v) {
  const s = String(v || '');
  if (!s) return '';
  if (s.indexOf('plain:') === 0) { try { return Buffer.from(s.slice(6), 'base64').toString('utf8'); } catch (e) { return ''; } }
  return dpapi.unprotect(s) || '';
}
function bkEncCfg() { const c = metaGet('bkEnc') || {}; return { on: !!c.on, pass: c.passEnc ? bkOpenPass(c.passEnc) : '' }; }
function lbList() { try { return fs.readdirSync(BKD).filter(f => BKRE.test(f)).sort(); } catch (e) { return []; } }
const BKREX = /^nahhas-\d{4}-\d{2}-\d{2}\.db(\.nhbak)?$/;
function lbPrune(dir, keep) {
  try {
    const list = fs.readdirSync(dir).filter(f => BKREX.test(f)).sort();
    while (list.length > keep) { const f = list.shift(); try { fs.unlinkSync(path.join(dir, f)); } catch (_) {} }
  } catch (_) {}
}
function lbSnapshot(opts) {
  const day = ymd();
  /* Safety snapshots (pre-restore) get a UNIQUE name — the daily name would
     overwrite today's daily backup, destroying the very copy you may need. */
  const name = (opts && opts.unique)
    ? 'safety-' + day + '-' + String(Date.now()) + '.db.nhbak'
    : 'nahhas-' + day + '.db.nhbak';
  const dst = path.join(BKD, name);
  const tmp = path.join(BKD, '.tmp-' + Date.now() + '.db');
  try { fs.rmSync(tmp, { force: true }); } catch (_) {}
  db.exec("VACUUM INTO '" + tmp.replace(/'/g, "''") + "'");
  /* 0.36.107: النسخة المحلية بتتكتب مشفرة دايمًا — مفيش ملف نسخة مفتوح على الجهاز */
  const sealed = bkkey.seal(fs.readFileSync(tmp));
  try { fs.rmSync(tmp, { force: true }); } catch (_) {}
  try { fs.rmSync(dst, { force: true }); } catch (_) {}
  fs.writeFileSync(dst, sealed);
  const size = sealed.length;
  if (!(opts && opts.unique)) metaSet('lbLast', { at: nowISO(), day: day, size: size, name: name });
  metaSet('lbLastErr', null);
  lbPrune(BKD, lbCfg().keep);
  return { day: day, size: size, name: name };
}
function lbCopy(dir, name) {
  if (!dir) return { ok: false, err: 'مفيش مسار محدد للنسخة' };
  try {
    if (!fs.existsSync(dir)) return { ok: false, err: 'المسار مش موجود (الفلاشة مش موصولة؟)' };
    const src = path.join(BKD, name);
    if (!fs.existsSync(src)) return { ok: false, err: 'مفيش نسخة النهاردة' };
    /* 0.36.107: أي ملف بيتنقل بره بيتنقل مشفر — لو لقينا ملف قديم مفتوح بيتقفل قبل النقل */
    let outName = name, buf = fs.readFileSync(src);
    if (!bkkey.isEnc(buf)) buf = bkkey.seal(buf);
    if (!/\.nhbak$/i.test(outName)) outName += '.nhbak';
    fs.writeFileSync(path.join(dir, outName), buf);
    lbPrune(dir, lbCfg().keep);
    return { ok: true, file: outName, size: buf.length, enc: true };
  } catch (e) { return { ok: false, err: e.message }; }
}
/* ---------- اختبار استرجاع حقيقي للنسخة الاحتياطية ----------
   بيفتح ملف النسخة كقاعدة قراءة بس، ويقارن عدد الصفوف ورقم النسخة بالحالية.
   النتيجة بتتسجل في meta + الأوديت، فالنسخة بتبقى "مجرّبة" مش بس موجودة. */
function bkVerify(name) {
  /* لو مفيش نسخة لسه، بنعمل واحدة دلوقتي الأول */
  if (!name) {
    const last = metaGet('lbLast') || {};
    if (!last.name || !fs.existsSync(path.join(BKD, last.name))) {
      try { lbSnapshot(); } catch (e) { log('snapshot before verify failed:', e.message); }
    }
    name = (metaGet('lbLast') || {}).name || '';
  }
  const f = path.join(BKD, name || '');
  const out = { at: nowISO(), name: name || '', ok: false, err: '', tables: {}, live: {}, version: null, liveVersion: getVer() };
  try {
    if (!name || !fs.existsSync(f) || !fs.statSync(f).isFile()) { out.err = 'ملف النسخة مش موجود'; return out; }
    /* 0.36.107: النسخة بقت مشفرة — بنفكها في ملف مؤقت للفحص وبعدين بنمسحه */
    let _read = f, _tmpv = '';
    const _raw = fs.readFileSync(f);
    if (bkkey.isEnc(_raw)) {
      const _p = bkkey.open(_raw);
      if (!_p) { out.err = 'النسخة مشفرة ومش عارف أفتحها'; metaSet('lbVerify', out); return out; }
      _tmpv = path.join(BKD, '.verify-' + Date.now() + '.db');
      fs.writeFileSync(_tmpv, _p); _read = _tmpv;
    }
    const bdb = new DatabaseSync(_read, { readOnly: true });
    const cnt = (d, t) => { try { return d.prepare('SELECT COUNT(*) n FROM ' + t).get().n; } catch (e) { return -1; } };
    for (const t of ['rec', 'users', 'meta']) { out.tables[t] = cnt(bdb, t); out.live[t] = cnt(db, t); }
    try { out.version = JSON.parse((bdb.prepare("SELECT v FROM meta WHERE k='version'").get() || {}).v || '0'); } catch (_) { out.version = 0; }
    bdb.close();
    /* Recency + version sanity: a stale or from-the-future backup is not "verified". */
    try { out.ageH = Math.round((Date.now() - fs.statSync(f).mtimeMs) / 360000) / 10; } catch (_) { out.ageH = null; }
    out.stale = out.ageH != null && out.ageH > 48;
    const _isLast = ((metaGet('lbLast') || {}).name === name);
    out.ok = out.tables.rec > 0 && out.tables.users > 0 && out.tables.rec <= out.live.rec + 5 &&
      !(out.version > out.liveVersion) && !(_isLast && out.stale);
    if (!out.ok) out.err = out.version > out.liveVersion ? 'النسخة من إصدار أحدث من الحالي'
      : (_isLast && out.stale) ? 'آخر نسخة قديمة (أكتر من 48 ساعة)' : 'النسخة ناقصة أو مش مطابقة';
    if (_tmpv) { try { fs.rmSync(_tmpv, { force: true }); } catch (_) { } }
  } catch (e) { out.err = e.message; }
  metaSet('lbVerify', out);
  try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), 'system', 'backupVerify', out.name + ' ok=' + out.ok + ' rows=' + out.tables.rec + '/' + out.live.rec + (out.err ? ' err=' + out.err : '')); } catch (_) {}
  log('backup verify:', out.name, 'ok=' + out.ok, 'rows=' + out.tables.rec + '/' + out.live.rec);
  return out;
}

/* ---------- استرجاع كامل من ملف نسخة (db أو مشفر أو JSON) ----------
   بياخد نسخة أمان من الحالة الحالية الأول، وبعدين بيستبدل البيانات.
   إعدادات النسخ والإيميل والتشفير بتفضل زي ما هي (مش بترجع من الملف). */
const BK_KEEP_META = ['localBackup', 'mail', 'bkEnc', 'lbLast', 'lbCopy', 'lbLastErr', 'mailLast', 'mailTest', 'bkMailLog', 'lbVerify', 'updRollback', 'updApply', 'updCheck', 'backupAt', 'version'];
/* Meta keys a restore may bring back — anything else (sessionsHashedV1, chgEpoch,
   devLimit tricks, unknown keys) is dropped. */
const BK_META_ALLOW = ['cfg', 'govs', '_id', 'bkSched', 'closeCfg', 'adminSingle', 'devLimit'];
function invalidateAllSessions() {
  try { db.exec('DELETE FROM sessions'); } catch (_) {}
  try { db.exec('DELETE FROM sess_dev'); } catch (_) {}
  try { PORTAL_TOK.clear(); } catch (_) {}
  try { LOCKS.clear(); } catch (_) {}
}
/* After restore, document counters restart from the restored data's real maxima —
   a stale docno would reissue numbers that already exist in the restored set. */
function resetDocno() {
  try {
    db.exec('DELETE FROM docno');
    const ins = st('INSERT INTO docno(code,year,last) VALUES(?,?,?)');
    for (const [coll, code] of [['invoices', 'INVNO'], ['patients', 'PATNO']]) {
      let mx = 0;
      try { mx = st("SELECT COALESCE(MAX(CAST(json_extract(json,'$.no') AS INTEGER)),0) m FROM rec WHERE coll=? AND json_extract(json,'$.no') GLOB '[0-9]*'").get(coll).m; } catch (_) {}
      if (mx > 0) ins.run(code, 0, mx);
    }
    const byYear = {};
    try {
      for (const r of st("SELECT json_extract(json,'$.no') no FROM rec WHERE coll='pays'").all()) {
        const m = /^RCP-(\d{4})-(\d+)$/.exec(String(r.no || ''));
        if (m) byYear[m[1]] = Math.max(byYear[m[1]] || 0, +m[2]);
      }
    } catch (_) {}
    for (const y of Object.keys(byYear)) ins.run('RCP', +y, byYear[y]);
  } catch (e) { log('docno reset failed: ' + e.message); }
}
/* Restore payload users: the dev account is NEVER replaced by a restore file,
   and the result must still contain an enabled hospital admin. */
function usrs0(bdb) {
  return bdb.prepare('SELECT u,json FROM users').all()
    .map(r => { try { return JSON.parse(r.json); } catch (_) { return null; } }).filter(Boolean);
}
function restoreUsersOrThrow(incoming) {
  const rows = (incoming || []).filter(u => u && typeof u === 'object' && String(u.u || '').trim());
  const devRows = st('SELECT json FROM users').all().map(r => JSON.parse(r.json)).filter(u => u.role === 'dev');
  const devNames = new Set(devRows.map(u => String(u.u).toLowerCase()));
  devNames.add('gama');
  const clean = rows.filter(u => u.role !== 'dev' && !devNames.has(String(u.u).toLowerCase()));
  if (!clean.some(u => u.role === 'admin' && !u.disabled))
    throw new Error('النسخة مفيهاش مدير مستشفى مفعّل — الاسترجاع اترفض');
  return { clean: clean, devRows: devRows };
}
function dbRestoreFrom(file, who) {
  const bdb = new DatabaseSync(file, { readOnly: true });
  try {
    const has = t => !!bdb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(t);
    if (!has('rec') || !has('users')) throw new Error('الملف ده مش نسخة من البرنامج');
    const cnt = t => { try { return bdb.prepare('SELECT COUNT(*) n FROM ' + t).get().n; } catch (e) { return 0; } };
    const recN = cnt('rec'), usrN = cnt('users');
    if (!usrN) throw new Error('النسخة مفيهاش مستخدمين');
    const parsedUsrs = usrs0(bdb);
    const _ru = restoreUsersOrThrow(parsedUsrs);
    const safety = lbSnapshot({ unique: true });
    const rows = bdb.prepare('SELECT coll,id,json FROM rec').all().filter(r => isColl(r.coll) && Number.isInteger(+r.id) && +r.id >= 1);
    let metas = [];
    try { metas = bdb.prepare('SELECT k,v FROM meta').all().filter(r => BK_META_ALLOW.includes(r.k)); } catch (e) {}
    tx(() => {
      metaSet('chgOff', 1);
      st('DELETE FROM rec').run();
      st('DELETE FROM users').run();
      const up = st('INSERT INTO rec(coll,id,json) VALUES(?,?,?) ON CONFLICT(coll,id) DO UPDATE SET json=excluded.json');
      for (const r of rows) up.run(r.coll, r.id, r.json);
      const uu = st('INSERT INTO users(u,json) VALUES(?,?) ON CONFLICT(u) DO UPDATE SET json=excluded.json');
      for (const u of _ru.clean) uu.run(String(u.u), JSON.stringify(u));
      for (const d of _ru.devRows) uu.run(String(d.u), JSON.stringify(d));
      const mm = st('INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v');
      for (const r of metas) mm.run(r.k, r.v);
      bumpVer();
      invalidateAllSessions();
      resetDocno();
    });
    resetChg();
    try { fixInvoiceNumbers(); } catch (_) {}
    try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), who || 'system', 'restore', 'db rows=' + recN + ' users=' + usrN + ' safety=' + safety.name); } catch (_) {}
    log('restore from db:', recN, 'rows', usrN, 'users');
    return { ok: true, rows: recN, users: usrN, safety: safety.name, version: getVer() };
  } finally { try { bdb.close(); } catch (_) {} }
}
function bkRestoreBuf(buf, pass, who) {
  let data = buf;
  if (bk.isEnc(data)) {
    const opened = bkkey.open(data, String(pass || ''));
    if (opened) data = opened;
    else {
      const pw = String(pass || '') || bkEncCfg().pass;
      if (!pw) throw new Error('الملف مشفر — محتاج مفتاح الاسترجاع');
      data = bk.decrypt(data, pw);
    }
  }
  /* 0.36.110: لو الملف مضغوط gzip من غير تشفير، بنفك الضغط الأول */
  if (bk.isPlainGz && bk.isPlainGz(data)) { try { data = zlib.gunzipSync(data, { maxOutputLength: 512 * 1024 * 1024 }); } catch (e) { throw new Error('الملف المضغوط تالف أو أكبر من الحد المسموح'); } }
  if (data.length > 3 && data.slice(0, 1).toString('utf8') === '{') {
    let payload = null;
    try { payload = JSON.parse(data.toString('utf8')); } catch (e) { throw new Error('الملف تالف'); }
    const r = doRestore(payload, who, 'file');
    return { kind: 'json', version: r.version };
  }
  if (data.slice(0, 16).toString('latin1') === 'SQLite format 3\u0000') {
    const tmp = path.join(BKD, '.restore-' + Date.now() + '.db');
    fs.writeFileSync(tmp, data);
    try { return Object.assign({ kind: 'db' }, dbRestoreFrom(tmp, who)); }
    finally { try { fs.rmSync(tmp, { force: true }); } catch (_) {} }
  }
  throw new Error('الملف ده مش نسخة من البرنامج');
}

/* 0.36.112: جدول النسخ الاحتياطي — كل ساعة (محلي + فلاشة، آخر 24) · كل 6 ساعات إيميل · يومية (آخر 30) */
function bkSchedCfg() {
  const c = metaGet('bkSched') || {};
  return {
    hOn: c.hOn !== 0, hMin: Math.max(5, +c.hMin || 60), hKeep: Math.max(2, +c.hKeep || 24),
    mOn: c.mOn !== 0, mMin: Math.max(30, +c.mMin || 360),
    dOn: c.dOn !== 0, dKeep: Math.max(2, +c.dKeep || 30)
  };
}
function bkDirStatus() {
  const c = lbCfg(); const dir = String(c.dir || '').trim();
  if (!dir) return { path: '', ok: null, err: '' };
  try {
    if (!fs.existsSync(dir)) return { path: dir, ok: false, err: 'الفلاشة/المسار مش موجود — النسخ المحلي واقف' };
    let used = 0, n = 0;
    for (const f of fs.readdirSync(dir)) {
      if (!/\.nhbak$/i.test(f)) continue;
      try { used += fs.statSync(path.join(dir, f)).size; n++; } catch (_) { }
    }
    return { path: dir, ok: true, err: '', files: n, usedMb: Math.round(used / 1048576 * 10) / 10 };
  } catch (e) { return { path: dir, ok: false, err: e.message }; }
}
function bkHourly() {
  const c = bkSchedCfg();
  const now = new Date();
  const stamp = ymd(now) + '-' + String(now.getHours()).padStart(2, '0') + String(now.getMinutes()).padStart(2, '0') + String(now.getSeconds()).padStart(2, '0');
  const name = 'hour-' + stamp + '.db.nhbak';
  const tmp = path.join(BKD, '.h-' + Date.now() + '.db');
  try {
    db.exec("VACUUM INTO '" + tmp.replace(/'/g, "''") + "'");
    const sealed = bkkey.seal(fs.readFileSync(tmp));
    try { fs.rmSync(tmp, { force: true }); } catch (_) { }
    fs.writeFileSync(path.join(BKD, name), sealed);
    /* التقادم: آخر hKeep نسخة ساعية */
    const list = fs.readdirSync(BKD).filter(f => /^hour-.*\.db\.nhbak$/.test(f)).sort();
    while (list.length > c.hKeep) { const f = list.shift(); try { fs.unlinkSync(path.join(BKD, f)); } catch (_) { } }
    const d = String(lbCfg().dir || '').trim();
    let copy = null;
    if (d) {
      copy = lbCopy(d, name);
      const dl = fs.existsSync(d) ? fs.readdirSync(d).filter(f => /^hour-.*\.db\.nhbak$/.test(f)).sort() : [];
      while (dl.length > c.hKeep) { const f = dl.shift(); try { fs.unlinkSync(path.join(d, f)); } catch (_) { } }
    }
    const out = { at: nowISO(), ok: true, file: name, size: sealed.length, copy: copy, dir: bkDirStatus() };
    metaSet('bkHourly', out);
    try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), 'system', 'bkHourly', name + ' ' + sealed.length + (copy && copy.ok ? ' +copy' : (copy ? ' copy-fail:' + copy.err : ''))); } catch (_) { }
    log('hourly backup: ' + name + ' ' + sealed.length + ' bytes' + (copy && copy.ok ? ' +copy' : ''));
    return out;
  } catch (e) {
    const out = { at: nowISO(), ok: false, err: e.message };
    metaSet('bkHourly', out); log('hourly backup failed: ' + e.message); return out;
  }
}
function bkSchedTick() {
  try { st("DELETE FROM saves WHERE at < datetime('now','-30 days')").run(); } catch (_) {}
  try { pruneChg(); } catch (_) {}
  if (LOGIN_TRIES.size > 5000) LOGIN_TRIES.clear();
  if (LOGIN_ACCT.size > 5000) LOGIN_ACCT.clear();
  if (PORTAL_TRIES.size > 5000) PORTAL_TRIES.clear();
  const c = bkSchedCfg();
  const now = Date.now();
  const h = metaGet('bkHourly') || {};
  const m = metaGet('mailLast') || {};
  const d = metaGet('lbLast') || {};
  if (c.hOn && (!h.at || now - Date.parse(h.at) >= c.hMin * 60000)) { try { bkHourly(); } catch (e) { log('hourly tick: ' + e.message); } }
  if (c.mOn && (!m.at || now - Date.parse(m.at) >= c.mMin * 60000)) { try { mailTick(); } catch (e) { log('mail tick: ' + e.message); } }
  if (c.dOn && (!d.at || now - Date.parse(d.at) >= 24 * 3600000 || d.day !== ymd())) { try { lbTick(); } catch (e) { log('daily tick: ' + e.message); } }
  try { metaSet('bkSchedStatus', { at: nowISO(), dir: bkDirStatus() }); } catch (_) { }
}
function lbTick() {
  const day = ymd();
  let last = metaGet('lbLast');
  const due = bkDueNow();
  if (due && (!last || last.day !== day || !fs.existsSync(path.join(BKD, last.name || '')))) {
    try { last = lbSnapshot(); } catch (e) { metaSet('lbLastErr', { at: nowISO(), err: e.message }); log('local backup failed:', e.message); return; }
  }
  /* كل نسخة جديدة بتتجرّب فورًا (استرجاع فعلي بالقراءة والمقارنة) */
  const v = metaGet('lbVerify') || {};
  if (v.name !== last.name) { try { bkVerify(last.name); } catch (e) { log('backup verify failed:', e.message); } }
  const c = lbCfg();
  const cp = metaGet('lbCopy') || {};
  if (due && c.dir && cp.day !== day) {
    const r = lbCopy(c.dir, last.name);
    metaSet('lbCopy', { at: nowISO(), day: day, dir: c.dir, ok: r.ok, err: r.err || '' });
    if (!r.ok) log('local backup copy failed:', r.err);
  }
}


/* ---------- النسخة اليومية على الإيميل ---------- */
const zlib = require('zlib');
const mailer = require('./mail.js');
const dpapi = require('./dpapi.js');
const bk = require('./bk.js');
const MAIL_MAX = 24 * 1024 * 1024;
const MAIL_PART = 18 * 1024 * 1024;

function mailCfg() {
  const c = metaGet('mail') || {};
  let pass = '';
  if (c.passEnc) { const p = dpapi.unprotect(c.passEnc); pass = p || ''; }
  if (!pass && c.passPlain) pass = String(c.passPlain);
  return {
    on: !!c.on,
    host: String(c.host || 'smtp.gmail.com').trim(),
    port: +c.port || 465,
    secure: !!c.secure,
    user: String(c.user || '').trim(),
    to: String(c.to || '').trim(),
    hour: Math.max(0, Math.min(23, c.hour == null ? 23 : +c.hour)),
    min: Math.max(0, Math.min(59, c.min == null ? 0 : +c.min)),
    keep: Math.max(1, Math.min(365, +c.keep || 30)),
    fromName: String(c.fromName || 'El-Nahas Server'),
    pass: pass,
    hasPass: !!pass
  };
}
function mailState() {
  const c = mailCfg();
  return { ok: true, on: c.on, host: c.host, port: c.port, secure: c.secure, user: c.user, to: c.to, hour: c.hour, min: c.min, keep: c.keep, hasPass: c.hasPass, last: metaGet('mailLast') || null, test: metaGet('mailTest') || null, log: (metaGet('bkMailLog') || []).slice(-10) };
}
function mailParts(buf, name) {
  if (buf.length <= MAIL_MAX) return [{ filename: name, data: buf }];
  const gz = zlib.gzipSync(buf, { level: 9 });
  if (gz.length <= MAIL_MAX) return [{ filename: name + '.gz', data: gz }];
  const out = [];
  const parts = Math.ceil(gz.length / MAIL_PART);
  for (let i = 0; i < parts; i++) out.push({ filename: name + '.gz.' + String(i + 1).padStart(2, '0'), data: gz.slice(i * MAIL_PART, (i + 1) * MAIL_PART) });
  return out;
}
/* 0.36.101: ترجمة أخطاء الإرسال لمصري مفهوم — الكود التقني بيتخزن في errRaw بس */
function mailErrAr(raw) {
  const t = String(raw || '');
  if (/connect timeout|SMTP timeout|timeout|ETIMEDOUT|timed out/i.test(t)) return 'السيرفر ماردش في الوقت المحدد';
  if (/rejected|\bsend:|RCPT|MAIL FROM|DATA:/i.test(t)) return 'السيرفر رفض استقبال الرسالة';
  if (/login failed|AUTH|535|534|credentials/i.test(t)) return 'بيانات الدخول على الإيميل مرفوضة';
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(t)) return 'مش لاقي سيرفر الإيميل — اتأكد من العنوان';
  if (/ECONNREFUSED/i.test(t)) return 'سيرفر الإيميل رفض الاتصال — اتأكد من البورت';
  if (/certificate|self signed|SSL|TLS/i.test(t)) return 'مشكلة في شهادة الأمان — جرّب بورت 587';
  return 'الرسالة ماوصلتش';
}
async function mailSendDaily(force) {
  const c = mailCfg();
  if (!force) {
    if (!c.on) return { ok: false, err: 'off' };
    if (!c.user || !c.hasPass || !c.to) return { ok: false, err: 'settings incomplete' };
    const l0 = metaGet('mailLast') || {};
    if (l0.day === ymd() && l0.ok) return { ok: true, skipped: true };
    const _n = new Date();
    const passed = _n.getHours() > c.hour || (_n.getHours() === c.hour && _n.getMinutes() >= c.min);
    const okAt = metaGet('mailOkAt') || '';
    const age = okAt ? (Date.now() - new Date(okAt).getTime()) : Infinity;
    if (!passed && age < 24 * 3600 * 1000) return { ok: false, err: 'not time yet' };
    if (l0.at && !l0.ok && (Date.now() - new Date(l0.at).getTime()) < 60 * 60 * 1000) return { ok: false, err: 'retry later' };
  }
  let snap;
  try { snap = lbSnapshot(); } catch (e) {
    const r = { ok: false, err: 'snapshot: ' + e.message, parts: 0, sent: 0 };
    if (!force) metaSet('mailLast', { at: nowISO(), day: ymd(), ok: false, err: r.err, parts: 0, sent: 0 });
    return r;
  }
  let buf, fname = snap.name;
  try { buf = fs.readFileSync(path.join(BKD, snap.name)); } catch (e) { return { ok: false, err: 'read: ' + e.message, parts: 0, sent: 0 }; }
  /* 0.36.107: المرفق مشفر دايمًا — لو الملف مش مشفر لأي سبب بنقفله قبل الإرسال */
  if (!bkkey.isEnc(buf)) buf = bkkey.seal(buf);
  if (!/\.nhbak$/i.test(fname)) fname += '.nhbak';
  const atts = mailParts(buf, fname);
  const body = 'نسخة قاعدة بيانات سيرفر مستشفى النحاس بتاريخ ' + snap.day + '.\nالحجم: ' + Math.round(buf.length / 1024) + ' كيلو بايت.\n' + (atts.length > 1 ? 'اتبعتت على ' + atts.length + ' رسايل لأن حجمها أكبر من حد جيميل 25 ميجا.\n' : '');
  let sent = 0, err = '', errRaw = '';
  for (let i = 0; i < atts.length; i++) {
    const sub = atts.length > 1 ? ('نسخة بيانات المستشفى ' + snap.day + ' - جزء ' + (i + 1) + ' من ' + atts.length) : ('نسخة بيانات المستشفى ' + snap.day);
    let r = await mailer.sendMail(c, { to: c.to, subject: sub, text: body, attachments: [atts[i]] });
    /* 0.36.101: قبل ما نكتب «فشل» بنحاول تاني مرة واحدة */
    if (!r.ok) { await new Promise(x => setTimeout(x, 2500)); r = await mailer.sendMail(c, { to: c.to, subject: sub, text: body, attachments: [atts[i]] }); }
    if (!r.ok) { errRaw = r.err || 'send failed'; err = mailErrAr(errRaw); break; }
    sent++;
  }
  const _uncertain = !!(errRaw && /timeout|closed|ECONNRESET|socket/i.test(errRaw));
  if (_uncertain) err = 'السيرفر ماردش في الوقت المحدد — الرسالة اتبعتت على الأرجح، راجع بريدك';
  const out = { ok: sent === atts.length, uncertain: _uncertain, parts: atts.length, sent: sent, err: err, errRaw: errRaw, day: snap.day, size: buf.length };
  metaSet('mailLast', { at: nowISO(), day: snap.day, ok: out.ok, state: out.ok ? 'ok' : (_uncertain ? 'uncertain' : 'failed'),
    err: err, errRaw: errRaw, parts: atts.length, sent: sent, size: buf.length, to: c.to, enc: true, file: fname });
  if (out.ok) metaSet('mailOkAt', nowISO());
  /* سجل الرفع الخارجي + الاحتفاظ بآخر (keep) نسخة في السجل */
  try {
    const logList = (metaGet('bkMailLog') || []).filter(x => x && x.day !== snap.day);
    logList.push({ at: nowISO(), day: snap.day, ok: out.ok, state: out.ok ? 'ok' : (_uncertain ? 'uncertain' : 'failed'), parts: atts.length, sent: sent, size: buf.length, file: fname, enc: true });
    while (logList.length > c.keep) logList.shift();
    metaSet('bkMailLog', logList);
  } catch (_) {}
  log('mail backup: parts=' + atts.length + ' sent=' + sent + ' ok=' + out.ok + (err ? ' err=' + err : ''));
  return out;
}
function mailTick() { mailSendDaily(false).catch((e) => log('mail tick failed:', e.message)); }

/* ---------- الإغلاق الآمن: نسخة محلية + فلاشة + إيميل ----------
   كل خطوة ليها مهلة، وأي فشل بيتسجل في «سجل الإغلاق» والبرنامج بيكمّل.
   الإغلاق عمره ما بيتعلق بسبب الإيميل أو الفلاشة. */
const CLOSE_MAX_MS = 20000;
const _sleep = (ms) => new Promise(r => setTimeout(r, ms));

function closeCfg() {
  const c = metaGet('closeCfg') || {};
  return { on: c.on !== false, usb: c.usb !== false, mail: c.mail !== false };
}
function closeLogAdd(step, ok, detail) {
  const list = metaGet('closeLog') || [];
  list.push({ at: nowISO(), step: String(step), ok: !!ok, detail: String(detail == null ? '' : detail).slice(0, 300) });
  metaSet('closeLog', list.slice(-40));
}
function dirFree(dir) {
  try { const st2 = fs.statfsSync(dir); return st2.bavail * st2.bsize; } catch (e) { return 0; }
}
/* الفلاشات المتاحة: ويندوز DriveType=2، ولينكس من /media و/run/media و/Volumes */
function usbDrives() {
  const out = [];
  if (process.env.NH_USB_DIR) { out.push({ root: process.env.NH_USB_DIR, label: 'test', free: dirFree(process.env.NH_USB_DIR) }); return out; }
  try {
    if (process.platform === 'win32') {
      const ps = 'Get-CimInstance Win32_LogicalDisk -Filter "DriveType=2" | Select-Object DeviceID,VolumeName,FreeSpace | ConvertTo-Json -Compress';
      const txt = require('child_process').execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', windowsHide: true, timeout: 15000 }) || '';
      let j = [];
      try { j = JSON.parse(txt || '[]'); } catch (e) { j = []; }
      for (const d of (Array.isArray(j) ? j : [j])) {
        if (!d || !d.DeviceID) continue;
        out.push({ root: String(d.DeviceID) + '\\', label: String(d.VolumeName || ''), free: +d.FreeSpace || 0 });
      }
    } else {
      const seen = {};
      for (const base of ['/media', '/run/media', '/Volumes']) {
        let ents = [];
        try { ents = fs.readdirSync(base, { withFileTypes: true }); } catch (e) { continue; }
        for (const e of ents) {
          if (!e.isDirectory()) continue;
          const p1 = path.join(base, e.name);
          const cands = [p1];
          try { for (const s2 of fs.readdirSync(p1)) cands.push(path.join(p1, s2)); } catch (e2) { }
          for (const c of cands) {
            if (seen[c]) continue;
            try { if (fs.statSync(c).isDirectory()) { seen[c] = 1; out.push({ root: c, label: path.basename(c), free: dirFree(c) }); } } catch (e3) { }
          }
        }
      }
    }
  } catch (e) { log('usb detect failed:', e.message); }
  return out;
}
/* نسخ آخر نسخة على أول فلاشة فيها مساحة — لو مفيش فلاشة بيرجع سبب واضح ومش بيفشل */
function usbCopy(name) {
  if (!name) return { ok: false, err: 'مفيش نسخة محلية بعد' };
  const src = path.join(BKD, name);
  if (!fs.existsSync(src)) return { ok: false, err: 'مفيش نسخة النهاردة على القرص' };
  const drives = usbDrives();
  if (!drives.length) { metaSet('usbLast', { at: nowISO(), ok: false, err: 'مفيش فلاشة موصولة' }); return { ok: false, err: 'مفيش فلاشة موصولة' }; }
  const enc = bkEncCfg();
  const need = fs.statSync(src).size + 2 * 1024 * 1024;
  let lastErr = 'مفيش فلاشة فيها مساحة كفاية';
  for (const d of drives) {
    const free = d.free || dirFree(d.root);
    if (free && free < need) { lastErr = 'مساحة الفلاشة مش كفاية (' + Math.round(free / 1048576) + ' ميجا)'; continue; }
    try {
      const dir = path.join(d.root, 'El-Nahas-Backup');
      fs.mkdirSync(dir, { recursive: true });
      let outName = name, bytes = 0;
      const _srcBuf = fs.readFileSync(src);
      if (enc.on && enc.pass && !bkkey.isEnc(_srcBuf)) {
        /* Password-encrypt only plaintext. The daily snapshot is already sealed
           with the server key — encrypting it again made USB copies unrestorable
           with either key alone (double-encrypt bug). */
        if (!/\.nhbak$/i.test(outName)) outName += '.nhbak';
        const buf = bk.encrypt(_srcBuf, enc.pass);
        fs.writeFileSync(path.join(dir, outName), buf);
        bytes = buf.length;
      } else {
        fs.copyFileSync(src, path.join(dir, name));
        bytes = fs.statSync(src).size;
      }
      lbPrune(dir, lbCfg().keep);
      metaSet('usbLast', { at: nowISO(), ok: true, drive: d.root, file: outName, size: bytes });
      return { ok: true, drive: d.root, file: outName, size: bytes };
    } catch (e) { lastErr = e.message; }
  }
  metaSet('usbLast', { at: nowISO(), ok: false, err: lastErr });
  return { ok: false, err: lastErr };
}
async function closeSequence(reason) {
  const c = closeCfg();
  const out = { at: nowISO(), reason: String(reason || ''), steps: [] };
  const t0 = Date.now();
  if (!c.on) { out.skipped = true; metaSet('closeLast', out); return out; }
  /* 1) نسخة النهاردة */
  try {
    const last0 = metaGet('lbLast') || {};
    if (last0.day === ymd() && last0.name && fs.existsSync(path.join(BKD, last0.name))) {
      out.steps.push({ step: 'snapshot', ok: true, skipped: true, name: last0.name });
    } else {
      const sn = lbSnapshot();
      out.steps.push({ step: 'snapshot', ok: true, name: sn.name, size: sn.size });
      closeLogAdd('نسخة محلية', true, sn.name);
    }
  } catch (e) {
    out.steps.push({ step: 'snapshot', ok: false, err: e.message });
    closeLogAdd('نسخة محلية', false, e.message);
  }
  const last = metaGet('lbLast') || {};
  /* 2) الفلاشة */
  if (c.usb) {
    try {
      const r = usbCopy(last.name);
      out.steps.push(Object.assign({ step: 'usb' }, r));
      closeLogAdd('نسخ على الفلاشة', r.ok, r.ok ? (r.drive + ' — ' + r.file) : r.err);
    } catch (e) {
      out.steps.push({ step: 'usb', ok: false, err: e.message });
      closeLogAdd('نسخ على الفلاشة', false, e.message);
    }
  }
  /* 3) الإيميل — محاولتين، ومش بيوقف الإغلاق */
  if (c.mail) {
    const mc = mailCfg();
    if (!mc.on || !mc.user || !mc.hasPass || !mc.to) {
      out.steps.push({ step: 'mail', ok: false, err: 'إعدادات الإيميل مش كاملة' });
      closeLogAdd('إرسال إيميل', false, 'إعدادات الإيميل مش كاملة — تتحط من الإعدادات');
    } else {
      let r = null;
      for (let i = 0; i < 2; i++) {
        try { r = await mailSendDaily(true); } catch (e) { r = { ok: false, err: e.message }; }
        if (r && r.ok) break;
        if (i === 0) await _sleep(3000);
      }
      const okM = !!(r && r.ok);
      out.steps.push({ step: 'mail', ok: okM, err: okM ? '' : String((r && r.err) || 'فشل') });
      closeLogAdd('إرسال إيميل', okM, okM ? ('تم — ' + String((r && (r.file || r.files)) || '')) : String((r && r.err) || 'فشل'));
    }
  }
  out.ms = Date.now() - t0;
  metaSet('closeLast', out);
  log('close sequence:', JSON.stringify(out).slice(0, 400));
  return out;
}
async function runClose(reason) {
  const t0 = Date.now();
  try { await Promise.race([closeSequence(reason), _sleep(CLOSE_MAX_MS)]); }
  catch (e) { log('close sequence error:', e.message); }
  log('close done in', Date.now() - t0, 'ms');
}
/* فحص مسار النسخة: موجود؟ مكتوب عليه؟ مساحة؟ وعلى درايف النظام؟
   بيتنفذ async وبمهلة 3 ثواني — لأن بعض المسارات الغريبة (زي /proc) بتعلق الـmkdir العودي. */
const fsp = fs.promises;
async function ensureDirPath(d) {
  const missing = [];
  let cur = d;
  for (let k = 0; k < 40; k++) {
    let stt = null;
    try { stt = await fsp.stat(cur); } catch (e) { stt = null; }
    if (stt) {
      if (!stt.isDirectory()) { const err = new Error('المسار موجود بس ده ملف مش فولدر'); err.code = 'ENOTDIR2'; throw err; }
      break;
    }
    missing.unshift(cur);
    const up = path.dirname(cur);
    if (up === cur) throw new Error('المسار مش صالح');
    cur = up;
  }
  for (const m of missing) await fsp.mkdir(m);
  return missing.length > 0;
}
async function pathCheckWork(d) {
  const out = { dir: d, exists: false, dirOk: false, writable: false, free: 0, systemDrive: false, created: false, err: '' };
  if (!d) { out.err = 'اكتب المسار الأول'; return out; }
  try {
    out.created = await ensureDirPath(d);
    const stt = await fsp.stat(d);
    out.exists = true;
    out.dirOk = stt.isDirectory();
  } catch (e) {
    out.err = (e && e.code === 'ENOTDIR2') ? e.message : ('المسار مش موجود ومش قادر أعمله: ' + (e && e.message));
    return out;
  }
  const f = path.join(d, '.nh-write-test-' + Date.now() + '.tmp');
  try { await fsp.writeFile(f, 'ok'); await fsp.rm(f, { force: true }); out.writable = true; }
  catch (e) { out.err = 'مش قادر أكتب في المسار: ' + (e && e.message); }
  out.free = dirFree(d);
  if (process.platform === 'win32') {
    const sys = String(process.env.SystemDrive || 'C:').toUpperCase();
    out.systemDrive = d.replace(/\//g, '\\').toUpperCase().indexOf(sys) === 0;
  }
  return out;
}
async function pathCheck(dir) {
  const d = String(dir || '').trim();
  const t = await Promise.race([
    pathCheckWork(d).catch(e => ({ dir: d, exists: false, dirOk: false, writable: false, free: 0, systemDrive: false, created: false, err: String(e && e.message) })),
    _sleep(3000).then(() => ({ timeout: true }))
  ]);
  if (t && t.timeout) return { dir: d, exists: false, dirOk: false, writable: false, free: 0, systemDrive: false, created: false, err: 'المسار مش بيرد (أكتر من 3 ثواني) — جرّب مسار تاني' };
  return t;
}

const updater = makeUpdater({ ROOT: ROOT, DATA: DATA, APP_VER: APP_VER, log: log, metaGet: metaGet, metaSet: metaSet,
  dbFile: () => DBF,
  dbCounts: () => { try { return { rows: st('SELECT COUNT(*) c FROM rec').get().c, users: st('SELECT COUNT(*) c FROM users').get().c }; } catch (_) { return null; } },
  checkpoint: () => { try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch (_) {} } });
const isAdmin = u => !!u && (u.role === 'admin' || u.role === 'dev');   /* 0.36.100: المطور أعلى صلاحية */
/* 0.36.93: حساب المطور (GAMA SOLUTIONS) — مش دور مستشفى، ومحدش يشوفه */
const isDev = u => !!u && (u.role === 'dev');

/* ---------- صلاحيات على السيرفر (0.11.0) ----------
   كل مجموعة بيانات مربوطة بالشاشات اللي ليها حق تشوفها أو تكتبها.
   المدير بيشوف ويكتب كل حاجة. غيره بيتفلتر له الحالة قبل ما تنزل الجهاز،
   وأي كتابة لمجموعة مش من حقه بترجع 403. */
const COLL_PAGES = {
  /* 0.36.91: مجموعات كانت بتتحفظ محليًا ومش معروفة للسيرفر (كانت بتترفض أو متتزامنش) */
  prepays: ['patients', 'invoices', 'accounts', 'reports'],
  purInv: ['materials', 'stock', 'accounts', 'reports'],
  maintOrders: ['assets', 'maintenance', 'materials', 'accounts', 'reports'],
  insPays: ['ins', 'hr', 'accounts'],
  apprReq: ['banks', 'accounts', 'invoices'],
  refunds: ['invoices', 'accounts', 'pharmacy', 'reports'],
  assets: ['assets', 'accounts'],
  disposals: ['assets'],
  locations: ['stkloc', 'stock'],
  honor: ['honor', 'hr'],
  shareholders: ['shareholders', 'capital', 'accounts'],
  shAcc: ['shareholders', 'accounts'],
  shDiv: ['shareholders', 'accounts'],
  shareTx: ['shareholders', 'capital'],
  eiDocs: ['einvoice', 'invoices'],
  maintenance: ['maintenance', 'assets'],
  calibration: ['calibration', 'maintenance'],
  incubators: ['incubators', 'nursing'],
  morgue: ['morgue', 'nursing'],
  ambulance: ['ambulance', 'er'],
  infection: ['infection', 'quality'],
  bmMembers: ['boardmtg'],
  bmMeetings: ['boardmtg'],
  bmActs: ['boardmtg'],
  jobDesc: ['jobdesc', 'hr'],
  nursingCalls: ['nursing'],
  shifts: ['shifts', 'shiftgrid', 'hr'],
  petty: ['petty', 'accounts'],
  pettyTx: ['petty', 'accounts'],
  quality: ['quality'],
  shiftAssign: ['shiftgrid', 'shifts', 'hr'],
  shiftSwap: ['shiftswap', 'shifts', 'hr'],
  attPunch: ['att', 'attimp', 'hr'],
  auths: ['insurance', 'claims'],
  waLog: ['patients','invoices','queue','lab','rad'],
  shiftHandovers: ['nursing','inpatient','er','invoices','queue'],
  bloodUnits: ['bloodbank','lab','or','er','nursing'],
  bloodIssues: ['bloodbank','lab','or','er','nursing'],
  cssdCycles: ['cssd','or','nursing','lab'],
  transportReqs: ['ambulance','er','reception','queue'],
  safetyEvents: ['quality','infection','incidents'],
  patients: ['patients', 'queue', 'inpatient', 'er', 'or', 'lab', 'pharmacy', 'invoices', 'nursing', 'claims', 'insurance'],
  charges: ['patients', 'invoices', 'accounts'],
  allergies: ['patients'],
  medHist: ['patients'],
  dxs: ['patients'],
  plans: ['patients'],
  consents: ['patients'],
  incidents: ['incidents', 'patients'],
  appts: ['queue', 'patients'],
  invoices: ['invoices', 'accounts', 'reports'],
  pays: ['invoices', 'accounts', 'reports'],
  items: ['stock', 'pharmacy', 'materials'],
  moves: ['stock', 'pharmacy', 'materials'],
  expenses: ['accounts', 'reports', 'materials'],
  closings: ['accounts', 'reports'],
  clinics: ['settings', 'queue'],
  doctors: ['settings', 'queue', 'patients'],
  services: ['settings', 'invoices'],
  govs: ['settings', 'patients'],
  departments: ['settings', 'hr'],
  ors: ['or', 'settings'],
  beds: ['inpatient', 'settings', 'board'],
  admissions: ['inpatient', 'nursing', 'er'],
  er: ['er', 'inpatient'],
  surgeries: ['or'],
  orders: ['orders', 'lab', 'rad', 'nursing', 'pharmacy'],
  docSettles: ['or', 'accounts'],
  assetCounts: ['assets', 'capital', 'accounts'],
  suppliers: ['materials', 'stock'],
  purchases: ['materials'],
  employees: ['hr', 'payroll', 'chat', 'nursing', 'inpatient', 'er', 'or', 'queue', 'patients'],
  att: ['hr'],
  payrolls: ['payroll', 'hr'],
  payers: ['insurance', 'claims', 'settings'],
  compPays: ['insurance', 'claims'],
  advances: ['payroll', 'hr'],
  accounts: ['accounts'],
  banks: ['accounts'],
  jrnl: ['accounts', 'reports'],
  labTests: ['lab', 'settings'],
  claims: ['claims', 'insurance'],
  rxs: ['pharmacy'],
  returns: ['pharmacy'],
  leaves: ['hr'],
  ot: ['hr'],
  pen: ['hr'],
  units: ['hr', 'settings'],
  empDocs: ['hr'],
  audit: ['settings', 'reports'],
  costCenters: ['accounts', 'settings'],
  expCats: ['accounts', 'settings'],
  counts: ['stock'],
  custody: ['stock'],
  periods: ['accounts', 'settings'],
  chatGroups: ['chat'],
  msgs: ['chat'],
  instrs: ['chat'],
  /* 0.36.130: مجموعات كانت بتترفض لأنها مش معروفة للسيرفر */
  poRecvs: ['materials', 'stock'],
  rfqs: ['materials'],
  rfqQuotes: ['materials'],
  preqs: ['materials', 'stock'],
  supPays: ['materials', 'accounts'],
  ctTerms: ['ct', 'settings'],
  ctTypes: ['ct', 'settings'],
  subs: ['ct', 'mkt'],
  mktItems: ['mkt'],
  mktTasks: ['mkt'],
  mealTpl: ['meals'],
  meals: ['meals'],
  soap: ['patients', 'nursing'],
  docPays: ['accounts', 'or', 'reports'],
  docRates: ['accounts', 'or', 'settings'],
  orCats: ['or', 'settings'],
  orOps: ['or', 'settings']
};
/* بيانات مرجعية كل الشاشات محتاجاها (مش فيها بيانات مرضى ولا فلوس) */
/* hasOwnProperty, not truthiness: COLL_PAGES['__proto__']/'constructor' are
   inherited and truthy — a bare lookup would allowlist the poison colls. */
const isColl = c => Object.prototype.hasOwnProperty.call(COLL_PAGES, c);
const CORE_COLLS = ['cfg', 'govs', '_id', 'clinics', 'doctors', 'services', 'departments', 'units', 'items'];
/* ---------- 0.36.123: صلاحيات على مستوى الفعل مش المجموعة ----------
   الشاشة بتخفي الزرار، وده مش كفاية: أي حد يقدر يبعت نداء مباشر للسيرفر.
   هنا بنفحص الفعل نفسه (خصم/حذف فاتورة/تقفيل/رد نقدي/تعديل سعر/حركة مخزون/مصروف)
   قبل أي كتابة، والقرار 403 برسالة عربية واضحة + سطر في سجل التدقيق. */
function userActs(u){ return (u && u.perm && Array.isArray(u.perm.acts)) ? u.perm.acts : []; }
function hasAct(u, act){ if(!u) return false; if(u.role === 'admin' || u.role === 'dev') return true; return userActs(u).includes(act); }
const ACT_NAME = {
  discount: 'عمل خصم', delInv: 'حذف فاتورة', closeDay: 'تقفيلة اليوم', refund: 'رد نقدي',
  priceEdit: 'تعديل الأسعار', stockEdit: 'تعديل المخزون', issueDept: 'صرف مخزون للأقسام',
  expense: 'تسجيل مصروف', cashEdit: 'الخزينة والبنوك', jrnlDel: 'حذف تسوية يدوية',
  countApprove: 'اعتماد فروق الجرد', payrollRun: 'كشف الرواتب', deptEdit: 'سجلات الأقسام',
  custodyEdit: 'العهد', poRecv: 'استلام مشتريات', poNew: 'أمر شراء',
  collect: 'تحصيل مبلغ', chargeAdd: 'تحميل خدمة على حساب المريض',
  expApprove: 'اعتماد مصروف', jrnlEdit: 'تعديل قيد مرحّل', countApprove: 'اعتماد فروق جرد', periodClose: 'فتح/قفل فترة مالية',
  eiIssue: 'الفاتورة الإلكترونية', patientEdit: 'تسجيل وتعديل بيانات المرضى',
  chatUse: 'الشات', chatAdmin: 'إدارة مجموعات الشات', instrSend: 'إرسال تعليمات'
};
const DEL_ACT = {
  invoices: 'delInv', refunds: 'refund', expenses: 'expense', closings: 'closeDay', moves: 'stockEdit',
  counts: 'countApprove', banks: 'cashEdit', jrnl: 'jrnlDel', advances: 'cashEdit', supPays: 'cashEdit',
  payrolls: 'payrollRun', assets: 'deptEdit', disposals: 'deptEdit', maintOrders: 'deptEdit',
  purInv: 'poRecv', purchases: 'poNew', poRecvs: 'poRecv', prepays: 'cashEdit', charges: 'chargeAdd', docSettles: 'cashEdit',
  custody: 'custodyEdit', pays: 'cashEdit', employees: 'empEdit', doctors: 'cfgEdit', eiDocs: 'eiIssue',
  clinics: 'cfgEdit', services: 'priceEdit', departments: 'unitEdit', units: 'unitEdit',
  beds: 'roomRate', ors: 'orManage', labTests: 'labTest', payers: 'payerEdit',
  costCenters: 'cfgEdit', expCats: 'cfgEdit', docPays: 'cashEdit', docRates: 'cashEdit',
  orCats: 'orManage', orOps: 'orManage'
};
const NEW_ACT = { closings: 'closeDay', services: 'priceEdit', refunds: 'refund' };
const PRICE_FIELDS = ['price', 'price2', 'cost', 'buy', 'sell', 'sellDisc', 'examFee', 'roomPrice', 'privatePrice', 'fee', 'amount'];
/* Auto-expense sources are an EXACT allowlist (the old prefix regex let anyone
   forge src:'issueX' and skip the expense act). Each must link to a real source
   document (in DB or the same batch) and, where checkable, match its amount. */
const AUTO_EXP_SRC = ['issue', 'dispose', 'count', 'cogs', 'maintLabor', 'maintParts', 'maintDirect', 'payroll', 'po', 'supplierPay', 'er', 'custody', 'custodyRet'];
const AUTO_EXP_COLL = { issue: 'departments', dispose: 'items', count: 'counts', cogs: 'invoices',
  maintLabor: 'maintOrders', maintParts: 'maintOrders', maintDirect: 'maintOrders',
  payroll: 'payrolls', po: 'purchases', supplierPay: 'supPays', er: 'er', custody: 'custody', custodyRet: 'custody' };
function _batchOrDb(b, coll, id) {
  const rows = (b && b.ops && b.ops[coll]) || [];
  const hit = rows.find(x => x && +x.id === +id);
  return hit || _recJson(coll, id);
}
function _autoExpenseOk(b, r, old) {
  const src = String(r.src || '');
  if (!AUTO_EXP_SRC.includes(src)) return false;
  const amt = +r.amt || 0;
  if (!amt) return false;
  if (old && String(old.src || '') === src && +old.ref === +r.ref && Math.abs((+old.amt || 0) - amt) < 0.005) return true;
  const ref = +r.ref || 0;
  if (!ref) return false;
  const doc = _batchOrDb(b, AUTO_EXP_COLL[src], ref);
  if (!doc) return false;
  const near = v => v != null && isFinite(+v) && Math.abs(Math.abs(+v) - Math.abs(amt)) <= Math.max(1, Math.abs(amt) * 0.02);
  if (src === 'maintLabor') return near(doc.labor && doc.labor.amt);
  if (src === 'maintDirect') return near(doc.direct && doc.direct.amt);
  if (src === 'maintParts') {
    const parts = Array.isArray(doc.parts) ? doc.parts : [];
    const sum = parts.reduce((t, l) => t + ((+l.qty || 1) * (+l.price || +l.cost || 0)), 0);
    return sum > 0 ? near(sum) : parts.length > 0;
  }
  if (src === 'supplierPay') return near(doc.amt);
  if (src === 'po') return near(doc.total != null ? doc.total : (doc.items || []).reduce((t, l) => t + ((+l.qty || 0) * (+l.price || 0)), 0));
  if (src === 'payroll') return near(doc.net != null ? doc.net : (doc.total != null ? doc.total : (doc.lines || []).reduce((t, l) => t + (+l.net || 0), 0)));
  if (src === 'er') return near(doc.fee);
  if (src === 'custody' || src === 'custodyRet') return near(doc.amt != null ? doc.amt : doc.val);
  if (src === 'count' && doc.tot != null && near(doc.tot)) return true;
  /* Stock-derived (issue/dispose/cogs/count): the out-moves that generated the
     cost must be in this same batch, and the amount may not exceed their cost. */
  const moves = ((b && b.ops && b.ops.moves) || []).filter(m => m && m.type === 'out' && +m.qty > 0);
  if (!moves.length) return false;
  let cost = 0;
  for (const m of moves) {
    const it = _batchOrDb(b, 'items', m.item) || {};
    cost += (+m.qty || 0) * Math.max(+it.buy || 0, +it.cost || 0);
  }
  return cost > 0 && Math.abs(amt) <= cost * 1.02 + 1;
}
function _recJson(coll, id){ try { const r = st('SELECT json FROM rec WHERE coll=? AND id=?').get(String(coll), +id); return r ? JSON.parse(r.json) : null; } catch (e) { return null; } }
/* ---------- الشات: هوية وخصوصية وإنفاذ على السيرفر ----------
   الرسايل الخاصة مش بيانات مستشفى عامة: المدير والمطور نفسهم ما يشوفوش
   محادثة فردية مش طرف فيها، ولا رسايل مجموعة مش عضو فيها. الفلترة هنا
   بتتطبق في filterState وfilterRow (دلتا) على الكل، والحفظ في actViolations.
   هوية الشات: رقم موظف (number) لو المستخدم مربوط/متطابق مع موظف،
   وإلا 'u:<username>'. thr فردي جديد 'd:<encA>~<encB>' (encodeURIComponent
   لكل هوية، مرتبة من العميل) والقديم 'd:<empId>-<empId>' لسه بيتم قراءته. */
const CHAT_COLLS = ['chatGroups', 'msgs', 'instrs'];
const CHAT_DEPT_DEFAULTS = ['استقبال', 'تمريض', 'معمل', 'صيدلية', 'حسابات', 'إدارة'];
const CHAT_DEPT_KEYS = { 'استقبال': ['استقبال'], 'تمريض': ['تمريض', 'ممرض'], 'معمل': ['معمل', 'أشعة', 'فني'],
  'صيدلية': ['صيدل'], 'حسابات': ['حساب', 'محاسب'], 'إدارة': ['مدير', 'إدارة', 'سكرتير'] };
const CHAT_ROLE_DEPT = { reception: 'استقبال', nurse: 'تمريض', nursing: 'تمريض', pharmacist: 'صيدلية',
  lab: 'معمل', radiology: 'معمل', cashier: 'حسابات', fin: 'حسابات', hr: 'إدارة', admin: 'إدارة' };

function chatNormName(s) {
  /* نفس تطبيع الواجهة بالحرف عشان الهوية ما تختلفش بين الجهاز والسيرفر */
  let n = String(s == null ? '' : s).trim().replace(/\s+/g, ' ');
  n = n.replace(/\s*[—–]\s*.*$/, '').trim();
  n = n.replace(/[\u064B-\u0652\u0670\u0640]/g, '');
  n = n.replace(/^(أ\.|د\.|م\.|الأستاذة?|الدكتورة?|المهندسة?|أستاذة?|دكتورة?|مهندسة?)\s*/, '');
  return n.replace(/\s+/g, ' ').trim().toLowerCase();
}
/* هوية صالحة من أي حقل (from/by/members/readBy): رقم موظف أو 'u:<username>' */
function chatIdOf(v) {
  if (typeof v === 'number') return (Number.isInteger(v) && v > 0) ? v : null;
  if (typeof v === 'string') {
    const s = v.trim();
    if (/^\d+$/.test(s)) { const n = +s; return n > 0 ? n : null; }
    if (s.startsWith('u:') && s.length > 2) return s;
  }
  return null;
}
const chatIdEq = (a, b) => { const x = chatIdOf(a), y = chatIdOf(b); return x !== null && y !== null && String(x) === String(y); };
function chatParseThr(thr) {
  const t = String(thr || '');
  if (t === 'i:all') return { kind: 'instrAll' };
  if (t.startsWith('g:')) { const gid = +t.slice(2); return (Number.isInteger(gid) && gid > 0) ? { kind: 'group', gid: gid } : null; }
  if (t.startsWith('d:')) {
    const rest = t.slice(2);
    if (rest.includes('~')) {
      const parts = rest.split('~');
      if (parts.length !== 2) return null;
      let a, b;
      try { a = chatIdOf(decodeURIComponent(parts[0])); b = chatIdOf(decodeURIComponent(parts[1])); } catch (e) { return null; }
      return (a !== null && b !== null) ? { kind: 'dm', parts: [a, b] } : null;
    }
    const m = /^(\d+)-(\d+)$/.exec(rest);                        /* legacy 'd:<empId>-<empId>' */
    if (m) return { kind: 'dm', parts: [+m[1], +m[2]] };
  }
  return null;
}
function _collRows(coll) {
  try { return st('SELECT json FROM rec WHERE coll=?').all(String(coll)).map(r => { try { return JSON.parse(r.json); } catch (e) { return null; } }).filter(Boolean); }
  catch (e) { return []; }
}
/* سياق الشات (موظفين/مجموعات/تعليمات) — من الحالة المعطاة أو من القاعدة بكاش على رقم النسخة */
let _chatCtxCache = { ver: -1, ctx: null };
function chatCtx(state) {
  if (state) return { employees: state.employees || [], doctors: state.doctors || [], departments: state.departments || [],
    groups: state.chatGroups || [], instrs: state.instrs || [] };
  const ver = getVer();
  if (_chatCtxCache.ctx && _chatCtxCache.ver === ver) return _chatCtxCache.ctx;
  const ctx = { employees: _collRows('employees'), doctors: _collRows('doctors'), departments: _collRows('departments'),
    groups: _collRows('chatGroups'), instrs: _collRows('instrs') };
  _chatCtxCache = { ver: ver, ctx: ctx };
  return ctx;
}
/* ترتيب الهوية: empId مربوط ← تطابق اسم مطبّع مع موظف نشط (وحيد) ← docId ← طبيب ← موظف بنفس الاسم ← 'u:<username>' */
function chatIdentity(u, ctx) {
  ctx = ctx || chatCtx();
  const emps = (ctx.employees || []).filter(e => e && +e.id > 0);
  const active = emps.filter(e => e.active !== false && !e.deleted);
  if (u && u.empId != null && +u.empId > 0) {
    const emp = emps.find(e => +e.id === +u.empId) || null;
    return { id: +u.empId, empId: +u.empId, emp: emp };
  }
  const byName = (name) => {
    const n = chatNormName(name);
    if (!n) return null;
    const hits = active.filter(e => chatNormName(e.name) === n);
    return hits.length === 1 ? hits[0] : null;                  /* اسم مكرر: مش هنخمّن صاحب الرسايل */
  };
  let emp = byName(u && u.name);
  if (!emp && u && u.docId != null && +u.docId > 0) {
    const doc = (ctx.doctors || []).find(d => d && +d.id === +u.docId);
    if (doc) emp = byName(doc.name);
  }
  if (emp) return { id: +emp.id, empId: +emp.id, emp: emp };
  return { id: 'u:' + String((u && u.u) || ''), empId: null, emp: null };
}
let _chatIdentCache = { ver: -1, map: new Map() };
function chatIdentityCached(u) {
  const ver = getVer();
  if (_chatIdentCache.ver !== ver) _chatIdentCache = { ver: ver, map: new Map() };
  const key = [u && u.u, u && u.empId, u && u.docId, u && u.name, u && u.role].join('|');
  let hit = _chatIdentCache.map.get(key);
  if (!hit) {
    if (_chatIdentCache.map.size > 64) _chatIdentCache.map.clear();
    hit = chatIdentity(u, chatCtx());
    _chatIdentCache.map.set(key, hit);
  }
  return hit;
}
const chatCanUse = u => hasAct(u, 'chatUse');                   /* admin/dev داخلين في hasAct */
const chatManage = u => hasAct(u, 'chatAdmin') || (!!u && u.role === 'admin');
const chatInstrPriv = u => hasAct(u, 'instrSend') || chatManage(u);
function chatDeptName(v, ctx) {
  if (v == null || v === '') return '';
  if (typeof v === 'number' || /^\d+$/.test(String(v))) {
    const d = ((ctx && ctx.departments) || []).find(x => x && +x.id === +v);
    return d ? String(d.name || '') : '';
  }
  return String(v);
}
function chatDeptMatch(emp, dept, ctx) {
  const d = chatDeptName(dept, ctx).trim();
  if (!emp || !d) return false;
  const j = String(emp.job || '') + ' ' + chatDeptName(emp.dept, ctx) + ' ' + chatDeptName(emp.department, ctx);
  const k = Object.keys(CHAT_DEPT_KEYS).find(x => d.includes(x));
  if (!k) return j.includes(d);
  return CHAT_DEPT_KEYS[k].some(w => j.includes(w));
}
/* عضوية مجموعة: all = أي مستخدم شات · dept = قسم/وظيفة الموظف أو دور المستخدم ·
   custom = قايمة الأعضاء (أرقام موظفين أو 'u:<username>'). الحذف الناعم مش بيغيّر العضوية
   عشان صف المجموعة المحذوفة يوصل لأعضائها ويتشال من عندهم. */
function chatGroupMember(u, ident, g, ctx) {
  if (!g) return false;
  if (g.kind === 'all') return true;
  if (g.kind === 'dept') {
    const dept = (g.dept != null && g.dept !== '') ? g.dept : g.name;
    if (ident.emp && ident.emp.active !== false && !ident.emp.deleted && chatDeptMatch(ident.emp, dept, ctx)) return true;
    const dn = chatDeptName(dept, ctx);
    const rd = CHAT_ROLE_DEPT[String((u && u.role) || '')];
    if (rd && dn.includes(rd)) return true;
    if (dn && dn === String((u && u.role) || '')) return true;
    return false;
  }
  return (Array.isArray(g.members) ? g.members : []).some(m => chatIdEq(m, ident.id));
}
function chatInstrVisible(u, ident, row, ctx) {
  if (!row) return false;
  if (chatInstrPriv(u)) return true;
  if (chatIdEq(row.by, ident.id)) return true;                  /* صاحب التعليم يشوف تعليمه */
  if (row.toKind === 'group' || (row.toKind !== 'all' && +row.groupId > 0)) {
    const g = (ctx.groups || []).find(x => x && +x.id === +row.groupId);
    return !!g && chatGroupMember(u, ident, g, ctx);
  }
  return true;                                                  /* toKind all: كل مستخدمي الشات */
}
/* صف شات واحد يتشاف ولا لأ — بتتطبق على المدير والمطور زي أي حد */
function chatRowVisible(u, coll, row, ctx, ident) {
  if (!row || typeof row !== 'object' || !chatCanUse(u)) return false;
  ctx = ctx || chatCtx();
  ident = ident || chatIdentityCached(u);
  if (coll === 'chatGroups') {
    if (row.kind === 'all') return true;
    if (chatGroupMember(u, ident, row, ctx)) return true;
    return chatManage(u);                                       /* إدارة الشات تشوف هيكل المجموعات، مش رسايلها */
  }
  if (coll === 'instrs') return chatInstrVisible(u, ident, row, ctx);
  if (coll === 'msgs') {
    const t = chatParseThr(row.thr);
    if (!t) return false;
    if (t.kind === 'dm') return t.parts.some(p => chatIdEq(p, ident.id));
    if (t.kind === 'instrAll') return true;                     /* قناة التعليمات العامة */
    const g = (ctx.groups || []).find(x => x && +x.id === t.gid);
    if (!g) return false;
    if (chatGroupMember(u, ident, g, ctx)) return true;
    if (row.kind === 'instr' && +row.instr > 0) {               /* رسالة تعليم: اللي يقدر يشوف التعليم نفسه */
      const ins = (ctx.instrs || []).find(x => x && +x.id === +row.instr);
      if (ins) return chatInstrVisible(u, ident, ins, ctx);
    }
    return false;
  }
  return false;
}
/* مقارنة صفوف الشات من غير حقول التزامن (rev/updated*) */
const _chatSkipKeys = { rev: 1, updatedAt: 1, updatedBy: 1, updated_at: 1, _base: 1, _wn: 1 };
function _chatCanon(v) {
  if (Array.isArray(v)) return '[' + v.map(_chatCanon).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).filter(k => !_chatSkipKeys[k]).sort()
    .map(k => JSON.stringify(k) + ':' + _chatCanon(v[k])).join(',') + '}';
  return JSON.stringify(v === undefined ? null : v);
}
const _chatSame = (a, b) => _chatCanon(a) === _chatCanon(b);
function _chatDiffFields(old, r, except) {
  const keys = new Set([].concat(Object.keys(old || {}), Object.keys(r || {})));
  const out = [];
  for (const k of keys) {
    if (_chatSkipKeys[k] || (except && except.includes(k))) continue;
    if (!_chatSame(old ? old[k] : undefined, r ? r[k] : undefined)) out.push(k);
  }
  return out;
}
/* readBy: إضافة نفسي بس، من غير حذف ولا إضافة حد تاني */
function _chatReadByOk(old, r, ident) {
  const o = (Array.isArray(old.readBy) ? old.readBy : []).map(x => String(chatIdOf(x)));
  if (!Array.isArray(r.readBy)) return o.length === 0;
  const n = r.readBy.map(x => String(chatIdOf(x)));
  if (n.some(x => x === 'null')) return false;
  for (const x of o) if (!n.includes(x)) return false;
  for (const x of n) if (!o.includes(x) && x !== String(ident.id)) return false;
  return true;
}
/* acked: إقرارات جديدة باسمي بس، والقديمة ما بتتمسحش ولا تتعدل */
function _chatAckOk(old, r, ident) {
  const o = Array.isArray(old.acked) ? old.acked : [];
  if (!Array.isArray(r.acked)) return o.length === 0;
  const pool = r.acked.slice();
  for (const a of o) {
    const i = pool.findIndex(x => _chatSame(x, a));
    if (i < 0) return false;
    pool.splice(i, 1);
  }
  return pool.every(x => x && chatIdEq(x.e, ident.id));
}
function _chatIsDefaultSeed(r) {
  const name = String((r && r.name) || '').trim();
  const emptyMembers = !Array.isArray(r && r.members) || r.members.length === 0;
  if (!emptyMembers) return false;
  if (r.kind === 'all') return name === 'كل الموظفين';
  if (r.kind === 'dept') return CHAT_DEPT_DEFAULTS.includes(name) &&
    (r.dept == null || r.dept === '' || String(r.dept) === name);
  return false;
}
/* عميل بيبذر المجموعات الافتراضية وهو مش شايف مجموعات الأقسام اللي مش عضو فيها:
   البذرة المكررة بتتشال من الحفظة بهدوء بدل ما تسمّم الحفظ كله بـ403 أو تعمل مجموعة مكررة. */
function chatDropSeedDups(u, b) {
  const rows = (b && b.ops && b.ops.chatGroups) || [];
  if (!rows.length || chatManage(u)) return;
  const base = chatCtx();
  const seen = new Set();
  b.ops.chatGroups = rows.filter(r => {
    if (!r || r.id == null || _recJson('chatGroups', r.id) || !_chatIsDefaultSeed(r)) return true;
    const name = String(r.name || '').trim();
    const exists = base.groups.some(g => g && !g.deleted &&
      ((r.kind === 'all' && g.kind === 'all') || String(g.name || '').trim() === name));
    const key = r.kind + '|' + name;
    if (exists || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
/* إنفاذ حفظ الشات — بيتنادى من actViolations وبيتطبق على المدير كمان */
function chatViolations(u, b, push) {
  const ops = (b && b.ops) || {}, del = (b && b.del) || {};
  if (!CHAT_COLLS.some(c => (ops[c] || []).length || (del[c] || []).length)) return;
  const base = chatCtx();
  const groups = new Map(), instrs = new Map();
  for (const g of base.groups) if (g && +g.id > 0) groups.set(+g.id, g);
  for (const g of (ops.chatGroups || [])) if (g && +g.id > 0) groups.set(+g.id, g);  /* مجموعة ورسالتها في نفس الحفظة */
  for (const i of base.instrs) if (i && +i.id > 0) instrs.set(+i.id, i);
  for (const i of (ops.instrs || [])) if (i && +i.id > 0) instrs.set(+i.id, i);
  const ctx = Object.assign({}, base, { groups: Array.from(groups.values()), instrs: Array.from(instrs.values()) });
  const ident = chatIdentity(u, base);
  const canUse = chatCanUse(u), manage = chatManage(u), instrPriv = chatInstrPriv(u);

  for (const id of (del.msgs || [])) if (!manage) push('chatAdmin', 'حذف رسالة شات — لإدارة الشات بس');
  for (const id of (del.chatGroups || [])) if (!manage) push('chatAdmin', 'حذف مجموعة شات — لإدارة الشات بس');
  for (const id of (del.instrs || [])) if (!instrPriv) push('instrSend', 'حذف تعليم — لصاحب صلاحية التعليمات بس');

  for (const r of (ops.chatGroups || [])) {
    if (!r || r.id == null) continue;
    const old = _recJson('chatGroups', r.id);
    if (old && _chatSame(old, r)) continue;
    if (!['all', 'dept', 'custom'].includes(String(r.kind || ''))) { push('chatAdmin', 'نوع مجموعة شات غير معروف'); continue; }
    if (manage) continue;
    if (!old && canUse && _chatIsDefaultSeed(r)) {
      const name = String(r.name || '').trim();
      const exists = base.groups.some(g => g && !g.deleted &&
        ((r.kind === 'all' && g.kind === 'all') || String(g.name || '').trim() === name));
      if (!exists) continue;                                    /* بذر المجموعات الافتراضية أول مرة */
    }
    push('chatAdmin', (old ? 'تعديل' : 'إنشاء') + ' مجموعة شات — لإدارة الشات بس');
  }

  for (const r of (ops.msgs || [])) {
    if (!r || r.id == null) continue;
    const old = _recJson('msgs', r.id);
    if (!old) {
      if (!canUse) { push('chatUse', 'إرسال رسالة شات من غير صلاحية الشات'); continue; }
      if (!chatIdEq(r.from, ident.id)) { push('chatUse', 'رسالة شات باسم حد تاني — المرسل لازم يكون انت'); continue; }
      if (r.kind === 'instr' && !hasAct(u, 'instrSend')) { push('instrSend', 'رسالة تعليم من غير صلاحية إرسال التعليمات'); continue; }
      const t = chatParseThr(r.thr);
      let okThr = false;
      if (t && t.kind === 'dm') okThr = t.parts.some(p => chatIdEq(p, ident.id));
      else if (t && t.kind === 'group') {
        const g = groups.get(t.gid);
        if (g && !g.deleted) {
          okThr = chatGroupMember(u, ident, g, ctx);
          if (!okThr && r.kind === 'instr' && +r.instr > 0) {
            /* صاحب التعليم يقدر يبعت رسالته لمجموعة التعليم حتى لو مش عضو فيها */
            const ins = instrs.get(+r.instr);
            okThr = !!ins && chatIdEq(ins.by, ident.id) &&
              ((ins.toKind === 'group' && +ins.groupId === t.gid) || (ins.toKind === 'all' && g.kind === 'all'));
          }
        }
      } else if (t && t.kind === 'instrAll' && r.kind === 'instr' && +r.instr > 0) {
        const ins = instrs.get(+r.instr);
        okThr = !!ins && chatIdEq(ins.by, ident.id) && ins.toKind === 'all';
      }
      if (!okThr) push('chatUse', 'إرسال رسالة لمحادثة أو مجموعة انت مش عضو فيها');
      continue;
    }
    if (_chatSame(old, r)) continue;
    /* تعديل رسالة: تعليمها مقروءة باسمي بس — والحذف الناعم/الاسترجاع لإدارة الشات */
    const diff = _chatDiffFields(old, r, ['readBy']);
    const delToggle = diff.length === 1 && diff[0] === 'deleted' && !!r.deleted !== !!old.deleted;
    if (delToggle && manage && _chatReadByOk(old, r, ident)) continue;
    if (!canUse) { push('chatUse', 'تعديل رسالة شات من غير صلاحية الشات'); continue; }
    const t = chatParseThr(old.thr);
    let participant = false;
    if (t && t.kind === 'dm') participant = t.parts.some(p => chatIdEq(p, ident.id));
    else if (t && t.kind === 'group') { const g = groups.get(t.gid); participant = !!g && chatGroupMember(u, ident, g, ctx); }
    else if (t && t.kind === 'instrAll') participant = true;
    if (!participant && old.kind === 'instr' && +old.instr > 0) {
      const ins = instrs.get(+old.instr);
      participant = !!ins && chatInstrVisible(u, ident, ins, ctx);
    }
    if (diff.length || !participant || !_chatReadByOk(old, r, ident))
      push('chatUse', 'تعديل رسالة شات — المسموح بس تعليمها مقروءة باسمك');
  }

  for (const r of (ops.instrs || [])) {
    if (!r || r.id == null) continue;
    const old = _recJson('instrs', r.id);
    if (!old) {
      if (!hasAct(u, 'instrSend')) { push('instrSend', 'إرسال تعليم من غير صلاحية إرسال التعليمات'); continue; }
      if (!chatIdEq(r.by, ident.id)) { push('instrSend', 'تعليم باسم حد تاني — المرسل لازم يكون انت'); continue; }
      if (r.toKind === 'group') {
        const g = groups.get(+r.groupId);
        if (!g || g.deleted) push('instrSend', 'تعليم لمجموعة مش موجودة');
      } else if (r.toKind !== 'all') push('instrSend', 'تعليم لجهة غير معروفة');
      continue;
    }
    if (_chatSame(old, r)) continue;
    if (!_chatDiffFields(old, r, ['acked']).length) {
      if (!_chatAckOk(old, r, ident) || !chatInstrVisible(u, ident, old, ctx))
        push('instrSend', 'إقرار تعليم — المسموح بس إقرارك انت على تعليم موجه ليك');
      continue;
    }
    /* status/nudgedAt/escalatedAt/النص/الحذف الناعم: لصاحب صلاحية التعليمات، وby ما بيتغيّرش */
    if (!instrPriv) { push('instrSend', 'تعديل تعليم — لصاحب صلاحية التعليمات بس'); continue; }
    if (!chatIdEq(r.by, old.by)) push('instrSend', 'تغيير صاحب تعليم مسجل');
    if (!_chatAckOk(old, r, ident)) push('instrSend', 'تعديل إقرارات تعليم — الإقرارات ما بتتمسحش ولا تتعدل');
  }
}
function _priceChanged(o, n){
  if(!o || !n) return false;
  for(const f of PRICE_FIELDS) if((f in o) || (f in n)) { if((+o[f] || 0) !== (+n[f] || 0)) return true; }
  return false;
}
function _discSig(r){
  if(!r) return '';
  return JSON.stringify([+r.disc || 0, +r.discPct || 0, +r.ctDisc || 0, r.ctOff ? 1 : 0, +r.insDisc || 0,
    (r.items || []).map(i => [+i.disc || 0, +i.discPct || 0])]);
}
/* 0.36.135: الفترات المالية المقفولة — مفيش حركة مالية على شهر مقفول غير بصلاحية periodClose */
const FIN_DATE_COLLS = ['invoices', 'pays', 'expenses', 'jrnl', 'closings', 'refunds', 'prepays', 'charges', 'purInv', 'purchases', 'poRecvs', 'supPays', 'compPays', 'claims', 'payrolls', 'banks'];
function closedMonths() {
  try {
    const rows = st("SELECT json FROM rec WHERE coll='periods'").all();
    const out = new Set();
    for (const r of rows) { const p = JSON.parse(r.json); if (p && p.closed && p.month) out.add(String(p.month)); }
    return out;
  } catch (e) { return new Set(); }
}
/* 0.36.140: المطابقة الثلاثية على السيرفر — ممنوع سداد أمر شراء فيه فرق كمية/سعر
   من غير اعتماد فرق بسبب من المدير أو مدير الحسابات. */
function matchBlock(b) {
  const pays = (b.ops && b.ops.supPays) || [];
  if (!pays.length) return [];
  const out = [];
  let invRows = null, recvRows = null;
  for (const p of pays) {
    if (!p || !(p.alloc || []).length) continue;
    try { if (_recJson('supPays', +p.id)) continue; } catch (e) { }
    for (const a of (p.alloc || [])) {
      let po = null;
      try { po = _recJson('purchases', +a.po); } catch (e) { }
      if (!po) continue;
      try {
        if (!invRows) invRows = st("SELECT json FROM rec WHERE coll='purInv'").all().map(r => JSON.parse(r.json));
        if (!recvRows) recvRows = st("SELECT json FROM rec WHERE coll='poRecvs'").all().map(r => JSON.parse(r.json));
      } catch (e) { return out }
      const recvs = recvRows.filter(r => +r.po === +po.id);
      const recvQty = (item) => recvs.reduce((t, r) => t + ((r.lines || []).filter(l => +l.item === +item).reduce((x, l) => x + (+l.qty || 0), 0)), 0);
      for (const v of invRows.filter(v => !v.canceled && +v.poId === +po.id)) {
        if (v.variance && v.variance.by) continue;
        let bad = '';
        for (const l of (v.lines || [])) {
          if ((+l.qty || 0) > recvQty(l.item) + 0.001) { bad = 'فرق كمية'; break }
          const pi = (po.items || []).find(x => +x.item === +l.item);
          if (pi && +pi.price > 0 && (+l.buy || 0) > +pi.price + 0.009) { bad = 'فرق سعر'; break }
        }
        if (bad) out.push('فاتورة ' + (v.no || v.id) + ' (' + bad + ')');
      }
    }
  }
  return Array.from(new Set(out));
}
function actViolations(u, b){
  const out = [], del = b.del || {}, ops = b.ops || {};
  const _cm = closedMonths();
  const _periodOK = !_cm.size || hasAct(u, 'periodClose');
  const push = (act, why) => out.push({ act: act, why: why });
  for(const coll in del) for(const id of (del[coll] || [])){
    if(coll === 'audit') push('cfgEdit', 'حذف سجل تدقيق');
    /* 0.36.128: حذف ملف مريض للمدير بس — الملف بيشيل فواتير وزيارات ورصيد */
    if(coll === 'patients' && !(u.role === 'admin' || u.role === 'dev')){
      push('patientDel', 'حذف ملف مريض — للمدير بس (أو اعمل له أرشفة)'); continue;
    }
    const act = DEL_ACT[coll];
    /* 0.36.225: الحذف للي معاه صلاحية حذف/أرشفة أو فعل الحذف الخاص بالمجموعة بس */
    if(!hasAct(u, 'deleteRec') && !(act && hasAct(u, act)) && !(CHAT_COLLS.includes(coll) && chatManage(u))) push(act || 'deleteRec', 'حذف/أرشفة ' + coll + ' #' + id + ' — محتاج صلاحية حذف');
  }
  for(const coll in ops) for(const r of (ops[coll] || [])){
    if(!r || r.id == null) continue;
    const old = _recJson(coll, r.id);
    if(!old){ const act = NEW_ACT[coll]; if(act && !hasAct(u, act)) push(act, (ACT_NAME[act] || act) + ' — إضافة ' + coll); }
    /* HMS: الحذف الناعم/الإلغاء = حذف في الصلاحيات */
    if(old && ((!old.deleted && r.deleted) || (!old.canceled && r.canceled && ['invoices','pays','prepays','refunds','charges','compPays','supPays'].includes(coll)))){
      const act = DEL_ACT[coll] || (coll === 'patients' ? 'patientDel' : null);
      if(!hasAct(u, 'deleteRec') && !hasAct(u, 'cancelRec') && !(act && hasAct(u, act)) && !(CHAT_COLLS.includes(coll) && chatManage(u)))
        push(act || 'deleteRec', 'حذف/إلغاء ' + coll + ' #' + r.id + ' — محتاج صلاحية حذف أو إلغاء');
    }
    if(coll === 'audit' && old) push('cfgEdit', 'تعديل سجل تدقيق موجود');
    if(coll === 'items' && !hasAct(u, 'stockEdit')) push('stockEdit', 'تعديل أصناف المخزون');
    if(coll === 'beds' && old && !hasAct(u, 'roomRate')){
      const structural = ['name','dept','rtype','price','deleted','active'].some(f => JSON.stringify(old[f] ?? null) !== JSON.stringify(r[f] ?? null));
      if(structural) push('roomRate', 'تعديل هيكل/سعر سرير #' + r.id);
      else if(!hasAct(u, 'admit') && !hasAct(u, 'noteAdd')) push('admit', 'تغيير حالة سرير #' + r.id);
    }
    if(coll === 'beds' && !old && !hasAct(u, 'roomRate')) push('roomRate', 'إضافة سرير');
    if(coll === 'refunds' && old && !hasAct(u, 'refund')) push('refund', 'تعديل مرتجع/رد نقدي #' + r.id);
    if(coll === 'prepays' && !old && !hasAct(u, 'collect')) push('collect', 'دفعة مقدمة من غير صلاحية تحصيل');
    if(coll === 'prepays' && old && !hasAct(u, 'cashEdit') && ['amt','patient','date','method'].some(f => JSON.stringify(old[f] ?? null) !== JSON.stringify(r[f] ?? null)))
      push('cashEdit', 'تعديل دفعة مقدمة #' + r.id);
    if(coll === 'docSettles' && !hasAct(u, 'cashEdit')) push('cashEdit', 'تسويات الأطباء');
    if(coll === 'invoices' && !old && (+r.disc || +r.discPct || +r.ctDisc || r.ctOff || +r.insDisc || (r.items || []).some(i => +i.disc || +i.discPct)) && !hasAct(u, 'discount'))
      push('discount', 'خصم على فاتورة جديدة من غير صلاحية خصم');
    /* فترة مالية مقفولة */
    if(!_periodOK && FIN_DATE_COLLS.includes(coll) && String(r.date || '').slice(0, 7) && _cm.has(String(r.date).slice(0, 7)))
      push('periodClose', 'حركة على شهر مقفول (' + String(r.date).slice(0, 7) + ') في ' + coll);
    if((coll === 'invoices' || coll === 'charges' || coll === 'prepays') && old && _discSig(old) !== _discSig(r) && !hasAct(u, 'discount'))
      push('discount', 'تعديل خصم على ' + coll + ' #' + r.id);
    if((coll === 'services' || coll === 'items' || coll === 'labTests') && old && _priceChanged(old, r) && !hasAct(u, 'priceEdit'))
      push('priceEdit', 'تعديل سعر في ' + coll + ' #' + r.id);
    if(coll === 'moves'){
      if(!old){
        /* الحركة مسموحة لو صاحبها عنده الفعل اللي بيولّدها: صرف قسم · عملية · صرف روشتة · مرتجع صيدلية · تحويل · أو تعديل مخزون عام */
        const rk = String(r.refKind || ''), why = String(r.why || '');
        let okMove = hasAct(u, 'stockEdit');
        if(!okMove && rk === 'issue' && hasAct(u, 'issueDept')) okMove = true;
        if(!okMove && rk === 'surgery' && hasAct(u, 'orManage')) okMove = true;
        if(!okMove && rk === 'dispense' && hasAct(u, 'rxDispense')) okMove = true;
        if(!okMove && /مرتجع/.test(why) && hasAct(u, 'pharmReturn')) okMove = true;
        if(!okMove && /صرف/.test(why) && hasAct(u, 'issueDept')) okMove = true;
        if(!okMove) push('stockEdit', 'حركة مخزون مش من صلاحيتك (تعديل المخزون)');
      } else if(!hasAct(u, 'stockEdit')) push('stockEdit', 'تعديل حركة مخزون #' + r.id);
    }
    if(coll === 'closings' && old && !hasAct(u, 'closeDay')) push('closeDay', 'تعديل تقفيلة اليوم');
    /* 0.36.133: فصل مهام محاسبي — اعتماد مصروف · اعتماد فروق جرد · تعديل قيد مرحّل */
    if(coll === 'expenses' && old && ('approved' in r) && (!!r.approved !== !!old.approved) && !hasAct(u, 'expApprove'))
      push('expApprove', 'اعتماد مصروف #' + r.id);
    if(coll === 'counts' && old && ('approved' in r) && (!!r.approved !== !!old.approved) && !hasAct(u, 'countApprove'))
      push('countApprove', 'اعتماد فروق جرد #' + r.id);
    if(coll === 'jrnl' && old && (old.posted || old.locked) && !hasAct(u, 'jrnlEdit'))
      push('jrnlEdit', 'تعديل قيد مرحّل #' + r.id + ' — التصحيح بقيد عكسي');
    if(coll === 'expenses' && !hasAct(u, 'expense') && !_autoExpenseOk(b, r, old))
      push('expense', 'تسجيل مصروف يدوي' + (old ? ' #' + r.id : ''));
    /* New patient charges need chargeAdd — except the two system-generated kinds
       with a verified link (ER visit fee by erIntake, stay nights by admit). */
    if(coll === 'charges' && !old && !hasAct(u, 'chargeAdd')){
      const erOk = String(r.kind || '') === 'طوارئ' && hasAct(u, 'erIntake') && +r.er && !!_batchOrDb(b, 'er', r.er);
      const stayOk = String(r.kind || '') === 'إقامة' && hasAct(u, 'admit') && +r.adm && !!_batchOrDb(b, 'admissions', r.adm);
      if(!erOk && !stayOk) push('chargeAdd', 'تحميل خدمة على حساب المريض من غير صلاحية');
    }
    if(coll === 'charges' && old && !hasAct(u, 'chargeAdd') && !hasAct(u, 'cashEdit') &&
       ['net','price','qty','patient'].some(f => JSON.stringify(old[f] ?? null) !== JSON.stringify(r[f] ?? null)))
      push('chargeAdd', 'تعديل تحميل على حساب مريض #' + r.id);
    /* e-invoice identity is server-issued (/api/ei/issue, admin): a non-admin may
       mark export state but never create/change uuid/serial/inv. */
    if(coll === 'eiDocs' && !isAdmin(u)){
      if(!old && (r.uuid || r.serial)) push('eiIssue', 'إنشاء مستند فاتورة إلكترونية برقم UUID — من السيرفر بس');
      if(old && ['uuid','serial','inv'].some(f => JSON.stringify(old[f] ?? null) !== JSON.stringify(r[f] ?? null)))
        push('eiIssue', 'تعديل هوية فاتورة إلكترونية #' + r.id);
    }
    /* Patient demographics need patientEdit (pharmacy/lab/cashier read patients
       for their work but must not rewrite identity/contact data). */
    if(coll === 'patients' && !hasAct(u, 'patientEdit')){
      if(!old) push('patientEdit', 'تسجيل مريض جديد من غير صلاحية');
      else if(['name','phone','nid','sex','birth','gov','markaz','addr','nation','marital','blood','no','deleted']
        .some(f => JSON.stringify(old[f] ?? null) !== JSON.stringify(r[f] ?? null)))
        push('patientEdit', 'تعديل بيانات مريض #' + r.id + ' من غير صلاحية');
    }
    /* HMS: سد ثقوب الحفظ — دفعات/فواتير/موظفين/بيانات مرجعية */
    if(coll === 'pays'){
      if(!old && !hasAct(u, 'collect')) push('collect', 'تسجيل دفعة من غير صلاحية تحصيل');
      if(old && !hasAct(u, 'cashEdit') && ['amt','invoice','date','method','bank','patient'].some(f => JSON.stringify(old[f] ?? null) !== JSON.stringify(r[f] ?? null)))
        push('cashEdit', 'تعديل دفعة مسجلة #' + r.id + ' — للخزينة/الحسابات بس');
    }
    if(coll === 'invoices'){
      if(!old && !hasAct(u, 'invNew')) push('invNew', 'إنشاء فاتورة من غير صلاحية');
      if(old && String(old.no ?? '') !== String(r.no ?? '') && !hasAct(u, 'cashEdit'))
        push('cashEdit', 'تغيير رقم فاتورة مسجلة #' + r.id + ' — الرقم مقفول');
      if(old && !hasAct(u, 'cashEdit')){
        const _paid = st("SELECT json FROM rec WHERE coll='pays'").all().some(x => { try { const q = JSON.parse(x.json); return +q.invoice === +r.id && !q.deleted; } catch(e){ return false; } });
        const _fin = ['total','items','patient','date','payer','compShare','coverPct'].some(f => JSON.stringify(old[f] ?? null) !== JSON.stringify(r[f] ?? null));
        if(_paid && _fin) push('cashEdit', 'تعديل إجمالي/بنود فاتورة عليها دفعات #' + r.id + ' — للحسابات بس');
        if(!_paid && _fin && !hasAct(u, 'invNew')) push('invNew', 'تعديل فاتورة #' + r.id);
      }
    }
    if(coll === 'employees' && !hasAct(u, 'empEdit')) push('empEdit', 'تعديل ملفات الموظفين');
    const REF_ACT = { clinics:'cfgEdit', departments:'unitEdit', units:'unitEdit', ors:'orManage',
      labTests:'labTest', payers:'payerEdit', costCenters:'cfgEdit', expCats:'cfgEdit', orCats:'orManage', orOps:'orManage' };
    if(REF_ACT[coll] && !hasAct(u, REF_ACT[coll])) push(REF_ACT[coll], 'تعديل بيانات مرجعية (' + coll + ')');
    if(coll === 'services' && !hasAct(u, 'priceEdit') && !hasAct(u, 'cfgEdit')) push('priceEdit', 'تعديل قائمة الخدمات/الأسعار');
    if(coll === 'doctors' && !hasAct(u, 'cfgEdit') && !( !old && (hasAct(u,'orManage') || hasAct(u,'orBook')) ))
      push('cfgEdit', 'تعديل بيانات الأطباء');
    if((coll === 'docPays' || coll === 'docRates') && !hasAct(u, 'cashEdit') && !hasAct(u, 'orManage'))
      push('cashEdit', 'مستحقات/أسعار الأطباء (' + coll + ')');
  }
  chatViolations(u, b, push);   /* الشات: مرسل حقيقي وعضوية — على المدير كمان */
  return out;
}
/* قراءة القوائم المرجعية: بنخلي الأصول/المراكز/بنود المصروف/الفحوصات حسب الدور زي المصفوفة */
const ROLE_ONLY_COLLS = ['costCenters', 'expCats', 'labTests'];
/* ---------- 0.34.0: بوابة الموديولات ----------
   كل تنصيب ليه ملف data/site.json فيه الموديولات المفتوحة:
   { "site": "clinic", "mods": { "inpatient": 0, "pharmacy": 0 } }
   مفيش ملف = كل الموديولات مفتوحة (نسخة المستشفى).
   الموديول المقفول: شاشته متخفية وبياناته مش بتنزل على الأجهزة. البيانات نفسها بتفضل في القاعدة. */
const SITEF = path.join(DATA, 'site.json');
function siteCfg() { try { const j = JSON.parse(fs.readFileSync(SITEF, 'utf8')); return (j && typeof j === 'object') ? j : null; } catch (_) { return null; } }
const MOD_COLLS = {
  inpatient: ['admissions'],
  er: ['er'],
  or: ['surgeries'],
  orders: ['orders'],
  store: ['moves', 'suppliers', 'purchases', 'counts', 'custody'],
  pharmacy: ['rxs', 'returns'],
  insurance: ['payers', 'compPays', 'claims'],
  hr: ['employees', 'att', 'payrolls', 'leaves', 'ot', 'pen', 'empDocs'],
  accounts: ['accounts', 'banks', 'jrnl', 'advances'],
  reports: [],
  safety: ['incidents','infection','quality','safetyEvents'],
  deviceqr: ['maintenance','calibration'],
  bloodbank: ['bloodUnits','bloodIssues'],
  cssd: ['cssdCycles'],
  transport: ['ambulance','transportReqs']
};
/* 0.36.230: وحدات مقفولة افتراضيًا — بياناتها ما تتبعتش لأي حد لحد ما المدير يفعّلها (1)،
   وقفلها بيخفي البيانات من غير ما يمسحها من القاعدة. */
const MOD_OFF_DEFAULT = new Set(['bloodbank','cssd','transport','shareholders','boardmtg','einvoice']);
function effMods(stObj) {
  const m = stObj && stObj.cfg && stObj.cfg.mods;
  if (m && typeof m === 'object') return m;
  const sc = siteCfg();
  return (sc && sc.mods && typeof sc.mods === 'object') ? sc.mods : null;
}
function offColls(mods) {
  const off = new Set();
  for (const k in MOD_COLLS) {
    const v = mods ? mods[k] : undefined;
    const isOff = MOD_OFF_DEFAULT.has(k) ? v !== 1 : (v === 0 || v === false);
    if (isOff) for (const c of MOD_COLLS[k]) off.add(c);
  }
  return off;
}
const EMP_SECRET=['salary','allow','ins','insurance','bonus','ded','net','basic','attPin','nid','nationalId','bank','bankAcc','iban','phone'];
/* Doctor pay fields: doctors are CORE (every screen reads them) — salary/commission
   only for settings/accounts/hr/payroll or admin/dev. */
const DOC_SECRET=['salary','pct','payModel','payPct','commission'];

function userPages(u) {
  if (!u) return [];
  /* 0.36.221: المطور (GAMA) ومدير المستشفى كل المجموعات بالدور — perm المخزنة
     لحساب gama كانت ['devset'] بس فكانت الكتابة على بيانات المستشفى بتترفض 403
     رغم إن الواجهة فاتحة كل الصفحات. null = كل حاجة. الشات الخاص يفضل مفلتر بالهوية. */
  if (u.role === 'admin' || u.role === 'dev') return null;
  const p = (u.perm && Array.isArray(u.perm.pages)) ? u.perm.pages.slice() : [];
  return p;
}
function canColl(u, coll) {
  const pages = userPages(u);
  if (pages === null) return true;
  if (CORE_COLLS.includes(coll)) return true;
  const need = isColl(coll) ? COLL_PAGES[coll] : null;
  if (!need) return false;                             // مجموعة مش معروفة = ممنوعة
  return need.some(p => pages.includes(p));
}
function stripRowFields(row, fields) {
  if (!row || typeof row !== 'object') return row;
  const c = Object.assign({}, row);
  for (const f of fields) delete c[f];
  return c;
}
/* One row through the same visibility rules as filterState (delta sync). */
function filterRow(u, coll, row, off, chatIdent) {
  const pages = userPages(u);
  const all = pages === null || (u && u.role === 'dev');
  if (off && off.has(coll)) return null;
  if (!all && !canColl(u, coll)) return null;
  /* الشات بيتفلتر لكل هوية حتى للمدير/المطور — وchatUse شرط فوق صفحة الشات */
  if (CHAT_COLLS.includes(coll)) return chatRowVisible(u, coll, row, chatCtx(), chatIdent) ? row : null;
  if (!all && coll === 'employees' && !(pages.includes('hr') || pages.includes('payroll'))) return stripRowFields(row, EMP_SECRET);
  if (!all && coll === 'doctors' && !['settings', 'accounts', 'hr', 'payroll'].some(p => pages.includes(p))) return stripRowFields(row, DOC_SECRET);
  return row;
}
/* HMS fast first load: heavy history collections are NOT in bootstrap.
   Login/home/devset become interactive on core state; the client then pulls
   these in small chunks in the background (see /api/boot-chunk). */
const BOOT_HEAVY = ['patients', 'appts', 'admissions', 'er', 'surgeries', 'invoices', 'pays', 'orders', 'rxs', 'moves', 'expenses', 'charges', 'claims', 'att', 'attPunch', 'eiDocs', 'audit'];
const DEV_BOOT = ['clinics', 'doctors', 'services', 'departments', 'units', 'items', 'employees', 'beds'];
function filterState(u, stObj, exclude) {
  const pages = userPages(u);
  const all = pages === null || (u && u.role === 'dev');   /* المطور والمدير كل حاجة قراءة وكتابة بالدور */
  const mods = effMods(stObj);
  const off = offColls(mods);
  const out = Object.create(null);
  const _chatCtx = chatCanUse(u) ? chatCtx(stObj) : null;
  const _chatIdent = _chatCtx ? chatIdentity(u, _chatCtx) : null;
  const hideMoney = all ? false : !(pages.includes('hr') || pages.includes('payroll'));
  const hideDocPay = all ? false : !['settings', 'accounts', 'hr', 'payroll'].some(p => pages.includes(p));
  for (const k in stObj) {
    if (k !== 'cfg' && k !== 'govs' && k !== '_id' && !isColl(k)) continue; /* poisoned/unknown coll never ships */
    if (off.has(k)) continue;                                   /* موديول مقفول: بياناته مش بتنزل */
    if (exclude && exclude.has(k)) continue;                    /* HMS: مجموعة ثقيلة مؤجلة لدفعات الخلفية */
    if (!all && !canColl(u, k)) continue;
    let v = stObj[k];
    if (CHAT_COLLS.includes(k)) {
      if (!_chatCtx || !Array.isArray(v)) continue;             /* من غير chatUse مفيش شات خالص */
      v = v.filter(row => chatRowVisible(u, k, row, _chatCtx, _chatIdent));
    }
    if (k === 'employees' && Array.isArray(v) && hideMoney) v = v.map(e => stripRowFields(e, EMP_SECRET));
    if (k === 'doctors' && Array.isArray(v) && hideDocPay) v = v.map(e => stripRowFields(e, DOC_SECRET));
    out[k] = v;
  }
  if (mods) out.cfg = Object.assign({}, stObj.cfg || {}, { mods: mods });
  return out;
}
/* 0.36.134: أقفال السجلات المفتوحة للتعديل (في الذاكرة — بتفك بالحفظ أو الخروج أو 5 دقايق سكون) */
const LOCKS = new Map();
const LOCK_TTL = 5 * 60 * 1000;
function lockGet(k) { const r = LOCKS.get(k); if (!r) return null; if (Date.now() - r.at > LOCK_TTL) { LOCKS.delete(k); return null; } return r; }
const service = makeService({ ROOT: ROOT, DATA: DATA, log: log });

function fullState(exclude) {
  const out = Object.create(null);
  const rows = exclude && exclude.size
    ? st('SELECT coll,id,json FROM rec WHERE coll NOT IN (' + [...exclude].map(() => '?').join(',') + ') ORDER BY coll,id').all(...exclude)
    : st('SELECT coll,id,json FROM rec ORDER BY coll,id').all();
  for (const r of rows) {
    if (!isColl(r.coll)) continue;   /* legacy poisoned coll (__proto__ etc.) can never 500 the state */
    let row; try { row = JSON.parse(r.json); } catch (_) { continue; }
    (out[r.coll] = out[r.coll] || []).push(row);
  }
  const cfg = metaGet('cfg'); if (cfg) out.cfg = cfg;
  const govs = metaGet('govs'); if (govs) out.govs = govs;
  const ids = metaGet('_id'); if (ids) out._id = ids;
  return out;
}
const usersCount = () => st('SELECT COUNT(*) n FROM users').get().n;
/* 0.36.93: حساب المطور مش ظاهر في أي قايمة مستخدمين إلا للمطور نفسه */
const visUsers = (u) => listUsers(false).filter(x => isDev(u) || x.role !== 'dev');
/* عدد مستخدمي المستشفى من غير حساب المطور — عشان شاشة أول مرة تفضل تظهر للمدير */
const hospUsersCount = () => st('SELECT COUNT(*) n FROM users WHERE json NOT LIKE ?').get('%"role":"dev"%').n;
/* 0.36.96: حساب المطور بيتعمل من شاشة الدخول — من جهاز السيرفر نفسه (loopback) وبس، ومرة واحدة */
const devUsersCount = () => st('SELECT COUNT(*) n FROM users WHERE json LIKE ?').get('%"role":"dev"%').n;
const isLoopback = (req) => { if (process.env.NH_TEST_FORCE_REMOTE === '1') return false; try { const a = String((req.socket && req.socket.remoteAddress) || ''); return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1'; } catch (e) { return false; } };

/* ---------- المستخدمين ---------- */
const pbk = (pass, salt) => crypto.pbkdf2Sync(String(pass), String(salt), HITER, 32, 'sha256').toString('hex');
const stripUser = u => ({ u: u.u, name: u.name, role: u.role, perm: u.perm || { pages: [], acts: [] }, disabled: !!u.disabled, created: u.created, empId: (u.empId != null ? u.empId : null), docId: (u.docId != null ? u.docId : null) });
const listUsers = (full) => st('SELECT json FROM users ORDER BY u').all().map(r => {
  const u = JSON.parse(r.json);
  return full ? u : stripUser(u);
});

/* ---------- الجلسات ---------- */
const LOGIN_TRIES = new Map();
const LOGIN_ACCT = new Map();   /* per-account backoff (IP limits alone are shared-NAT weak) */
const VERIFY_TRIES = new Map();
/* 0.36.136: بوابة المريض — جلسات قصيرة ومحاولات محدودة */
const PORTAL_TOK = new Map();
const PORTAL_TRIES = new Map();
/* HMS: حد الأجهزة إعداد على السيرفر (2–60، افتراضي 14) وإنفاذه من السيرفر:
   جهاز جديد = «في الانتظار» ولا يدخل إلا بعد اعتماد مدير المستشفى،
   فمسح تخزين المتصفح لا يتجاوز الحد ولا الحجب. */
function devLimit() { const n = Math.floor(+metaGet('devLimit') || 14); return Math.max(2, Math.min(60, n || 14)); }
function devList() { try { return st('SELECT * FROM dev_reg ORDER BY last_at DESC').all(); } catch (e) { return []; } }
function devApproved() { return devList().filter(d => !d.blocked && (d.status || 'approved') === 'approved'); }
function adminSingleOn() { return metaGet('adminSingle') === '1'; }
function devTouch(fp, name, ip, u, agent, autoApprove) {
  fp = String(fp || '').trim();
  if (fp.length < 16) return { ok: false, nofp: true };
  const ex = st('SELECT * FROM dev_reg WHERE fp=?').get(fp);
  if (ex) {
    if (ex.blocked) return { ok: false, blocked: true };
    st('UPDATE dev_reg SET last_at=?,ip=?,user=?,name=COALESCE(?,name),agent=COALESCE(?,agent) WHERE fp=?')
      .run(nowISO(), String(ip || ''), String(u || ''), name || null, agent || null, fp);
    if ((ex.status || 'approved') !== 'approved') return { ok: false, pending: true };
    return { ok: true };
  }
  const approve = !!autoApprove && devApproved().length < devLimit();
  st('INSERT INTO dev_reg(fp,name,ip,user,first_at,last_at,blocked,agent,status) VALUES(?,?,?,?,?,?,0,?,?)')
    .run(fp, String(name || 'جهاز جديد'), String(ip || ''), String(u || ''), nowISO(), nowISO(), String(agent || ''), approve ? 'approved' : 'pending');
  try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), String(u || ''), approve ? 'devAutoApprove' : 'devPending', fp.slice(0, 16)); } catch (_) {}
  if (!approve) return { ok: false, pending: true, added: true };
  return { ok: true, added: true };
}
const tokHash = t => crypto.createHash('sha256').update(String(t)).digest('hex');
function auth(req) {
  const h = String(req.headers['authorization'] || '');
  const t = (h.replace(/^Bearer\s+/i, '') || String(req.headers['x-nh-token'] || '')).trim();
  if (!t) return null;
  const th = tokHash(t);
  const sess = st('SELECT u,exp,last FROM sessions WHERE tok=?').get(th);
  if (!sess) return null;
  const now = Date.now();
  if (+sess.exp < now || (+sess.last && now - +sess.last > SESSION_IDLE_MS)) {
    st('DELETE FROM sessions WHERE tok=?').run(th); st('DELETE FROM sess_dev WHERE tok=?').run(th); return null;
  }
  /* الجلسة مربوطة بالجهاز المعتمد اللي اتعملت منه */
  const sd = st('SELECT fp FROM sess_dev WHERE tok=?').get(th);
  if (!sd || !sd.fp) return null;   /* session without a bound approved device is not a session */
  {
    const hdr = String(req.headers['x-nh-dev'] || '').trim();
    if (hdr !== String(sd.fp)) return null;
    const dv = st('SELECT blocked,status FROM dev_reg WHERE fp=?').get(String(sd.fp));
    if (!dv || dv.blocked || (dv.status || 'approved') !== 'approved') return null;
  }
  if (!sess.last || now - +sess.last > 60000) { try { st('UPDATE sessions SET last=? WHERE tok=?').run(now, th); } catch (_) {} }
  const row = st('SELECT json FROM users WHERE u=?').get(sess.u);
  if (!row) return null;
  const u = JSON.parse(row.json);
  if (u.disabled) return null;
  return { tok: th, u };
}

/* ---------- أدوات HTTP ---------- */
/* HMS load-test fix: ردود JSON الكبيرة (الحالة كاملة) بتتضغط gzip — من غيرها
   سحب الحالة على قاعدة سنين كان ١٢٠MB خام لكل جهاز. */
function sendRaw(req, res, code, buf, gzBuf) {
  const acceptGz = req && /gzip/i.test(String(req.headers['accept-encoding'] || ''));
  if (acceptGz && gzBuf) {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Encoding': 'gzip', 'Content-Length': gzBuf.length });
    return res.end(gzBuf);
  }
  if (acceptGz && buf.length > 65536) {
    const gz = zlib.gzipSync(buf, { level: 6 });
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Encoding': 'gzip', 'Content-Length': gz.length });
    return res.end(gz);
  }
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': buf.length });
  res.end(buf);
}
function send(res, code, obj, req) {
  sendRaw(req, res, code, Buffer.from(JSON.stringify(obj)));
}
/* HMS load-test fix: كاش الحالة المفلترة مُسلسلة+مضغوطة لكل (نسخة بيانات × صلاحيات).
   قبلها كل سحب حالة كان بيقرأ ويفك JSON كل السجلات من الصفر: ١٤ جهاز = ١١٠ ثانية
   وذاكرة ٢.٤GB. الكاش بيتلغي تلقائيًا مع أي حفظ (رقم النسخة بيزيد). */
const _stateCache = { ver: -1, map: new Map() };
function stateSig(u) {
  const pages = userPages(u);
  let mods = null; try { mods = effMods({ cfg: metaGet('cfg') }); } catch (_) {}
  let sig = (u && u.role || '') + '|' + (pages === null ? 'ALL' : pages.slice().sort().join(',')) +
    '|' + userActs(u).slice().sort().join(',') + '|' + JSON.stringify(mods || null);
  /* الشات مفلتر لكل هوية: التوقيع لازم يربط الهوية، وإلا كاش/مؤشر دلتا بتاع
     مستخدم ممكن يقدّم رسايل خاصة لمستخدم تاني بنفس الدور والصلاحيات. */
  if (chatCanUse(u)) sig += '|chat:' + String(chatIdentityCached(u).id);
  return sig;
}
/* ---------- delta sync ---------- */
const chgEpoch = () => String(metaGet('chgEpoch') || '');
const chgSeq = () => { try { return st('SELECT COALESCE(MAX(seq),0) s FROM chg').get().s; } catch (_) { return 0; } };
/* sig binds a cursor to the exact visibility it was issued under (role+pages+mods):
   any permission/module change mismatches and the client falls back to full state. */
function deltaSig(u) {
  return crypto.createHash('sha256').update(stateSig(u)).digest('hex').slice(0, 24);
}
function pruneChg() {
  try {
    st('DELETE FROM chg WHERE at>0 AND at<?').run(Date.now() - 7 * 24 * 3600 * 1000);
    const mx = chgSeq();
    if (mx > 200000) st('DELETE FROM chg WHERE seq<=?').run(mx - 200000);
  } catch (_) {}
}
/* Restore: pause triggers, wipe the log, bump epoch — every cursor invalidates. */
function resetChg() {
  metaSet('chgOff', 1);
  try { db.exec('DELETE FROM chg'); } catch (_) {}
  metaSet('chgEpoch', crypto.randomBytes(8).toString('hex'));
  try { st("DELETE FROM meta WHERE k='chgOff'").run(); } catch (_) {}
}
/* التوقيع بقى لكل هوية شات، فالكاش لازم يبقى محدود: LRU بأربع نسخ مفلترة
   كحد أقصى (JSON + body + gzip) مهما كان عدد الأجهزة/الهويات — من غير الحد ده
   ١٤ هوية × حالة سنين = ذاكرة كارثية. الثمن: سحب كامل متزامن لأكتر من ٤ هويات
   بيعيد الحساب (صحّة أول سحب أهم من مشاركة الكاش)، والتشغيل المستقر دلتا أصلًا.
   اللي من غير شات لسه بيشاركوا النسخة حسب الدور/الصفحات/الأفعال. */
function bootExclude(scope) {
  if (scope === 'core') return new Set(BOOT_HEAVY);
  if (scope === 'dev') return new Set(Object.keys(COLL_PAGES).filter(c => !DEV_BOOT.includes(c)));
  return null;
}
function filteredStateJson(u, scope) {
  const ver = getVer();
  if (_stateCache.ver !== ver) { _stateCache.ver = ver; _stateCache.map.clear(); }
  const sig = (scope || 'full') + '|' + stateSig(u);
  let hit = _stateCache.map.get(sig);
  if (hit) { _stateCache.map.delete(sig); _stateCache.map.set(sig, hit); return hit; }
  const _ex = bootExclude(scope); hit = { json: JSON.stringify(filterState(u, fullState(_ex), _ex)), gz: null, bodyGz: null, bodyVer: -1 };
  _stateCache.map.set(sig, hit);
  while (_stateCache.map.size > 4) _stateCache.map.delete(_stateCache.map.keys().next().value);
  return hit;
}
/* ===== 0.36.232 stability: server-side paginated lists + home aggregates.
   Heavy history no longer ships to the browser at login. Screens keep working
   through lazy per-collection load; search/list/KPIs come from here. ===== */
const LIST_COLLS = ['patients', 'invoices', 'appts', 'orders', 'rxs', 'admissions', 'er', 'surgeries', 'pays', 'moves', 'expenses', 'claims', 'charges', 'att', 'attPunch', 'eiDocs', 'audit'];
const LIST_SEARCH = {
  patients: ['name', 'phone', 'no', 'nid'], invoices: ['no', 'patientName'], appts: ['no'],
  orders: ['no', 'patientName'], rxs: ['no', 'patientName'], admissions: ['no'], er: ['no'], surgeries: ['no'],
  pays: ['no'], moves: ['itemName', 'item', 'desc'], expenses: ['desc', 'no'], claims: ['no'], charges: ['name', 'desc'], att: [], attPunch: [], eiDocs: ['no'], audit: ['detail', 'u']
};
let _patIdxCache = { ver: -1, rows: [] };
function patientIndex() {
  const ver = getVer();
  if (_patIdxCache.ver === ver) return _patIdxCache.rows;
  const rows = st("SELECT id,json_extract(json,'$.name') n,json_extract(json,'$.phone') ph,json_extract(json,'$.no') no FROM rec WHERE coll='patients'").all()
    .map(r => ({ id: +r.id, n: normQ(r.n), ph: normQ(r.ph), no: normQ(r.no) }));
  _patIdxCache = { ver, rows };
  return rows;
}
const normQ = s => String(s == null ? '' : s).toLowerCase()
  .replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d))
  .replace(/[إأآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
  .replace(/[ً-ٰٟ]/g, '').replace(/\s+/g, ' ').trim();
const r2s = n => Math.round((+n || 0) * 100) / 100;
function listQuery(u, url) {
  const coll = String(url.searchParams.get('coll') || '');
  if (!LIST_COLLS.includes(coll)) return { code: 400, body: { ok: false, error: 'unknown collection' } };
  if (!canColl(u, coll)) return { code: 403, body: { ok: false, error: 'not permitted' } };
  const mods = effMods({ cfg: metaGet('cfg') }); const off = offColls(mods);
  if (off.has(coll)) return { code: 200, body: { ok: true, coll, total: 0, page: 1, size: 0, rows: [] } };
  const page = Math.max(1, Math.floor(+url.searchParams.get('page') || 1));
  const size = Math.max(1, Math.min(200, Math.floor(+url.searchParams.get('size') || 30)));
  const q = normQ(url.searchParams.get('q') || '');
  const from = String(url.searchParams.get('from') || ''), to = String(url.searchParams.get('to') || '');
  const status = String(url.searchParams.get('status') || '');
  const patient = url.searchParams.get('patient');
  const where = ['coll=?'], args = [coll];
  if (url.searchParams.get('includeDeleted') !== '1')
    where.push("COALESCE(json_extract(json,'$.deleted'),0)=0");
  if (u && u.role === 'doctor' && coll === 'patients') {
    if (!(+u.docId > 0)) return { code: 200, body: { ok: true, coll, total: 0, page: 1, size: 0, rows: [] } };
    where.push("id IN (SELECT CAST(json_extract(json,'$.patient') AS INTEGER) FROM rec WHERE coll='appts' AND CAST(json_extract(json,'$.doctor') AS INTEGER)=?)");
    args.push(+u.docId);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(from)) { where.push("substr(COALESCE(json_extract(json,'$.date'),''),1,10)>=?"); args.push(from); }
  if (/^\d{4}-\d{2}-\d{2}$/.test(to)) { where.push("substr(COALESCE(json_extract(json,'$.date'),''),1,10)<=?"); args.push(to); }
  if (status) { where.push("COALESCE(json_extract(json,'$.status'),'')=?"); args.push(status); }
  if (patient != null && patient !== '' && Number.isFinite(+patient)) { where.push("CAST(json_extract(json,'$.patient') AS INTEGER)=?"); args.push(+patient); }
  for (const f of ['gov', 'markaz', 'clinic', 'doctor', 'emp', 'invoice', 'item', 'kind', 'type']) {
    const v = url.searchParams.get(f);
    if (v != null && v !== '') { where.push("CAST(json_extract(json,'$." + f + "') AS TEXT)=?"); args.push(String(v)); }
  }
  const sort = String(url.searchParams.get('sort') || 'date_desc');
  const ORDER = sort === 'date_asc' ? "substr(COALESCE(json_extract(json,'$.date'),''),1,10) ASC, id ASC"
    : sort === 'id_asc' ? 'id ASC' : sort === 'id_desc' ? 'id DESC'
    : sort === 'name' ? "COALESCE(json_extract(json,'$.name'),'') ASC, id ASC"
    : "substr(COALESCE(json_extract(json,'$.date'),''),1,10) DESC, id DESC";
  const W = where.join(' AND ');
  let ids, total;
  if (q) {
    /* SQL-side search: no candidate scan in JS. Patient-name hits come from
       the cached normalized patient index as an IN list. */
    const fields = LIST_SEARCH[coll] || [];
    const ors = ['CAST(id AS TEXT)=?'], oargs = [q];
    for (const f of fields) { ors.push("CAST(json_extract(json,'$." + f + "') AS TEXT) LIKE ?"); oargs.push('%' + q + '%'); }
    if (['invoices', 'appts', 'orders', 'rxs', 'admissions', 'er', 'surgeries', 'charges', 'patients'].includes(coll) && canColl(u, 'patients')) {
      const patIds = [];
      for (const r of patientIndex()) if (r.n.includes(q) || r.ph.includes(q) || r.no === q) patIds.push(r.id);
      if (patIds.length) {
        const idsIn = patIds.slice(0, 3000);
        ors.push((coll === 'patients' ? 'id' : "CAST(json_extract(json,'$.patient') AS INTEGER)")
          + ' IN (' + idsIn.map(() => '?').join(',') + ')');
        oargs.push(...idsIn);
      }
    }
    const WQ = W + ' AND (' + ors.join(' OR ') + ')';
    total = st('SELECT COUNT(*) n FROM rec WHERE ' + WQ).get(...args, ...oargs).n;
    ids = st('SELECT id FROM rec WHERE ' + WQ + ' ORDER BY ' + ORDER + ' LIMIT ? OFFSET ?')
      .all(...args, ...oargs, size, (page - 1) * size).map(r => +r.id);
  } else {
    total = st('SELECT COUNT(*) n FROM rec WHERE ' + W).get(...args).n;
    ids = st("SELECT id FROM rec WHERE " + W + " ORDER BY " + ORDER + " LIMIT ? OFFSET ?")
      .all(...args, size, (page - 1) * size).map(r => +r.id);
  }
  const rows = [];
  if (ids.length) {
    const byId = new Map(st('SELECT id,json FROM rec WHERE coll=? AND id IN (' + ids.map(() => '?').join(',') + ')').all(coll, ...ids)
      .map(r => [+r.id, r.json]));
    for (const id of ids) {
      let row; try { row = JSON.parse(byId.get(id)); } catch (_) { continue; }
      row = filterRow(u, coll, row, off);
      if (row !== null) rows.push(row);
    }
  }
  const body = { ok: true, coll, total, page, size, pages: Math.max(1, Math.ceil(total / size)), rows };
  if (url.searchParams.get('agg') === '1' && coll === 'invoices') body.agg = invoiceAgg(u, W, args);
  if (url.searchParams.get('agg') === '1') body.counts = { total };
  return { code: 200, body };
}
/* Invoice totals over the FILTERED set, computed on the server — the browser
   only ever receives one page of rows plus these numbers. */
let _payIdxCache = { ver: -1, map: null };
function payByInvoice() {
  const ver = getVer();
  if (_payIdxCache.ver === ver && _payIdxCache.map) return _payIdxCache.map;
  const map = new Map();
  for (const r of st("SELECT CAST(json_extract(json,'$.invoice') AS INTEGER) inv, SUM(CAST(json_extract(json,'$.amt') AS REAL)) s FROM rec WHERE coll='pays' GROUP BY inv").all())
    map.set(+r.inv, +r.s || 0);
  _payIdxCache = { ver, map };
  return map;
}
function invoiceAgg(u, W, args) {
  const payByInv = payByInvoice();
  let live = 0, cancelled = 0, total = 0, due = 0, cancelledTotal = 0;
  const rows = st("SELECT id, json_extract(json,'$.items') items, CAST(json_extract(json,'$.disc') AS REAL) disc," +
    "CAST(json_extract(json,'$.ctDisc') AS REAL) ctDisc, json_extract(json,'$.ctOff') ctOff, CAST(json_extract(json,'$.vat') AS REAL) vat," +
    "CAST(json_extract(json,'$.compShare') AS REAL) comp, CAST(json_extract(json,'$.paid') AS REAL) paid," +
    "CAST(json_extract(json,'$.retCompCut') AS REAL) rcc, CAST(json_extract(json,'$.retUse') AS REAL) retUse," +
    "CAST(json_extract(json,'$.ppUse') AS REAL) ppUse, CAST(json_extract(json,'$.posRet') AS REAL) posRet," +
    "COALESCE(json_extract(json,'$.canceled'),0) canceled, COALESCE(json_extract(json,'$.deleted'),0) deleted" +
    " FROM rec WHERE " + W).all(...args);
  for (const v of rows) {
    let sub = 0; try { for (const i of JSON.parse(v.items || '[]')) sub += (+i.price || 0) * (+i.qty || 0); } catch (_) {}
    const tot = Math.max(0, r2s(r2s(sub) - (+v.disc || 0) - (v.ctOff ? 0 : (+v.ctDisc || 0)) + (+v.vat || 0)));
    if (v.canceled || v.deleted) { cancelled++; cancelledTotal += tot; continue; }
    live++; total += tot;
    const d = tot - Math.max(0, +v.comp || 0) - (+v.rcc || 0) - ((+v.paid || 0) + (payByInv.get(+v.id) || 0)) - (+v.retUse || 0) - (+v.ppUse || 0) - (+v.posRet || 0);
    if (d > 0.009) due += d;
  }
  return { live, cancelled, total: r2s(total), due: r2s(due), cancelledTotal: r2s(cancelledTotal) };
}
/* Server aggregates for reports/alerts/accounts/KPI headers: counts and sums
   only, never history rows. Cached per data version. */
const _aggCache = { key: '', val: null };
function serverAgg(u, kind, month, date) {
  const key = getVer() + '|' + month + '|' + date + '|' + (userPages(u) === null ? 'ALL' : userPages(u).join(','));
  if (_aggCache.key === key && _aggCache.val) return _aggCache.val;
  const cnt = (coll, cond, ...a) => canColl(u, coll)
    ? st('SELECT COUNT(*) n FROM rec WHERE coll=?' + (cond ? ' AND ' + cond : '')).get(coll, ...a).n : 0;
  const sumAmt = (coll, cond, ...a) => canColl(u, coll)
    ? (+st("SELECT COALESCE(SUM(CAST(json_extract(json,'$.amt') AS REAL)),0) s FROM rec WHERE coll=?" + (cond ? ' AND ' + cond : '')).get(coll, ...a).s || 0) : 0;
  const M = "substr(COALESCE(json_extract(json,'$.date'),''),1,7)=?";
  const invMonth = /^\d{4}-\d{2}$/.test(month)
    ? invoiceAgg(u, "coll='invoices' AND substr(COALESCE(json_extract(json,'$.date'),''),1,7)=?", [month])
    : invoiceAgg(u, "coll='invoices'", []);
  const out = {
    kind, month, date, invoices: invMonth,
    counts: {}, monthCounts: {},
    paysMonth: r2s(sumAmt('pays', M, month)), expensesMonth: r2s(sumAmt('expenses', M, month)),
    claimsOpen: cnt('claims', "COALESCE(json_extract(json,'$.status'),'') NOT IN ('paid','closed','rejected','canceled','cancelled')"),
    ordersOpen: cnt('orders', "COALESCE(json_extract(json,'$.status'),'requested') IN ('requested','pending','collected')"),
    ordersOld: cnt('orders', "COALESCE(json_extract(json,'$.status'),'requested') IN ('requested','pending','collected') AND substr(COALESCE(json_extract(json,'$.date'),''),1,10)<?", date),
    erOpen: cnt('er', "COALESCE(json_extract(json,'$.status'),'') NOT IN ('done','left','closed','admitted','to_clinic')"),
    erOld: cnt('er', "COALESCE(json_extract(json,'$.status'),'') NOT IN ('done','left','closed','admitted','to_clinic') AND substr(COALESCE(json_extract(json,'$.date'),''),1,10)<?", date),
    rxNew: cnt('rxs', "json_extract(json,'$.status')='new'"),
    admissionsActive: cnt('admissions', "(json_extract(json,'$.dateOut') IS NULL AND COALESCE(json_extract(json,'$.status'),'') NOT IN ('out','discharged','canceled','cancelled'))"),
    apptsMonth: cnt('appts', M, month), surgeriesMonth: cnt('surgeries', M, month),
    movesMonth: cnt('moves', M, month), attMonth: cnt('att', M, month),
  };
  for (const c of BOOT_HEAVY) if (canColl(u, c)) out.counts[c] = cnt(c);
  _aggCache.key = key; _aggCache.val = out;
  return out;
}
const _kpiCache = { key: '', val: null };
function homeKpis(u, date) {
  const key = getVer() + '|' + date + '|' + (userPages(u) === null ? 'ALL' : userPages(u).join(','));
  if (_kpiCache.key === key && _kpiCache.val) return _kpiCache.val;
  const cnt = (coll, cond, ...a) => canColl(u, coll)
    ? st('SELECT COUNT(*) n FROM rec WHERE coll=?' + (cond ? ' AND ' + cond : '')).get(coll, ...a).n : 0;
  const D = "substr(COALESCE(json_extract(json,'$.date'),''),1,10)=?";
  const k = { date };
  k.patients = cnt('patients');
  k.apptsToday = cnt('appts', D, date);
  k.waiting = cnt('appts', D + " AND json_extract(json,'$.status')='waiting'", date);
  k.erOpen = cnt('er', "COALESCE(json_extract(json,'$.status'),'') NOT IN ('done','left','closed','admitted','to_clinic')");
  k.admissionsActive = cnt('admissions', "(COALESCE(json_extract(json,'$.status'),'') IN ('active','admitted','in') OR (json_extract(json,'$.dateOut') IS NULL AND COALESCE(json_extract(json,'$.status'),'') NOT IN ('out','discharged','canceled','cancelled')))");
  k.ordersOpen = cnt('orders', "COALESCE(json_extract(json,'$.status'),'requested') IN ('requested','pending','collected')");
  k.rxNew = cnt('rxs', "json_extract(json,'$.status')='new'");
  /* money aggregates: parse only the needed extracts, cached per data version */
  let invTodayCount = 0, invTodayTotal = 0, dues = 0, compDue = 0, unbilled = 0;
  if (canColl(u, 'invoices')) {
    const payByInv = payByInvoice();
    const rows = st("SELECT id, substr(COALESCE(json_extract(json,'$.date'),''),1,10) d, json_extract(json,'$.items') items," +
      "CAST(json_extract(json,'$.disc') AS REAL) disc, CAST(json_extract(json,'$.ctDisc') AS REAL) ctDisc, json_extract(json,'$.ctOff') ctOff," +
      "CAST(json_extract(json,'$.vat') AS REAL) vat, CAST(json_extract(json,'$.compShare') AS REAL) comp, CAST(json_extract(json,'$.paid') AS REAL) paid," +
      "CAST(json_extract(json,'$.retCompCut') AS REAL) rcc, CAST(json_extract(json,'$.retUse') AS REAL) retUse, CAST(json_extract(json,'$.ppUse') AS REAL) ppUse," +
      "CAST(json_extract(json,'$.posRet') AS REAL) posRet FROM rec WHERE coll='invoices'" +
      " AND COALESCE(json_extract(json,'$.canceled'),0)=0 AND COALESCE(json_extract(json,'$.deleted'),0)=0").all();
    for (const v of rows) {
      let sub = 0; try { for (const i of JSON.parse(v.items || '[]')) sub += (+i.price || 0) * (+i.qty || 0); } catch (_) {}
      const total = Math.max(0, r2s(r2s(sub) - (+v.disc || 0) - (v.ctOff ? 0 : (+v.ctDisc || 0)) + (+v.vat || 0)));
      const due = total - Math.max(0, +v.comp || 0) - (+v.rcc || 0) - ((+v.paid || 0) + (payByInv.get(+v.id) || 0)) - (+v.retUse || 0) - (+v.ppUse || 0) - (+v.posRet || 0);
      if (due > 0) dues += due;
      compDue += Math.max(0, +v.comp || 0);
      if (v.d === date) { invTodayCount++; invTodayTotal += total; }
    }
    const compPaid = st("SELECT COALESCE(SUM(CAST(json_extract(json,'$.amt') AS REAL)),0) s FROM rec WHERE coll='compPays'").get().s;
    compDue = Math.max(0, compDue - (+compPaid || 0));
  }
  if (canColl(u, 'charges')) {
    unbilled = st("SELECT COALESCE(SUM(COALESCE(CAST(json_extract(json,'$.net') AS REAL), CAST(json_extract(json,'$.price') AS REAL)*COALESCE(CAST(json_extract(json,'$.qty') AS REAL),1))),0) s" +
      " FROM rec WHERE coll='charges' AND json_extract(json,'$.invId') IS NULL AND COALESCE(json_extract(json,'$.canceled'),0)=0").get().s;
  }
  const sumDay = (coll, extra) => canColl(u, coll) ? (+st("SELECT COALESCE(SUM(CAST(json_extract(json,'$.amt') AS REAL)),0) s FROM rec WHERE coll=? AND " + D + (extra || '')).get(coll, date).s || 0) : 0;
  k.invTodayCount = invTodayCount; k.invTodayTotal = r2s(invTodayTotal);
  k.dues = r2s(dues); k.compDue = r2s(compDue); k.unbilled = r2s(unbilled);
  k.paysDrawerToday = r2s(sumDay('pays', " AND COALESCE(json_extract(json,'$.method'),'cash')<>'bank'"));
  k.paysBankToday = r2s(sumDay('pays', " AND json_extract(json,'$.method')='bank'"));
  k.refundsDrawerToday = r2s(sumDay('refunds', " AND COALESCE(json_extract(json,'$.method'),'cash')<>'bank'"));
  k.refundsBankToday = r2s(sumDay('refunds', " AND json_extract(json,'$.method')='bank'"));
  k.expCashToday = 0; k.expCreditToday = 0;
  if (canColl(u, 'expenses')) {
    for (const e of st("SELECT json_extract(json,'$.src') src, json_extract(json,'$.method') method, json_extract(json,'$.payWay') payWay," +
      "CAST(json_extract(json,'$.amt') AS REAL) amt, json_extract(json,'$.approved') approved FROM rec WHERE coll='expenses' AND " + D).all(date)) {
      if (e.approved === 0 || e.approved === false) continue;
      const src = String(e.src || '');
      if (src && src !== 'supplierPay' && src !== 'payroll') { k.expCreditToday += +e.amt || 0; continue; }
      const m = String(e.method || e.payWay || 'cash');
      if (m !== 'bank' && m !== 'transfer' && m !== 'cheque') k.expCashToday += +e.amt || 0;
    }
    k.expCashToday = r2s(k.expCashToday); k.expCreditToday = r2s(k.expCreditToday);
  }
  k.counts = {};
  for (const c of BOOT_HEAVY) if (canColl(u, c)) k.counts[c] = st('SELECT COUNT(*) n FROM rec WHERE coll=?').get(c).n;
  _kpiCache.key = key; _kpiCache.val = k;
  return k;
}
/* Today's working slice for bootstrap: home/reception interactive without history. */
function todaySlice(u, date) {
  const mods = effMods({ cfg: metaGet('cfg') }); const off = offColls(mods);
  const D = "substr(COALESCE(json_extract(json,'$.date'),''),1,10)=?";
  const grab = (coll, cond, cap, ...a) => {
    if (!canColl(u, coll) || off.has(coll)) return [];
    const out = [];
    for (const r of st('SELECT json FROM rec WHERE coll=? AND ' + cond + ' ORDER BY id LIMIT ?').all(coll, ...a, cap || 2000)) {
      let row; try { row = JSON.parse(r.json); } catch (_) { continue; }
      row = filterRow(u, coll, row, off);
      if (row !== null) out.push(row);
    }
    return out;
  };
  const sl = {};
  sl.appts = grab('appts', D, 2000, date);
  sl.invoices = grab('invoices', D, 2000, date);
  sl.pays = grab('pays', D, 2000, date);
  sl.expenses = grab('expenses', D, 1000, date);
  sl.orders = grab('orders', "(" + D + " OR COALESCE(json_extract(json,'$.status'),'requested') IN ('requested','pending','collected'))", 2000, date);
  sl.rxs = grab('rxs', "json_extract(json,'$.status')='new'", 1000);
  sl.er = grab('er', "COALESCE(json_extract(json,'$.status'),'') NOT IN ('done','left','closed','admitted','to_clinic')", 1000);
  sl.admissions = grab('admissions', "(json_extract(json,'$.dateOut') IS NULL AND COALESCE(json_extract(json,'$.status'),'') NOT IN ('out','discharged','canceled','cancelled'))", 1000);
  sl.surgeries = grab('surgeries', D, 500, date);
  const pids = new Set();
  for (const c of ['appts', 'invoices', 'orders', 'rxs', 'er', 'admissions', 'surgeries'])
    for (const r of sl[c]) if (r && r.patient != null) pids.add(+r.patient);
  sl.patients = [];
  if (pids.size && canColl(u, 'patients') && !off.has('patients')) {
    const ids = [...pids].slice(0, 3000);
    for (const r of st('SELECT json FROM rec WHERE coll=? AND id IN (' + ids.map(() => '?').join(',') + ')').all('patients', ...ids)) {
      let row; try { row = JSON.parse(r.json); } catch (_) { continue; }
      row = filterRow(u, 'patients', row, off);
      if (row !== null) sl.patients.push(row);
    }
  }
  for (const c of Object.keys(sl)) if (!sl[c].length) delete sl[c];
  return sl;
}

function sendState(req, res, a) {
  const hit = filteredStateJson(a.u);
  const ver = getVer();
  if (!hit.bodyGz || hit.bodyVer !== ver) {
    const writable = isAdmin(a.u) ? 'null'
      : JSON.stringify(Object.keys(COLL_PAGES).filter(c => canColl(a.u, c) && c !== 'audit'));
    const body = '{"ok":true,"delta":false,"version":' + ver + ',"seq":' + chgSeq() + ',"epoch":' + JSON.stringify(chgEpoch()) + ',"sig":' + JSON.stringify(deltaSig(a.u)) + ',"state":' + hit.json +
      ',"lan":' + JSON.stringify(lanAddresses()) +
      ',"port":' + ((server.address() || {}).port || PORT0) +
      ',"writable":' + writable + '}';
    hit.bodyBuf = Buffer.from(body);
    hit.bodyGz = zlib.gzipSync(hit.bodyBuf, { level: 6 });
    hit.bodyVer = ver;
  }
  sendRaw(req, res, 200, hit.bodyBuf, hit.bodyGz);
}
/* GET /api/state?since=<seq>&epoch=&sig= — coalesced latest-per-(coll,id) delta,
   filtered exactly like filterState. Any doubt (epoch/sig mismatch, pruned cursor,
   unknown coll, >5000 rows or >2MB) falls back to the full state (delta:false). */
function sendDelta(req, res, a, url) {
  const sinceRaw = url.searchParams.get('since');
  if (sinceRaw == null || sinceRaw === '') return sendState(req, res, a);
  const since = Math.floor(+sinceRaw);
  const epoch = chgEpoch(), sig = deltaSig(a.u), seq = chgSeq();
  const fallback = () => url.searchParams.get('lazy') === '1'
    ? send(res, 200, { ok: true, delta: false, needBootstrap: true, version: getVer(), seq: seq, epoch: epoch }, req)
    : sendState(req, res, a);
  if (!Number.isFinite(since) || since < 0 || since > seq) return fallback();
  if (String(url.searchParams.get('epoch') || '') !== epoch) return fallback();
  if (String(url.searchParams.get('sig') || '') !== sig) return fallback();
  pruneChg();
  if (since > 0 && seq > since) {
    const mn = st('SELECT COALESCE(MIN(seq),0) s FROM chg').get().s;
    if (mn > since + 1) return fallback();          /* cursor pruned — gap */
  }
  const rows = st('SELECT seq,coll,id,kind,json FROM chg WHERE seq>? ORDER BY seq').all(since);
  const latest = new Map();                          /* coll|id -> row (meta: meta|k) */
  for (const r of rows) {
    if (r.coll === 'meta') {
      let k = ''; try { k = JSON.parse(r.json).k; } catch (_) {}
      if (!['cfg', 'govs', '_id'].includes(k)) return fallback();
      latest.set('meta|' + k, r);
    } else {
      if (!isColl(r.coll)) return fallback();    /* unknown coll in log */
      latest.set(r.coll + '|' + r.id, r);
    }
  }
  if (latest.size > 5000) return fallback();
  /* تغيير مجموعة شات أو بيانات موظفك (قسم/وظيفة/نشاط) بيغيّر اللي المفروض
     تشوفه من رسايل قديمة بره نافذة الدلتا — الحل الآمن سحب كامل مفلتر من جديد. */
  const _chatIdent = chatCanUse(a.u) ? chatIdentityCached(a.u) : null;
  if (_chatIdent) {
    for (const r of latest.values()) {
      if (r.coll === 'chatGroups') return fallback();
      if (r.coll === 'employees' && _chatIdent.empId != null && +r.id === +_chatIdent.empId) return fallback();
    }
  }
  const mods = effMods({ cfg: metaGet('cfg') });
  const off = offColls(mods);
  const ops = Object.create(null), del = Object.create(null), meta = Object.create(null);
  let bytes = 0;
  for (const r of latest.values()) {
    if (r.coll === 'meta') {
      let m; try { m = JSON.parse(r.json); } catch (_) { return fallback(); }
      let v = null; try { v = m.v == null ? null : JSON.parse(m.v); } catch (_) { return fallback(); }
      if (m.k === 'cfg' && mods) v = Object.assign({}, v || {}, { mods: mods });
      meta[m.k] = v; bytes += (r.json || '').length;
      continue;
    }
    if (r.kind === 'del') {
      if (CHAT_COLLS.includes(r.coll)) {
        /* حذف الشات بيتفلتر على الصف القديم (محفوظ في chg) — من غيره حذف رسالة
           خاصة كان هيوصل لكل مستخدمي الشات. صف قديم مش متاح = ما نبعتش. */
        let oldRow = null; try { oldRow = r.json ? JSON.parse(r.json) : null; } catch (_) {}
        if (!oldRow || filterRow(a.u, r.coll, oldRow, off, _chatIdent) === null) continue;
      } else if (filterRow(a.u, r.coll, {}, off) === null) continue;
      (del[r.coll] = del[r.coll] || []).push(+r.id);
      continue;
    }
    let row; try { row = JSON.parse(r.json); } catch (_) { return fallback(); }
    row = filterRow(a.u, r.coll, row, off, _chatIdent);
    if (row === null) continue;
    bytes += (r.json || '').length;
    if (bytes > 2 * 1024 * 1024) return fallback();
    (ops[r.coll] = ops[r.coll] || []).push(row);
  }
  return send(res, 200, { ok: true, delta: true, version: getVer(), seq: seq, epoch: epoch, sig: sig, ops: ops, del: del, meta: meta }, req);
}
function readRaw(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', c => { n += c.length; if (n > (limit || 8 * 1024 * 1024)) { req.destroy(); reject(new Error('الملف كبير أوي')); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
function readBody(req, limit) {
  limit = limit || 24 * 1024 * 1024;
  return new Promise((res, rej) => {
    let n = 0; const ch = [];
    req.on('data', c => { n += c.length; if (n > limit) { rej(Object.assign(new Error('الطلب كبير'), { code: 413 })); req.destroy(); } else ch.push(c); });
    req.on('end', () => { try { res(ch.length ? JSON.parse(Buffer.concat(ch).toString('utf8')) : {}); } catch (e) { rej(Object.assign(new Error('JSON غلط'), { code: 400 })); } });
    req.on('error', rej);
  });
}
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8', '.pdf': 'application/pdf'
};
function sendFile(res, f) {
  fs.readFile(f, (e, buf) => {
    if (e) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('مش موجود'); }
    const ext = path.extname(f).toLowerCase();
    const base = path.basename(f).toLowerCase();
    const cache = (base === 'index.html' || base === 'version.json' || base === 'sw.js')
      ? 'no-store, must-revalidate'
      : (/\.(woff2?|png|jpe?g|svg|ico|gif)$/.test(ext) ? 'public, max-age=2592000' : 'no-cache');
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': cache, 'Content-Length': buf.length });
    res.end(buf);
  });
}
/* 0.36.88: مانع الإقلاع — الحالة الوحيدة: قاعدة فاضية بعد تحديث وكان فيه بيانات */
/* 0.36.90: المانع بيشتغل في الحالتين — بعد تحديث، أو فولدر جديد شايف قاعدة تانية فيها بيانات */
function dbWarnScope() {
  if (!DB_WARN) return '';
  return String(DB_WARN.kind || '') + '|' + ((DB_WARN.expected && DB_WARN.expected.rows) || 0)
    + '|' + (((DB_WARN.others || [])[0] || {}).file || '');
}
function dbGuardOn() {
  try {
    if (!DB_WARN) return false;
    const after = DB_WARN.kind === 'after-update';
    const newFolder = DB_WARN.kind === 'empty-db' && (DB_WARN.others || []).length > 0;
    if (!after && !newFolder) return false;
    const ack = metaGet('dbWarnAck');
    if (ack && ack.at && ack.scope === dbWarnScope()) return false;
    return true;
  } catch (e) { return false; }
}
/* 0.36.106: كل عملية إنقاذ بتتسجل بمين وامتى ومن أنهي جهاز */
function reqInfo(req) {
  try {
    const ip = String((req.socket && req.socket.remoteAddress) || '').replace('::ffff:', '');
    const ua = String(req.headers['user-agent'] || '').slice(0, 120);
    return { ip: ip, ua: ua, at: nowISO() };
  } catch (e) { return { ip: '', ua: '', at: nowISO() }; }
}
function escHtml(x) { return String(x == null ? '' : x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function warnPage() {
  const w = DB_WARN || {};
  const exp = (w.expected && w.expected.rows) || 0;
  const rows = (w.others || []).map(o =>
    '<tr><td dir=ltr style="padding:6px;border-bottom:1px solid #eee;font-size:12px">' + escHtml(o.file) + '</td>'
    + '<td style="padding:6px;border-bottom:1px solid #eee">' + o.rows + ' سجل</td>'
    + '<td style="padding:6px;border-bottom:1px solid #eee">' + escHtml(String(o.at || '').slice(0, 16).replace('T', ' ')) + '</td>'
    + '<td style="padding:6px;border-bottom:1px solid #eee"><button onclick="useDb(' + JSON.stringify(o.file).replace(/"/g, '&quot;') + ')" style="padding:6px 10px;cursor:pointer">افتح القاعدة دي</button></td></tr>').join('');
  return '<!doctype html><html lang=ar dir=rtl><head><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">'
    + '<title>تحذير: قاعدة بيانات فاضية</title><style>body{font-family:system-ui,Segoe UI,Tahoma,sans-serif;background:#fff5f5;color:#111;margin:0;padding:24px}'
    + '.box{max-width:900px;margin:auto;background:#fff;border:2px solid #B42318;border-radius:12px;padding:20px}'
    + 'h1{color:#B42318;font-size:20px;margin:0 0 10px}p{line-height:1.7;margin:8px 0}table{width:100%;border-collapse:collapse;margin-top:10px}'
    + 'button{font:inherit;border-radius:8px;border:1px solid #B42318;background:#B42318;color:#fff;padding:8px 14px;cursor:pointer}'
    + 'button.sec{background:#fff;color:#B42318}input{font:inherit;padding:6px;border:1px solid #ccc;border-radius:6px;width:160px}'
    + '.row{margin-top:14px;display:flex;gap:10px;flex-wrap:wrap;align-items:center}.muted{color:#666;font-size:13px}</style></head><body><div class=box>'
    + '<h1>' + (w.kind === 'after-update'
        ? ('⚠ البرنامج فتح قاعدة بيانات فاضية بعد تحديث — كان متوقع ' + exp + ' سجل.')
        : '⚠ البرنامج فتح قاعدة بيانات فاضية — وفيه قاعدة بيانات تانية فيها بيانات على نفس الجهاز.') + '</h1>'
    + '<p><b>متسجلش أي بيانات هنا.</b> القاعدة الحالية: <span dir=ltr style="font-size:12px">' + escHtml(w.db || DBF) + '</span> — فيها ' + (w.rows || 0) + ' سجل.</p>'
    + ((w.others || []).length
      ? '<p>فيه قواعد بيانات تانية فيها بيانات على الجهاز. اختار واحدة عشان البرنامج يشتغل عليها (بيتعمل نسخة أمان من الحالية الأول):</p>'
        + '<table><tr><th style="text-align:right;padding:6px">المسار</th><th style="text-align:right;padding:6px">السجلات</th><th style="text-align:right;padding:6px">آخر تعديل</th><th></th></tr>' + rows + '</table>'
      : '<p>مفيش قاعدة بيانات تانية فيها بيانات اتلقيت جانب البرنامج. هات ملف <b>nahhas.db</b> من النسخة الاحتياطية (فلاشة أو <span dir=ltr>data\backups</span>) وحطه في فولدر <span dir=ltr>data</span> والسيرفر مقفول.</p>')
    + '<div class=row><button class=sec onclick="rollback()">↩ رجوع للنسخة السابقة</button></div>'
    + '<div class=row><input id=cf placeholder="اكتب: متأكد" ><button class=sec onclick="accept()">أنا متأكد إن دي قاعدة جديدة فعلاً — كمّل</button></div>'
    + '<p class=muted id=msg></p>'
    + '<script>'
    + 'function msg(t){document.getElementById("msg").textContent=t||""}'
    + 'async function post(p,b){const r=await fetch(p,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(b||{})});let j={};try{j=await r.json()}catch(e){};return j}'
    + 'async function useDb(f){if(!confirm("هيتم فتح القاعدة دي:\n"+f+"\n\nنسخة أمان من القاعدة الحالية بتتعمل الأول. تكمل؟"))return;msg("بيحوّل…");const j=await post("/api/db/use",{file:f});if(j.ok){location.reload()}else msg(j.error||"فشل")}'
    + 'async function rollback(){if(!confirm("هرجع لملفات وبيانات النسخة السابقة. تكمل؟"))return;const w=(prompt("تأكيد نهائي: اكتب كلمة رجوع")||"").trim();if(w!=="رجوع"){msg("لازم تكتب كلمة: رجوع");return}msg("بيرجع…");const j=await post("/api/db/rollback",{confirm:w});if(j.ok){msg("تم — البرنامج بيعيد التشغيل");setTimeout(()=>location.reload(),6000)}else msg(j.error||"فشل")}'
    + 'async function accept(){const v=document.getElementById("cf").value.trim();if(v!=="متأكد"){msg("اكتب كلمة: متأكد");return}const j=await post("/api/db/accept",{word:v});if(j.ok){location.reload()}else msg(j.error||"فشل")}'
    + '</script></div></body></html>';
}
function serveStatic(req, res, u) {
  let p;
  try { p = decodeURIComponent(String(u).split('?')[0]); }
  catch (_) { res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('bad request'); }
  if (p.indexOf('\0') >= 0) { res.writeHead(400); return res.end('bad request'); }
  if (p === '/' || p === '') p = '/index.html';
  if (dbGuardOn() && (p === '/index.html' || /\.html?$/i.test(p) || !path.extname(p))) {
    const b = Buffer.from(warnPage(), 'utf8');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': b.length });
    return res.end(b);
  }
  const f = path.normalize(path.join(PUB, p));
  /* PUB+sep: bare startsWith(PUB) also matched siblings like public-src/ and public.old-…/ */
  if (f !== PUB && !f.startsWith(PUB + path.sep)) { res.writeHead(403); return res.end('forbidden'); }
  fs.stat(f, (e, s) => {
    if (!e && s && s.isFile()) {
      /* symlink inside public/ must not escape it */
      try {
        const rp = fs.realpathSync(f), rpub = fs.realpathSync(PUB);
        if (rp !== rpub && !rp.startsWith(rpub + path.sep)) { res.writeHead(403); return res.end('forbidden'); }
      } catch (_) { res.writeHead(404); return res.end('مش موجود'); }
    }
    if (e || !s.isFile()) {
      /* ملف ناقص: لو الطلب صفحة (مفيش امتداد) رجّع الواجهة، ولو ملف (js/css/...) رجّع 404 صريح.
         قبل كده كنا بنرجّع index.html مكان أي ملف ناقص، فالمتصفح كان بياخد HTML مكان السكربت
         والبرنامج ما كانش بيفتح. */
      if (!path.extname(p)) return sendFile(res, path.join(PUB, 'index.html'));
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end('مش موجود');
    }
    sendFile(res, f);
  });
}

/* ---------- أرقام الفواتير: منع التكرار ---------- */
function fixInvoiceNumbers() {
  /* HMS load-test fix: الرقم بس من SQL (json_extract) من غير فك JSON كل فاتورة —
     قبلها كل حفظ كان بيقرأ ويفك كل فواتير السنين. السجل الكامل بيتقرأ للمكرر بس. */
  let rows;
  try { rows = st("SELECT id, json_extract(json,'$.no') AS no FROM rec WHERE coll='invoices'").all(); }
  catch (_) { rows = st("SELECT id,json FROM rec WHERE coll='invoices'").all().map(r => ({ id: r.id, no: (JSON.parse(r.json) || {}).no })); }
  if (!rows.length) return [];
  /* 0.36.171: الأرقام اللي من نوع INV-2026-0001 كانت بتتحسب NaN فكلها تتحسب «مكررة» وتترقم 1,2,3 —
     ده كان بيضيّع ترقيم السيرفر. دلوقتي الأرقام الرقمية بس هي اللي بتتصحح. */
  const numOf = v => { const t = String(v == null ? '' : v).trim(); return /^\d+$/.test(t) ? +t : 0; };
  let maxNo = 0;
  const by = new Map();
  for (const x of rows) {
    const n = numOf(x.no);
    if (n > maxNo) maxNo = n;
    if (n <= 0) continue;
    if (!by.has(n)) by.set(n, []);
    by.get(n).push(x.id);
  }
  const fixed = [];
  const upd = st("UPDATE rec SET json=? WHERE coll='invoices' AND id=?");
  const getOne = st("SELECT json FROM rec WHERE coll='invoices' AND id=?");
  for (const [n, ids] of by) {
    if (ids.length < 2) continue;
    ids.sort((a, b) => a - b);
    for (let i = 1; i < ids.length; i++) {
      maxNo++;
      const row = getOne.get(ids[i]);
      if (!row) continue;
      const o = JSON.parse(row.json); o.no = String(maxNo);
      upd.run(JSON.stringify(o), ids[i]);
      fixed.push({ id: ids[i], no: o.no });
    }
  }
  return fixed;
}

/* ---------- API ---------- */
async function handleApi(req, res, url) {
  const p = url.pathname;
  const m = req.method.toUpperCase();

  /* 0.36.191: الموقع العام + الحجز — قبل تسجيل الدخول (زوار من بره) */
  if (p.startsWith('/api/public/') || p.startsWith('/api/site/')) {
    if (await sitePub.handle(req, res, url)) return;
  }

  if (dbGuardOn() && p === '/api/save') {
    return send(res, 503, { ok: false, error: 'db-guard', msg: 'البرنامج واقف: قاعدة بيانات فاضية بعد تحديث — افتح الشاشة الرئيسية واختار القاعدة الصح' });
  }
  if (p === '/api/db/info') {
    /* 0.36.123: تفاصيل القاعدة للمدير بس — غير كده بنقول بس هل فيه مشكلة */
    const _a = auth(req);
    if(_a && isAdmin(_a.u)) return send(res, 200, { ok: true, guard: dbGuardOn(), warn: DB_WARN });
    return send(res, 200, { ok: true, guard: dbGuardOn(), warn: DB_WARN ? { kind: (DB_WARN.kind || '') } : undefined });
  }
  if (p === '/api/hello') {
    /* 0.36.146: تفاصيل القاعدة (مسارات/أحجام) للأدمن أو من نفس جهاز السيرفر وقت أول تشغيل بس */
    const _ha = auth(req);
    const _nousers = hospUsersCount() === 0;
    const _canSee = (_ha && isAdmin(_ha.u)) || (_nousers && isLoopback(req));
    const _w = DB_WARN ? (_canSee ? DB_WARN : { kind: (DB_WARN.kind || 'db'), msg: 'قاعدة البيانات غير جاهزة — اتصل بالمدير' }) : null;
    return send(res, 200, { app: 'nahhas-server', hms: true, instance: isLoopback(req) ? INSTANCE_ID : undefined, ver: APP_VER, setup: _nousers, users: hospUsersCount(), devSetup: (isLoopback(req) && devUsersCount() === 0), dbWarn: _w, dbLocked: !!DB_WARN, time: nowISO() });
  }

  /* 0.36.96: إنشاء حساب المطور من الواجهة — loopback بس، ومرة واحدة في العمر */
  if (p === '/api/dev/init' && m === 'POST') {
    if (!isLoopback(req)) return send(res, 403, { ok: false, error: 'إنشاء حساب المطور من جهاز السيرفر نفسه بس' });
    if (devUsersCount() > 0) return send(res, 409, { ok: false, error: 'حساب المطور موجود بالفعل — سجّل دخول باسم gama' });
    const b = await readBody(req);
    const pw = String(b.p || '');
    if (pw.length < 8) return send(res, 400, { ok: false, error: 'الباسورد 8 حروف/أرقام على الأقل' });
    const salt = crypto.randomBytes(16).toString('hex');
    const rec = { u: 'gama', name: 'GAMA SOLUTIONS', role: 'dev', salt: salt, hash: pbk(pw, salt), disabled: false, perm: { pages: ['devset'], acts: [] }, created: nowISO() };
    st('INSERT OR REPLACE INTO users(u,json) VALUES(?,?)').run('gama', JSON.stringify(rec));
    try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), 'gama', 'devInit', 'dev account created from UI (loopback)'); } catch (_) {}
    log('dev account created from UI');
    return send(res, 200, { ok: true, u: 'gama' });
  }

  if (p === '/api/login' && m === 'POST') {
    const ip = (req.socket.remoteAddress || '') + '';
    const t = LOGIN_TRIES.get(ip) || { n: 0, at: 0 };
    if (Date.now() - t.at > 60000) { t.n = 0; t.at = Date.now(); }
    if (t.n > 60) return send(res, 429, { ok: false, msg: 'محاولات كتير — استنى دقيقة وجرب تاني' });
    t.n++; t.at = t.at || Date.now(); LOGIN_TRIES.set(ip, t);

    const b = await readBody(req);
    const un = String(b.u || '').trim(), pw = String(b.p || '');
    if (!un || !pw) return send(res, 400, { ok: false, msg: 'اكتب اسم المستخدم وكلمة السر' });
    const _ak = un.toLowerCase();
    const _acct = LOGIN_ACCT.get(_ak) || { n: 0, until: 0 };
    if (_acct.until > Date.now()) return send(res, 429, { ok: false, msg: 'محاولات كتير على الحساب ده — استنى ' + Math.ceil((_acct.until - Date.now()) / 1000) + ' ثانية وجرب تاني' });
    const row = st('SELECT json FROM users WHERE u=? COLLATE NOCASE').get(un); /* 0.36.220: اسم المستخدم مش حساس لحالة الحروف */
    /* Uniform error + dummy hash: no user enumeration by message or timing. */
    if (!row) { pbk(pw, 'nh-dummy-salt-0000'); _acct.n++; if (_acct.n >= 5) _acct.until = Date.now() + Math.min(300000, 5000 * Math.pow(2, _acct.n - 5)); LOGIN_ACCT.set(_ak, _acct); return send(res, 401, { ok: false, msg: 'اسم المستخدم أو كلمة السر غلط' }); }
    const u = JSON.parse(row.json);
    if (!u.salt || !u.hash || pbk(pw, u.salt) !== String(u.hash)) {
      _acct.n++; if (_acct.n >= 5) _acct.until = Date.now() + Math.min(300000, 5000 * Math.pow(2, _acct.n - 5)); LOGIN_ACCT.set(_ak, _acct);
      return send(res, 401, { ok: false, msg: 'اسم المستخدم أو كلمة السر غلط' });
    }
    LOGIN_ACCT.delete(_ak);
    if (u.disabled) return send(res, 403, { ok: false, msg: 'المستخدم متوقف — كلم مدير المستشفى' });
    /* HMS: بصمة جهاز إلزامية + اعتماد مدير للجهاز الجديد + حد من السيرفر */
    const fp = String(b.dev || '').trim();
    if (fp.length < 16) return send(res, 403, { ok: false, msg: 'الدخول لازم يكون من جهاز مسجل — حدّث الصفحة أو كلم مدير المستشفى', noDevice: true });
    /* Auto-approve ONLY the first device ever (empty registry): blocking every
       device must not let the next new fingerprint walk in as admin. */
    const _auto = process.env.NH_AUTO_APPROVE_DEVICES === '1' || (devList().length === 0 && (u.role === 'admin' || u.role === 'dev'));
    const dv = devTouch(fp, String(b.devName || '').trim(), ip, u.u, String(b.agent || '').slice(0, 120), _auto);
    if (!dv.ok) {
      if (dv.blocked) return send(res, 403, { ok: false, msg: 'الجهاز ده محجوب من المدير — كلم مدير المستشفى', blocked: true });
      if (devApproved().length >= devLimit()) return send(res, 403, { ok: false, msg: 'وصلنا للحد الأقصى (' + devLimit() + ' جهاز). اقفل جهاز مش مستخدم من شاشة الأجهزة الأول.', limit: true, pending: true });
      return send(res, 403, { ok: false, msg: 'الجهاز ده جديد ومستني اعتماد مدير المستشفى من شاشة الأجهزة', pending: true });
    }
    if (u.role === 'admin' && adminSingleOn()) {
      const bind = st('SELECT * FROM admin_bind WHERE u=?').get(u.u);
      if (bind && bind.fp !== fp) {
        try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), u.u, 'denyAdminDevice', fp.slice(0, 12)); } catch (_) {}
        return send(res, 403, { ok: false, msg: 'إعداد «الأدمن من جهاز واحد» مفعّل — الدخول كأدمن من الجهاز ده ممنوع. الجهاز المعتمد اتسجل قبل كده.', singleDevice: true });
      }
      if (!bind) st('INSERT INTO admin_bind(u,fp,at) VALUES(?,?,?)').run(u.u, fp, nowISO());
    }
    const tok = crypto.randomBytes(32).toString('hex');
    st('INSERT INTO sessions(tok,u,at,exp,last) VALUES(?,?,?,?,?)').run(tokHash(tok), u.u, nowISO(), Date.now() + SESSION_HOURS * 3600e3, Date.now());
    st('INSERT OR REPLACE INTO sess_dev(tok,fp,at) VALUES(?,?,?)').run(tokHash(tok), fp, nowISO());
    st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), u.u, 'login', ip);
    log('login:', u.u);
    return send(res, 200, { ok: true, token: tok, u: u.u, name: u.name || u.u, users: visUsers(u) });
  }

  /* ---------- 0.36.136: بوابة المريض — قراءة فقط ---------- */
  if (p === '/api/portal/login' && m === 'POST') {
    const ip = String((req.socket && req.socket.remoteAddress) || '');
    const t = PORTAL_TRIES.get(ip) || { n: 0, at: 0 };
    if (Date.now() - t.at > 60000) { t.n = 0; t.at = Date.now(); }
    if (t.n > 15) return send(res, 429, { ok: false, msg: 'محاولات كثيرة — انتظر دقيقة ثم أعد المحاولة' });
    t.n++; t.at = t.at || Date.now(); PORTAL_TRIES.set(ip, t);
    const b = await readBody(req);
    const norm = v => String(v == null ? '' : v).replace(/[\s\-]/g, '');
    const idv = norm(b.id), code = norm(b.code);
    if (!idv || !code) return send(res, 400, { ok: false, msg: 'أدخل الرقم القومي أو رقم التليفون ورقم الملف' });
    const _pk = ip + '|' + idv;
    const _pt2 = PORTAL_TRIES.get(_pk) || { n: 0, at: 0 };
    if (Date.now() - _pt2.at > 60000) { _pt2.n = 0; _pt2.at = Date.now(); }
    if (_pt2.n > 8) return send(res, 429, { ok: false, msg: 'محاولات كثيرة — انتظر دقيقة ثم أعد المحاولة' });
    _pt2.n++; _pt2.at = _pt2.at || Date.now(); PORTAL_TRIES.set(_pk, _pt2);
    /* Indexed lookup instead of parsing the whole hospital state per attempt. */
    let cand = [];
    try {
      cand = st("SELECT json FROM rec WHERE coll='patients' AND (replace(replace(COALESCE(json_extract(json,'$.nid'),''),' ',''),'-','')=? OR replace(replace(COALESCE(json_extract(json,'$.phone'),''),' ',''),'-','')=?) LIMIT 20")
        .all(idv, idv).map(x => { try { return JSON.parse(x.json); } catch (_) { return null; } }).filter(Boolean);
    } catch (_) { cand = dbCollRows('patients').filter(x => norm(x.nid) === idv || norm(x.phone) === idv); }
    const pt = cand.find(x => !x.deleted && norm(x.no) === code);
    if (!pt) {
      try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), 'portal', 'portalDeny', ip.slice(0, 24)); } catch (_) {}
      return send(res, 401, { ok: false, msg: 'البيانات غير مطابقة — راجع الاستقبال' });
    }
    const tok = crypto.randomBytes(24).toString('hex');
    PORTAL_TOK.set(tok, { pid: +pt.id, exp: Date.now() + 30 * 60000 });
    try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), 'portal', 'portalLogin', 'ملف ' + (+pt.id)); } catch (_) {}
    return send(res, 200, { ok: true, token: tok, name: String(pt.name || '') });
  }
  if (p === '/api/portal/data' && m === 'GET') {
    const tk = String(url.searchParams.get('t') || '') || String((req.headers.authorization || '') || '').replace(/^Bearer /i, '');
    const sess = PORTAL_TOK.get(tk);
    if (!sess || sess.exp < Date.now()) return send(res, 401, { ok: false, msg: 'انتهت الجلسة — سجّل الدخول مرة أخرى' });
    const pid = sess.pid;
    const pt = _recJson('patients', pid) || {};
    const r2 = n => Math.round((+n || 0) * 100) / 100;
    const pays = dbCollRows('pays').filter(x => !x.deleted);
    const invs = dbCollRows('invoices').filter(v => !v.deleted && +v.patient === pid).map(v => {
      const tot = r2(v.total);
      const paid = r2(pays.filter(x => +x.invoice === +v.id).reduce((a, x) => a + (+x.amt || 0), 0));
      return { no: String(v.no || ''), date: String(v.date || ''), total: tot, paid: paid, due: r2(tot - paid), status: (tot - paid) <= 0.01 ? 'مدفوعة' : (paid > 0 ? 'مدفوعة جزئيًا' : 'غير مدفوعة') };
    }).sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 25);
    const today = nowISO().slice(0, 10);
    const appts = dbCollRows('appts').filter(a => !a.deleted && +a.patient === pid)
      .map(a => ({ date: String(a.date || ''), at: String(a.at || a.time || ''), doctor: String(a.doctor || ''), clinic: String(a.clinic || ''), state: String(a.status || '') }))
      .sort((a, b) => String(a.date).localeCompare(String(b.date)));
    const _ctTypes = dbCollRows('ctTypes');
    const subs = dbCollRows('subs').filter(x => !x.deleted && +x.patient === pid)
      .map(x => { const t = _ctTypes.find(y => +y.id === +x.type) || {}; return { cardNo: String(x.cardNo || ''), type: String((x.snapshot && x.snapshot.typeName) || t.name || ''), start: String(x.start || ''), end: String(x.end || ''), active: String(x.status || '') !== 'canceled' }; });
    const docs = (Array.isArray(pt.docs) ? pt.docs : []).map(d => ({ name: String(d.name || ''), at: String(d.at || '') }));
    const due = r2(invs.reduce((a, v) => a + Math.max(0, v.due), 0));
    return send(res, 200, { ok: true, patient: { name: String(pt.name || ''), no: String(pt.no || ''), phone: String(pt.phone || '') },
      due: due, invoices: invs, appts: appts, subs: subs, docs: docs, today: today });
  }
  const _setupTok = String(process.env.NH_SETUP_TOKEN || '');
  const _setupOk = isLoopback(req) || (_setupTok.length >= 16 && String(req.headers['x-nh-setup'] || '') === _setupTok);
  const firstRunUsers = (p === '/api/users' && m === 'POST' && hospUsersCount() === 0 && _setupOk);
  const a = firstRunUsers ? { tok: '', u: { u: 'setup', role: 'admin' } } : auth(req);
  /* 0.36.92: الإعدادات الحساسة (إيميل/سحابة/تحديث/خدمة/تشخيص/نسخ) للمدير فقط — على السيرفر مش في الواجهة بس.
     /api/db/info و/api/db/use|accept|rollback مستثناة لأنها صفحة الإنقاذ وقت القاعدة الفاضية. */
  /* HMS: مدير المستشفى يقدر يدير الأجهزة والنسخ والاسترجاع والتحديث — مش مربوط بحساب المطور */
  if (/^\/api\/(mail|cloud|update|service|diag|devices|restore|local|bk\/[a-z-]+|backup\/(pathcheck|usb|verify))(\/|$)/.test(p) && !(a && isAdmin(a.u))) {
    return send(res, 403, { ok: false, error: 'الإعدادات دي لمدير المستشفى بس' });
  }
  if (p === '/api/db/use' && m === 'POST') {
    const _who = (a && a.u && a.u.u) || 'local';
    /* 0.36.106: المدير والمطور بس — المحاسب وأي دور تاني 403 (والمسموح من غير جلسة في وضع الإنقاذ بس) */
    if (!(a && isAdmin(a.u)) && !(dbGuardOn() && !a && isLoopback(req))) return send(res, 403, { ok: false, error: 'للمدير بس' });
    const b = await readBody(req);
    const f = String(b.file || '');
    const cand = (DB_WARN && DB_WARN.others || []).find(o => o.file === f);
    if (!cand) return send(res, 400, { ok: false, error: 'المسار مش في القائمة' });
    try {
      /* 0.36.91: بنسجّل مسار القاعدة المختارة ونفتحها زي ما هي — مفيش نسخ ولا خطر على WAL */
      fs.writeFileSync(path.join(DATA, 'dbpath.json'), JSON.stringify({ file: f, at: nowISO(), by: _who }, null, 2), 'utf8');
      try { fs.rmSync(path.join(DATA, 'update', 'expect.json'), { force: true }); } catch (_) { }
      try { const _i = reqInfo(req); st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), _who, 'dbSwitch', JSON.stringify({ file: f, from: DBF, ip: _i.ip, ua: _i.ua })); } catch (_) { }
      log('db switched to ' + f + ' by ' + _who);
      /* 0.36.91: لازم نرجّع السيرفر بنفسنا — process.exit لوحده بيسيب البرنامج مقفول لو مش متسطب كخدمة */
      const _port = (server.address() || {}).port || PORT0;
      try {
        /* نسيب العملية القديمة تخرج الأول (وإلا البورت هيفضل مشغول والسيرفر الجديد ياخد بورت تاني) */
        const _code = 'setTimeout(function(){var cp=require("child_process");var ch=cp.spawn(process.execPath,["server.js","--port=' + _port + '","--no-open"],{cwd:' + JSON.stringify(ROOT) + ',detached:true,stdio:"ignore",windowsHide:true});ch.unref();process.exit(0)},2500)';
        const ch = require('child_process').spawn(process.execPath, ['-e', _code], { cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true });
        ch.unref();
        log('server restart scheduled on port ' + _port + ' (helper pid ' + ch.pid + ')');
      } catch (e) { log('restart after db switch failed: ' + e.message); }
      setTimeout(() => process.exit(0), 1000);
      return send(res, 200, { ok: true, from: f, restart: true });
    } catch (e) { return send(res, 200, { ok: false, error: e.message }); }
  }
  if (p === '/api/db/accept' && m === 'POST') {
    const _who = (a && a.u && a.u.u) || 'local';
    if (!(a && isAdmin(a.u)) && !(dbGuardOn() && !a && isLoopback(req))) return send(res, 403, { ok: false, error: 'للمدير بس' });
    const b = await readBody(req);
    if (String(b.word || '').trim() !== 'متأكد') return send(res, 400, { ok: false, error: 'اكتب كلمة التأكيد' });
    try {
      metaSet('dbWarnAck', { at: nowISO(), by: _who, scope: dbWarnScope(), expected: (DB_WARN && DB_WARN.expected && DB_WARN.expected.rows) || 0 });
      st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), _who, 'dbWarnAccept', JSON.stringify({ expected: DB_WARN && DB_WARN.expected }));
      fs.rmSync(path.join(DATA, 'update', 'expect.json'), { force: true });
    } catch (e) { }
    return send(res, 200, { ok: true });
  }
  if (p === '/api/db/rollback' && m === 'POST') {
    const _who = (a && a.u && a.u.u) || 'local';
    if (!(a && isAdmin(a.u)) && !(dbGuardOn() && !a && isLoopback(req))) return send(res, 403, { ok: false, error: 'للمدير بس' });
    const b = await readBody(req).catch(() => ({}));
    /* 0.36.106: الرجوع للنسخة السابقة لازم تأكيد صريح بكلمة «رجوع» */
    if (String((b && b.confirm) || '').trim() !== 'رجوع') return send(res, 400, { ok: false, error: 'لازم تكتب كلمة رجوع للتأكيد' });
    try {
      const _i = reqInfo(req);
      const r = await updater.rollback({ port: (server.address() || {}).port || PORT0, who: _who });
      try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), _who, 'dbRollback', JSON.stringify({ from: APP_VER, to: (r && r.to) || '', ip: _i.ip, ua: _i.ua })); } catch (_) { }
      log('db rollback by ' + _who + ' from ' + _i.ip);
      return send(res, 200, Object.assign({ ok: true }, r));
    }
    catch (e) {
      try { const _i = reqInfo(req); st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), _who, 'dbRollbackFail', JSON.stringify({ err: e.message, ip: _i.ip })); } catch (_) { }
      return send(res, 200, { ok: false, error: e.message });
    }
  }

  /* 0.36.106: مركز النشاط — آخر أحداث السيرفر (تحديث، رجوع، فتح قاعدة، نسخ احتياطي) للمدير والمطور */
  if (p === '/api/audit' && m === 'GET') {
    if (!a) return send(res, 401, { ok: false, error: 'مش مسجل دخول' });
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'للمدير بس' });
    let rows = [];
    try { rows = st('SELECT id,at,u,kind,detail FROM audit ORDER BY id DESC LIMIT 200').all(); } catch (e) { rows = []; }
    return send(res, 200, { ok: true, rows: rows });
  }
  if (!a && p === '/api/users' && m === 'POST' && hospUsersCount() === 0)
    return send(res, 403, { ok: false, error: 'إنشاء أول مدير من جهاز السيرفر نفسه بس (أو برمز الإعداد)' });
  if (!a) return send(res, 401, { ok: false, error: 'مش مسجل دخول' });

  if (p === '/api/logout' && m === 'POST') {
    st('DELETE FROM sessions WHERE tok=?').run(a.tok); st('DELETE FROM sess_dev WHERE tok=?').run(a.tok);
    return send(res, 200, { ok: true });
  }

  if (p === '/api/bootstrap') {
    /* 0.36.195: نفس قايمة writable اللي /api/state بيبعتها — من غيرها أول حفظ على قاعدة فاضية
       كان بيتخطى كل المجموعات بصمت (SEEN فاضي) والبيانات تتوه من غير أي رسالة */
    /* 0.36.227: GAMA كان بياخد bootstrap مصغّر (إعدادات بس) من غير deferred،
       فالمرضى والفواتير عمرهم ما وصلوا له وظهر البرنامج فاضي رغم سلامة البيانات.
       دلوقتي الكل core + الثقيل بيتحمل دفعات في الخلفية زي المدير بالظبط. */
    const _scope = 'core';
    const _hit = filteredStateJson(a.u, _scope);
    const _writable = isAdmin(a.u) ? 'null'
      : JSON.stringify(Object.keys(COLL_PAGES).filter(c => canColl(a.u, c) && c !== 'audit'));
    const _usersJson = JSON.stringify(visUsers(a.u));
    const _bdate = /^\d{4}-\d{2}-\d{2}$/.test(String(url.searchParams.get('date') || ''))
      ? String(url.searchParams.get('date')) : nowISO().slice(0, 10);
    const _bootKey = getVer() + '|' + chgSeq() + '|' + chgEpoch() + '|' + _bdate + '|' + crypto.createHash('sha256').update(_usersJson).digest('hex').slice(0, 12) +
      '|' + (metaGet('backupAt') || '');
    if (!_hit.bootGz || _hit.bootKey !== _bootKey) {
      let _deferred = [];
      if (_scope === 'core') {
        const _mods = effMods({ cfg: metaGet('cfg') }); const _off = offColls(_mods);
        const _counts = {};
        for (const r of st('SELECT coll,COUNT(*) n FROM rec WHERE coll IN (' + BOOT_HEAVY.map(() => '?').join(',') + ') GROUP BY coll').all(...BOOT_HEAVY)) _counts[r.coll] = r.n;
        _deferred = BOOT_HEAVY.filter(c => !_off.has(c) && canColl(a.u, c) && _counts[c] > 0).map(c => ({ coll: c, count: _counts[c] }));
      }
      const _body = '{"ok":true,"delta":false,"ver":' + JSON.stringify(APP_VER) + ',"version":' + getVer() + ',"seq":' + chgSeq() + ',"epoch":' + JSON.stringify(chgEpoch()) + ',"sig":' + JSON.stringify(deltaSig(a.u)) +
        ',"state":' + _hit.json + ',"deferred":' + JSON.stringify(_deferred) +
        ',"today":' + JSON.stringify(todaySlice(a.u, _bdate)) + ',"users":' + _usersJson +
        ',"backupAt":' + JSON.stringify(metaGet('backupAt') || null) +
        ',"lan":' + JSON.stringify(lanAddresses()) +
        ',"port":' + ((server.address() || {}).port || PORT0) +
        ',"time":' + JSON.stringify(nowISO()) + ',"writable":' + _writable + '}';
      _hit.bootBuf = Buffer.from(_body);
      _hit.bootGz = zlib.gzipSync(_hit.bootBuf, { level: 6 });
      _hit.bootKey = _bootKey;
    }
    return sendRaw(req, res, 200, _hit.bootBuf, _hit.bootGz);
  }

  if (p === '/api/boot-chunk' && m === 'GET') {
    const coll = String(url.searchParams.get('coll') || '');
    if (!BOOT_HEAVY.includes(coll)) return send(res, 400, { ok: false, error: 'unknown collection' });
    if (!canColl(a.u, coll)) return send(res, 403, { ok: false, error: 'not permitted' });
    const mods = effMods({ cfg: metaGet('cfg') }); const off = offColls(mods);
    if (off.has(coll)) return send(res, 200, { ok: true, coll: coll, rows: [], next: 0, done: true });
    const after = Math.max(0, Math.floor(+url.searchParams.get('after') || 0));
    const limit = Math.max(500, Math.min(5000, Math.floor(+url.searchParams.get('limit') || 3000)));
    const raw = st('SELECT id,json FROM rec WHERE coll=? AND id>? ORDER BY id LIMIT ?').all(coll, after, limit);
    const rows = [];
    for (const r of raw) {
      let row; try { row = JSON.parse(r.json); } catch (_) { continue; }
      row = filterRow(a.u, coll, row, off);
      if (row !== null) rows.push(row);
    }
    return send(res, 200, { ok: true, coll: coll, rows: rows, next: raw.length ? +raw[raw.length - 1].id : after, done: raw.length < limit }, req);
  }

  if (p === '/api/list' && m === 'GET') {
    const r = listQuery(a.u, url);
    return send(res, r.code, r.body, req);
  }
  if (p === '/api/record' && m === 'GET') {
    const coll = String(url.searchParams.get('coll') || ''), id = Math.floor(+url.searchParams.get('id') || 0);
    if (!isColl(coll) || !id) return send(res, 400, { ok: false, error: 'unknown record' });
    if (!canColl(a.u, coll)) return send(res, 403, { ok: false, error: 'not permitted' });
    const mods = effMods({ cfg: metaGet('cfg') }); const off = offColls(mods);
    const r = st('SELECT json FROM rec WHERE coll=? AND id=?').get(coll, id);
    if (!r) return send(res, 404, { ok: false, error: 'not found' });
    let row; try { row = JSON.parse(r.json); } catch (_) { return send(res, 500, { ok: false, error: 'bad record' }); }
    row = filterRow(a.u, coll, row, off);
    if (row === null) return send(res, 403, { ok: false, error: 'not permitted' });
    return send(res, 200, { ok: true, coll, row }, req);
  }
  if (p === '/api/agg' && m === 'GET') {
    const kind = String(url.searchParams.get('kind') || 'reports');
    const month = /^\d{4}-\d{2}$/.test(String(url.searchParams.get('month') || '')) ? String(url.searchParams.get('month')) : nowISO().slice(0, 7);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(url.searchParams.get('date') || '')) ? String(url.searchParams.get('date')) : nowISO().slice(0, 10);
    return send(res, 200, { ok: true, agg: serverAgg(a.u, kind, month, date) }, req);
  }
  if (p === '/api/home-kpis' && m === 'GET') {
    const d = String(url.searchParams.get('date') || '');
    const date = /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : nowISO().slice(0, 10);
    return send(res, 200, { ok: true, kpis: homeKpis(a.u, date) }, req);
  }
  if (p === '/api/version') return send(res, 200, { ok: true, version: getVer(), seq: chgSeq(), epoch: chgEpoch(), time: nowISO() });

  /* حضور الشات: جلسات نشطة آخر ١٥٠ ثانية، مستخدم واحد مرة واحدة بهوية شاته */
  if (p === '/api/presence' && m === 'GET') {
    if (!hasAct(a.u, 'chatUse')) return send(res, 403, { ok: false, error: 'الحضور لمستخدمي الشات بس' });
    const _since = Date.now() - 150000;
    const _rows = st('SELECT u,MAX(last) last FROM sessions WHERE last>=? AND exp>=? GROUP BY u').all(_since, Date.now());
    const _byU = new Map(listUsers(true).map(x => [String(x.u).toLowerCase(), x]));
    const _users = [];
    for (const r of _rows) {
      const x = _byU.get(String(r.u).toLowerCase());
      if (!x || x.disabled) continue;
      if (x.role === 'dev' && !isDev(a.u)) continue;            /* حساب المطور مش ظاهر لغيره */
      const _ident = chatIdentityCached(x);
      _users.push({ u: x.u, name: x.name || x.u, role: x.role || '', empId: _ident.empId, chatId: _ident.id, last: +r.last || 0 });
    }
    _users.sort((x, y) => y.last - x.last);
    return send(res, 200, { ok: true, users: _users });
  }

  /* 0.36.83: شاشة الأجهزة — عرض · حجب/فك حجب · طرد · إعداد الأدمن من جهاز واحد */
  if (p === '/api/devices' && m === 'GET') {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'شاشة الأجهزة لمدير المستشفى بس' });
    return send(res, 200, { ok: true, limit: devLimit(), approved: devApproved().length, single: adminSingleOn(), adminBind: st('SELECT * FROM admin_bind').all(),
      devices: devList().map(d => ({ fp: d.fp, name: d.name || '', ip: d.ip || '', user: d.user || '', first: d.first_at || '', first_at: d.first_at || '', last: d.last_at || '', last_at: d.last_at || '',
        blocked: !!d.blocked, status: d.status || 'approved', pending: (d.status || 'approved') !== 'approved', agent: d.agent || '', sessions: st('SELECT COUNT(*) c FROM sess_dev WHERE fp=?').get(d.fp).c })) });
  }
  if (p === '/api/devices/action' && m === 'POST') {
    const _who = (a && a.u && a.u.u) || 'local';
    if (!(a && isAdmin(a.u))) return send(res, 403, { ok: false, error: 'للمدير بس' });
    const b = await readBody(req);
    const fp = String(b.fp || '');
    const act = String(b.action || '');
    if (act === 'setLimit') {
      const n = Math.floor(+b.limit || 0);
      if (!(n >= 2 && n <= 60)) return send(res, 400, { ok: false, error: 'الحد لازم يكون من 2 لـ 60' });
      if (n < devApproved().length) return send(res, 400, { ok: false, error: 'مش بينفع تنزّل الحد تحت عدد الأجهزة المعتمدة (' + devApproved().length + ')' });
      metaSet('devLimit', n);
      try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u, 'devLimit', String(n)); } catch (_) {}
      return send(res, 200, { ok: true, limit: n });
    }
    if (act === 'approve') {
      const dv = st('SELECT * FROM dev_reg WHERE fp=?').get(fp);
      if (!dv) return send(res, 404, { ok: false, error: 'الجهاز مش موجود' });
      if (dv.blocked) return send(res, 403, { ok: false, error: 'الجهاز محجوب — فك الحجب الأول' });
      if ((dv.status || 'approved') !== 'approved' && devApproved().length >= devLimit())
        return send(res, 403, { ok: false, error: 'وصلنا للحد الأقصى (' + devLimit() + ' جهاز)', limit: true });
      st("UPDATE dev_reg SET status='approved' WHERE fp=?").run(fp);
      try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u, 'devApprove', fp.slice(0, 16)); } catch (_) {}
      return send(res, 200, { ok: true, approved: devApproved().length, limit: devLimit() });
    }
    if (act === 'reject') {
      st("DELETE FROM dev_reg WHERE fp=? AND COALESCE(status,'approved')<>'approved'").run(fp);
      try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u, 'devReject', fp.slice(0, 16)); } catch (_) {}
      return send(res, 200, { ok: true });
    }
    if (act === 'block' || act === 'unblock') {
      st('UPDATE dev_reg SET blocked=? WHERE fp=?').run(act === 'block' ? 1 : 0, fp);
      if (act === 'block') st('DELETE FROM sessions WHERE tok IN (SELECT tok FROM sess_dev WHERE fp=?)').run(fp);
      try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u, act === 'block' ? 'devBlock' : 'devUnblock', fp.slice(0, 16)); } catch (_) {}
      return send(res, 200, { ok: true });
    }
    if (act === 'kick') {
      const r = st('DELETE FROM sessions WHERE tok IN (SELECT tok FROM sess_dev WHERE fp=?)').run(fp);
      try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u, 'devKick', fp.slice(0, 16)); } catch (_) {}
      return send(res, 200, { ok: true, kicked: r.changes || 0 });
    }
    if (act === 'single') {
      const on = b.on ? '1' : '0';
      const was = adminSingleOn() ? '1' : '0';
      metaSet('adminSingle', on);
      if (!b.on) st('DELETE FROM admin_bind').run();
      /* أول ما يتفتح: نربط الإعداد بالجهاز اللي فتحه */
      if (b.on) {
        const _fp = String(b.fp || '').trim();
        if (_fp) st('INSERT OR REPLACE INTO admin_bind(u,fp,at) VALUES(?,?,?)').run(a.u.u, _fp, nowISO());
      }
      try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u, 'cfg',
        'الأدمن من جهاز واحد — من ' + (was === '1' ? 'مفتوح' : 'مقفول') + ' إلى ' + (on === '1' ? 'مفتوح' : 'مقفول')); } catch (_) {}
      return send(res, 200, { ok: true, single: on === '1' });
    }
    return send(res, 400, { ok: false, error: 'إجراء غير معروف' });
  }

  if (p === '/api/backup/verify' && m === 'POST') {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'النسخ الاحتياطي لمدير المستشفى بس' });
    try {
      const last = metaGet('lbLast') || {};
      const r = bkVerify(last.name);
      return send(res, 200, Object.assign({ ok: r.ok }, r));
    } catch (e) { return send(res, 200, { ok: false, error: e.message }); }
  }

  if (p === '/api/local' && m === 'GET') {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'النسخة المحلية لمدير المستشفى بس' });
    const c = lbCfg();
    const e = bkEncCfg();
    return send(res, 200, { ok: true, dir: c.dir, keep: c.keep, time: c.time, last: metaGet('lbLast') || null, lastErr: metaGet('lbLastErr') || null, copy: metaGet('lbCopy') || null, count: lbList().length, enc: { on: e.on, hasPass: !!e.pass } });
  }

  if (p === '/api/local' && m === 'POST') {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'النسخة المحلية لمدير المستشفى بس' });
    const b = await readBody(req);
    const dir = String(b.dir || '').trim();
    const keep = Math.max(1, Math.min(60, +b.keep || BK_KEEP));
    const time = /^([0-2]?\d):([0-5]\d)$/.test(String(b.time || '')) ? String(b.time) : lbCfg().time;
    metaSet('localBackup', { dir: dir, keep: keep, time: time });
    metaSet('lbCopy', null);
    try { lbTick(); } catch (e) { log('local backup tick failed:', e.message); }
    const c = lbCfg();
    return send(res, 200, { ok: true, dir: c.dir, keep: c.keep, time: c.time, last: metaGet('lbLast') || null, copy: metaGet('lbCopy') || null });
  }

  if (p === '/api/local/now' && m === 'POST') {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'النسخة المحلية لمدير المستشفى بس' });
    try {
      const snap = lbSnapshot();
      const c = lbCfg();
      let copy = null;
      if (c.dir) { const r = lbCopy(c.dir, snap.name); copy = { ok: r.ok, err: r.err || '', dir: c.dir }; metaSet('lbCopy', { at: nowISO(), day: snap.day, dir: c.dir, ok: r.ok, err: r.err || '' }); }
      return send(res, 200, { ok: true, snap: snap, copy: copy });
    } catch (e) { return send(res, 400, { ok: false, error: e.message }); }
  }

  /* ---------- الإغلاق الآمن + الفلاشة + فحص مسار النسخة ---------- */
  if (p === '/api/close/status' && m === 'GET') {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'النسخ الاحتياطي لمدير المستشفى بس' });
    const c = closeCfg();
    return send(res, 200, {
      ok: true, cfg: c, last: metaGet('closeLast') || null, log: (metaGet('closeLog') || []).slice(-20),
      usb: metaGet('usbLast') || null, drives: usbDrives()
    });
  }
  if (p === '/api/close/cfg' && m === 'POST') {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'النسخ الاحتياطي لمدير المستشفى بس' });
    const b = await readBody(req);
    const cur = closeCfg();
    const cfg = { on: b.on == null ? cur.on : !!b.on, usb: b.usb == null ? cur.usb : !!b.usb, mail: b.mail == null ? cur.mail : !!b.mail };
    metaSet('closeCfg', cfg);
    try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u, 'closeCfg', JSON.stringify(cfg)); } catch (_) { }
    return send(res, 200, { ok: true, cfg: closeCfg() });
  }
  if (p === '/api/close/now' && m === 'POST') {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'النسخ الاحتياطي لمدير المستشفى بس' });
    try { return send(res, 200, { ok: true, result: await closeSequence('manual') }); }
    catch (e) { return send(res, 200, { ok: false, error: e.message }); }
  }
  if (p === '/api/backup/pathcheck' && m === 'POST') {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'النسخ الاحتياطي لمدير المستشفى بس' });
    const b = await readBody(req);
    return send(res, 200, Object.assign({ ok: true }, await pathCheck(b.dir)));
  }
  if (p === '/api/backup/usb' && m === 'GET') {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'النسخ الاحتياطي لمدير المستشفى بس' });
    return send(res, 200, { ok: true, drives: usbDrives(), last: metaGet('usbLast') || null });
  }

  /* ---------- النسخ الاحتياطي: حالة / تشفير / تجربة / استرجاع ---------- */
  if (p === '/api/bk/status' && m === 'GET') {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'النسخ الاحتياطي لمدير المستشفى بس' });
    const c = lbCfg(), e = bkEncCfg(), m2 = mailCfg();
    return send(res, 200, {
      ok: true,
      local: { dir: c.dir, keep: c.keep, time: c.time, last: metaGet('lbLast') || null, lastErr: metaGet('lbLastErr') || null, copy: metaGet('lbCopy') || null, count: lbList().length, list: lbList().slice(-10).map(f => ({ day: f, size: (() => { try { return fs.statSync(path.join(BKD, f)).size; } catch (e) { return 0; } })() })) },
      mail: { on: m2.on, host: m2.host, port: m2.port, secure: m2.secure, user: m2.user, to: m2.to, hour: m2.hour, min: m2.min, keep: m2.keep, hasPass: m2.hasPass, last: metaGet('mailLast') || null, test: metaGet('mailTest') || null, log: (metaGet('bkMailLog') || []).slice(-10) },
      enc: { on: e.on, hasPass: !!e.pass },
      verify: metaGet('lbVerify') || null
    });
  }

  if (p === '/api/bk/enc' && m === 'POST') {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'تشفير النسخ لمدير المستشفى بس' });
    const b = await readBody(req);
    const cur = metaGet('bkEnc') || {};
    const on = b.on == null ? !!cur.on : !!b.on;
    let passEnc = cur.passEnc || null;
    if (b.clearPass) passEnc = null;
    if (b.pass) { const enc = bkSealPass(String(b.pass)); if (!enc) return send(res, 400, { ok: false, error: 'مش قادر أحمي كلمة سر النسخ بـDPAPI على الجهاز ده — مش هتتخزن نص صريح' }); passEnc = enc; }
    metaSet('bkEnc', { on: on, passEnc: passEnc });
    const e = bkEncCfg();
    try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u, 'bkEnc', (e.on ? 'on' : 'off') + (e.pass ? ' +pass' : '')); } catch (_) {}
    return send(res, 200, { ok: true, on: e.on, hasPass: !!e.pass });
  }

  if (p === '/api/bk/test' && m === 'POST') {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'النسخ الاحتياطي لمدير المستشفى بس' });
    const b = await readBody(req);
    const what = String(b.what || 'all');
    const out = { ok: true, local: null, mail: null };
    if (what === 'local' || what === 'all') {
      try {
        const snap = lbSnapshot();
        const v = bkVerify(snap.name);
        const c = lbCfg();
        let copy = null;
        if (c.dir) {
          const r = lbCopy(c.dir, snap.name);
          copy = { ok: r.ok, err: r.err || '', dir: c.dir, file: r.file || '', size: r.size || 0, enc: !!r.enc };
          metaSet('lbCopy', { at: nowISO(), day: snap.day, dir: c.dir, ok: r.ok, err: r.err || '', file: r.file || '', enc: !!r.enc });
          if (!r.ok) out.ok = false;
        }
        out.local = { snap: snap, verify: { ok: v.ok, rows: v.tables.rec, live: v.live.rec, err: v.err || '' }, copy: copy };
      } catch (e) { out.local = { ok: false, err: e.message }; out.ok = false; }
    }
    if (what === 'mail' || what === 'all') {
      try { const r = await mailSendDaily(true); out.mail = r; if (!r.ok) out.ok = false; }
      catch (e) { out.mail = { ok: false, err: e.message }; out.ok = false; }
    }
    return send(res, 200, out);
  }

  if (p === '/api/bk/restore' && m === 'POST') {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'الرجوع من نسخة لمدير المستشفى بس' });
    const b = await readBody(req);
    const f = String(b.path || '').trim();
    if (!f) return send(res, 400, { ok: false, error: 'اكتب مسار ملف النسخة' });
    if (!fs.existsSync(f) || !fs.statSync(f).isFile()) return send(res, 400, { ok: false, error: 'الملف مش موجود: ' + f });
    try {
      const r = bkRestoreBuf(fs.readFileSync(f), b.pass, a.u.u);
      return send(res, 200, Object.assign({ ok: true, file: f }, r));
    } catch (e) { return send(res, 200, { ok: false, error: e.message }); }
  }

  if (p === '/api/bk/restore-upload' && m === 'POST') {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'الرجوع من نسخة لمدير المستشفى بس' });
    let raw = null;
    try { raw = await readRaw(req, 200 * 1024 * 1024); } catch (e) { return send(res, 400, { ok: false, error: e.message }); }
    let pass = '';
    try { pass = decodeURIComponent(String(req.headers['x-bk-pass'] || '')); } catch (_) { pass = String(req.headers['x-bk-pass'] || ''); }
    try {
      const r = bkRestoreBuf(raw, pass, a.u.u);
      return send(res, 200, Object.assign({ ok: true, size: raw.length }, r));
    } catch (e) { return send(res, 200, { ok: false, error: e.message }); }
  }

  if (p === '/api/mail' && m === 'GET') {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'الإيميل لمدير المستشفى بس' });
    return send(res, 200, mailState());
  }

  if (p === '/api/mail' && m === 'POST') {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'الإيميل لمدير المستشفى بس' });
    const b = await readBody(req);
    const cur = metaGet('mail') || {};
    const next = {
      on: b.on == null ? !!cur.on : !!b.on,
      host: String(b.host == null ? (cur.host || 'smtp.gmail.com') : b.host).trim(),
      port: +b.port || +cur.port || 465,
      secure: b.secure == null ? !!cur.secure : !!b.secure,
      user: String(b.user == null ? (cur.user || '') : b.user).trim(),
      to: String(b.to == null ? (cur.to || '') : b.to).trim(),
      hour: Math.max(0, Math.min(23, b.hour == null ? (cur.hour == null ? 23 : cur.hour) : +b.hour)),
      min: Math.max(0, Math.min(59, b.min == null ? (+cur.min || 0) : +b.min)),
      keep: Math.max(1, Math.min(365, b.keep == null ? (+cur.keep || 30) : +b.keep)),
      passEnc: cur.passEnc || null,
      passPlain: cur.passPlain || null
    };
    if (b.clearPass) { next.passEnc = null; next.passPlain = null; }
    if (b.pass) {
      const enc = dpapi.protect(String(b.pass));
      if (!enc) return send(res, 400, { ok: false, error: 'مش قادر أحمي كلمة سر الإيميل بـDPAPI على الجهاز ده — مش هتتخزن نص صريح' });
      next.passEnc = enc; next.passPlain = null;
    }
    metaSet('mail', next);
    return send(res, 200, mailState());
  }

  if (p === '/api/mail/now' && m === 'POST') {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'الإيميل لمدير المستشفى بس' });
    try { const r = await mailSendDaily(true); return send(res, 200, r); }
    catch (e) { return send(res, 400, { ok: false, error: e.message }); }
  }

  if (p === '/api/mail/test' && m === 'POST') {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'الإيميل لمدير المستشفى بس' });
    try {
      const c = mailCfg();
      if (!c.user || !c.hasPass || !c.to) return send(res, 400, { ok: false, error: 'الإيميل أو الباسورد أو المستلم ناقص' });
      const r = await mailer.sendMail(c, { to: c.to, subject: 'تجربة إيميل من سيرفر النحاس', text: 'لو الرسالة دي وصلت يبقى إعداد الإيميل شغال.', attachments: [] });
      metaSet('mailTest', { at: nowISO(), ok: r.ok, err: r.err || '' });
      return send(res, 200, { ok: r.ok, error: r.err || '' });
    } catch (e) { return send(res, 400, { ok: false, error: e.message }); }
  }

  /* 0.36.182: اسم البرنامج والشعار — بيتحفظ على السيرفر وبيعيد كتابة اختصارات ويندوز */
  if (p === '/api/brand') {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'اسم البرنامج لمدير المستشفى بس' });
    if (req.method !== 'POST') return send(res, 405, { ok: false });
    return readBody(req, 20000).then(b => {
      const j = (b && typeof b === 'object') ? b : {};   /* readBody already parsed JSON */
      const appName = String(j.appName || '').trim().slice(0, 60);
      const hospital = String(j.hospital || '').trim().slice(0, 80);
      try {
        fs.writeFileSync(path.join(DATA, 'app-name.json'),
          JSON.stringify({ appName: appName, hospital: hospital, at: new Date().toISOString() }, null, 1), 'utf8');
      } catch (_) { }
      let made = 0;
      if (process.platform === 'win32' && appName) {
        const BS = String.fromCharCode(92);
        const dq = function (x) { return String(x).split(BS).join(BS + BS); };
        const nm = appName.replace(/'/g, "''").replace(/[\\/:*?"<>|]/g, '');   /* PS single-quote escape + filename-safe */
        const exe = path.join(ROOT, 'ElNahas-Server.exe');
        const psCmd = [
          '$ws=New-Object -ComObject WScript.Shell;',
          "$t='" + dq(exe) + "';",
          "$dir='" + dq(ROOT) + "';",
          "$nm='" + nm + "';",
          "foreach($p in @([Environment]::GetFolderPath('Desktop'), (Join-Path $env:ProgramData 'Microsoft" + BS + "Windows" + BS + "Start Menu" + BS + "Programs'))){",
          "  Get-ChildItem $p -Filter '*.lnk' -ErrorAction SilentlyContinue | ForEach-Object {",
          "    $s=$ws.CreateShortcut($_.FullName);",
          "    if($s.TargetPath -eq $t){",
          "      $s.WorkingDirectory=$dir; $s.IconLocation=$t; $s.Save();",
          "      $new=Join-Path $p ($nm+'.lnk');",
          "      if($_.Name -ne ($nm+'.lnk')){ Move-Item -LiteralPath $_.FullName -Destination $new -Force; }",
          "      $global:k = $global:k + 1;",
          "    } } }",
          "if($global:k -eq $null){0}else{$global:k}"
        ].join(' ');
        try {
          require('child_process').execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psCmd], { windowsHide: true, timeout: 30000 });
          made = 2;
        } catch (_) { }
      }
      return send(res, 200, { ok: true, appName: appName, shortcuts: made, platform: process.platform });
    }).catch(() => send(res, 400, { ok: false }));
  }
  if (p === '/api/diag') {
    const _who = (a && a.u && a.u.u) || 'local';
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'التشخيص لمدير المستشفى بس' });
    const counts = {};
    let total = 0;
    for (const r of st('SELECT coll, COUNT(*) c FROM rec GROUP BY coll').all()) { counts[r.coll] = r.c; total += r.c; }
    let dbSize = 0; try { dbSize = fs.statSync(DBF).size; } catch (_) {}
    try { dbSize += fs.statSync(DBF + '-wal').size; } catch (_) {}
    let backups = []; try { backups = fs.readdirSync(BKD).filter(f => /\.db$/.test(f)).sort().slice(-5); } catch (_) {}
    const lastSave = st('SELECT at FROM saves ORDER BY at DESC LIMIT 1').get();
    return send(res, 200, {
      ok: true, ver: getVer(), appVer: APP_VER,
      dataDir: DATA, dbPath: DBF, dbSize: dbSize,
      counts: counts, total: total,
      lastSave: lastSave ? lastSave.at : null,
      backups: backups, site: siteCfg() || null,
      port: (server.address() || {}).port || PORT0, up: Math.round(process.uptime())
    });
  }
  if (p === '/api/address') return send(res, 200, { ok: true, lan: lanAddresses(), port: (server.address() || {}).port || PORT0 });

  /* ---------- 0.36.134: قفل السجل — «مفتوح عند فلان» لمنع الكتابة فوق شغل بعض ---------- */
  if (p === '/api/lock' && m === 'POST') {
    const b = await readBody(req);
    const coll = String(b.coll || ''), id = +b.id || 0;
    if (!coll || !id || !isColl(coll)) return send(res, 400, { ok: false, error: 'السجل غير محدد' });
    if (!isAdmin(a.u) && !canColl(a.u, coll)) return send(res, 403, { ok: false, error: 'ليست لديك صلاحية على السجل ده' });
    if (!_recJson(coll, id)) return send(res, 404, { ok: false, error: 'السجل مش موجود' });
    const key = coll + ':' + id;
    const cur = lockGet(key);
    if (cur && String(cur.u) !== String(a.u.u) && !isAdmin(a.u))
      return send(res, 200, { ok: false, locked: true, by: cur.name || cur.u, at: cur.at });
    if (cur && String(cur.u) !== String(a.u.u) && isAdmin(a.u)) {
      try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u, 'lockOverride', key + ' from ' + cur.u); } catch (_) {}
    }
    /* Refresh cap: one user may hold at most 50 record locks. */
    let _mine = 0;
    for (const [k, v] of LOCKS) { if (Date.now() - v.at > LOCK_TTL) { LOCKS.delete(k); continue; } if (String(v.u) === String(a.u.u) && k !== key) _mine++; }
    if (_mine >= 50) return send(res, 429, { ok: false, error: 'عندك سجلات مفتوحة كتير — اقفل اللي خلصته الأول' });
    LOCKS.set(key, { u: a.u.u, name: a.u.name || a.u.u, at: Date.now() });
    return send(res, 200, { ok: true, locked: false });
  }
  if (p === '/api/unlock' && m === 'POST') {
    const b = await readBody(req);
    const key = String(b.coll || '') + ':' + (+b.id || 0);
    const cur = LOCKS.get(key);
    if (cur && (String(cur.u) === String(a.u.u) || isAdmin(a.u))) LOCKS.delete(key);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/locks' && m === 'GET') {
    const out = {};
    for (const [k, v] of LOCKS) { if (Date.now() - v.at > LOCK_TTL) { LOCKS.delete(k); continue; } out[k] = { by: v.name, at: v.at }; }
    return send(res, 200, { ok: true, locks: out });
  }

  /* 0.36.130: writable = المجموعات اللي المستخدم ده يقدر يكتب فيها — العميل بيبعت الفروق عليها بس */
  if (p === '/api/state') return sendDelta(req, res, a, url);

  /* ---------- تحديث البرنامج (0.10.0) ---------- */
  if (p === '/api/update/check' && m === 'POST') {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'التحديث لمدير المستشفى بس' });
    try {
      const info = await updater.check();
      metaSet('updCheck', { at: nowISO(), cur: APP_VER, latest: info.latest, newer: info.newer });
      st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u, 'updateCheck', APP_VER + ' -> ' + info.latest);
      return send(res, 200, Object.assign({ ok: true }, info));
    } catch (e) {
      log('update check failed:', e.message);
      return send(res, 200, { ok: false, error: 'مش عارف يتحقق من التحديث: ' + e.message });
    }
  }

  if (p === '/api/update/info') {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'التحديث لمدير المستشفى بس' });
    return send(res, 200, {
      ok: true, ver: APP_VER, check: metaGet('updCheck') || null, apply: metaGet('updApply') || null,
      rollback: metaGet('updRollback') || null, rollbackDone: metaGet('updRollbackDone') || null,
      backup: metaGet('lbLast') || null, verify: metaGet('lbVerify') || null, copy: metaGet('lbCopy') || null,
      local: lbCfg(), lastResult: (() => { try { return JSON.parse(fs.readFileSync(path.join(DATA, 'update', 'last-result.json'), 'utf8')); } catch (e) { return null; } })()
    });
  }

  /* تحديث من ملف (زيب على فلاشة) — نفس مسار التحديث بالتحقق الكامل */
  if (p === '/api/update/file' && m === 'POST') {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'التحديث لمدير المستشفى بس' });
    try {
      fs.mkdirSync(path.join(DATA, 'update'), { recursive: true });
      const dest = path.join(DATA, 'update', 'upload-' + Date.now() + '.zip');
      await new Promise((resolve, reject) => {
        const ws = fs.createWriteStream(dest);
        let n = 0;
        req.on('data', c => { n += c.length; if (n > 120 * 1024 * 1024) { req.destroy(); reject(new Error('الملف كبير أوي')); } });
        req.on('error', reject);
        ws.on('error', reject);
        ws.on('finish', resolve);
        req.pipe(ws);
      });
      writeUpdateExpect();
      const r = await updater.apply({ port: (server.address() || {}).port || PORT0, who: a.u.u, file: dest, sha256: String(req.headers['x-nh-sha256'] || '') });
      try {
        metaSet('updApply', { at: nowISO(), from: APP_VER, to: r.to, by: a.u.u, backup: r.backup, kind: 'file' });
        st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u, 'updateFile', APP_VER + ' -> ' + r.to + ' | backup ' + r.backup);
      } catch (_) {}
      send(res, 200, Object.assign({ ok: true }, r));
      log('update from file:', r.to, 'restarting');
      setTimeout(() => { process.exit(0); }, 1500);
      return;
    } catch (e) {
      try { for (const f of fs.readdirSync(path.join(DATA, 'update'))) if (/^upload-/.test(f)) fs.unlinkSync(path.join(DATA, 'update', f)); } catch (_) {}
      log('update from file failed:', e.message);
      return send(res, 200, { ok: false, error: e.message });
    }
  }

  /* ---------- التشغيل التلقائي مع ويندوز ---------- */
  if (p === '/api/service/status') {
    try { return send(res, 200, Object.assign({ ok: true, admin: isAdmin(a.u), dev: isDev(a.u) }, service.status())); }
    catch (e) { return send(res, 200, { ok: false, error: e.message }); }
  }
  if (p === '/api/service/install' && m === 'POST') {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'التشغيل التلقائي لمدير المستشفى بس' });
    try {
      const svc = service.install((server.address() || {}).port || PORT0);
      try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u, 'serviceOn', 'auto start enabled'); } catch (_) {}
      return send(res, 200, Object.assign({ ok: true }, svc));
    } catch (e) { return send(res, 200, { ok: false, error: e.message }); }
  }
  if (p === '/api/service/remove' && m === 'POST') {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'التشغيل التلقائي لمدير المستشفى بس' });
    try {
      const svc = service.remove();
      try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u, 'serviceOff', 'auto start remove verified=' + svc.removed); } catch (_) {}
      return send(res, 200, Object.assign({}, svc, { ok: svc.removed === true }));
    } catch (e) { return send(res, 200, { ok: false, error: e.message }); }
  }

  /* 0.36.87: قبل أي تحديث بنسجّل أعداد البيانات المتوقعة — بعد الإقلاع لو الأعداد أقل، بنحذّر ونقول السبب */
  function writeUpdateExpect() {
    try {
      const rows = st('SELECT COUNT(*) c FROM rec').get().c;
      const users = st('SELECT COUNT(*) c FROM users').get().c;
      const d = path.join(DATA, 'update');
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, 'expect.json'), JSON.stringify({ rows: rows, users: users, from: APP_VER, at: nowISO() }, null, 2), 'utf8');
      log('update expect written rows=' + rows + ' users=' + users);
    } catch (e) { log('write expect failed', e.message); }
  }
  if (p === '/api/update/apply' && m === 'POST') {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'التحديث لمدير المستشفى بس' });
    let r;
    writeUpdateExpect();
    try { r = await updater.apply({ port: (server.address() || {}).port || PORT0, who: a.u.u }); }
    catch (e) { log('update apply failed:', e.message); return send(res, 200, { ok: false, error: e.message }); }
    try {
      metaSet('updApply', { at: nowISO(), from: APP_VER, to: r.to, by: a.u.u, backup: r.backup, kind: r.kind || 'net' });
      st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u, 'update', APP_VER + ' -> ' + r.to + ' | backup ' + r.backup);
    } catch (_) {}
    send(res, 200, Object.assign({ ok: true }, r));
    log('update: restarting for', r.to);
    setTimeout(() => { process.exit(0); }, 1500);
    return;
  }

  /* رجوع للنسخة السابقة (0.32.0) — بضغطة المدير بس */
  if (p === '/api/update/rollback' && m === 'POST') {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'التحديث لمدير المستشفى بس' });
    let r;
    try { r = await updater.rollback({ port: (server.address() || {}).port || PORT0, who: a.u.u }); }
    catch (e) { log('rollback failed:', e.message); return send(res, 200, { ok: false, error: e.message }); }
    try {
      metaSet('updRollbackDone', { at: nowISO(), from: APP_VER, to: r.to, by: a.u.u });
      st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u, 'rollback', APP_VER + ' -> ' + r.to);
    } catch (_) {}
    send(res, 200, Object.assign({ ok: true }, r));
    log('rollback: restarting for', r.to);
    setTimeout(() => { process.exit(0); }, 1500);
    return;
  }

  if (p === '/api/device' && m === 'POST') {
    /* HMS: خانة أرقام ثابتة لكل جهاز معتمد — مش خانة جديدة كل مرة */
    const fp = String(req.headers['x-nh-dev'] || '').trim();
    if (fp.length < 16) return send(res, 403, { ok: false, error: 'جهاز غير مسجل' });
    const slot = tx(() => {
      const ex = st('SELECT slot FROM devices WHERE note=?').get(fp);
      if (ex) return ex.slot;
      const r = st('SELECT COALESCE(MAX(slot),0)+1 s FROM devices').get();
      st('INSERT INTO devices(slot,at,note) VALUES(?,?,?)').run(r.s, nowISO(), fp);
      return r.s;
    });
    return send(res, 200, { ok: true, slot });
  }


/* ---------- 0.36.171: حماية التزامن على السيرفر (مخزون + حجوزات) ----------
   المشكلة: جهازين بيقروا نفس الرصيد في نفس اللحظة ويصرفوا الاتنين، أو بيحجزوا نفس ميعاد الدكتور.
   الحل: السيرفر نفسه يرفض العملية التانية قبل ما تتكتب — مش الشاشة. */
const r2s = n => Math.round((+n || 0) * 100) / 100;
function dbCollRows(coll) {
  try {
    return st('SELECT id,json FROM rec WHERE coll=?').all(String(coll))
      .map(x => { try { return JSON.parse(x.json); } catch (e) { return null; } }).filter(Boolean);
  } catch (e) { return []; }
}
function stockGuard(b) {
  const inc = (b.ops && b.ops.moves) || [];
  const delIds = new Set(((b.del && b.del.moves) || []).map(id => +id));
  if (!inc.length && !delIds.size) return [];
  const out = [];
  const batchItems = new Map(((b.ops && b.ops.items) || []).map(x => [+x.id, x]));
  /* Effective balance: DB moves minus the ones this batch edits/deletes, then the
     batch applied in order. (Before: editing an out-move double-counted it and
     delete+out in one batch ignored the delete — false 409s and missed overdraws.) */
  const incIds = new Set(inc.map(m => +((m || {}).id)));
  const bal = {};
  dbCollRows('moves').forEach(m => {
    if (delIds.has(+m.id) || incIds.has(+m.id)) return;
    const q = +m.qty || 0; if (!m.item) return;
    bal[+m.item] = r2s((bal[+m.item] || 0) + (m.type === 'out' ? -q : q));
  });
  for (const m of inc) {
    if (!m) continue;
    const it = +m.item, q = +m.qty;
    if (!it || !isFinite(q) || q <= 0 || (m.type !== 'in' && m.type !== 'out')) {
      out.push({ kind: 'stock', item: it || 0, msg: 'حركة مخزون غير صالحة (صنف/نوع/كمية لازم تكون أكبر من صفر) — الحفظة اترفضت.' });
      continue;
    }
    if (!batchItems.has(it) && !_recJson('items', it)) {
      out.push({ kind: 'stock', item: it, msg: 'حركة مخزون لصنف مش موجود (#' + it + ') — الحفظة اترفضت.' });
      continue;
    }
    if (m.type === 'out') {
      const have = r2s(bal[it] || 0);
      if (q > have + 0.001) {
        const nm = ((batchItems.get(it) || _recJson('items', it) || {}).name) || ('#' + it);
        out.push({ kind: 'stock', item: it, name: nm, need: q, have: have,
          msg: 'الرصيد ما يكفيش — ' + nm + ': المتاح ' + have + ' والمطلوب ' + q + ' (حد صرف في نفس اللحظة). الحفظة اترفضت بالكامل.' });
      } else bal[it] = r2s(have - q);
    } else bal[it] = r2s((bal[it] || 0) + q);
  }
  return out;
}
function apptGuard(b, u) {
  const inc = (b.ops && b.ops.appts) || [];
  if (!inc.length) return [];
  const dead = r => !r || r.deleted || /cancel|ملغ/i.test(String(r.status || ''));
  const mins = t => { const m = String(t || '').trim().match(/^(\d{1,2}):(\d{2})/); return m ? (+m[1]) * 60 + (+m[2]) : null; };
  const dur = r => Math.max(0, Math.min(720, +((r || {}).durMin || (r || {}).dur || (r || {}).duration || 0)));
  const eff = new Map(dbCollRows('appts').map(a => [+a.id, a]));
  for (const a of inc) if (a && a.id != null) eff.set(+a.id, a);
  for (const id of ((b.del && b.del.appts) || [])) eff.delete(+id);
  const out = [];
  for (const a of inc) {
    if (dead(a) || !a.doctor || !a.date || mins(a.time) == null) continue;
    /* overlap:1 is an override, not a magic word: admin or the booking act only.
       Time is normalized (9:00 == 09:00) and durations overlap as intervals. */
    if (+a.overlap === 1 && (isAdmin(u) || hasAct(u, 'patientEdit'))) continue;
    const a0 = mins(a.time), a1 = a0 + dur(a);
    for (const x of eff.values()) {
      if (dead(x) || +x.id === +a.id || +x.doctor !== +a.doctor || String(x.date || '') !== String(a.date)) continue;
      const b0 = mins(x.time); if (b0 == null) continue;
      const b1 = b0 + dur(x);
      const hit = (dur(a) || dur(x)) ? (a0 < Math.max(b1, b0 + 1) && b0 < Math.max(a1, a0 + 1)) : (a0 === b0);
      if (!hit) continue;
      const dn = (dbCollRows('doctors').find(d => +d.id === +a.doctor) || {}).name || ('#' + a.doctor);
      out.push({ kind: 'appt', id: +a.id, doctor: +a.doctor, date: a.date, time: a.time,
        msg: dn + ' عنده حجز في نفس الوقت (' + a.date + ' ' + String(a.time).slice(0, 5) + ') — الحجز ده مش هيتسجل.' });
      break;
    }
  }
  return out;
}
const ADM_ACTIVE = ['active', 'admitted', 'in', 'open', 'present', 'inpatient'];
const admActive = a => !!a && !a.deleted && !a.canceled && ADM_ACTIVE.includes(String(a.status || '').toLowerCase());
function bedGuard(b) {
  const inc = (b.ops && b.ops.admissions) || [];
  if (!inc.length) return [];
  const eff = new Map(dbCollRows('admissions').map(a => [+a.id, a]));
  for (const a of inc) if (a && a.id != null) eff.set(+a.id, a);
  for (const id of ((b.del && b.del.admissions) || [])) eff.delete(+id);
  const beds = new Map(dbCollRows('beds').map(x => [+x.id, x]));
  for (const x of ((b.ops && b.ops.beds) || [])) if (x && x.id != null) beds.set(+x.id, x);
  const pats = new Map(dbCollRows('patients').map(x => [+x.id, x]));
  const out = [];
  for (const a of inc) {
    if (!admActive(a) || !a.bed) continue;
    const old = _recJson('admissions', a.id);
    if (old && admActive(old) && +old.bed === +a.bed && +old.patient === +a.patient) continue;
    const bed = beds.get(+a.bed);
    if (!bed || bed.deleted || bed.active === 0) { out.push({ kind: 'bed', id: +a.id, msg: 'السرير مش موجود أو خارج الخدمة — التنويم اترفض.' }); continue; }
    if (bed.clean || bed.oos || bed.maint) { out.push({ kind: 'bed', id: +a.id, msg: 'السرير «' + (bed.name || a.bed) + '» ' + (bed.clean ? 'في التنظيف' : 'خارج الخدمة') + ' — اختر سريرًا تانيًا.' }); continue; }
    const resName = bed.res && bed.res.name ? String(bed.res.name) : '';
    const patName = pats.get(+a.patient) ? String(pats.get(+a.patient).name || '') : '';
    if (resName && patName && resName !== patName) { out.push({ kind: 'bed', id: +a.id, msg: 'السرير «' + (bed.name || a.bed) + '» محجوز لمريض تاني.' }); continue; }
    for (const o of eff.values()) {
      if (!o || +o.id === +a.id || !admActive(o)) continue;
      if (+o.bed === +a.bed) { out.push({ kind: 'bed', id: +a.id, msg: 'السرير «' + (bed.name || a.bed) + '» اتسكّن من جهاز تاني في نفس اللحظة — اختر سريرًا تانيًا.' }); break; }
      if (+o.patient === +a.patient) { out.push({ kind: 'bed', id: +a.id, msg: 'المريض عنده تنويم مفتوح بالفعل على سرير تاني.' }); break; }
    }
  }
  return out;
}
function orGuard(b, u) {
  const inc = (b.ops && b.ops.surgeries) || [];
  if (!inc.length) return [];
  const mins = t => { const m = String(t || '').match(/^(\d{1,2}):(\d{2})/); return m ? (+m[1]) * 60 + (+m[2]) : null; };
  const dur = x => Math.max(15, Math.min(720, +((x || {}).durMin) || 120));
  const dead = x => !x || x.canceled || x.status === 'cancelled' || x.status === 'canceled' || x.deleted;
  const eff = new Map(dbCollRows('surgeries').map(x => [+x.id, x]));
  for (const x of inc) if (x && x.id != null) eff.set(+x.id, x);
  for (const id of ((b.del && b.del.surgeries) || [])) eff.delete(+id);
  const out = [];
  for (const a of inc) {
    if (dead(a) || !a.date || mins(a.time) == null) continue;
    const old = _recJson('surgeries', a.id);
    const changed = !old || ['date','time','durMin','room','surgeonId','anesthId','surgeon','anesth','patient','status'].some(f => JSON.stringify(old[f] ?? null) !== JSON.stringify(a[f] ?? null));
    if (!changed) continue;
    const a0 = mins(a.time), a1 = a0 + dur(a);
    for (const x of eff.values()) {
      if (dead(x) || +x.id === +a.id || String(x.date || '') !== String(a.date)) continue;
      const b0 = mins(x.time); if (b0 == null) continue;
      if (!(a0 < b0 + dur(x) && b0 < a1)) continue;
      const kinds = [];
      if (a.room && x.room && String(a.room) === String(x.room)) kinds.push('غرفة العمليات ' + a.room);
      if ((a.surgeonId && +x.surgeonId === +a.surgeonId) || (a.surgeon && x.surgeon && String(a.surgeon) === String(x.surgeon))) kinds.push('الجراح ' + (a.surgeon || ''));
      if ((a.anesthId && +x.anesthId === +a.anesthId) || (a.anesth && x.anesth && String(a.anesth) === String(x.anesth))) kinds.push('طبيب التخدير ' + (a.anesth || ''));
      if (a.patient && +x.patient === +a.patient) kinds.push('نفس المريض');
      if (!kinds.length) continue;
      const ov = a.conflictOverride;
      if (ov && String(ov.reason || '').trim().length >= 3 && (isAdmin(u) || hasAct(u, 'orManage'))) continue;
      out.push({ kind: 'or', id: +a.id, msg: 'تعارض عمليات: ' + kinds.join(' + ') + ' في نفس الوقت (' + a.date + ' ' + a.time + ') — التجاوز لمدير/إدارة عمليات بسبب مكتوب بس.' });
      break;
    }
  }
  return out;
}
function saveGuards(b, u) { return [].concat(stockGuard(b), apptGuard(b, u), bedGuard(b), orGuard(b, u)); }

  if (p === '/api/save' && m === 'POST') {
    const b = await readBody(req);
    const saveId = String(b.saveId || '');
    if (!saveId) return send(res, 400, { ok: false, error: 'saveId مطلوب' });
    /* saveId is scoped per user: another user's id can never suppress your save. */
    const scopedSaveId = String(a.u.u) + '|' + saveId;
    const dup = st('SELECT 1 x FROM saves WHERE save_id=?').get(scopedSaveId);
    if (dup) return send(res, 200, { ok: true, version: getVer(), seq: chgSeq(), epoch: chgEpoch(), dup: true });
    /* Shape + collection allowlist for EVERYONE (admin included): __proto__ /
       constructor / unknown colls poisoned the state permanently. */
    if (!b.ops || typeof b.ops !== 'object' || Array.isArray(b.ops)) b.ops = {};
    if (!b.del || typeof b.del !== 'object' || Array.isArray(b.del)) b.del = {};
    if (!b.meta || typeof b.meta !== 'object' || Array.isArray(b.meta)) b.meta = {};
    const _META_OPS = ['govs', 'cfg', '_id', 'ids'];
    for (const coll of Object.keys(b.ops)) {
      if (_META_OPS.includes(coll)) { delete b.ops[coll]; if (b.newIds) delete b.newIds[coll]; continue; }
      if (!isColl(coll)) return send(res, 400, { ok: false, error: 'مجموعة بيانات غير معروفة: ' + coll });
      if (!Array.isArray(b.ops[coll])) return send(res, 400, { ok: false, error: 'بيانات غير صالحة: ' + coll });
      const _seenIds = new Set();
      for (const r of b.ops[coll]) {
        if (r && typeof r === 'object') { delete r.__proto__; delete r.constructor; delete r.prototype; }
        if (!r || typeof r !== 'object' || Array.isArray(r) || !Number.isInteger(+r.id) || +r.id < 1)
          return send(res, 400, { ok: false, error: 'سجل غير صالح في ' + coll });
        if (_seenIds.has(+r.id)) return send(res, 400, { ok: false, error: 'سجل مكرر في نفس الحفظة: ' + coll + ' #' + r.id });
        _seenIds.add(+r.id);
      }
    }
    for (const coll of Object.keys(b.del)) {
      if (!isColl(coll)) return send(res, 400, { ok: false, error: 'مجموعة بيانات غير معروفة: ' + coll });
      if (!Array.isArray(b.del[coll]) || b.del[coll].some(id => !Number.isInteger(+id) || +id < 1))
        return send(res, 400, { ok: false, error: 'حذف غير صالح في ' + coll });
    }
    /* Audit is server-only: client audit rows are never stored as state (a forged
       row could frame another user). They are kept in the server audit table,
       stamped with the AUTHENTICATED user, inside the save transaction. */
    b._clientAudit = Array.isArray(b.ops.audit) ? b.ops.audit.slice(0, 200) : [];
    if (b.ops.audit) delete b.ops.audit;
    if (b.del.audit && b.del.audit.length && !isAdmin(a.u))
      return send(res, 403, { ok: false, error: 'سجل التدقيق ما بيتمسحش' });
    if (b.del.audit) delete b.del.audit;
    for (const _mk of ['cfg', 'govs', 'ids']) {
      const _mv = b.meta[_mk];
      if (_mv && typeof _mv === 'object') { delete _mv.__proto__; delete _mv.constructor; delete _mv.prototype; }
    }
    /* 0.36.234: حفظة تدقيق بس (فتح ملف مريض) شغل حقيقي — كانت بترجع 400 «حفظة فاضية»
       والعميل يفهمها انقطاع اتصال ويعيد المحاولة للأبد والشريط الأحمر ثابت */
    const _hasWork = Object.values(b.ops).some(v => v.length) || Object.values(b.del).some(v => v.length) ||
      (b._clientAudit && b._clientAudit.length > 0) ||
      ['cfg', 'govs', 'ids'].some(k => b.meta[k] !== undefined);
    if (!_hasWork) return send(res, 400, { ok: false, error: 'حفظة فاضية' });
    // منع تصادم الأرقام بين الأجهزة
    /* صلاحيات الكتابة: ممنوع تكتب في مجموعة ليست لديك صلاحية */
    if (!isAdmin(a.u)) {
      /* 0.36.130: الحفظ ما بيضيعش كله عشان كوليكشن واحد مش من حق المستخدم.
         الكوليكشنز المرفوضة بتتشال من الطلب، والباقي بيتحفظ، والرد بيرجّع قايمة «skipped»
         عشان الشاشة تقول للمستخدم إيه اللي اتخطى. أي فعل حساس (خصم/حذف/سعر/تقفيل/رد/مخزون/مصروف)
         لسه بيترفض بـ403 من فحص الفعل اللي تحت. */
      const skipped = [], denied = [];
      const _allowAny = ['audit'];   /* HMS: سجل التدقيق إضافة فقط (التعديل/الحذف ممنوع في actViolations) */
      const _recExists = (coll, id) => { try { return !!st('SELECT 1 x FROM rec WHERE coll=? AND id=?').get(String(coll), +id); } catch (e) { return false; } };
      /* مجموعة مش من حق المستخدم:
         · لو كل اللي باعته سجلات موجودة عنده على السيرفر (بيانات داخلية زي الحسابات والبنوك) → بتتخطى بصمت والحفظ بيكمل.
         · لو بيحاول يعمل سجل جديد أو يمسح → 403 برسالة واضحة. */
      /* 0.36.138: مجموعات مرجعية (محافظات/إعدادات/عدّادات) بتتخطى بهدوء لأي مستخدم —
         مش بيانات يكتبها الموظف، وكانت بتفشّل حفظ الإقفال والفاتورة عند غير المدير */
      const META_COLLS = ['govs', 'cfg', '_id', 'ids'];
      for (const coll in (b.ops || {})) {
        if (META_COLLS.includes(coll)) { skipped.push(coll); delete b.ops[coll]; if (b.newIds) delete b.newIds[coll]; continue; }
        if (_allowAny.includes(coll) || canColl(a.u, coll)) continue;
        const rows = b.ops[coll] || [];
        const allKnown = rows.length > 0 && rows.every(r => r && r.id != null && _recExists(coll, r.id));
        if (allKnown) { skipped.push(coll); delete b.ops[coll]; if (b.newIds) delete b.newIds[coll]; }
        else denied.push(coll);
      }
      for (const coll in (b.del || {})) if (!_allowAny.includes(coll) && !canColl(a.u, coll)) denied.push(coll);
      const meta = b.meta || {};
      const pages = userPages(a.u) || [];
      /* عدّادات الأرقام (fileno/invno/…) بتتحدث لأي مستخدم من غير صلاحية الإعدادات —
         من غيرها إنشاء مريض أو فاتورة كان بيرجع 403 ويفشل الحفظ كله. أي إعداد تاني لازم صلاحية. */
      if (meta.cfg && !(pages.includes('settings') && hasAct(a.u, 'cfgEdit'))) {
        const _other = Object.keys(meta.cfg);
        delete b.meta.cfg;
        /* HMS: عدّادات الأرقام ملك السيرفر — أي قيمة جاية من جهاز بتتجاهل */
        /* أي إعداد حقيقي (مش عدّاد رقم) بيتخطى بصمت — شاشة الإعدادات أصلاً مش متاحة لغير المدير،
           والعميل بيعمل تعديلات محلية على cfg (زي أنواع الغرف الافتراضية) مش المفروض تفشل الحفظ. */
        if (_other.length) skipped.push('cfg');
      }
      /* 0.36.138: المحافظات مرجع للقراءة بس — كانت بتفشّل حفظ الإقفال/الفاتورة عند غير المدير */
      if (meta.govs && !(pages.includes('settings') && hasAct(a.u, 'cfgEdit'))) { delete b.meta.govs; skipped.push('govs'); }
      if (denied.length) {
        const uniq = Array.from(new Set(denied));
        try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u, 'denyWrite', uniq.join(',')); } catch (_) {}
        log('deny write', a.u.u, uniq.join(','));
        return send(res, 403, { ok: false, error: 'ليست لديك صلاحية التعديل: ' + uniq.join('، ') });
      }
      if (skipped.length) {
        const uniq = Array.from(new Set(skipped));
        try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u, 'skipWrite', uniq.join(',')); } catch (_) {}
        log('skip write', a.u.u, uniq.join(','));
        b._skipped = uniq;
      }
    }
    chatDropSeedDups(a.u, b);
    /* 0.36.123: فحص الفعل نفسه (خصم/حذف/تقفيل/رد/سعر/مخزون/مصروف) — وبيتطبق
       على المدير كمان عشان قواعد الشات (مرسل حقيقي/عضوية) ما تتجاوزش بحساب
       مدير؛ باقي الفحوص المدير بيعدّيها بصلاحياته أصلًا. */
    {
      const vActs = actViolations(a.u, b);
      if (vActs.length) {
        const lbl = Array.from(new Set(vActs.map(x => x.why))).join(' | ');
        const acts = Array.from(new Set(vActs.map(x => x.act))).join(',');
        try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u, 'denyAct', acts + ' :: ' + lbl); } catch (_) {}
        log('deny act', a.u.u, acts);
        return send(res, 403, { ok: false, error: 'ليست لديك صلاحية هذه العملية: ' + lbl, acts: Array.from(new Set(vActs.map(x => x.act))) });
      }
    }
    /* 0.36.140: بوابة المطابقة الثلاثية — السداد ممنوع قبل اعتماد الفرق */
    const _mB = matchBlock(b);
    if (_mB.length) {
      try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u, 'denyMatch', _mB.join(' | ')); } catch (_) {}
      log('deny match', a.u.u, _mB.join(' | '));
      return send(res, 403, { ok: false, error: 'ممنوع السداد: ' + _mB.join('، ') + ' — لازم اعتماد الفرق من المدير أو مدير الحسابات بسبب مكتوب من شاشة فاتورة الشراء.' });
    }
    /* HMS: قفل السجل ملزم على السيرفر — اللي فاتح فاتورة/مريض للتعديل محدش يكتب فوقه */
    for (const coll of ['invoices', 'patients', 'pays']) {
      const ids = [].concat(((b.ops && b.ops[coll]) || []).map(r => r && +r.id), ((b.del && b.del[coll]) || []).map(id => +id));
      for (const id of ids) {
        if (!id || !_recJson(coll, id)) continue;
        const lk = lockGet(coll + ':' + id);
        if (lk && String(lk.u) !== String(a.u.u)) {
          try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u, 'denyLock', coll + ':' + id + ' by ' + lk.u); } catch (_) {}
          return send(res, 409, { ok: false, error: 'السجل مفتوح للتعديل عند ' + (lk.name || lk.u) + ' — استنى لما يقفل أو يعدي 5 دقايق', guard: 'lock', by: lk.name || lk.u });
        }
      }
    }
    /* 0.36.171: حماية التزامن — مخزون وحجوزات: العملية التانية بتترفض قبل أي كتابة */
    const _gv = saveGuards(b, a.u);
    if (_gv.length) {
      try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u, 'denySync', JSON.stringify(_gv.map(x => x.kind + ':' + (x.item || x.id)))); } catch (_) {}
      log('deny sync', a.u.u, _gv.map(x => x.msg).join(' | '));
      return send(res, 409, { ok: false, error: _gv[0].msg, guard: _gv[0].kind, items: _gv });
    }
    /* 0.34.0: قبل أي حفظ بيمسح جزء كبير من البيانات، بنعمل نسخة أمان على القرص الأول.
       لو حصل مسح بالغلط (جهاز قديم/تبديل مستخدم/سيرفر رجع فاضي) البيانات ترجع بضغطة. */
    let preSnap = '';
    try {
      const dels = {};
      for (const coll in (b.del || {})) dels[coll] = (b.del[coll] || []).length;
      let risky = null;
      for (const coll in dels) {
        if (dels[coll] < 3) continue;
        const total = st('SELECT COUNT(*) c FROM rec WHERE coll=?').get(String(coll)).c;
        if (total && dels[coll] / total >= 0.2) { risky = { coll: coll, del: dels[coll], total: total }; break; }
      }
      if (risky) {
        preSnap = 'predelete-' + ymd() + '-' + String(Date.now()).slice(-6) + '.db';
        db.exec("VACUUM INTO '" + path.join(BKD, preSnap).replace(/'/g, "''") + "'");
        log('pre-delete snapshot', preSnap, risky.coll, risky.del + '/' + risky.total);
        try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u, 'preDeleteSnapshot', preSnap + ' ' + risky.coll + ' ' + risky.del + '/' + risky.total); } catch (_) {}
      }
    } catch (e) { log('snapshot failed', e.message); }
    /* 0.36.83: حماية تعارض على مستوى السجل — كل سجل له rev، والحفظ الأقدم بيترفض */
    /* 0.36.143: ترقيم المستندات على السيرفر — الرقم بيتحجز جوه الحفظ نفسه:
       مفيش تكرار (عداد ذري) ومفيش فجوات (لو الحفظ فشل بعد كده الرقم مش بيتحفظ معاه حاجة) */
    let _assigned = [];
    const _revs = [];
    const HARD_COLLS = ['invoices','pays','refunds','expenses','moves','closings','supPays','claims','compPays','jrnl','charges','poRecvs','purchases','banks','payrolls'];
    const conflicts = [];
    const incoming = {};
    for (const coll in (b.ops || {})) for (const r of b.ops[coll]) if (r && r.id != null) incoming[coll + ':' + (+r.id)] = JSON.stringify(r);
    const ins = b.newIds || {};
    /* 0.36.197: الفاتورة الإلكترونية — ممنوع UUID مكرر أو رقمين عالميين لنفس الفاتورة */
    const _eiSeenUuid = new Set(), _eiSeenInv = new Set();
    for (const r of (b.ops && b.ops.eiDocs) || []) {
      if (!r || r.id == null) continue;
      if (r.uuid && _eiSeenUuid.has(String(r.uuid)))
        return send(res, 409, { ok: false, error: 'UUID مكرر في نفس الحفظة', guard: 'eiDup', uuid: r.uuid });
      if (r.uuid && _eiSeenInv.has(+r.inv))
        return send(res, 409, { ok: false, error: 'الفاتورة ليها UUID بالفعل في نفس الحفظة', guard: 'eiDup', uuid: r.uuid });
      if (r.uuid) { _eiSeenUuid.add(String(r.uuid)); _eiSeenInv.add(+r.inv); }
      if (!r.uuid) continue;
      const _ei = st("SELECT id,json FROM rec WHERE coll='eiDocs'").all();
      for (const x of _ei) {
        if (+x.id === +r.id) continue;
        let o; try { o = JSON.parse(x.json); } catch (_) { continue; }
        if (o.uuid && String(o.uuid) === String(r.uuid)) {
          try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u, 'denyEiDup', JSON.stringify({ uuid: r.uuid, id: +x.id })); } catch (_) { }
          return send(res, 409, { ok: false, error: 'UUID مكرر — الرقم ده مسجل لفاتورة تانية', guard: 'eiDup', uuid: o.uuid });
        }
        if (o.uuid && +o.inv === +r.inv) {
          return send(res, 409, { ok: false, error: 'الفاتورة ليها UUID بالفعل — ' + o.uuid, guard: 'eiDup', uuid: o.uuid, serial: o.serial || '' });
        }
      }
    }
    /* 0.36.196: إقفال اليوم من جهازين = إقفالة واحدة — رسالة واضحة برقم الإقفالة الأولى (حتى لو نفس الـid) */
    const _closeSeen = new Set();
    for (const r of (b.ops && b.ops.closings) || []) {
      if (!r || r.id == null || r.canceled) continue;
      const _d = String(r.date || '').slice(0, 10), _sc = String(r.scope || 'day');
      if (_closeSeen.has(_d + '|' + _sc)) {
        return send(res, 409, { ok: false, error: 'إقفالتين لنفس اليوم في نفس الحفظة', guard: 'closing', version: getVer() });
      }
      _closeSeen.add(_d + '|' + _sc);
      const hit = st("SELECT id,json FROM rec WHERE coll='closings'").all().find(x => {
        if (+x.id === +r.id) return false;   /* editing your own closing is not a duplicate */
        let o; try { o = JSON.parse(x.json); } catch (_) { return false; }
        if (o.canceled) return false;
        return String(o.date || '').slice(0, 10) === _d && String(o.scope || 'day') === _sc;
      });
      if (hit) {
        let o = {}; try { o = JSON.parse(hit.json); } catch (_) { }
        const msg = 'اليوم مقفول بالفعل — الإقفالة رقم ' + (o.no || ('#' + hit.id)) + (o.by ? ' (بواسطة ' + o.by + ')' : '');
        try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u, 'denyCloseDup', JSON.stringify({ id: +hit.id, no: o.no || '' })); } catch (_) { }
        return send(res, 409, { ok: false, error: msg, guard: 'closing', closing: { id: +hit.id, no: o.no || '', by: o.by || '', date: _d, scope: _sc }, version: getVer() });
      }
    }
    const mergedOut = [];
    const _skipKeys = { rev: 1, updatedAt: 1, updatedBy: 1, updatedByName: 1, updatedByRole: 1, createdBy: 1, createdByName: 1, createdByRole: 1, createdAtSrv: 1, updated_at: 1, _base: 1, _wn: 1, savedAt: 1, _savedAt: 1, lastSavedAt: 1 };
    const _diff = (a, bb) => Object.keys(a || {}).filter(k => !_skipKeys[k] && JSON.stringify(a[k]) !== JSON.stringify(bb ? bb[k] : undefined));
    const _sameSubstance = (a, bb) => !!a && !!bb && !_diff(a, bb).length && !_diff(bb, a).length;
    /* 0.36.219: نفس السجل الجديد من تبويبين بمضمون واحد (فرق وقت حفظ بس) مش تعارض */
    for (const coll in ins) for (const id of ins[coll]) {
      const ex = st('SELECT json FROM rec WHERE coll=? AND id=?').get(coll, +id);
      if (!ex) continue;
      let _exR = null, _inR = null;
      try { _exR = JSON.parse(ex.json); } catch (_) {}
      try { _inR = JSON.parse(incoming[coll + ':' + (+id)] || 'null'); } catch (_) {}
      if (!_sameSubstance(_inR, _exR)) conflicts.push({ coll, id: +id, why: 'same-new-id' });
    }
    for (const coll in (b.ops || {})) for (const r of b.ops[coll]) {
      if (!r || r.id == null) continue;
      const ex = st('SELECT json FROM rec WHERE coll=? AND id=?').get(String(coll), +r.id);
      if (!ex) continue;
      let prev = null; try { prev = JSON.parse(ex.json); } catch (_) {}
      const prevRev = +(prev && prev.rev || 0);
      const myRev = +(r.rev || 0);
      /* 0.36.219: مضمون متطابق (فرق rev/وقت حفظ بس) = لا كتابة ولا تعارض ولا نافذة.
         ده كان بيحصل لحسابات الخزينة لما تبويبين لنفس المستخدم يحفظوا ورا بعض. */
      if (prev && _sameSubstance(r, prev)) {
        r._noop = 1;
        mergedOut.push({ coll: String(coll), id: +r.id, row: prev, merged: false });
        continue;
      }
      /* 0.36.196: القرار من الحقول اللي المستخدم عدّلها بس — مش من الـrev.
         كل حقل بييجي مع قيمته الأصلية اللي المستخدم شافها وقت ما بدأ يعدّل:
         - السيرفر زي الأصل → اكتب
         - السيرفر زي اللي الجهاز عايزه → مفيش حاجة
         - السيرفر بقى حاجة تانية → تعارض على الحقل ده بس
         الحقول اللي المستخدم ما لمسهاش مبتتكتبش خالص، ففورم قديم مستحيل يمحو تعديل جهاز تاني. */
      const _bk = String(coll) + '|' + (+r.id);
      const base = (b.bases && b.bases[_bk] && typeof b.bases[_bk] === 'object') ? b.bases[_bk] : ((r._base && typeof r._base === 'object') ? r._base : null);
      const pset = (b.patches && b.patches[_bk]) ? b.patches[_bk] : null;
      if (prevRev > 0 && HARD_COLLS.indexOf(String(coll)) >= 0 && base && +(base.rev || 0) < prevRev) {
        conflicts.push({ coll: String(coll), id: +r.id, mine: myRev, theirs: prevRev, fields: ['*'], hard: true,
          by: (prev && prev.updatedBy) || '', at: (prev && prev.updatedAt) || '',
          label: (prev && (prev.no || prev.name || prev.t || '')) || '',
          rec: (conflicts.length < 6 ? prev : undefined) });
        continue;
      }
      if (pset && Object.keys(pset).length) {
        const merged = Object.assign({}, prev);
        const bad = [];
        for (const k of Object.keys(pset)) {
          if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
          const cell = pset[k] || {};
          const cur = prev[k], want = cell.v, was = (cell.b === undefined ? null : cell.b);
          /* Field-deletion tombstone: {del:true,b:<was>} removes the field. */
          if (cell.del) {
            if (cur === undefined) continue;
            if (JSON.stringify(cur) === JSON.stringify(was)) { delete merged[k]; continue; }
            bad.push({ k: k, mine: null, theirs: cur }); continue;
          }
          if (JSON.stringify(cur) === JSON.stringify(want)) continue;
          if (JSON.stringify(cur === undefined ? null : cur) === JSON.stringify(was)) merged[k] = want;
          else bad.push({ k: k, mine: want, theirs: (cur === undefined ? null : cur) });
        }
        if (bad.length) {
          conflicts.push({ coll: String(coll), id: +r.id, mine: myRev, theirs: prevRev, fields: bad.map(x => x.k),
            mineVals: bad.map(x => ({ k: x.k, v: x.mine })), theirVals: bad.map(x => ({ k: x.k, v: x.theirs })),
            by: (prev && prev.updatedBy) || '', at: (prev && prev.updatedAt) || '',
            label: (prev && (prev.no || prev.name || prev.t || '')) || '',
            rec: (conflicts.length < 6 ? prev : undefined) });
          continue;
        }
        merged.rev = prevRev + 1;
        Object.keys(r).forEach(k => { delete r[k]; });
        Object.assign(r, merged);
        mergedOut.push({ coll: String(coll), id: +r.id, row: merged, merged: !!(base && _diff(prev, base).length) });
        continue;
      }
      if (base && prevRev > 0) {
        const theirF = _diff(prev, base), mineF = _diff(r, base);
        if (!theirF.length) {
          /* السيرفر ما اتغيرش عن الأساس — مفيش تعارض، بس نضمن إن الـrev طالع */
          if (myRev <= prevRev) r.rev = prevRev + 1;
        } else {
          const mineDel = Object.keys(base).filter(k => !_skipKeys[k] && !(k in r));
          const overlap = mineF.concat(mineDel).filter(k => theirF.indexOf(k) >= 0 && JSON.stringify(r[k] === undefined ? null : r[k]) !== JSON.stringify(prev[k] === undefined ? null : prev[k]));
          if (!overlap.length) {
            const merged = Object.assign({}, prev);
            mineF.forEach(k => { merged[k] = r[k]; });
            mineDel.forEach(k => { delete merged[k]; });   /* deletion tombstone via base diff */
            merged.rev = prevRev + 1;
            Object.keys(r).forEach(k => { delete r[k]; });
            Object.assign(r, merged);
            mergedOut.push({ coll: String(coll), id: +r.id, row: merged, merged: true });
            continue;
          }
          conflicts.push({ coll: String(coll), id: +r.id, mine: myRev, theirs: prevRev, fields: overlap,
            by: (prev && prev.updatedBy) || '', at: (prev && prev.updatedAt) || '',
            label: (prev && (prev.no || prev.name || prev.t || '')) || '',
            mineVals: overlap.map(k => ({ k: k, v: r[k] })), theirVals: overlap.map(k => ({ k: k, v: prev[k] })),
            rec: (conflicts.length < 6 ? prev : undefined) });
          continue;
        }
      }
      if (prevRev > 0 && myRev <= prevRev) {
        conflicts.push({ coll: String(coll), id: +r.id, mine: myRev, theirs: prevRev,
          by: (prev && prev.updatedBy) || '', at: (prev && prev.updatedAt) || '',
          label: (prev && (prev.no || prev.name || prev.t || '')) || '',
          rec: (conflicts.length < 6 ? prev : undefined) });
      }
    }
    if (conflicts.length) {
      const hard = conflicts.some(c => HARD_COLLS.indexOf(String(c.coll)) >= 0);
      try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u, 'conflict',
        JSON.stringify({ n: conflicts.length, hard, colls: conflicts.map(c => c.coll + ':' + c.id) })); } catch (_) {}
      return send(res, 409, { ok: false, error: 'conflict', hard, conflicts, version: getVer() });
    }
    let out;
    try {
      out = tx(() => {
        let n = 0;
        /* HMS: ترقيم من السيرفر جوه نفس المعاملة — فشل الحفظ ما يحرقش أرقام،
           والرقم المطبوع بعد الحفظ هو النهائي. فواتير/ملفات أرقام صريحة متسلسلة،
           وإيصالات RCP-YYYY-NNNN زي ما هي. */
        const _nextPlain = (code, coll, cfgKey) => {
          let row = st('SELECT last FROM docno WHERE code=? AND year=0').get(code);
          if (!row) {
            let mx = 0;
            try {
              const r2 = st("SELECT MAX(CAST(json_extract(json,'$.no') AS INTEGER)) AS mx FROM rec WHERE coll=? AND json_extract(json,'$.no') GLOB '[0-9]*'").get(coll);
              mx = +(r2 && r2.mx) || 0;
            } catch (_) {
              for (const x of dbCollRows(coll)) { const t = String((x && x.no) == null ? '' : x.no).trim(); if (/^\d+$/.test(t)) mx = Math.max(mx, +t); }
            }
            const cfg = metaGet('cfg') || {};
            mx = Math.max(mx, (+cfg[cfgKey] || 1) - 1);
            st('INSERT INTO docno(code,year,last) VALUES(?,0,?)').run(code, mx);
          }
          const got = st('UPDATE docno SET last=last+1 WHERE code=? AND year=0 RETURNING last').get(code);
          return String(got.last);
        };
        for (const [coll, code, cfgKey] of [['invoices', 'INVNO', 'invno'], ['patients', 'PATNO', 'fileno']]) {
          for (const r of ((b.ops && b.ops[coll]) || [])) {
            if (!r || r.id == null) continue;
            if (_recJson(coll, r.id)) continue;   /* سجل موجود: رقمه ما يتغيرش */
            r.no = _nextPlain(code, coll, cfgKey);
            try { delete r._wn; } catch (e) {}
            _assigned.push({ coll: coll, id: +r.id, no: r.no });
          }
        }
        if (Array.isArray(b.wantNos) && b.wantNos.length) {
          const upNo = st('INSERT INTO docno(code,year,last) VALUES(?,?,1) ON CONFLICT(code,year) DO UPDATE SET last=last+1 RETURNING last');
          for (const w of b.wantNos) {
            if (!w || w.id == null) continue;
            const coll = String(w.coll || '');
            if (coll !== 'pays') continue;   /* HMS: العميل ما يختارش نوع الترقيم */
            const row = ((b.ops || {})[coll] || []).find(r => r && +r.id === +w.id);
            if (!row || row.no) continue;
            const yr = +(String(w.date || row.date || '').slice(0, 4)) || new Date().getFullYear();
            const got = upNo.get('RCP', yr);
            row.no = 'RCP-' + yr + '-' + String(got.last).padStart(4, '0');
            try { delete row._wn; } catch (e) {}
            _assigned.push({ coll: coll, id: +w.id, no: row.no });
          }
        }
        /* Duplicate receipt number on a NEW pay: server renumbers (RCP sequence)
           instead of letting two receipts share one number. */
        for (const r of ((b.ops && b.ops.pays) || [])) {
          if (!r || r.id == null || !r.no || _recJson('pays', r.id)) continue;
          const _dupNo = st("SELECT id FROM rec WHERE coll='pays' AND json_extract(json,'$.no')=? AND id<>?").get(String(r.no), +r.id) ||
            ((b.ops.pays || []).some(x => x && +x.id !== +r.id && String(x.no || '') === String(r.no) && _recJson('pays', x.id)));
          if (_dupNo) {
            const yr = +(String(r.date || '').slice(0, 4)) || new Date().getFullYear();
            const got = st('INSERT INTO docno(code,year,last) VALUES(?,?,1) ON CONFLICT(code,year) DO UPDATE SET last=last+1 RETURNING last').get('RCP', yr);
            r.no = 'RCP-' + yr + '-' + String(got.last).padStart(4, '0');
            _assigned.push({ coll: 'pays', id: +r.id, no: r.no });
          }
        }
        const up = st('INSERT INTO rec(coll,id,json) VALUES(?,?,?) ON CONFLICT(coll,id) DO UPDATE SET json=excluded.json');
        const dl = st('DELETE FROM rec WHERE coll=? AND id=?');
        for (const coll in (b.ops || {})) for (const r of b.ops[coll]) {
          if (!r || r.id == null || r._noop) continue;   /* 0.36.219: متطابق المضمون — مفيش كتابة ولا rev جديد */
          /* 0.36.196: إقفال اليوم من جهازين = إقفالة واحدة — الفحص جوه نفس المعاملة */
          if (String(coll) === 'closings' && !r.canceled) {
            const _d = String(r.date || '').slice(0, 10), _sc = String(r.scope || 'day');
            const _dup = st("SELECT id,json FROM rec WHERE coll='closings'").all().find(x => {
              if (+x.id === +r.id) return false;
              let o; try { o = JSON.parse(x.json); } catch (_) { return false; }
              if (o.canceled) return false;
              return String(o.date || '').slice(0, 10) === _d && String(o.scope || 'day') === _sc;
            });
            if (_dup) {
              let o = {}; try { o = JSON.parse(_dup.json); } catch (_) { }
              const err = new Error('اليوم مقفول بالفعل — الإقفالة رقم ' + (o.no || ('#' + _dup.id)) + (o.by ? ' (بواسطة ' + o.by + ')' : ''));
              err.dupClose = { id: +_dup.id, no: o.no || '', by: o.by || '', date: _d, scope: _sc };
              throw err;
            }
          }
          const _row = Object.assign({}, r);
          try { delete _row._base; } catch (e) { }
          /* rev is server-assigned (prev+1): a forged rev=999999 can no longer
             lock a record against every future legitimate save. */
          const _prevRow = _recJson(coll, r.id);
          _row.rev = (+((_prevRow && _prevRow.rev) || 0)) + 1;
          _revs.push({ coll: String(coll), id: +r.id, rev: _row.rev });
          /* 0.36.224: ختم المنشئ/المعدّل من السيرفر — العميل ما يقدرش يزوّره.
             المنشئ بيتثبت أول مرة وبيتحفظ من السجل السابق بعد كده. */
          const _actor = { u: (a.u && a.u.u) || '', name: (a.u && a.u.name) || '', role: (a.u && a.u.role) || '' };
          if (!_prevRow) {
            _row.createdBy = _actor.u; _row.createdByName = _actor.name; _row.createdByRole = _actor.role;
            _row.createdAtSrv = nowISO();
          } else {
            if (_prevRow.createdBy) { _row.createdBy = _prevRow.createdBy; _row.createdByName = _prevRow.createdByName || ''; _row.createdByRole = _prevRow.createdByRole || ''; _row.createdAtSrv = _prevRow.createdAtSrv || ''; }
            else { delete _row.createdBy; delete _row.createdByName; delete _row.createdByRole; delete _row.createdAtSrv; }
          }
          _row.updatedAt = nowISO();
          _row.updatedBy = _actor.u; _row.updatedByName = _actor.name; _row.updatedByRole = _actor.role;
          if (_row.deleted && !(_prevRow && _prevRow.deleted)) {
            _row.archivedBy = _actor.u; _row.archivedByName = _actor.name; _row.archivedByRole = _actor.role; _row.archivedAt = nowISO();
          } else if (!_row.deleted && _prevRow && _prevRow.deleted) {
            _row.restoredBy = _actor.u; _row.restoredByName = _actor.name; _row.restoredAt = nowISO();
            delete _row.archivedBy; delete _row.archivedByName; delete _row.archivedByRole; delete _row.archivedAt;
          } else if (_prevRow && _prevRow.archivedBy) {
            _row.archivedBy = _prevRow.archivedBy; _row.archivedByName = _prevRow.archivedByName || '';
            _row.archivedByRole = _prevRow.archivedByRole || ''; _row.archivedAt = _prevRow.archivedAt || '';
          }
          up.run(String(coll), +r.id, JSON.stringify(_row)); n++;
          if (String(coll) !== 'audit') {
            try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), _actor.u, 'rec',
              JSON.stringify({ act: _prevRow ? 'edit' : 'create', coll: String(coll), id: +r.id, no: _row.no || '', name: _actor.name, role: _actor.role })); } catch (_) {}
          }
        }
        for (const coll in (b.del || {})) for (const id of b.del[coll]) { dl.run(String(coll), +id); n++;
          try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), (a.u && a.u.u) || '', 'rec',
            JSON.stringify({ act: 'delete', coll: String(coll), id: +id, name: (a.u && a.u.name) || '', role: (a.u && a.u.role) || '' })); } catch (_) {} }
        const meta = b.meta || {};
        /* _cfgCounters is GONE: it let any authenticated user overwrite cfg.
           Document counters are server-owned and can never rewind via cfg. */
        if (meta.cfg && typeof meta.cfg === 'object' && !Array.isArray(meta.cfg)) {
          const _oldCfg = metaGet('cfg') || {};
          const _newCfg = Object.assign({}, meta.cfg);
          for (const k of ['invno', 'fileno']) _newCfg[k] = Math.max(+_oldCfg[k] || 0, +_newCfg[k] || 0) || _newCfg[k];
          metaSet('cfg', _newCfg);
        }
        if (meta.govs) metaSet('govs', meta.govs);
        if (meta.ids && typeof meta.ids === 'object' && !Array.isArray(meta.ids)) {
          /* _id counters: allowlisted keys only, monotonic, capped near real max id
             (a poisoned counter would mint colliding/huge ids forever). */
          const _cur = metaGet('_id') || {};
          const _out = Object.assign({}, _cur);
          for (const k of Object.keys(meta.ids)) {
            if (!isColl(k)) continue;
            const v = Math.floor(+meta.ids[k]);
            if (!isFinite(v) || v < 0) continue;
            let mx = 0;
            try { mx = st('SELECT COALESCE(MAX(id),0) m FROM rec WHERE coll=?').get(k).m; } catch (_) {}
            _out[k] = Math.max(+_cur[k] || 0, Math.min(v, mx + 10000));
          }
          metaSet('_id', _out);
        }
        if (_assigned.length) {
          const _cfg = metaGet('cfg') || {}; let _chg = false;
          for (const [code, key] of [['INVNO', 'invno'], ['PATNO', 'fileno']]) {
            const r = st('SELECT last FROM docno WHERE code=? AND year=0').get(code);
            if (r && +_cfg[key] !== +r.last + 1) { _cfg[key] = +r.last + 1; _chg = true; }
          }
          if (_chg) metaSet('cfg', _cfg);
        }
        /* HMS load-test fix: تصحيح أرقام الفواتير بس لما الحفظ يلمس فواتير فعلًا */
        const fixed = ((b.ops && b.ops.invoices) || (b.del && b.del.invoices)) ? fixInvoiceNumbers() : [];
        const version = bumpVer();
        st('INSERT INTO saves(save_id,at) VALUES(?,?)').run(scopedSaveId, nowISO());
        for (const _ca of (b._clientAudit || [])) {
          try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u,
            'client:' + String((_ca && (_ca.act || _ca.kind)) || 'audit').slice(0, 40),
            JSON.stringify(_ca || {}).slice(0, 500)); } catch (_) {}
        }
        st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u, 'save', JSON.stringify({ n, version, fixed: fixed.length }));
        return { ok: true, version, seq: chgSeq(), epoch: chgEpoch(), revs: _revs.length ? _revs : undefined, fixed, snapshot: preSnap || undefined, skipped: (b._skipped && b._skipped.length) ? b._skipped : undefined,
          nos: (_assigned && _assigned.length) ? _assigned : undefined,
          merged: mergedOut.length ? mergedOut : undefined };
      });
    } catch (e) {
      if (e && e.dupClose) {
        try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u, 'denyCloseDup', JSON.stringify(e.dupClose)); } catch (_) { }
        return send(res, 409, { ok: false, error: e.message, guard: 'closing', closing: e.dupClose, version: getVer() });
      }
      log('save error:', e.message);
      return send(res, 500, { ok: false, error: 'مش عارف أحفظ: ' + e.message });
    }
    return send(res, 200, out);
  }

  /* 0.36.197: توليد UUID للفاتورة الإلكترونية قرار السيرفر — جهازين مستحيل يولّدوا رقمين لنفس الفاتورة */
  if (p === '/api/ei/issue' && m === 'POST') {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'الفاتورة الإلكترونية للمدير والمطور بس' });
    const b = await readBody(req);
    const inv = +b.inv || 0;
    if (!inv) return send(res, 400, { ok: false, error: 'رقم الفاتورة ناقص' });
    const all = st("SELECT id,json FROM rec WHERE coll='eiDocs'").all().map(x => { let o = {}; try { o = JSON.parse(x.json); } catch (_) { } return { id: +x.id, o: o }; });
    const has = all.find(x => +x.o.inv === inv && x.o.uuid);
    if (has) return send(res, 200, { ok: true, already: true, rec: has.o });
    const serial = String(b.serial || ('NH-' + ymd().slice(0, 4) + '-' + String(inv).padStart(5, '0'))).slice(0, 40);
    const rec = { id: (Math.max(0, ...all.map(x => x.id)) + 1), inv: inv, uuid: crypto.randomUUID(), serial: serial, issuedAt: nowISO(), issuedBy: (a.u && a.u.u) || '' };
    try {
      tx(() => {
        const dup = st("SELECT id,json FROM rec WHERE coll='eiDocs'").all().map(x => { let o = {}; try { o = JSON.parse(x.json); } catch (_) { } return o; }).find(o => +o.inv === inv && o.uuid);
        if (dup) { const e = new Error('الفاتورة ليها UUID بالفعل'); e.eiDup = dup; throw e; }
        st('INSERT INTO rec(coll,id,json) VALUES(?,?,?)').run('eiDocs', rec.id, JSON.stringify(rec));
        bumpVer();
        st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u, 'eiIssue', JSON.stringify({ inv: inv, uuid: rec.uuid, serial: serial }));
      });
    } catch (e) {
      if (e && e.eiDup) return send(res, 200, { ok: true, already: true, rec: e.eiDup });
      return send(res, 500, { ok: false, error: e.message });
    }
    return send(res, 200, { ok: true, rec: rec, version: getVer() });
  }
  if (p === '/api/verify' && m === 'POST') {
    const _vk = String(a.u.u).toLowerCase() + '|' + String((req.socket && req.socket.remoteAddress) || '');
    const _vt = VERIFY_TRIES.get(_vk) || { n: 0, at: 0 };
    if (Date.now() - _vt.at > 60000) { _vt.n = 0; _vt.at = Date.now(); }
    if (_vt.n >= 10) return send(res, 429, { ok: false, error: 'محاولات كتير — استنى دقيقة' });
    _vt.n++; _vt.at = _vt.at || Date.now(); VERIFY_TRIES.set(_vk, _vt);
    const b = await readBody(req);
    const row = st('SELECT json FROM users WHERE u=?').get(a.u.u);
    const u = row ? JSON.parse(row.json) : null;
    const ok = !!(u && u.salt && pbk(String(b.p || ''), u.salt) === String(u.hash));
    return send(res, 200, { ok });
  }

  /* 0.36.112: جدول النسخ الاحتياطي — قراءة/حفظ (للمطور بس) + حالة كاملة */
  if (p === '/api/bk/sched' && (m === 'GET' || m === 'POST')) {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'ده لمدير المستشفى بس' });
    if (m === 'POST') {
      const b = await readBody(req);
      const c = bkSchedCfg();
      const n = {
        hOn: b.hOn === undefined ? c.hOn : !!b.hOn, hMin: Math.max(5, +b.hMin || c.hMin), hKeep: Math.max(2, +b.hKeep || c.hKeep),
        mOn: b.mOn === undefined ? c.mOn : !!b.mOn, mMin: Math.max(30, +b.mMin || c.mMin),
        dOn: b.dOn === undefined ? c.dOn : !!b.dOn, dKeep: Math.max(2, +b.dKeep || c.dKeep)
      };
      metaSet('bkSched', n);
      try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u, 'bkSched', JSON.stringify(n)); } catch (_) { }
      return send(res, 200, { ok: true, sched: n });
    }
    return send(res, 200, { ok: true, sched: bkSchedCfg(), hourly: metaGet('bkHourly') || null, daily: metaGet('lbLast') || null,
      mail: metaGet('mailLast') || null, dir: bkDirStatus(), at: nowISO() });
  }
  if (p === '/api/bk/run' && m === 'POST') {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'ده لمدير المستشفى بس' });
    const b = await readBody(req);
    const what = String(b.what || 'hourly');
    try {
      if (what === 'hourly') return send(res, 200, { ok: true, r: bkHourly() });
      if (what === 'daily') return send(res, 200, { ok: true, r: lbSnapshot() });
      if (what === 'mail') { const r = await mailSendDaily(true); return send(res, 200, { ok: true, r: r }); }
    } catch (e) { return send(res, 200, { ok: false, error: e.message }); }
  }

  /* 0.36.107: مفتاح تشفير النسخ الاحتياطية ومفتاح الاسترجاع — للمطور بس */
  if (p === '/api/bk/key' && m === 'GET') {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'ده لمدير المستشفى بس' });
    return send(res, 200, Object.assign({ ok: true }, bkkey.status()));
  }
  if (p === '/api/bk/key/show' && m === 'POST') {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'ده لمدير المستشفى بس' });
    const r = bkkey.showOnce();
    if (!r.ok) return send(res, 400, { ok: false, error: r.error });
    try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u, 'bkKeyShow', 'عرض مفتاح الاسترجاع مرة واحدة'); } catch (_) { }
    return send(res, 200, { ok: true, key: r.key });
  }
  if (p === '/api/bk/key/regen' && m === 'POST') {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'ده لمدير المستشفى بس' });
    const b = await readBody(req);
    if (String((b && b.confirm) || '').trim() !== 'جديد') return send(res, 400, { ok: false, error: 'لازم تكتب كلمة: جديد' });
    const r = bkkey.regen();
    try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u, 'bkKeyRegen', 'توليد مفتاح استرجاع جديد (النسخ القديمة تفضل تتفتح)'); } catch (_) { }
    return send(res, 200, { ok: true, key: r.key });
  }

  /* 0.36.105: المطور بيغيّر كلمة سره بنفسه — لازم كلمة السر الحالية، وكل الجلسات بتتقفل بعد التغيير */
  if (p === '/api/dev/password' && m === 'POST') {
    if (!isDev(a.u)) return send(res, 403, { ok: false, error: 'ده للمطور بس' });
    const b = await readBody(req);
    const oldP = String(b.old || ''), newP = String(b.new || '');
    const row = st('SELECT json FROM users WHERE u=?').get(a.u.u);
    const u = row ? JSON.parse(row.json) : null;
    if (!u || !u.salt || pbk(oldP, u.salt) !== String(u.hash)) return send(res, 400, { ok: false, error: 'كلمة السر الحالية غلط' });
    if (newP.length < 8) return send(res, 400, { ok: false, error: 'كلمة السر الجديدة 8 حروف/أرقام على الأقل' });
    if (!/[A-Za-z]/.test(newP) || !/[0-9]/.test(newP)) return send(res, 400, { ok: false, error: 'لازم حروف وأرقام مع بعض' });
    if (newP === oldP) return send(res, 400, { ok: false, error: 'الجديدة لازم تختلف عن الحالية' });
    const salt = crypto.randomBytes(16).toString('hex');
    u.salt = salt; u.hash = pbk(newP, salt); u.passAt = nowISO();
    st('INSERT OR REPLACE INTO users(u,json) VALUES(?,?)').run(String(u.u), JSON.stringify(u));
    try { st('DELETE FROM sessions WHERE u=?').run(String(u.u)); } catch (e) {}
    st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u, 'password', 'تغيير كلمة سر حساب المطور');
    log('dev password changed');
    return send(res, 200, { ok: true, relogin: true });
  }

  if (p === '/api/users') {
    if (m === 'GET') {
      /* 0.36.123: قايمة المستخدمين للمدير بس — أي حد تاني يشوف حسابه هو بس */
      if (isAdmin(a.u)) return send(res, 200, { ok: true, users: visUsers(a.u) });
      const me = visUsers(a.u).filter(x => String(x.u).toLowerCase() === String(a.u.u).toLowerCase());
      return send(res, 200, { ok: true, users: me, self: true });
    }
    if (m === 'POST') {
      const b = await readBody(req);
      const incoming = Array.isArray(b.users) ? b.users : [];
      const firstRun = usersCount() === 0;
      /* Never wipe the user table: empty list / no enabled hospital admin = refused. */
      if (!incoming.length) return send(res, 400, { ok: false, error: 'قائمة المستخدمين فاضية — الحفظ اترفض عشان الحسابات ما تتمسحش' });
      if (!incoming.some(x => x && x.role === 'admin' && !x.disabled))
        return send(res, 400, { ok: false, error: 'لازم يفضل مدير مستشفى واحد على الأقل مفعّل' });
      const _ROLES = ['admin','dev','reception','doctor','nurse','pharmacist','lab','radiology','purch','cashier','fin','hr','quality','maint','claims','ops','er','accEmp','nurseMgr','receptionMgr','labMgr','pharmacyMgr','hrMgr','qualityMgr','maintMgr','user','nursing'];
      const _seenU = new Set();
      for (const x of incoming) {
        if (!x || typeof x !== 'object') return send(res, 400, { ok: false, error: 'بيانات مستخدم غير صالحة' });
        const un = String(x.u || '').trim();
        if (!/^[^\s\x00-\x1f]{2,40}$/.test(un)) return send(res, 400, { ok: false, error: 'اسم مستخدم غير صالح: ' + un });
        if (_seenU.has(un.toLowerCase())) return send(res, 400, { ok: false, error: 'اسم مستخدم مكرر: ' + un });
        _seenU.add(un.toLowerCase());
        x.u = un;
        if (!_ROLES.includes(String(x.role || ''))) return send(res, 400, { ok: false, error: 'دور غير معروف للمستخدم ' + un });
        x.name = String(x.name || un).slice(0, 80);
        if (x.hash != null && x.hash !== '' && !/^[0-9a-f]{64}$/i.test(String(x.hash))) return send(res, 400, { ok: false, error: 'بيانات كلمة سر غير صالحة للمستخدم ' + un });
        if (x.salt != null && x.salt !== '' && !/^[0-9a-f]{16,64}$/i.test(String(x.salt))) return send(res, 400, { ok: false, error: 'بيانات كلمة سر غير صالحة للمستخدم ' + un });
        const _pg = (x.perm && Array.isArray(x.perm.pages)) ? x.perm.pages.filter(v => typeof v === 'string').slice(0, 200) : [];
        const _ac = (x.perm && Array.isArray(x.perm.acts)) ? x.perm.acts.filter(v => typeof v === 'string').slice(0, 200) : [];
        x.perm = { pages: _pg, acts: _ac };
        x.disabled = !!x.disabled;
      }
      if (!firstRun && a.u.role !== 'admin' && !isDev(a.u)) return send(res, 403, { ok: false, error: 'المستخدمين للمدير بس' });
      /* 0.36.93: حساب المطور مش بيتعمل ولا بيتشال من أي حد غير المطور */
      const _devCaller = isDev(a.u);
      /* 0.36.100: ممنوع يمسح آخر حساب مطور بالغلط من شاشة المستخدمين */
      if (_devCaller && devUsersCount() > 0 && !incoming.some(x => x && x.role === 'dev')) return send(res, 400, { ok: false, error: 'ليست لديك صلاحية تمسح حساب المطور من شاشة المستخدمين — الحساب ده أساسي' });
      if (!_devCaller && incoming.some(x => x && x.role === 'dev')) return send(res, 403, { ok: false, error: 'ليست لديك صلاحية تعمل حساب مطور' });
      /* 0.36.105: حساب المطور مايتعدلش من أي دور تاني — لا كلمة سر ولا دور ولا تعطيل */
      if (!_devCaller) {
        const _devNames = new Set(st("SELECT u FROM users WHERE json LIKE ?").all('%\"role\":\"dev\"%').map(r => String(r.u).toLowerCase()));
        if (incoming.some(x => x && _devNames.has(String(x.u || '').toLowerCase()))) return send(res, 403, { ok: false, error: 'حساب المطور ليست لديك صلاحية تعدله' });
        /* 0.36.105: وممنوع يعمل حساب باسم المطور */
        _devNames.add('gama');
        if (incoming.some(x => x && _devNames.has(String(x.u || '').toLowerCase()))) return send(res, 403, { ok: false, error: 'اسم المستخدم ده محجوز للمطور' });
      }
      if (firstRun && !(incoming.length === 1 && incoming[0].role === 'admin')) return send(res, 400, { ok: false, error: 'أول حساب لازم يكون المدير' });
      const _oldsBefore = new Map(st('SELECT json FROM users').all().map(r => { const u = JSON.parse(r.json); return [String(u.u).toLowerCase(), u]; }));
      try {
        tx(() => {
          const olds = _oldsBefore;
          const _devRows = _devCaller ? [] : Array.from(olds.values()).filter(u => u.role === 'dev');
          st('DELETE FROM users').run();
          const put = st('INSERT INTO users(u,json) VALUES(?,?)');
          for (const u of incoming) {
            if (!u || !u.u) continue;
            const old = olds.get(String(u.u).toLowerCase());
            const rec = Object.assign({}, u);
            if (!rec.hash || !rec.salt) {            // تعديل بيانات من غير تغيير كلمة السر
              if (old && old.hash) { rec.hash = old.hash; rec.salt = old.salt; }
              else if (!firstRun) throw new Error('كلمة سر المستخدم ' + u.u + ' ناقصة');
            }
            if (!rec.perm || typeof rec.perm !== 'object') rec.perm = { pages: [], acts: [] };
            put.run(String(rec.u), JSON.stringify(rec));
          }
          for (const d of _devRows) if (!incoming.some(x => x && String(x.u || '').toLowerCase() === String(d.u).toLowerCase())) put.run(String(d.u), JSON.stringify(d));
        });
      } catch (e) { return send(res, 400, { ok: false, error: e.message }); }
      /* HMS: تغيير كلمة سر أو تعطيل أو حذف مستخدم يقفل جلساته فورًا */
      try {
        const _nowUsers = new Map(listUsers(true).map(u => [String(u.u).toLowerCase(), u]));
        for (const [k, old] of _oldsBefore) {
          const nu = _nowUsers.get(k);
          if (!nu || nu.disabled || String(nu.hash || '') !== String(old.hash || '')) {
            st('DELETE FROM sess_dev WHERE tok IN (SELECT tok FROM sessions WHERE u=?)').run(old.u);
            st('DELETE FROM sessions WHERE u=?').run(old.u);
          }
        }
      } catch (_) {}
      st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u, 'users', JSON.stringify({ n: incoming.length }));
      return send(res, 200, { ok: true, users: visUsers(a.u) });   /* never leak the dev account */
    }
  }

  if (p === '/api/backup' && m === 'GET') {
    /* 0.36.124: النسخة الاحتياطية للمدير والمطور بس — أي دور تاني 403 + سطر في سجل التدقيق.
       الملف متشفر دايمًا، والمطور بس بياخد نسخة كاملة بالحسابات. */
    if (!(a && isAdmin(a.u))) {
      try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), (a && a.u && a.u.u) || 'anon', 'denyBackup', 'محاولة تنزيل نسخة احتياطية'); } catch (_) {}
      log('deny backup', (a && a.u && a.u.u) || 'anon');
      return send(res, 403, { ok: false, error: 'النسخة الاحتياطية للمدير بس — كلم مدير المستشفى' });
    }
    const _full = isAdmin(a.u); /* HMS: مدير المستشفى ياخد نسخة كاملة بالحسابات (من غير حساب المطور) */
    const payload = { app: 'el-nahas-hmis', ver: APP_VER, at: nowISO(), data: fullState(),
      users: { ver: 1, users: _full ? listUsers(true).filter(u => u.role !== 'dev') : visUsers(a.u) } };
    let buf;
    try { buf = bkkey.seal(Buffer.from(JSON.stringify(payload), 'utf8')); }
    catch (e) { return send(res, 500, { ok: false, error: 'مش عارف أشفر النسخة: ' + e.message }); }
    const _nm = 'nahhas-backup-' + ymd() + '-' + String(Date.now()).slice(-5) + '.nhbak';
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream', 'Content-Length': buf.length, 'Cache-Control': 'no-store',
      'Content-Disposition': 'attachment; filename="' + _nm + '"'
    });
    res.end(buf);
    return;
  }

  if (p === '/api/restore' && m === 'POST') {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'الرجوع من نسخة لمدير المستشفى بس' });
    /* 0.36.107: ملف النسخة بيوصل خام (مشفر) — بنفكه بمفاتيح السيرفر، ولو مش عرفنا بنطلب مفتاح الاسترجاع */
    const _ct = String(req.headers['content-type'] || '');
    if (/octet-stream|zip|binary/i.test(_ct)) {
      const _buf = await readRaw(req, 96 * 1024 * 1024);
      const _rk = String(req.headers['x-nh-reckey'] || '');
      try {
        const r = bkRestoreBuf(_buf, _rk, a.u.u);
        st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), a.u.u, 'restoreFile', JSON.stringify({ kind: r.kind, by: _rk ? 'recovery-key' : 'server-key', size: _buf.length }));
        return send(res, 200, { ok: true, version: r.version, kind: r.kind });
      } catch (e) {
        const _need = /مشفر|مفتاح الاسترجاع|كلمة سر/.test(String(e.message));
        return send(res, _need ? 400 : 500, { ok: false, error: e.message, needKey: _need });
      }
    }
    const b = await readBody(req, 96 * 1024 * 1024);
    const p2 = b.payload || b;
    try { const r = doRestore(p2, a.u.u, 'file'); return send(res, 200, { ok: true, version: r.version }); }
    catch (e) { return send(res, /مش نسخة/.test(String(e.message)) ? 400 : 500, { ok: false, error: e.message }); }
  }

  if (p === '/api/backup-done' && m === 'POST') {
    if (!isAdmin(a.u)) return send(res, 403, { ok: false, error: 'للمدير بس' });
    metaSet('backupAt', Date.now()); return send(res, 200, { ok: true });
  }

  if (p === '/api/status') {
    return send(res, 200, {
      ok: true, ver: APP_VER, version: getVer(), user: a.u.u, role: a.u.role,
      users: usersCount(), invoices: st("SELECT COUNT(*) n FROM rec WHERE coll='invoices'").get().n,
      patients: st("SELECT COUNT(*) n FROM rec WHERE coll='patients'").get().n,
      backupAt: metaGet('backupAt') || null,
      /* DB path/size/health are admin-only detail */
      db: isAdmin(a.u) ? DBF : undefined,
      size: isAdmin(a.u) ? (fs.statSync(DBF).size / 1048576).toFixed(1) + ' MB' : undefined,
      dbHealth: isAdmin(a.u) ? (DB_HEALTH || metaGet('dbHealth') || null) : undefined
    });
  }

  if (p.indexOf('/api/cloud') === 0) {
    if (await cloud.handle(p, m, a, req, res, send, readBody)) return;
  }

  return send(res, 404, { ok: false, error: 'مش موجود' });
}

/* ---------- الرجوع من نسخة (محلي أو من السحابة) ---------- */
function doRestore(p2, who, note) {
  const d = p2 && p2.data;
  if (!d || !Array.isArray(d.patients)) throw new Error('الملف ده مش نسخة من البرنامج');
  const _hasUsers = !!(p2.users && Array.isArray(p2.users.users) && p2.users.users.length);
  const _ru = _hasUsers ? restoreUsersOrThrow(p2.users.users) : null;
  /* JSON restore takes a unique safety snapshot first, like DB restore. */
  const _safety = lbSnapshot({ unique: true });
  tx(() => {
    metaSet('chgOff', 1);
    st('DELETE FROM rec').run();
    st('DELETE FROM meta WHERE k IN (?,?,?)').run('cfg', 'govs', '_id');
    const up = st('INSERT INTO rec(coll,id,json) VALUES(?,?,?) ON CONFLICT(coll,id) DO UPDATE SET json=excluded.json');
    for (const coll of Object.keys(d)) {
      if (coll === 'cfg' || coll === 'govs' || coll === '_id') continue;
      if (!isColl(coll)) continue;   /* allowlist: __proto__/unknown colls dropped */
      if (!Array.isArray(d[coll])) continue;
      for (const r of d[coll]) if (r && typeof r === 'object' && Number.isInteger(+r.id) && +r.id >= 1) up.run(coll, +r.id, JSON.stringify(r));
    }
    if (d.cfg && typeof d.cfg === 'object') metaSet('cfg', d.cfg);
    if (d.govs && typeof d.govs === 'object') metaSet('govs', d.govs);
    if (d._id && typeof d._id === 'object') metaSet('_id', d._id);
    if (_ru) {
      st('DELETE FROM users').run();
      const put = st('INSERT INTO users(u,json) VALUES(?,?)');
      for (const u of _ru.clean) put.run(String(u.u), JSON.stringify(u));
      for (const dv of _ru.devRows) put.run(String(dv.u), JSON.stringify(dv));
    }
    metaSet('backupAt', Date.now());
    bumpVer();
    invalidateAllSessions();
    resetDocno();
    st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), who, 'restore', JSON.stringify({ at: p2.at || null, from: note || 'file', safety: _safety.name }));
  });
  resetChg();
  log('restore by', who, note || 'file');
  return { version: getVer(), safety: _safety.name };
}

/* ---------- السحابة: نسخة يومية مشفّرة على مشروع Firebase بتاعه ---------- */
const cloud = makeCloud({
  APP_VER, DATA, nowISO, fullState, listUsers,
  restore: (payload, who, note) => doRestore(payload, who, note),
  log, audit: (u, k, dt) => st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), u, k, dt)
});

/* 0.36.93: إنشاء/تغيير حساب المطور من سطر الأوامر — محمد بس اللي قاعد على الجهاز
   الاستخدام:  دوس دبل كليك على create-dev-account.cmd  (أسهل طريقة)
   أو:  node server.js --dev-pass "كلمة السر" [--dev-user gama]
   أو متغيرات بيئة: NH_DEV_PASS / NH_DEV_USER  */
function devBoot() {
  const i = process.argv.indexOf('--dev-pass');
  const j = process.argv.indexOf('--dev-user');
  /* 0.36.95: لو الأمر اتكتب من غير باسورد — رسالة واضحة بدل ما يعلّق */
  if (i > 0) {
    const nxt = String(process.argv[i + 1] || '');
    if (!nxt || nxt.indexOf('--') === 0) {
      console.log('');
      console.log('  A password is required after --dev-pass');
      console.log('  Example: create-dev-account.cmd (asks for the password)');
      console.log('  Or:      node server.js --dev-pass "your-password"');
      console.log('');
      process.exit(1);
    }
  }
  const pw = String((i > 0 ? process.argv[i + 1] || '' : '') || process.env.NH_DEV_PASS || '');
  if (!pw) return false;
  const un = String((j > 0 ? process.argv[j + 1] || '' : '') || process.env.NH_DEV_USER || 'gama').trim() || 'gama';
  const salt = crypto.randomBytes(16).toString('hex');
  const ex = st('SELECT json FROM users WHERE u=?').get(un);
  const rec = Object.assign(ex ? JSON.parse(ex.json) : {}, {
    u: un, name: 'GAMA SOLUTIONS', role: 'dev', salt: salt, hash: pbk(pw, salt),
    disabled: false, perm: { pages: ['devset'], acts: [] }, created: (ex ? JSON.parse(ex.json).created : nowISO())
  });
  st('INSERT OR REPLACE INTO users(u,json) VALUES(?,?)').run(un, JSON.stringify(rec));
  st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), un, 'devBoot', 'dev account set');
  log('Developer account "' + un + '" is set. Start the server again without this command.');
  return true;
}

/* ---------- السيرفر ---------- */
/* HMS: HTTPS على الشبكة الداخلية بشهادة محلية (data/tls/cert.pem + key.pem)
   توليدها: node gen-cert.js — ولو NH_HTTPS=1 والشهادة ناقصة السيرفر ما يقومش HTTP بالغلط */
const TLS_CERT = process.env.NH_TLS_CERT || path.join(DATA, 'tls', 'cert.pem');
const TLS_KEY = process.env.NH_TLS_KEY || path.join(DATA, 'tls', 'key.pem');
const USE_HTTPS = fs.existsSync(TLS_CERT) && fs.existsSync(TLS_KEY);
if (process.env.NH_HTTPS === '1' && !USE_HTTPS) { console.error('NH_HTTPS=1 but TLS cert/key missing: ' + TLS_CERT); process.exit(2); }
const SCHEME = USE_HTTPS ? 'https' : 'http';
const _handler = (req, res) => {
  try { _handlerInner(req, res); }
  catch (e) {
    /* A malformed request must never take the process down (unauth crash audit). */
    try { log('request error:', e && e.message); } catch (_) {}
    try {
      if (!res.headersSent) { res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }); res.end('{"ok":false,"error":"bad request"}'); }
      else res.end();
    } catch (_) {}
  }
};
const _handlerInner = (req, res) => {
  const url = new URL(req.url, 'http://x');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; media-src 'self' blob:; frame-ancestors 'self'; base-uri 'self'; form-action 'self'; object-src 'none'");
  if (USE_HTTPS) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  if (url.pathname.startsWith('/api/')) {
    handleApi(req, res, url).catch(e => {
      const code = e.code && e.code >= 400 && e.code < 600 ? e.code : 500;
      if (!res.headersSent) send(res, code, { ok: false, error: String(e.message || e) });
    });
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  if (url.pathname === '/join') {
    try {
      const port = (server.address() || {}).port || PORT0;
      const urls = lanAddresses().map(ip => SCHEME + '://' + ip + ':' + port);
      const html = fs.readFileSync(path.join(PUB, 'join.html'), 'utf8').replace('__URLS__', JSON.stringify(urls));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(html);
    } catch (e) { res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('join page missing'); }
  }
  if (url.pathname === '/site' || url.pathname === '/site/') return serveStatic(req, res, '/site/index.html');
  serveStatic(req, res, url.pathname);
};
const server = USE_HTTPS
  ? https.createServer({ cert: fs.readFileSync(TLS_CERT), key: fs.readFileSync(TLS_KEY) }, _handler)
  : http.createServer(_handler);
server.headersTimeout = 30000;
server.requestTimeout = 600000;   /* large backup uploads on a slow LAN still finish */
server.keepAliveTimeout = 5000;
server.on('clientError', (e, sock) => { try { sock.end('HTTP/1.1 400 Bad Request\r\n\r\n'); } catch (_) {} });
if (!USE_HTTPS && process.env.NH_HOST !== '127.0.0.1') log('!! WARNING: HTTP without encryption on LAN — run: node gen-cert.js');

function lanAddresses() {
  const out = [];
  const ifs = os.networkInterfaces();
  for (const k of Object.keys(ifs)) for (const a of ifs[k] || []) {
    if (a.family === 'IPv4' && !a.internal) out.push(a.address);
  }
  return out;
}

server.on('listening', () => {
    const port = server.address().port;
    const ips = lanAddresses();
    const lines = [
      '',
      '  ============================================================',
      '   EL NAHAS SPECIALIZED HOSPITAL - SERVER IS RUNNING',
      '   Version: ' + APP_VER,
      '  ------------------------------------------------------------',
      '   This PC:        ' + SCHEME + '://localhost:' + port,
      ...(port !== PORT0 ? ['   NOTE: port ' + PORT0 + ' was busy, so the server is using port ' + port + '. Use the addresses above.'] : []),
      ...(ips.length ? ips.map(ip => '   Other devices:  ' + SCHEME + '://' + ip + ':' + port) : ['   Other devices:  (no network address found)']),
      '  ------------------------------------------------------------',
      '   Running in the background. Closing any window does NOT stop it.',
      '   Database: ' + DBF,
      '  ============================================================',
      ''
    ];
    /* فحص إقلاع: التحديث بيشغل النسخة الجديدة على بورت مؤقت وبيتأكد إنها قامت فعلًا */
    if (process.argv.includes('--selftest')) {
      try {
        const n = db.prepare('SELECT COUNT(*) c FROM rec').get().c;
        const u = db.prepare('SELECT COUNT(*) c FROM users').get().c;
        console.log('SELFTEST OK ver=' + APP_VER + ' rows=' + n + ' users=' + u);
        try { server.close(); } catch (_) {}
        process.exit(0);
      } catch (e) {
        console.log('SELFTEST FAIL ' + (e && e.message));
        process.exit(1);
      }
    }
    if (port !== PORT0) log('Server is on fallback port', port, 'because', PORT0, 'is busy - actual address is in server-url.txt');
    console.log(asciiOnly(lines.join('\n')));
    const urls = ips.map(ip => SCHEME + '://' + ip + ':' + port);
    try {
      fs.writeFileSync(path.join(DATA, 'addresses.txt'),
        'El Nahas Hospital - server addresses\n\n' +
        'Open from any device on the same network:\n' +
        (urls.length ? urls.join('\n') : '(no network address found)') + '\n\n' +
        'On this PC: ' + SCHEME + '://localhost:' + port + '\n', 'utf8');
    } catch (_) {}
    /* 0.36.188: البورت الفعلي بيتكتب في ملفات — عشان المثبّت والعميل مايفترضوش 8080 */
    try {
      const _u = SCHEME + '://localhost:' + port + '/';
      fs.writeFileSync(path.join(DATA, 'server-url.json'),
        JSON.stringify({ port: port, url: _u, lan: urls, at: nowISO() }, null, 2), 'utf8');
      try { fs.writeFileSync(path.join(ROOT, 'server-url.txt'), _u, 'utf8'); } catch (_) {}
      const _cd = path.join(ROOT, 'client');
      try { if (fs.existsSync(_cd)) fs.writeFileSync(path.join(_cd, 'server-url.txt'), _u, 'utf8'); } catch (_) {}
    } catch (_) {}
    try {
      fs.writeFileSync(path.join(DATA, 'العنوان.txt'),
        'افتح من أي جهاز في نفس الشبكة:\n' + (urls.length ? urls.join('\n') : '(مفيش عنوان شبكة)') +
        '\n\nعلى نفس الجهاز: ' + SCHEME + '://localhost:' + port + '\n', 'utf8');
    } catch (_) {}
    openBrowser(SCHEME + '://localhost:' + port + '/');
    const t = setInterval(() => {
      try { st('DELETE FROM sessions WHERE exp < ?').run(Date.now()); } catch (_) {}
    }, 3600 * 1000);
    t.unref();
});

/* فتح المتصفح على عنوان السيرفر الفعلي عند البدء (زي السلوك القديم)،
   إلا مع --no-open (الخدمة/التشغيل التلقائي). */
function openBrowser(url) {
  if (!OPEN_BROWSER) return;
  try {
    const cp = require('child_process');
    if (process.platform === 'win32') cp.spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    else if (process.platform === 'darwin') cp.spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    else cp.spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
  } catch (_) { }
}
/* البورت اللي عليه نسخة HMS دي نفسها (نفس مجلد البيانات) — نستخدمها
   بدل ما نشغّل نسخة تانية. أي حاجة تانية، بما فيها سيرفر salesflow
   القديم اللي بيرد على /api/hello من غير علامة hms وبصمة النسخة،
   تعتبر برنامج تاني وبيحصل انتقال تلقائي لبورت بديل. */
function sameProductOn(port, cb) {
  /* 0.36.188: الرد مرة واحدة بس — timeout و error ممكن يضربوا الاتنين فيتادى start() مرتين (ERR_SERVER_ALREADY_LISTEN) */
  let done = false;
  const once = v => { if (done) return; done = true; try { cb(v); } catch (e) { } };
  try {
    const req = (USE_HTTPS ? https : http).get({ host: '127.0.0.1', port: port, path: '/api/hello', timeout: 1200, rejectUnauthorized: false }, res => {
      let b = ''; res.setEncoding('utf8');
      res.on('data', d => { b += d; if (b.length > 4000) req.destroy(); });
      res.on('end', () => { try { const j = JSON.parse(b); once(!!(j && j.hms === true && j.instance && j.instance === INSTANCE_ID)); } catch (e) { once(false); } });
    });
    req.on('timeout', () => { req.destroy(); once(false); });
    req.on('error', () => once(false));
  } catch (e) { once(false); }
}
/* 0.36.212: البورت الافتراضي 8080، ولو مشغول ببرنامج تاني بنجرّب بدائل
   تلقائيًا (8081 ثم 8082 ثم 8085 ثم 8083-8099) عشان الشغل ما يقفش.
   لو اللي واخد البورت هو برنامج المستشفى نفسه بنستخدمه ومش بنشغّل نسخة تانية.
   كل إقلاع بيبدأ من 8080 من جديد — مفيش بورت بديل بيلزق. */
function portQueue(first) {
  const q = [first, 8081, 8082, 8085];
  for (let p = 8083; p <= 8099; p++) q.push(p);
  return [...new Set(q)].filter(p => p > 0 && p < 65536);
}
let _devBootDone = false;
function start(port, queue) {
  queue = queue || portQueue(port);
  server.once('error', e => {
    if (e.code === 'EADDRINUSE') {
      return sameProductOn(port, mine => {
        if (mine) {
          log('HMS server already running on port', port, '- reusing it, no second copy');
          const u = SCHEME + '://localhost:' + port + '/';
          try {
            fs.writeFileSync(path.join(DATA, 'server-url.json'), JSON.stringify({ port: port, url: u, reuse: true, at: nowISO() }, null, 2), 'utf8');
            try { fs.writeFileSync(path.join(ROOT, 'server-url.txt'), u, 'utf8'); } catch (_) {}
            const _cd2 = path.join(ROOT, 'client');
            try { if (fs.existsSync(_cd2)) fs.writeFileSync(path.join(_cd2, 'server-url.txt'), u, 'utf8'); } catch (_) {}
          } catch (_) {}
          console.log('\n  HMS server is already running: ' + u + '\n');
          openBrowser(u);
          process.exit(0);
        }
        const next = queue.find(p => p !== port);
        if (next) {
          log('Port', port, 'is busy with another program - trying port', next, 'automatically');
          console.log('  Port ' + port + ' is busy - trying port ' + next + ' instead...');
          return start(next, queue.filter(p => p !== port));
        }
        const msg = 'كل البورتات من 8080 لـ8099 مشغولة — السيرفر مش قادر يبدأ.';
        log('!! ' + msg);
        try { fs.writeFileSync(path.join(DATA, 'last-error.txt'), nowISO() + ' ' + msg + '\n', 'utf8'); } catch (_) { }
        console.log('\n  ' + msg + '\n');
        process.exit(3);
      });
    }
    console.error('server start failed:', e.message);
    process.exit(1);
  });
  if (!_devBootDone) { _devBootDone = true; if (devBoot()) { try { process.exit(0); } catch (e) {} } }
  server.listen(port, process.env.NH_HOST || '0.0.0.0');
}
/* 0.36.87: حماية من فتح قاعدة فاضية بالغلط (تحديث، فولدر جديد، تشغيل من مسار مختلف)
   لو القاعدة الحالية فاضية وفيه قاعدة تانية فيها بيانات جانبنا — بنحذّر بصوت عالي ونسجّل المكان. */
function dbCountsOf(file) {
  try {
    const { DatabaseSync } = require('node:sqlite');
    const d = new DatabaseSync(file, { readOnly: true });
    const rows = d.prepare('SELECT COUNT(*) c FROM rec').get().c;
    const users = d.prepare('SELECT COUNT(*) c FROM users').get().c;
    try { d.close(); } catch (_) { }
    return { rows: rows, users: users };
  } catch (e) { return null; }
}
function findOtherDbs() {
  const out = [], seen = new Set();
  const push = f => {
    try {
      const rp = path.resolve(f);
      if (seen.has(rp) || rp === path.resolve(DBF)) return;
      seen.add(rp);
      if (!fs.existsSync(rp)) return;
      const stt = fs.statSync(rp);
      if (!stt.isFile() || stt.size < 4096) return;
      const c = dbCountsOf(rp);
      if (c && c.rows > 0) out.push({ file: rp, rows: c.rows, users: c.users, at: stt.mtime.toISOString(), size: stt.size });
    } catch (_) { }
  };
  try { for (const f of fs.readdirSync(BKD)) if (/\.db$/i.test(f)) push(path.join(BKD, f)); } catch (_) { }
  try { for (const f of fs.readdirSync(path.join(DATA, 'backups'))) { const q = path.join(DATA, 'backups', f, 'nahhas.db'); push(q); } } catch (_) { }
  const SKIPDIR = /^(windows|program files|program files \(x86\)|programdata|\$recycle\.bin|system volume information|node_modules|appdata|recovery|perflogs|msocache|config\.msi)$/i;
  let budget = 400;
  for (const base of [path.dirname(ROOT), path.dirname(path.dirname(ROOT))]) {
    if (budget <= 0) break;
    try {
      for (const e of fs.readdirSync(base, { withFileTypes: true })) {
        if (budget <= 0) break;
        if (!e.isDirectory() || SKIPDIR.test(e.name) || e.name.charAt(0) === '.') continue;
        budget--;
        push(path.join(base, e.name, 'data', 'nahhas.db'));
        try {
          for (const e2 of fs.readdirSync(path.join(base, e.name), { withFileTypes: true })) {
            if (budget <= 0) break;
            if (!e2.isDirectory() || SKIPDIR.test(e2.name) || e2.name.charAt(0) === '.') continue;
            budget--;
            push(path.join(base, e.name, e2.name, 'data', 'nahhas.db'));
          }
        } catch (_) { }
      }
    } catch (_) { }
  }
  out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return out;
}
let DB_WARN = null;
/* 0.36.112: فحص سلامة قاعدة البيانات عند كل إقلاع — لو فيه تلف بنرجّع آخر نسخة سليمة ونقول للمستخدم */
let DB_HEALTH = _recovered ? { at: nowISO(), db: DBF, ok: null, restoredFrom: _recovered.file, prevDetail: _recovered.why } : null; /* ok only after integrity_check actually passes */
function dbIntegrity() {
  try {
    const r = db.prepare('PRAGMA integrity_check').all();
    const txt = (r && r.length ? (r[0].integrity_check || Object.values(r[0])[0]) : '') + '';
    return { ok: txt.toLowerCase() === 'ok', detail: txt.slice(0, 200) };
  } catch (e) { return { ok: false, detail: e.message }; }
}
function bootIntegrityCheck() {
  /* Read-only check on a SEPARATE connection. The old code copied a backup over
     the live DB file (open WAL and all) and then reported ok:true — that could
     corrupt a healthy database. Now: if corrupt, leave a marker and restart;
     the restore runs before DB open on the next boot (see integrity-restore.json). */
  let h;
  try {
    const ro = new DatabaseSync(DBF, { readOnly: true });
    try {
      const r = ro.prepare('PRAGMA integrity_check').all();
      const txt = (r && r.length ? (r[0].integrity_check || Object.values(r[0])[0]) : '') + '';
      h = { ok: txt.toLowerCase() === 'ok', detail: txt.slice(0, 200) };
    } finally { try { ro.close(); } catch (_) {} }
  } catch (e) { h = { ok: false, detail: e.message }; }
  DB_HEALTH = Object.assign({}, DB_HEALTH || {}, { at: nowISO(), db: DBF }, h);
  try { metaSet('dbHealth', DB_HEALTH); } catch (_) { }
  if (h.ok) { log('db integrity: ok'); return DB_HEALTH; }
  log('!! DB INTEGRITY FAILED: ' + h.detail);
  try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), 'system', 'dbCorrupt', h.detail); } catch (_) { }
  /* Restart at most once an hour for this — a persistently corrupt DB with no
     usable backup must stay up (health reports NOT ok) instead of loop-restarting. */
  const lastF = path.join(DATA, 'integrity-last-restart.json');
  let lastAt = 0;
  try { lastAt = +JSON.parse(fs.readFileSync(lastF, 'utf8')).at || 0; } catch (_) {}
  if (Date.now() - lastAt < 3600 * 1000) { log('!! integrity restart suppressed (already tried within the hour)'); return DB_HEALTH; }
  try {
    fs.writeFileSync(path.join(DATA, 'integrity-restore.json'), JSON.stringify({ at: nowISO(), detail: h.detail }), 'utf8');
    fs.writeFileSync(lastF, JSON.stringify({ at: Date.now() }), 'utf8');
    const ch = require('child_process').spawn(process.execPath, process.argv.slice(1),
      { cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true, env: process.env });
    ch.unref();
    log('!! restarting to restore DB from newest backup before open');
    setTimeout(() => process.exit(0), 500);
  } catch (e) { log('integrity restart failed: ' + e.message); }
  return DB_HEALTH;
}
function bootDbCheck() {
  try {
    const rows = st('SELECT COUNT(*) c FROM rec').get().c, us = st('SELECT COUNT(*) c FROM users').get().c;
    if (AUTORESTORE && rows > 0) {
      DB_WARN = null;
      log('!! AUTO-RESTORED data after update: from ' + AUTORESTORE.from + ' rows=' + rows + ' (expected ' + AUTORESTORE.expected + ')');
      try { st('INSERT INTO audit(at,u,kind,detail) VALUES(?,?,?,?)').run(nowISO(), 'system', 'autoRestoreData', JSON.stringify(AUTORESTORE)); } catch (_) { }
      try { fs.rmSync(path.join(DATA, 'update', 'expect.json'), { force: true }); } catch (_) { }
      return;
    }
    const expF = path.join(DATA, 'update', 'expect.json');
    let exp = null; try { exp = JSON.parse(fs.readFileSync(expF, 'utf8')); } catch (_) { }
    if (exp && +exp.rows > 0 && rows < +exp.rows) {
      /* 0.36.227: فقد جزئي بعد تحديث = تحذير أحمر، مش صمت لمجرد إن فيه صفوف باقية */
      DB_WARN = { kind: 'after-update-partial', rows: rows, users: us, db: DBF, expected: exp, others: findOtherDbs().slice(0, 5), at: nowISO() };
      log('!! PARTIAL DATA LOSS AFTER UPDATE: rows=' + rows + ' expected=' + exp.rows + ' db=' + DBF);
      try { fs.writeFileSync(path.join(DATA, 'empty-db-warning.json'), JSON.stringify(DB_WARN, null, 2), 'utf8'); } catch (_) { }
      return;
    }
    if (rows > 0 || us > 0) {
      DB_WARN = null;
      try { fs.rmSync(expF, { force: true }); } catch (_) { }
      return;
    }
    const others = findOtherDbs().slice(0, 5);
    if (exp && +exp.rows > 0) {
      DB_WARN = { kind: 'after-update', rows: rows, users: us, db: DBF, expected: exp, others: others, at: nowISO() };
    } else if (others.length) {
      DB_WARN = { kind: 'empty-db', rows: rows, users: us, db: DBF, others: others, at: nowISO() };
    } else { DB_WARN = null; return; }
    log('!! EMPTY DB WARNING (' + DB_WARN.kind + '): ' + DBF + ' rows=' + rows + ' users=' + us
      + (exp ? ' expected rows=' + exp.rows : '') + ' | other dbs: ' + others.map(o => o.file + ' (' + o.rows + ')').join(' | '));
    try { fs.writeFileSync(path.join(DATA, 'empty-db-warning.json'), JSON.stringify(DB_WARN, null, 2), 'utf8'); } catch (_) { }
  } catch (e) { log('db check failed', e.message); }
}
/* 0.34.0: نسخة أمان عند كل إقلاع — لو حصل أي مسح بالغلط، آخر حالة معروفة موجودة على القرص.
   HMS load-test fix: النسخة بتتعمل في عملية منفصلة بعد ما السيرفر يبدأ يسمع،
   عشان VACUUM+تشفير قاعدة سنين ما يجمّدش الإقلاع ولا الشغل (كان ١١ ثانية قبل أول رد). */
function bootSnapshotAsync() {
  try {
    const total0 = st('SELECT COUNT(*) c FROM rec').get().c;
    metaSet('lastBoot', { at: nowISO(), rows: total0 });
    if (!total0) return;
    const bootName = 'startup-' + ymd() + '-' + String(Date.now()).slice(-6) + '.db.nhbak';
    const script = [
      "const fs=require('fs'),path=require('path');",
      "const {DatabaseSync}=require('node:sqlite');",
      "const [dbf,bkd,root,data,bootName]=process.argv.slice(1);",
      "const bkkey=require(path.join(root,'bkkey.js')).makeKeys(data);",
      "const tmp=path.join(bkd,'.boot-'+Date.now()+'.db');",
      "const d=new DatabaseSync(dbf,{readOnly:true});",
      "d.exec(\"VACUUM INTO '\"+tmp.replace(/'/g,\"''\")+\"'\"); d.close();",
      "fs.writeFileSync(path.join(bkd,bootName),bkkey.seal(fs.readFileSync(tmp)));",
      "try{fs.rmSync(tmp,{force:true})}catch(_){}",
      "const list=fs.readdirSync(bkd).filter(f=>/^startup-.*\\.db(\\.nhbak)?$/.test(f)).sort();",
      "while(list.length>10){const f=list.shift();try{fs.unlinkSync(path.join(bkd,f))}catch(_){}}",
      "console.log('boot snapshot done '+bootName);"
    ].join('\n');
    const child = require('child_process').spawn(process.execPath,
      ['-e', script, DBF, BKD, ROOT, DATA, bootName],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let err = '';
    child.stderr.on('data', d => { err += d; });
    child.on('exit', code => {
      if (code === 0) log('boot snapshot', bootName, 'rows', total0);
      else log('boot snapshot failed (child ' + code + ')', err.slice(0, 200));
    });
    child.on('error', e => log('boot snapshot spawn failed', e.message));
  } catch (e) { log('boot snapshot failed', e.message); }
}

try { bootDbCheck(); } catch (e) { log('bootDbCheck failed', e.message); }
/* فحص السلامة والنسخة بعد الإقلاع بثواني — السيرفر يرد الأول */
if (!process.argv.includes('--close-run')) {
  /* تسخين كاش الحالة للمدير بعد الإقلاع — أول دخول يلاقي الحالة جاهزة مضغوطة */
  setTimeout(() => {
    try {
      const t = Date.now();
      filteredStateJson({ role: 'admin', perm: { pages: [] } }, 'core');
      const _adm = { role: 'admin', perm: { pages: [] } }, _today = nowISO().slice(0, 10);
      homeKpis(_adm, _today); serverAgg(_adm, 'reports', _today.slice(0, 7), _today); patientIndex(); payByInvoice();
      log('state cache warmed in', Date.now() - t, 'ms');
    } catch (e) { log('state cache warm failed', e.message); }
  }, 1500).unref();
  setTimeout(() => { try { bootSnapshotAsync(); } catch (e) { log('boot snapshot failed', e.message); } }, 3000).unref();
  setTimeout(() => { try { bootIntegrityCheck(); } catch (e) { log('bootIntegrityCheck failed', e.message); } }, 15000).unref();
}

/* 0.36.188: علامة إقلاع تُكتب قبل أي حاجة — لو السيرفر مات فورًا بنعرف إنه بدأ أصلًا ولا لأ */
try {
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(path.join(DATA, 'boot.txt'),
    'started ' + new Date().toISOString() + '\nver ' + APP_VER + '\nnode ' + process.version +
    '\nexe ' + process.execPath + '\nargv ' + JSON.stringify(process.argv.slice(1)) + '\nplatform ' + process.platform + '\n', 'utf8');
} catch (_) { }

/* 0.36.188: أي خطأ قاتل بيتكتب في السجل — عشان نعرف سبب توقّف السيرفر على ويندوز */
try {
  process.on('uncaughtException', e => {
    try { log('FATAL uncaught: ' + (e && (e.stack || e.message || e))); } catch (_) { }
    try { console.error('\n!! FATAL ERROR: ' + (e && (e.stack || e.message))); } catch (_) { }
    setTimeout(() => process.exit(1), 300);
  });
  process.on('unhandledRejection', e => {
    try { log('FATAL rejection: ' + (e && (e.stack || e.message || e))); } catch (_) { }
    try { console.error('\n!! UNHANDLED ERROR: ' + (e && (e.stack || e.message))); } catch (_) { }
  });
} catch (_) { }

if (process.argv.includes('--close-run')) {
  /* بيتشغل من start.cmd بعد ما السيرفر يقفل: نسخة + فلاشة + إيميل، وبعدها خروج */
  runClose('start.cmd').finally(() => { try { db.close(); } catch (e) { } process.exit(0); });
} else {
  start(PORT0);
  /* إغلاق آمن عند إشارات النظام (Ctrl+C / قفل النافذة / إيقاف من البرنامج) */
  let _closing = false;
  const _bye = (sig) => {
    if (_closing) return;
    _closing = true;
    log('shutdown signal', sig);
    setTimeout(() => { try { db.close(); } catch (e) { } process.exit(0); }, CLOSE_MAX_MS + 5000).unref();
    try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch (e) { log('checkpoint on close failed: ' + e.message); }
    runClose(sig).finally(() => { try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch (e) { } try { db.close(); } catch (e) { } process.exit(0); });
  };
  ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'].forEach(sig => { try { process.on(sig, () => _bye(sig)); } catch (e) { } });
  setTimeout(() => { try { bkSchedTick(); } catch (e) { log('backup tick failed:', e.message); } }, BK_TEST ? 3000 : 60 * 1000);
  setInterval(() => { try { bkSchedTick(); } catch (e) { log('backup tick failed:', e.message); } }, BK_TEST ? 20 * 1000 : 60 * 1000);
  if (BK_TEST) log('BK TEST MODE on — local daily backup runs within seconds (NH_BK_TEST=1)');
  setTimeout(() => { cloud.tick().catch(() => {}); }, 90 * 1000);
  setInterval(() => { cloud.tick().catch(() => {}); }, 15 * 60 * 1000);
  /* 0.36.112: الإيميل بقى جزء من جدول النسخ (bkSchedTick) */
}

