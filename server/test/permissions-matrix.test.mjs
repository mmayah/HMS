/* 0.36.221: مصفوفة الصلاحيات — المطور (GAMA) يفتح كل حاجة، مدير المستشفى كل
   صفحات المستشفى (ما عدا GAMA)، وكل دور افتراضي كروته الظاهرة ضمن صفحاته،
   والسيرفر بيغطي كل مجموعات البيانات وبيعامل dev/admin ككل حاجة. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const app = fs.readFileSync(path.join(HERE, '..', '..', 'docs', 'nahhas', 'app.js'), 'utf8');
const srv = fs.readFileSync(path.join(HERE, '..', 'server.js'), 'utf8');
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log('✔ ' + name); } else { fail++; console.log('✖ ' + name + ' ' + extra); } };
const grab = (re) => { const m = app.match(re); if (!m) throw new Error('مش لاقي ' + re); return m[1]; };
const list = (src) => [...src.matchAll(/'([^']+)'/g)].map(x => x[1]);
const PAGES = [...grab(/const PAGE_DEF=\[(.*?)\];/s).matchAll(/\['(\w+)','/g)].map(x => x[1]);
const ACTS = [...grab(/const ACT_DEF=\[(.*?)\];/s).matchAll(/\['(\w+)','/g)].map(x => x[1]);
const ARR = list(grab(/const ARR=\[(.*?)\];/s));
const rolesSrc = grab(/const ROLES=\{(.*?)\n\};/s);
const ROLES = {};
for (const m of rolesSrc.matchAll(/ (\w+):\{label:'([^']*)',pages:\[(.*?)\],acts:\[(.*?)\]\}/g))
  ROLES[m[1]] = { label: m[2], pages: list(m[3]), acts: list(m[4]) };
/* محاكاة canPage بعد 0.36.221 (وحدات اختيارية مقفولة افتراضيًا: shareholders/boardmtg/einvoice) */
const OFF_PAGES = new Set(['shareholders', 'boardmtg', 'einvoice']);
function canPage(role, p, perm) {
  if (p === 'devset') return role === 'dev';
  if (role === 'admin' || role === 'dev') return true;
  if (OFF_PAGES.has(p)) return false;
  return (perm.pages || []).includes(p);
}
ok('المطور GAMA يفتح كل الصفحات (' + PAGES.length + ') بما فيها الصيانة والمعايرة وGAMA',
  PAGES.every(p => canPage('dev', p, { pages: ['devset'] })));
ok('مدير المستشفى يفتح كل صفحات المستشفى ما عدا GAMA',
  PAGES.filter(p => p !== 'devset').every(p => canPage('admin', p, { pages: [] })) && !canPage('admin', 'devset', { pages: [] }));
ok('canPage في الكود بيعدّي المدير/المطور قبل قفل الوحدات الاختيارية',
  /if\(p==='devset'\)return u\.role==='dev';[\s\S]{0,200}?if\(u\.role==='admin'\|\|u\.role==='dev'\|\|u\.role==='manager'\)return true;[\s\S]{0,120}?if\(!modPageOn\(p\)\)return false;/.test(app));
for (const [k, r] of Object.entries(ROLES)) {
  ok('دور ' + r.label + ': صفحات وأفعال معروفة',
    r.pages.every(p => PAGES.includes(p)) && r.acts.every(a => ACTS.includes(a)),
    JSON.stringify({ p: r.pages.filter(p => !PAGES.includes(p)), a: r.acts.filter(a => !ACTS.includes(a)) }));
  if (!['admin', 'dev', 'user'].includes(k))
    ok('دور ' + r.label + ': الرئيسية والشات ضمن صفحاته', r.pages.includes('today') && r.pages.includes('chat') && r.acts.includes('chatUse'));
}
/* كروت «شغلّك السريع» الظاهرة لازم تكون ضمن صفحات الدور (مفيش كارت مقفول) */
const tasksSrc = grab(/const T=\{(.*?)\n \};/s);
for (const m of tasksSrc.matchAll(/ (\w+):\[(.*?)\]/g)) {
  const role = m[1]; if (!ROLES[role]) continue;
  const targets = [...m[2].matchAll(/\['[^']*','([\w-]+)'/g)].map(x => x[1])
    .map(t => t === 'patient-new' ? 'patients' : t === 'inv-new' ? 'invoices' : t);
  ok('كروت ' + ROLES[role].label + ' كلها مفتوحة له', targets.every(t => canPage(role, t, ROLES[role])),
    targets.filter(t => !canPage(role, t, ROLES[role])).join(','));
}
/* مجموعات الأقسام: كل عنصر صفحة معروفة */
const groupsSrc = grab(/const GROUPS=\[(.*?)\n\];/s);
const groupItems = [...groupsSrc.matchAll(/items:\[(.*?)\]/g)].flatMap(m => list(m[1]));
ok('عناصر الأقسام كلها صفحات معروفة', groupItems.every(p => PAGES.includes(p) || p === 'docs'),
  groupItems.filter(p => !PAGES.includes(p) && p !== 'docs').join(','));
/* السيرفر */
const collSrc = srv.match(/const COLL_PAGES = \{(.*?)\n\};/s)[1];
const collKeys = [...collSrc.matchAll(/^  (\w+):/gm)].map(x => x[1]);
ok('السيرفر بيغطي كل مجموعات البيانات (' + ARR.length + ')', ARR.every(c => collKeys.includes(c)),
  ARR.filter(c => !collKeys.includes(c)).join(','));
const collPages = [...collSrc.matchAll(/^  \w+: \[(.*?)\]/gm)].flatMap(m => list(m[1]));
ok('صفحات مجموعات السيرفر كلها معروفة', collPages.every(p => PAGES.includes(p)),
  [...new Set(collPages.filter(p => !PAGES.includes(p)))].join(','));
ok('السيرفر: dev/admin = كل المجموعات بالدور (userPages null)',
  /if \(u\.role === 'admin' \|\| u\.role === 'dev'\) return null;/.test(srv));
ok('السيرفر: كل الأفعال للمدير/المطور بالدور (hasAct)',
  /if\(u\.role === 'admin' \|\| u\.role === 'dev'\) return true;/.test(srv));
/* كل دور افتراضي يقدر يكتب مجموعات شغله الأساسية على السيرفر */
const canColl = (role, coll) => {
  if (role === 'admin' || role === 'dev') return true;
  const need = list((collSrc.match(new RegExp('^  ' + coll + ': \\[(.*?)\\]', 'm')) || [])[1] || '');
  return need.some(p => ROLES[role].pages.includes(p));
};
const CORE_WORK = { reception: 'patients', doctor: 'orders', nurse: 'admissions', pharmacist: 'rxs',
  lab: 'orders', radiology: 'orders', purch: 'purchases', cashier: 'pays', fin: 'jrnl', hr: 'employees',
  quality: 'quality', maint: 'maintenance', claims: 'claims' };
for (const [role, coll] of Object.entries(CORE_WORK))
  ok(ROLES[role].label + ' يكتب ' + coll + ' على السيرفر', canColl(role, coll));
ok('المطور يكتب الصيانة والمعايرة على السيرفر', canColl('dev', 'maintenance') && canColl('dev', 'calibration'));
/* معاينة الأدوار GAMA-only */
ok('معاينة الأدوار: اختيار من صفحة GAMA لكل الأدوار', app.includes('معاينة الأدوار') && app.includes('previewStart'));
ok('معاينة الأدوار: بانر ثابت + رجوع لGAMA', app.includes('معاينة بدور:') && app.includes('رجوع لGAMA') && app.includes('previewExit'));
ok('معاينة الأدوار: الحفظ مقفول أثناء المعاينة', /previewRole\(\)\)\{previewBlockToast\(\);return false\}/.test(app));
ok('معاينة الأدوار: الجلسة الحقيقية gama ما بتتغيرش', app.includes('function realUser()') && app.includes("ru.role==='dev'"));
console.log('\npermissions-matrix: ' + pass + '/' + (pass + fail));
process.exit(fail ? 1 : 0);
