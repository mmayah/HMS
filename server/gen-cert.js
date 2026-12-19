'use strict';
/* gen-cert.js — شهادة HTTPS محلية موقعة ذاتيًا لشبكة المستشفى الداخلية.
   الاستخدام: node gen-cert.js [IP-السيرفر-الثابت]
   بيكتب data/tls/cert.pem + key.pem (المفتاح 0600) وبيطبع بصمة الشهادة.
   على كل محطة: افتح العنوان مرة ووافق على التحذير، أو ثبّت cert.pem
   في «Trusted Root Certification Authorities» عشان التحذير يختفي. */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = __dirname;
const DATA = process.env.NH_DATA_DIR ? path.resolve(process.env.NH_DATA_DIR) : path.join(ROOT, 'data');
const TLS = path.join(DATA, 'tls');
fs.mkdirSync(TLS, { recursive: true });
const certF = path.join(TLS, 'cert.pem');
const keyF = path.join(TLS, 'key.pem');
if (fs.existsSync(certF) && fs.existsSync(keyF) && !process.argv.includes('--force')) {
  console.log('الشهادة موجودة أصلًا: ' + certF + ' (استخدم --force لتوليد واحدة جديدة)');
  process.exit(0);
}
const ips = [];
for (const k of Object.keys(os.networkInterfaces())) {
  for (const a of os.networkInterfaces()[k] || []) {
    if (a.family === 'IPv4' && !a.internal) ips.push(a.address);
  }
}
const extra = process.argv.find(a => /^\d+\.\d+\.\d+\.\d+$/.test(a));
if (extra) {
  if (!extra.split('.').every(o => +o >= 0 && +o <= 255)) { console.error('عنوان IP غير صالح: ' + extra); process.exit(2); }
  if (!ips.includes(extra)) ips.push(extra);
}
const extraHost = process.argv.find(a => /^--host=/.test(a));
const hostSan = extraHost ? extraHost.slice(7).trim() : '';
if (hostSan && !/^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?$/.test(hostSan)) { console.error('اسم مضيف غير صالح: ' + hostSan); process.exit(2); }
const san = ['DNS:localhost', 'IP:127.0.0.1'].concat(hostSan ? ['DNS:' + hostSan] : []).concat(ips.map(ip => 'IP:' + ip)).join(',');

function tryOpenssl() {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', keyF, '-out', certF, '-days', '825',
    '-subj', '/CN=El Nahas Hospital Server', '-addext', 'subjectAltName=' + san],
    { stdio: 'pipe', windowsHide: true });
}
function tryPowerShell() {
  /* ويندوز من غير OpenSSL: شهادة من مخزن ويندوز ثم تصدير PEM */
  const ps = [
    "$ErrorActionPreference='Stop'",
    "$dns=@('localhost'" + ips.map(ip => ",'" + ip + "'").join('') + ")",
    "$c=New-SelfSignedCertificate -DnsName $dns -CertStoreLocation 'Cert:\\LocalMachine\\My' -KeyExportPolicy Exportable -NotAfter (Get-Date).AddDays(825) -FriendlyName 'El Nahas Hospital Server'",
    "$certPem='-----BEGIN CERTIFICATE-----' + [Environment]::NewLine + [Convert]::ToBase64String($c.RawData,'InsertLineBreaks') + [Environment]::NewLine + '-----END CERTIFICATE-----'",
    "Set-Content -LiteralPath '" + certF.replace(/'/g, "''") + "' -Value $certPem -Encoding ASCII",
    "$rsa=[System.Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($c)",
    "if(-not $rsa){throw 'no RSA key'}",
    "$keyPem=$rsa.ExportPkcs8PrivateKeyPem()",
    "Set-Content -LiteralPath '" + keyF.replace(/'/g, "''") + "' -Value $keyPem -Encoding ASCII"
  ].join('\n');
  execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps],
    { stdio: 'pipe', windowsHide: true, timeout: 60000 });
}
try {
  try { tryOpenssl(); }
  catch (e) {
    if (process.platform !== 'win32') throw e;
    tryPowerShell();
  }
} catch (e) {
  console.error('مش قادر أولّد الشهادة: ' + String((e && (e.stderr || e.message)) || e).slice(0, 400));
  console.error('على ويندوز شغّل الأمر من PowerShell كمسؤول، أو ثبّت OpenSSL وجرّب تاني.');
  process.exit(1);
}
try { fs.chmodSync(keyF, 0o600); } catch (_) {}
if (process.platform === 'win32') {
  /* Windows ignores chmod: restrict the private key with icacls instead. */
  try {
    execFileSync('icacls', [keyF, '/inheritance:r', '/grant:r', 'SYSTEM:F', 'Administrators:F'],
      { stdio: 'ignore', windowsHide: true, timeout: 30000 });
  } catch (_) { console.log('!! تحذير: مش قادر أقفل صلاحيات ملف المفتاح بـicacls — اقفله يدويًا'); }
}
const cert = new crypto.X509Certificate(fs.readFileSync(certF, 'utf8'));
console.log('✔ اتولدت شهادة HTTPS محلية');
console.log('  cert: ' + certF);
console.log('  key : ' + keyF + ' (ممنوع يتنسخ أو يتبعت)');
console.log('  SAN : ' + san);
console.log('  SHA-256 fingerprint: ' + cert.fingerprint256);
console.log('شغّل السيرفر تاني — هيقوم HTTPS لوحده. على كل محطة وافق على تحذير الشهادة مرة،');
console.log('أو ثبّت cert.pem في Trusted Root عشان التحذير يختفي نهائيًا.');
