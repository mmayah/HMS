#!/usr/bin/env node
/* build-demo.mjs — يولّد docs/nahhas/demo/ من نسخة المنتج docs/nahhas/
   الاستخدام: node tools/build-demo.mjs
   المدخلات:
     docs/nahhas/                ← نسخة المنتج (المصدر الوحيد)
     docs/nahhas/demo-src/demo-data.js ← بيانات الديمو (ثابتة في المستودع)
   المخرجات:
     docs/nahhas/demo/           ← نسخة كاملة بمفاتيح تخزين مستقلة
   القاعدة: ممنوع تعديل demo/ بالإيد — أي تعديل في المنتج بيتنقل هنا بالبناء. */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const SRC = path.join(ROOT, 'docs', 'nahhas');
const OUT = path.join(SRC, 'demo');
const DATA = path.join(SRC, 'demo-src', 'demo-data.js');
const SKIP = new Set(['demo', 'demo-src']);

const KEYMAP = [
  ['hms.v1', 'hms.v1.demo'],
  ['hms.users', 'hms.users.demo'],
  ['hms.session', 'hms.session.demo'],
];

function copyTree(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    if (e.name.startsWith('.') || SKIP.has(e.name)) continue;
    if (/^app\.\d+[\d.]*\.js$/.test(e.name)) continue;
    if (/^style\.\d+[\d.]*\.css$/.test(e.name)) continue;   /* نسخ قديمة متجمّدة — مش جزء من المنتج */
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (e.isDirectory()) copyTree(a, b);
    else fs.copyFileSync(a, b);
  }
}

function rewriteKeys(file) {
  let s = fs.readFileSync(file, 'utf8');
  let n = 0;
  for (const [from, to] of KEYMAP) {
    const re = new RegExp("'" + from.replace(/\./g, '\\.') + "'", 'g');
    const hits = (s.match(re) || []).length;
    if (hits) { s = s.replace(re, "'" + to + "'"); n += hits; }
  }
  fs.writeFileSync(file, s);
  return n;
}

const main = () => {
  if (!fs.existsSync(DATA)) {
    console.error('✖ مفيش ' + path.relative(ROOT, DATA) + ' — حط ملف بيانات الديمو هناك الأول');
    process.exit(1);
  }
  fs.rmSync(OUT, { recursive: true, force: true });
  copyTree(SRC, OUT);
  fs.copyFileSync(DATA, path.join(OUT, 'demo-data.js'));
  /* نسخة البيانات بتتغير مع نسخة البرنامج — الزائر القديم بياخد البيانات الجديدة */
  const _ver = (fs.readFileSync(path.join(SRC, 'version.json'), 'utf8').match(/"ver"\s*:\s*"([^"]+)"/) || [])[1] || '';
  if (_ver) {
    const df = path.join(OUT, 'demo-data.js');
    let ds = fs.readFileSync(df, 'utf8');
    ds = ds.replace(/window\.__NH_DEMO_VER\s*=\s*"[^"]*"/, 'window.__NH_DEMO_VER="' + _ver + '-demo"');
    fs.writeFileSync(df, ds);
  }
  /* مفاتيح التخزين بتتغير في كل ملفات JS (app.js و cloud.js) — مش app.js بس */
  let hits = 0;
  for (const f of fs.readdirSync(OUT)) {
    if (!f.endsWith('.js')) continue;
    hits += rewriteKeys(path.join(OUT, f));
  }
  const ver = (fs.readFileSync(path.join(SRC, 'version.json'), 'utf8').match(/"ver"\s*:\s*"([^"]+)"/) || [])[1] || '';
  const seedFile = path.join(OUT, 'demo-seed.js');
  if (!fs.existsSync(seedFile)) console.error('✖ demo-seed.js مش موجود في نسخة المنتج');
  fs.writeFileSync(path.join(OUT, '.demo-build.json'),
    JSON.stringify({ built: new Date().toISOString(), ver, keys: hits }, null, 1) + '\n');
  const bytes = fs.readdirSync(OUT).length;
  console.log('✔ اتبنى الديمو في docs/nahhas/demo — نسخة ' + ver + ' · ' + hits + ' مفتاح تخزين اتغير · ' + bytes + ' عنصر في الجذر');
};

main();
