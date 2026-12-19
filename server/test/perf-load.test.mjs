/* 0.36.229: مفيش تجميد أثناء تحميل البيانات المؤجلة أو فتح الشاشات التقيلة */
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const HERE=path.dirname(fileURLToPath(import.meta.url));
const app=fs.readFileSync(path.join(HERE,'..','..','docs','nahhas','app.js'),'utf8');
const net=fs.readFileSync(path.join(HERE,'..','client','net.js'),'utf8');
let pass=0,fail=0; const ok=(n,c)=>{c?(pass++,console.log('✔ '+n)):(fail++,console.log('✖ '+n))};
ok('pat مفهرس بـMap مش بحث خطي', app.includes('_patIdx=new Map()') && !app.includes('s.patients.find(p=>p.id===+id)'));
ok('فحص الدفتر بيقف أثناء التحميل وبيشتغل في الخمول', app.includes('NH.loading()') && app.includes('requestIdleCallback'));
ok('بذور الإقلاع مرة واحدة بس', app.includes('window.__seeded'));
const def=net.slice(net.indexOf('function startDeferredLoad'),net.indexOf('function resetSessionState'));
ok('مفيش رندر كامل بعد كل مجموعة مؤجلة', (def.match(/safeRender\(\)/g)||[]).length===1);
ok('دفعات أصغر 1000 مع تنازل للمتصفح', def.includes('limit=1000') && def.includes('await sleep(0)'));
/* قياس: فهرس المرضى على حجم بيانات الحمل */
const P=Array.from({length:22000},(_,i)=>({id:i+1,name:'مريض '+(i+1)}));
const INV=Array.from({length:58000},(_,i)=>({patient:(i*37)%22000+1}));
const patSrc=app.slice(app.indexOf('let _patIdx'),app.indexOf('\n',app.indexOf('return _patIdx.get')));
const pat=new Function(patSrc+';return pat')();
const s={patients:P}; let t=Date.now(),sum=0;
for(const v of INV)sum+=pat(s,v.patient).name.length;
const ms=Date.now()-t;
ok('58 ألف بحث مريض مفهرس < 200ms (كان ~2000ms خطي) — '+ms+'ms', ms<200 && sum>0);
ok('شريط تقدم ظاهر بنسبة ومرحلة عربية', net.includes('nh-prog') && net.includes('COLL_AR') && net.includes('prog(LOADPCT'));
ok('كاش جهاز IndexedDB + دلتا عند الفتح التالي', net.includes('hms-device-cache') && net.includes('بيانات محفوظة على الجهاز') && net.includes('cacheSave()'));
ok('تحميل حسب الدور من السيرفر (canColl)', fs.readFileSync(path.join(HERE,'..','server.js'),'utf8').includes('canColl(a.u, c)'));
console.log(pass+'/'+(pass+fail)); process.exit(fail?1:0);
