'use strict';
/* dpapi.js — تشفير أسرار الإعدادات على ويندوز بـ DPAPI (مستوى المستخدم الحالي).
   لو مش ويندوز (أو PowerShell مش موجود)، بيرجع null والسيرفر بيكمّل بالنص العادي
   بدل ما يقف. الشكل المخزّن: "dpapi:" + base64. */
const { execFileSync } = require('child_process');

const WIN = process.platform === 'win32';
let lastError = '';

function psRun(script) {
  /* 0.36.188n: بناخد stderr معانا وبنبلعه — أي خطأ تشفير بيتحوّل لسطر واحد مفهوم عند المتصل،
     مش دامب PowerShell في وش المستخدم. */
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', '-'],
      { input: script, encoding: 'utf8', windowsHide: true, timeout: 20000, stdio: ['pipe', 'pipe', 'pipe'] });
    if (out && out.trim()) return out.trim();
  } catch (e) { lastError = String((e && (e.stderr || e.message)) || ''); }
  try {
    const enc = Buffer.from(script, 'utf16le').toString('base64');
    const out2 = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', enc],
      { encoding: 'utf8', windowsHide: true, timeout: 20000, stdio: ['pipe', 'pipe', 'pipe'] });
    return String(out2 || '').trim();
  } catch (e) {
    lastError = String((e && (e.stderr || e.message)) || '');
    return '';
  }
}

function protect(text) {
  if (!WIN) return null;
  const s = String(text == null ? '' : text);
  if (!s) return null;
  try {
    const b64 = Buffer.from(s, 'utf8').toString('base64');
    const out = psRun(
      'Add-Type -AssemblyName System.Security\n' +
      "$b=[Convert]::FromBase64String('" + b64 + "')\n" +
      "$p=[System.Security.Cryptography.ProtectedData]::Protect($b,$null,'CurrentUser')\n" +
      '[Convert]::ToBase64String($p)\n');
    return /^[A-Za-z0-9+/=]+$/.test(out) ? 'dpapi:' + out : null;
  } catch (e) { return null; }
}

const _b64ok = v => typeof v === 'string' && v.length >= 8 && v.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(v);
function unprotect(enc) {
  const s = String(enc == null ? '' : enc);
  if (s.indexOf('dpapi:') !== 0 || !WIN) return null;
  if (!_b64ok(s.slice(6))) return null;   /* never interpolate unvalidated text into PowerShell */
  lastError = '';
  try {
    const b64 = s.slice(6);
    const out = psRun(
      'Add-Type -AssemblyName System.Security\n' +
      "$b=[Convert]::FromBase64String('" + b64 + "')\n" +
      "$p=[System.Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser')\n" +
      '[Convert]::ToBase64String($p)\n');
    if (!/^[A-Za-z0-9+/=]+$/.test(out)) return null;
    return Buffer.from(out, 'base64').toString('utf8');
  } catch (e) { lastError = String((e && e.message) || ''); return null; }
}

/* 0.36.188n: هل آخر فك تشفير فشل لأن المفتاح مش بتاع الحساب الحالي؟
   «Key not valid for use in specified state» = السر اتشفّر بحساب ويندوز تاني. */
function staleError() {
  const t = String(lastError || '');
  return /Key not valid|CryptographicException|specified state/i.test(t);
}
/* HMS: حماية على مستوى الجهاز (LocalMachine) لمفتاح النسخ — السيرفر بيشتغل بحساب
   SYSTEM عند الإقلاع، والمفتاح لازم يتفك على نفس الجهاز بس، وسرقة المجلد لوحدها ما تفكش حاجة */
function protectMachine(text) {
  if (!WIN) return null;
  const s = String(text == null ? '' : text);
  if (!s) return null;
  try {
    const b64 = Buffer.from(s, 'utf8').toString('base64');
    const out = psRun(
      'Add-Type -AssemblyName System.Security\n' +
      "$b=[Convert]::FromBase64String('" + b64 + "')\n" +
      "$p=[System.Security.Cryptography.ProtectedData]::Protect($b,$null,'LocalMachine')\n" +
      '[Convert]::ToBase64String($p)\n');
    return /^[A-Za-z0-9+/=]+$/.test(out) ? 'dpapi-machine:' + out : null;
  } catch (e) { return null; }
}
function unprotectMachine(enc) {
  const s = String(enc == null ? '' : enc);
  if (s.indexOf('dpapi-machine:') !== 0 || !WIN) return null;
  if (!_b64ok(s.slice(14))) return null;
  try {
    const b64 = s.slice(14);
    const out = psRun(
      'Add-Type -AssemblyName System.Security\n' +
      "$b=[Convert]::FromBase64String('" + b64 + "')\n" +
      "$p=[System.Security.Cryptography.ProtectedData]::Unprotect($b,$null,'LocalMachine')\n" +
      '[Convert]::ToBase64String($p)\n');
    if (!/^[A-Za-z0-9+/=]+$/.test(out)) return null;
    return Buffer.from(out, 'base64').toString('utf8');
  } catch (e) { return null; }
}
module.exports = { protect, unprotect, protectMachine, unprotectMachine, available: WIN, staleError, lastError: () => lastError };
