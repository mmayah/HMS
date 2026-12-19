import fs from 'node:fs';
import assert from 'node:assert';
const app = fs.readFileSync(new URL('../../docs/nahhas/app.js', import.meta.url), 'utf8');
const srv = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8');
const seed = fs.readFileSync(new URL('../../docs/nahhas/demo-seed.js', import.meta.url), 'utf8');
let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };

/* الوحدات: الجديدة مقفولة افتراضيًا، المدمجة في صفحات موجودة من غير تكرار */
ok('bloodbank off default', /bloodbank: \{[^}]*pages: \['bloodbank'\], off: true/.test(app));
ok('cssd off default', /cssd:\s+\{[^}]*pages: \['cssd'\], off: true/.test(app));
ok('transport = ambulance page off default', /transport: \{[^}]*pages: \['ambulance'\], off: true/.test(app));
ok('safety = quality/infection/incidents single module', /safety:\s+\{[^}]*pages: \['quality','infection','incidents'\] \}/.test(app));
ok('deviceqr = maintenance/calibration single module', /deviceqr:\s+\{[^}]*pages: \['maintenance','calibration'\] \}/.test(app));
ok('no duplicate safety/transport/deviceqr pages', !/\['safety','/.test(app) && !/route==='safety'/.test(app)
  && !/route==='transport'/.test(app) && !/route==='deviceqr'/.test(app));
ok('core always on', /core:\s+\{[^}]*always: true/.test(app));
ok('canPage module gate before admin bypass', app.indexOf("p!=='mods'&&p!=='settings'") > 0
  && app.indexOf("p!=='mods'&&p!=='settings'") < app.indexOf("u.role==='admin'||u.role==='dev'||u.role==='manager')return true"));
ok('help hides disabled modules', app.includes("modPageOn(k))delete out[k]"));
ok('mods help + blood/cssd help', app.includes("bloodbank:{t:'بنك الدم'") && app.includes("cssd:{t:'التعقيم المركزي")
  && app.includes("mods:{t:'إدارة الوحدات"));
ok('canMods gama/manager only', app.includes("u.role === 'dev' || u.role === 'admin' || u.role === 'manager'"));
ok('modSet guard + audit', app.includes('window.modSet = async') && app.includes('if (!canMods())') && app.includes("AUD('edit', 'وحدة اختيارية'"));

/* منطق الأقسام */
const sec = app.slice(app.indexOf('/* ===== 0.36.230'), app.indexOf('const GUIDES='));
const ctx = {};
const fn = new Function('ctx', `
  let S={bloodUnits:[{id:1,no:'B1',group:'A+',comp:'دم كامل',expiry:'2026-12-25',status:'متاح'},
    {id:2,no:'B2',group:'O-',comp:'دم كامل',expiry:'2026-12-01',status:'متاح'}],
    bloodIssues:[],cssdCycles:[{id:1,code:'C1',stage:'استلام',log:[]}],
    transportReqs:[{id:1,status:'جديد'}],safetyEvents:[],incidents:[{}],infection:[{},{}],
    admissions:[{id:1},{id:2}],patients:[{id:7,name:'مريض',blood:'O+'}],assets:[{id:3,code:'DEV1',name:'مونيتور'}],
    maintOrders:[],maintenance:[],calibration:[]};
  ctx.store=()=>S; ctx.TODAY=()=>'2026-12-19'; ctx.NOWT=()=>'12:00';
  ctx.curUser=()=>({name:'أ. هدى'}); ctx.canAct=()=>true; ctx.noPerm=()=>{};
  ctx.warn=(m)=>{ctx.warned=m}; ctx.toast=()=>{}; ctx.save=()=>{}; ctx.render=()=>{};
  ctx.AUD=(a,b,id,d)=>{ctx.audit=ctx.audit||[];ctx.audit.push(a+':'+b+':'+d)};
  ctx.nid=(s,c)=>Math.max(0,...(s[c]||[]).map(x=>+x.id||0))+1;
  ctx.pat=(s,id)=>(s.patients||[]).find(p=>+p.id===+id);
  ctx.esc=x=>String(x??''); ctx.num=x=>x; ctx.fdate=x=>x; ctx.actorLine=()=>'';
  ctx.dayDiff=(a,b)=>Math.round((new Date(a)-new Date(b))/86400000);
  ctx.prompt2=async()=>'سبب'; ctx.go=()=>{};
  const window={}; ctx.window=window;
  const store=ctx.store,TODAY=ctx.TODAY,NOWT=ctx.NOWT,curUser=ctx.curUser,canAct=ctx.canAct,
   noPerm=ctx.noPerm,warn=ctx.warn,toast=ctx.toast,save=ctx.save,render=ctx.render,AUD=ctx.AUD,
   nid=ctx.nid,pat=ctx.pat,esc=ctx.esc,num=ctx.num,fdate=ctx.fdate,actorLine=ctx.actorLine,
   dayDiff=ctx.dayDiff,prompt2=ctx.prompt2,go=ctx.go;
  ${sec.replace(/window\./g, 'window.')}
  ctx.S=S; ctx.window=window;
  ctx.bloodCompat=bloodCompat; ctx.VBlood=VBlood; ctx.VCssd=VCssd;
  ctx.safetyPanel=safetyPanel; ctx.transportPanel=transportPanel; ctx.deviceQrPanel=deviceQrPanel;
`);
fn(ctx);
ok('compat A+ -> O+ blocked', ctx.bloodCompat('A+', 'O+') === false);
ok('compat O- -> AB+ ok', ctx.bloodCompat('O-', 'AB+') === true);
const form = obj => ({ preventDefault() {}, target: obj });
globalThis.FormData = class { constructor(o) { this.o = o; } get(k) { return this.o[k]; } };
/* FormData من object: bloodAdd يستخدم new FormData(e.target) ثم Object.fromEntries */
class FD { constructor(o) { this.o = o; } get(k) { return this.o[k]; } [Symbol.iterator]() { return Object.entries(this.o)[Symbol.iterator](); } }
globalThis.FormData = FD;
ctx.window.bloodIssue(form({ unit: 1, patient: 7, surgery: 'قيصرية' }));
ok('incompatible issue blocked', ctx.S.bloodUnits[0].status === 'متاح' && /مش متوافقة/.test(ctx.warned || ''));
ctx.S.bloodUnits[0].group = 'O-';
ctx.window.bloodIssue(form({ unit: 1, patient: 7, surgery: 'قيصرية' }));
ok('compatible issue + linked patient/surgery + attribution', ctx.S.bloodUnits[0].status === 'اتصرف'
  && ctx.S.bloodIssues[0].patient === 7 && ctx.S.bloodIssues[0].surgery === 'قيصرية'
  && ctx.S.bloodIssues[0].by === 'أ. هدى');
ctx.window.bloodIssue(form({ unit: 2, patient: 7, surgery: '' }));
ok('expired unit blocked', ctx.S.bloodUnits[1].status === 'متاح');
ctx.window.cssdAdvance(1);
ok('cssd stage advance + log attribution', ctx.S.cssdCycles[0].stage === 'غسيل وتطهير'
  && ctx.S.cssdCycles[0].log.slice(-1)[0].by === 'أ. هدى');
ctx.window.transportAdvance(1);
ok('transport status advance', ctx.S.transportReqs[0].status === 'اتعينت عربية');
ctx.window.safetyAdd(form({ kind: 'عدوى مكتسبة', dept: 'العناية', patient: 0, desc: 'حالة', severity: 'متوسطة' }));
ok('safety event CRUD + attribution', ctx.S.safetyEvents.length === 1 && ctx.S.safetyEvents[0].by === 'أ. هدى');
ok('safety panel indicators', ctx.safetyPanel(ctx.S).includes('عدوى لكل 100 تنويم'));
ok('blood view renders', ctx.VBlood().includes('بنك الدم'));
ok('cssd view renders', ctx.VCssd().includes('التعقيم المركزي'));
ok('transport panel in ambulance', ctx.transportPanel(ctx.S).includes('طلبات الإسعاف والنقل'));
ctx.window.deviceQrScan(form({ code: 'DEV1' }));
ok('device QR opens asset record', ctx.deviceQrPanel(ctx.S).includes('مونيتور'));
await ctx.window.deviceQrTicket(3);
ok('device QR ticket created', ctx.S.maintOrders.length === 1 && ctx.S.maintOrders[0].status === 'open');
ok('audit written', (ctx.audit || []).length >= 4);

/* السيرفر */
ok('server coll pages', ['bloodUnits', 'bloodIssues', 'cssdCycles', 'transportReqs', 'safetyEvents']
  .every(c => new RegExp(c + ': \\[').test(srv)));
ok('server off-default set', /MOD_OFF_DEFAULT = new Set\(\['bloodbank','cssd','transport'/.test(srv));
ok('server offColls excludes unenabled', /MOD_OFF_DEFAULT\.has\(k\) \? v !== 1/.test(srv));
ok('server mod colls preserve on disable (filter only)', srv.includes("bloodbank: ['bloodUnits','bloodIssues']")
  && srv.includes("transport: ['ambulance','transportReqs']"));
/* محاكاة offColls */
const offFn = srv.slice(srv.indexOf('const MOD_COLLS'), srv.indexOf('const EMP_SECRET'));
const offCtx = {};
new Function('ctx', offFn + ';ctx.offColls=offColls;')(offCtx);
ok('default: blood/cssd/transport data withheld', ['bloodUnits', 'cssdCycles', 'transportReqs', 'ambulance']
  .every(c => offCtx.offColls(null).has(c)));
ok('default: quality/maintenance data flows', !offCtx.offColls(null).has('quality')
  && !offCtx.offColls(null).has('maintenance'));
ok('enabled: data returns', !offCtx.offColls({ bloodbank: 1, cssd: 1, transport: 1 }).has('bloodUnits'));
ok('disabled again: withheld, not deleted', offCtx.offColls({ bloodbank: 0 }).has('bloodUnits'));
ok('demo seed enables + examples', seed.includes("['bloodbank','cssd','transport']") && seed.includes('BB-101')
  && seed.includes('CSSD-01') && seed.includes('_seedDepts(D.state)'));
ok('version 230', app.includes("APP_VER='0.36.230'"));

console.log(`modules-230: ${pass} pass, ${fail} fail`);
assert.equal(fail, 0);
