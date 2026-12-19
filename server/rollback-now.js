'use strict';
/* rollback-now.js — رجوع لملفات النسخة السابقة من غير ما البرنامج يكون شغال.
   بيتشغل من rollback.cmd (دبل كليك) أو: node rollback-now.js
   بيرجّع ملفات البرنامج بس. فولدر data (البيانات) مش بيتلمس. */
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const DATA = path.join(ROOT, 'data');
const UPD = path.join(DATA, 'update');
const SKIP = ['data', 'node.exe', 'node.exe.xz', 'node.7z', 'dist', 'backups', 'update'];

function readJob() {
  const f = path.join(UPD, 'last-update.json');
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; }
}
function copyTree(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (SKIP.includes(e.name)) continue;
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) copyTree(s, d);
    else if (e.isFile()) fs.copyFileSync(s, d);
  }
}
function countFiles(dir) { let n = 0; try { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { if (SKIP.includes(e.name)) continue; n += e.isDirectory() ? countFiles(path.join(dir, e.name)) : 1; } } catch (_) {} return n; }

const job = readJob();
const progBk = (job && job.progBk) || path.join(UPD, 'prog-backup');
console.log('');
console.log('  ============================================================');
let pname = 'SERVER';
try { pname = String(JSON.parse(require('fs').readFileSync(require('path').join(__dirname, 'product.json'), 'utf8')).name || pname).toUpperCase(); } catch (e) { }
console.log('   ' + pname + ' - ROLLBACK TO PREVIOUS VERSION');
console.log('  ============================================================');
if (!fs.existsSync(progBk)) {
  console.log('   مش لاقي ملفات النسخة السابقة في:');
  console.log('   ' + progBk);
  console.log('   لو الملفات دي مش موجودة، نزّل نسخة البرنامج الكاملة وفكها فوق الفولدر.');
  process.exit(1);
}
const from = (job && job.from) || '?';
const to = (job && job.to) || '?';
console.log('   البرنامج هيرجع لملفات النسخة: ' + from + '  (بدل ' + to + ')');
console.log('   البيانات في فولدر data مش هتتلمس خالص.');
try {
  copyTree(progBk, ROOT);
  console.log('   ✔ رجعت ملفات البرنامج (' + countFiles(progBk) + ' ملف)');
  console.log('');
  console.log('   دلوقتي: دبل كليك على start.cmd عشان البرنامج يفتح.');
  process.exit(0);
} catch (e) {
  console.log('   ✖ فشل الرجوع: ' + (e && e.message));
  process.exit(1);
}
