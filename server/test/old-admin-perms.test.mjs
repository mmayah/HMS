/* 0.36.229: حساب مدير قديم بصلاحيات ضيقة يفتح كل صفحات المستشفى */
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const HERE=path.dirname(fileURLToPath(import.meta.url));
const app=fs.readFileSync(path.join(HERE,'..','..','docs','nahhas','app.js'),'utf8');
let pass=0,fail=0; const ok=(n,c)=>{c?(pass++,console.log('✔ '+n)):(fail++,console.log('✖ '+n))};
ok('canPage: المدير يكسب قبل فحص الصفحات الجديدة', app.indexOf("u.role==='manager')return true") < app.indexOf('FEAT_PAGES.includes(p))return featCanPage'));
ok('تطبيع صلاحيات المدير عند الدخول', app.includes('حساب مدير قديم بصلاحيات مخصصة ضيقة'));
ok('زرار تحديث صلاحيات الأدوار للافتراضي', app.includes('permsRefreshDefaults'));
/* محاكاة: مدير قديم perm ضيقة */
const PAGE_DEF=[['today'],['nursing'],['maintenance'],['devset'],['settings']];
let cur={u:'admin',role:'admin',perm:{pages:['today'],acts:[]}};
const canPage=p=>{const u=cur;if(p==='devset')return u.role==='dev';
 if(u.role==='admin'||u.role==='dev'||u.role==='manager')return true;
 return (u.perm.pages||[]).includes(p)};
ok('مدير قديم يفتح التمريض والصيانة وكل المستشفى', canPage('nursing')&&canPage('maintenance')&&canPage('settings'));
ok('مدير المستشفى ما يفتحش GAMA', !canPage('devset'));
cur={u:'gama',role:'dev',perm:{pages:[],acts:[]}};
ok('GAMA يفتح الكل بما فيه صفحته', canPage('nursing')&&canPage('devset'));
console.log(pass+'/'+(pass+fail)); process.exit(fail?1:0);
