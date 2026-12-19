'use strict';
/* bk.js — تشفير ملف النسخة الاحتياطية بكلمة سر (AES-256-GCM + scrypt).
   الملف المشفر بيبدأ بـ NHBAK1 وبعده: ملح 16 + IV 12 + بصمة 16 + البيانات.
   من غير كلمة السر الصح الملف مش بيتفتح (GCM بيرفض لو البصمة مش مطابقة). */
const crypto = require('crypto');
const zlib = require('zlib');
/* 0.36.110: NHBAK1 = مشفر من غير ضغط (النسخ القديمة) · NHBAK2 = مضغوط gzip وبعدين مشفر */
const MAGIC = Buffer.from('NHBAK1', 'ascii');
const MAGIC_GZ = Buffer.from('NHBAK2', 'ascii');

function key(pass, salt) {
  return crypto.scryptSync(String(pass), salt, 32, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
}
function isEnc(buf) {
  if (!buf || buf.length <= 45) return false;
  const h = buf.slice(0, MAGIC.length);
  return h.equals(MAGIC) || h.equals(MAGIC_GZ);
}
function isGz(buf) { return !!buf && buf.length > 45 && buf.slice(0, MAGIC.length).equals(MAGIC_GZ); }
function encrypt(buf, pass, opt) {
  if (!pass) throw new Error('كلمة سر التشفير فاضية');
  const gz = !(opt && opt.gz === false);          /* الافتراضي: ضغط قبل التشفير */
  const body = gz ? zlib.gzipSync(buf, { level: 9 }) : buf;
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(pass, salt), iv);
  const ct = Buffer.concat([c.update(body), c.final()]);
  return Buffer.concat([gz ? MAGIC_GZ : MAGIC, salt, iv, c.getAuthTag(), ct]);
}
function decrypt(buf, pass) {
  if (!isEnc(buf)) throw new Error('الملف ده مش مشفر');
  const gz = isGz(buf);
  const o = MAGIC.length;
  const salt = buf.slice(o, o + 16), iv = buf.slice(o + 16, o + 28), tag = buf.slice(o + 28, o + 44), ct = buf.slice(o + 44);
  let out;
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', key(pass, salt), iv);
    d.setAuthTag(tag);
    out = Buffer.concat([d.update(ct), d.final()]);
  } catch (e) { throw new Error('كلمة السر غلط أو الملف تالف'); }
  if (gz) { try { out = zlib.gunzipSync(out); } catch (e) { throw new Error('الملف المضغوط تالف'); } }
  return out;
}
/* فك ضغط ملف عادي مضغوط gzip (من غير تشفير) — للنسخ اللي المستخدم يضغطها بنفسه */
function isPlainGz(buf) { return !!buf && buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b; }
function gunzip(buf) { return zlib.gunzipSync(buf); }
module.exports = { encrypt, decrypt, isEnc, isGz, isPlainGz, gunzip };
