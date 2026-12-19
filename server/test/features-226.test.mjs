/* 0.36.226: رحلة المريض · تنبيهات · واتساب · مسح · تسليم · إعادة طلب · مساعدة */
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const HERE=path.dirname(fileURLToPath(import.meta.url));
const app=fs.readFileSync(path.join(HERE,'..','..','docs','nahhas','app.js'),'utf8');
const srv=fs.readFileSync(path.join(HERE,'..','server.js'),'utf8');
let pass=0,fail=0; const ok=(n,c)=>{c?(pass++,console.log('✔ '+n)):(fail++,console.log('✖ '+n))};
for(const p of ['journey','alerts','wacenter','scan','shiftclose','reorder','helpcenter']){
  ok('صفحة '+p+' في PAGE_DEF والراوتر', app.includes("['"+p+"',") && app.includes("route==='"+p+"'"));}
ok('السيرفر يعرف waLog و shiftHandovers', srv.includes('waLog:')&&srv.includes('shiftHandovers:'));
ok('مركز مساعدة + شرح لكل صفحة', app.includes('function VHelpCenter')&&app.includes('function helpAll'));
ok('تحقق مسح الأسورة والدواء', app.includes('medScanCheck')&&app.includes('الإعطاء اتمنع'));
/* تشغيل منطق الوحدة ببيانات صناعية */
const mod=app.slice(app.indexOf('const FEAT_PAGES'),app.indexOf('const GUIDES={'));
const today=new Date().toISOString().slice(0,10);
const ctx={TODAY:()=>today,fmtTime:t=>t||'00:00',pat:(s,id)=>s.patients.find(p=>p.id===+id),
 invDue:(s,v)=>v.due||0,num:n=>String(n),esc:x=>String(x),brandOf:()=>'مستشفى النحاس',
 ctAddMonths:(d,n)=>d,dayDiff:(a,b)=>Math.round((new Date(a)-new Date(b))/864e5),
 erTerminal:c=>['done','left'].includes(c.status),openEr:s=>(s.er||[]).filter(c=>c.status==='waiting'),
 stockQty:(s,id)=>{const i=s.items.find(x=>x.id===id);return i?i.qty:0},
 window:{},GUIDES:{},PAGE_DEF:[],curUser:()=>({role:'admin',name:'مدير',perm:{pages:[],acts:[]}}),store:()=>({}),fdate:d=>d,NOWT:()=>'10:00'};
const fn=new Function(...Object.keys(ctx),mod+';return {journeyRows,smartAlerts,reorderRows,scanFind,waMsg,waPhone,helpAll,shiftSummary}');
const F=fn(...Object.values(ctx));
const s={patients:[{id:1,name:'أحمد',no:'100',phone:'01001234567'}],appts:[{id:1,patient:1,date:today,time:'08:00',status:'waiting'}],
 er:[],orders:[{id:2,patient:1,kind:'lab',status:'new',date:today}],rxs:[],invoices:[],admissions:[],beds:[],auths:[],
 items:[{id:5,name:'باراسيتامول',qty:2,reorder:10,max:50,priceHist:[{buy:20,supplier:3}]}],purInv:[],moves:[],cfg:{}};
const jr=F.journeyRows(s); ok('رحلة المريض: طلب المعمل ينقل المريض لمرحلة المعمل', jr.length===1&&jr[0].stage==='lab');
const al=F.smartAlerts(s); ok('تنبيه إعادة الطلب يظهر', al.some(a=>a.k==='stock'));
const rr=F.reorderRows(s); ok('إعادة طلب: كمية مقترحة وسعر تاريخي', rr.length===1&&rr[0].suggest===48&&rr[0].price===20);
ok('مسح برقم الملف يلاقي المريض', F.scanFind(s,'100').id===1);
ok('واتساب: رقم دولي ورسالة عربية', F.waPhone(s.patients[0])==='201001234567'&&F.waMsg(s,'reminder',s.patients[0],{date:'بكرة',time:'10'}).includes('أحمد'));
ok('مساعدة لكل الصفحات الجديدة', ['journey','alerts','wacenter','scan','shiftclose','reorder'].every(k=>F.helpAll()[k]));
console.log(pass+'/'+(pass+fail)); process.exit(fail?1:0);
