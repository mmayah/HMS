'use strict';
/* bkkey.js — مفتاح تشفير النسخ الاحتياطية على السيرفر + مفتاح الاسترجاع.
   كل نسخة احتياطية (محلية، فلاشة، إيميل، تنزيل من البرنامج) بتتكتب مشفرة بالمفتاح الأساسي.
   الاسترجاع من جوه البرنامج بيفك التشفير بالمفتاح المحفوظ — من غير أي باسورد.
   مفتاح الاسترجاع = نفس المفتاح بصيغة يكتبها المستخدم على ورق، ويتعرض مرة واحدة بس في صفحة GAMA.
   لو اتعمل مفتاح جديد، القديم بيفضل في السلسلة عشان النسخ القديمة تفضل تتفتح. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bk = require('./bk.js');
const dpapi = require('./dpapi.js');

const ABC = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';   /* بلا O/I/L/U — عشان الكتابة على الورق */
function enc32(bytes) {
  let bits = 0, val = 0, out = '';
  for (let i = 0; i < bytes.length; i++) {
    val = ((val << 8) | bytes[i]) >>> 0; bits += 8;
    while (bits >= 5) { out += ABC[(val >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += ABC[(val << (5 - bits)) & 31];
  return out;
}
const fmt = s => String(s || '').replace(/(.{5})(?=.)/g, '$1-');
const norm = s => String(s || '').toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');

function makeKey() {
  const raw = crypto.randomBytes(24);
  return { id: crypto.randomBytes(4).toString('hex'), pass: enc32(raw), at: new Date().toISOString() };
}

function makeKeys(dir) {
  const F = process.env.NH_BACKUP_KEY_FILE ? path.resolve(process.env.NH_BACKUP_KEY_FILE) : path.join(dir, 'backup-keys.json');
  let cache = null;
  function read() {
    if (cache) return cache;
    /* Missing file = first run (ensure() creates a key). An EXISTING but corrupt
       file fails CLOSED: silently regenerating would orphan every existing
       backup and overwrite the only copy of the old key. */
    if (!fs.existsSync(F)) { cache = { ver: 1, primary: '', shown: false, keys: [] }; return cache; }
    let raw;
    try { raw = JSON.parse(fs.readFileSync(F, 'utf8')); }
    catch (e) { throw new Error('ملف مفتاح النسخ الاحتياطية تالف (' + F + ') — مش هولّد مفتاح جديد فوقه. رجّع الملف من نسخة أو استخدم مفتاح الاسترجاع الورقي'); }
    const valid = j => j && Array.isArray(j.keys) && j.keys.length &&
      j.keys.every(k => k && typeof k.pass === 'string' && k.pass.length >= 16);
    if (raw && raw.dpapi) {
      const plain = dpapi.unprotectMachine(raw.dpapi);
      if (!plain) throw new Error('مفتاح النسخ محمي بـDPAPI ومش بيتفك على الجهاز ده — استخدم مفتاح الاسترجاع الورقي');
      let j; try { j = JSON.parse(plain); } catch (e) { throw new Error('ملف مفتاح النسخ الاحتياطية تالف بعد فك DPAPI — مش هولّد مفتاح جديد فوقه'); }
      if (!valid(j)) throw new Error('ملف مفتاح النسخ الاحتياطية ناقص/تالف — مش هولّد مفتاح جديد فوقه');
      cache = j; return cache;
    }
    if (valid(raw)) {
      cache = raw;
      try { write(cache); } catch (e) { }   /* ترحيل النص الصريح القديم لصيغة محمية */
      return cache;
    }
    throw new Error('ملف مفتاح النسخ الاحتياطية تالف أو فاضي (' + F + ') — مش هولّد مفتاح جديد فوقه. رجّع الملف من نسخة أو استخدم مفتاح الاسترجاع الورقي');
  }
  function write(j) {
    cache = j;
    try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { }
    const tmp = F + '.tmp';
    let payload;
    if (process.platform === 'win32') {
      const sealed = dpapi.protectMachine(JSON.stringify(j));
      if (!sealed) throw new Error('مش قادر أحمي مفتاح النسخ بـDPAPI — مش هكتبه نص صريح');
      payload = JSON.stringify({ ver: 2, dpapi: sealed }, null, 2);
    } else {
      /* غير ويندوز: ملف 0600 في مجلد البيانات (أو NH_BACKUP_KEY_FILE بره مجلد النسخ) */
      payload = JSON.stringify(j, null, 2);
    }
    fs.writeFileSync(tmp, payload, { mode: 0o600 });
    fs.renameSync(tmp, F);
    try { fs.chmodSync(F, 0o600); } catch (e) { }
  }
  function ensure() {
    const j = read();
    if (!j.keys.length) { const k = makeKey(); j.keys = [k]; j.primary = k.id; j.shown = false; j.createdAt = k.at; write(j); }
    return j;
  }
  const primary = () => { const j = ensure(); return j.keys.find(k => k.id === j.primary) || j.keys[0]; };
  return {
    status() {
      const j = ensure();
      return { exists: true, protection: process.platform === 'win32' ? 'dpapi-machine' : 'file-0600', shown: !!j.shown, createdAt: j.createdAt || (j.keys[0] || {}).at || '', count: j.keys.length, primary: j.primary };
    },
    /* المفتاح الأساسي بصيغة الاسترجاع (بيتعرض مرة واحدة بس) */
    showOnce() {
      const j = ensure();
      if (j.shown) return { ok: false, error: 'المفتاح اتعرض قبل كده ومش بيتعرض تاني — لو ضاع ولّد مفتاح جديد (النسخ القديمة هتفضل تتفتح بالمفتاح القديم)' };
      j.shown = true; write(j);
      return { ok: true, key: fmt(primary().pass), at: j.createdAt };
    },
    regen() {
      const j = ensure();
      const k = makeKey();
      j.keys.unshift(k); j.primary = k.id; j.shown = true; j.regenAt = k.at;
      while (j.keys.length > 8) j.keys.pop();
      write(j);
      return { ok: true, key: fmt(k.pass), count: j.keys.length };
    },
    /* كل المفاتيح اللي بنجرّبها في فك التشفير (الأحدث الأول) */
    passes(extra) {
      const j = ensure();
      const out = [primary().pass];
      for (const k of j.keys) if (out.indexOf(k.pass) < 0) out.push(k.pass);
      const x = norm(extra);
      if (x && out.indexOf(x) < 0) out.push(x);
      return out;
    },
    seal(buf) { return bk.encrypt(buf, primary().pass); },
    open(buf, extra) {
      if (!bk.isEnc(buf)) return null;
      for (const p of this.passes(extra)) {
        try { return bk.decrypt(buf, p); } catch (e) { }
      }
      return null;
    },
    isEnc: bk.isEnc
  };
}
module.exports = { makeKeys, fmt, norm };
