/* build.mjs — يبني نسخة السيرفر: بياخد البرنامج من docs/nahhas ويضيف طبقة السيرفر.
   التشغيل:  node build.mjs            (يبني public/)
             node build.mjs --zip      (يبني ويعمل ملف التوزيع في dist/)
   مصدر البرنامج واحد: docs/nahhas. الملفات المولّدة في public/ متولّدة، متعدلهاش بإيدك. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, '..', 'docs', 'nahhas');
const OUT = path.join(HERE, 'public');
const PKG = JSON.parse(fs.readFileSync(path.join(HERE, 'package.json'), 'utf8'));
const VER = PKG.version;

const die = m => { console.error('✖ ' + m); process.exit(1); };
const read = p => fs.readFileSync(p, 'utf8');

function once(src, from, to, label) {
  const i = src.indexOf(from);
  if (i < 0) die('الباتش مش لاقي مكانه: ' + label);
  if (src.indexOf(from, i + 1) >= 0) die('الباتش مكرر في البرنامج: ' + label);
  return src.slice(0, i) + to + src.slice(i + from.length);
}
function between(src, startMark, endMark, to, label) {
  const i = src.indexOf(startMark);
  if (i < 0) die('الباتش مش لاقي بدايته: ' + label);
  const j = src.indexOf(endMark, i);
  if (j < 0) die('الباتش مش لاقي نهايته: ' + label);
  return src.slice(0, i) + to + src.slice(j + endMark.length);
}

/* ---------- نسخ الملفات ---------- */
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
for (const f of ['style.css', 'fonts.css', 'manifest.json', 'sw.js']) fs.copyFileSync(path.join(SRC, f), path.join(OUT, f));
/* صفحات ثابتة بتخص نسخة السيرفر (كود الدخول بالـQR) */
for (const f of ['join.html', 'qrcode.js', 'portal.html']) { const src = path.join(HERE, 'public-src', f); if (fs.existsSync(src)) fs.copyFileSync(src, path.join(OUT, f)); }
fs.writeFileSync(path.join(OUT, 'version.json'), JSON.stringify({ ver: VER, at: new Date().toISOString() }), 'utf8');
for (const d of ['fonts', 'img', 'vendor', 'docs']) { const _p = path.join(SRC, d); if (fs.existsSync(_p)) fs.cpSync(_p, path.join(OUT, d), { recursive: true }); }
fs.copyFileSync(path.join(HERE, 'client', 'net.js'), path.join(OUT, 'net.js'));

/* ---------- 0.36.191: الموقع العام للمستشفى (نفس مصدر docs/nahhas-site) ---------- */
const SITEWEB = path.join(HERE, '..', 'docs', 'nahhas-site');
if (fs.existsSync(path.join(SITEWEB, 'index.html'))) {
  fs.cpSync(SITEWEB, path.join(OUT, 'site'), { recursive: true });
  console.log('✔ الموقع العام اتنسخ لـ public/site');
} else {
  console.log('! مجلد الموقع docs/nahhas-site مش موجود — اتخطى');
}

/* ---------- app.js ---------- */
let app = read(path.join(SRC, 'app.js'));

app = once(app,
  "function store(){let s;try{s=JSON.parse(localStorage.getItem(KEY))}catch(e){}\n if(!s||typeof s!=='object'){s=emptyState();localStorage.setItem(KEY,JSON.stringify(s))}",
  "function store(){let s=NH.state();\n if(!s||typeof s!=='object'){s=emptyState();NH.init(s)}",
  'store');

app = once(app,
  "const save0=s=>{const out=_prepSave(s);localStorage.setItem(KEY,JSON.stringify(out));localStorage.setItem(KEY+'.mt',String(Date.now()));localStorage.setItem(KEY+'.dirty','1');if(window.cloudPush)cloudPush()};",
  "const save0=s=>{const out=_prepSave(s);NH.save(out)};",
  'save');

app = once(app,
  "function uiGet(){let s;try{s=JSON.parse(localStorage.getItem(KEY))}catch(e){}",
  "function uiGet(){let s=NH.state();",
  'uiGet');

app = once(app,
  "const usersStore=()=>{let x;try{x=JSON.parse(localStorage.getItem(UKEY))}catch(e){}\n if(!x||!Array.isArray(x.users))x={ver:1,users:[]};",
  "const usersStore=()=>{let x=NH.users();\n if(!x||!Array.isArray(x.users))x={ver:1,users:[]};",
  'usersStore');

app = once(app, "const saveUsers=x=>{try{if(typeof previewRole==='function'&&previewRole()){previewBlockToast();return}}catch(e){}localStorage.setItem(UKEY,JSON.stringify(x))};", "const saveUsers=x=>{try{if(typeof previewRole==='function'&&previewRole()){previewBlockToast();return}}catch(e){}return NH.saveUsers(x)};", 'saveUsers');
app = once(app, "const session=()=>{try{return JSON.parse(localStorage.getItem(SKEY))}catch(e){return null}};", "const session=()=>NH.session();", 'session');
app = once(app, "const setSession=u=>{const n=Date.now();localStorage.setItem(SKEY,JSON.stringify({u,t:n,last:n}))};", "const setSession=u=>NH.setSession(u);", 'setSession');
/* HMS: مفتاح جلسة واحد بين الواجهة والجسر (انتهاء الخمول بيشتغل على نفس المفتاح) */
app = once(app, "SKEY='hms.session'", "SKEY='nahhas.session'", 'session-key');
app = once(app, "const clearSession=()=>localStorage.removeItem(SKEY);", "const clearSession=()=>NH.clearSession();", 'clearSession');

app = once(app,
  "async function verifyPass(pass,acc){try{return (await pbk(pass,acc.salt))===acc.hash}catch(e){return false}}",
  "async function verifyPass(pass,acc){return await NH.verify(pass,acc)}",
  'verifyPass');

/* الدخول: التحقق على السيرفر */
app = between(app,
  "  const us=usersStore(),acc=us.users.find(x=>x.u.toLowerCase()===un.toLowerCase());",
  "setSession(acc.u);route='today';render()}}",
  "  const r=await NH.login(un,pw);\n  if(!r.ok)return renderLogin(r.msg);\n  setSession(r.u);route='today';render()}}",
  'login');

/* أول مرة: بعد إنشاء المدير، بندخل بيه على السيرفر */
app = once(app,
  "   setSession(un);route='today';render();toast('تم حساب المدير')",
  "   const lr=await NH.login(un,p1);if(!lr.ok)return renderSetup(lr.msg||'اتعمل الحساب بس الدخول فشل — جرّب تسجل دخول',false,keep2);setSession(lr.u);route='today';render();toast('تم حساب المدير')",
  'setup-submit');

app = once(app, "بياناتك بتتحفظ على الجهاز.", "بياناتك بتتحفظ على السيرفر — لا توجد نسخة على الأجهزة.", 'setup-hint');
/* 0.36.220: رابط «اعمل حساب المدير» يظهر بس لو السيرفر أكد صفر مستخدمين */
app = once(app,
  "  +'<p class=hint>أول مرة على الجهاز ده؟ <a href=\"#\" onclick=\"renderSetup();return false\"><b>اعمل حساب المدير</b></a></p>'",
  "  +(NH.needSetup()?'<p class=hint>أول مرة على الجهاز ده؟ <a href=\"#\" onclick=\"renderSetup();return false\"><b>اعمل حساب المدير</b></a></p>':'')",
  'setup-link');

app = once(app,
  "function bootAuth(){const us=usersStore();if(!us.users.length)return renderSetup();",
  "function bootAuth(){if(NH.needSetup())return renderSetup();",
  'bootAuth');

/* أرقام السجلات: كل جهاز ليه مدى أرقام مستقل، فمفيش تصادم بين الأجهزة */
app = between(app,
  "function nid(s,k){",
  " v++;if(!s._id)s._id={};s._id[k]=v;return v}",
  "function nid(s,k){if(!s._id)s._id={};\n const slot=NH.slot()||1,lo=slot*1000000,key='d'+slot+'_'+k;\n let v=+(s._id[key])||0;if(!v)v=lo;\n for(const it of (s[k]||[])){const x=+it.id;if(x>v&&x<lo+1000000)v=x}\n v++;s._id[key]=v;return v}",
  'nid');

/* النسخة الاحتياطية: من وإلى السيرفر — التشفير على المتصفح بمفتاح الجهاز */
app = between(app,
  "window.backupNow=async()=>{",
  "toast('اتنزلت نسخة مشفّرة: '+name);render()};",
  "window.backupNow=async()=>{\n /* 0.36.107: النسخة بتتشفّر على السيرفر بمفتاحه — مفيش باسورد على المستخدم ومفيش ملف مفتوح */\n if(!(window.NH&&NH.backupFile))return warn('النسخة الاحتياطية بتيجي من السيرفر في النسخة دي','النسخة');\n try{\n  const r=await NH.backupFile();\n  bkSave(r.blob,r.name);\n  localStorage.setItem(BKAT,String(Date.now()));\n  toast('اتنزلت نسخة مشفّرة: '+r.name);render();\n }catch(e){warn((e&&e.message)||'مش عارف أنزّل النسخة','النسخة الاحتياطية')}};",
  'backupNow');

app = between(app,
  "window.backupRestore=async ev=>{",
  "try{setTimeout(()=>{try{location.reload()}catch(e){}},1500)}catch(e){}};",
  "window.backupRestore=async ev=>{\n const f=ev.target&&ev.target.files&&ev.target.files[0];if(!f)return;\n const clear=()=>{try{ev.target.value=''}catch(e){}};\n /* 0.36.107: ملف النسخة بيوصل مشفر للسيرفر، والسيرفر بيفكه بمفتاحه — من غير باسورد */\n if(window.NH&&NH.restoreUpload){\n  let buf=null;try{buf=await f.arrayBuffer()}catch(e){}\n  if(!buf){clear();return warn('مش عارف أقرأ الملف','النسخة')}\n  const go2=async key=>{try{const r=await NH.restoreUpload(buf,key);clear();toast('تم الاسترجاع — نسخة البيانات '+(r.version||''));setTimeout(()=>{try{location.reload()}catch(e){}},1200);return true}catch(e){if(e.needKey&&!key){const ok=await ask('النسخة دي مشفرة ومفتاح السيرفر مش بيفتحها (يعني جاية من جهاز أو تنصيب تاني).\\n\\nعندك مفتاح استرجاع؟','فتح النسخة','عندي مفتاح');if(!ok){clear();return true}const k=await prompt2('الصق مفتاح الاسترجاع (اللي اتحفظ في صفحة GAMA)','');if(k===null){clear();return true}return await go2(String(k).trim())}clear();warn((e&&e.message)||'الاسترجاع ماحصلش','النسخة');return true}};\n  return await go2('');\n }\n let p=null;try{p=JSON.parse(await f.text())}catch(e){}\n if(!p||typeof p!=='object'){clear();return warn('الملف ده مش نسخة من البرنامج','النسخة')}\n if(p.enc==='AES-GCM'){const u=await bkUnseal(p);if(!u){clear();return}p=u}\n else{const okp=await ask('النسخة دي غير مشفّرة — أي حد يلاقي الملف يقدر يقرا بيانات المرضى. هرجعها زي ما هي، وبعد كده اعمل نسخة مشفّرة.','نسخة غير محمية','كمّل');if(!okp){clear();return}}\n if(!p.data||!Array.isArray(p.data.patients)){clear();return warn('الملف ده مش نسخة من البرنامج','النسخة')}\n const d=p.data,cnt=(d.patients||[]).length+' مريض · '+(d.invoices||[]).length+' فاتورة · '+(d.items||[]).length+' صنف · '+(d.moves||[]).length+' حركة مخزن';\n const sz=(f.size>=1048576?Math.round(f.size/1048576*10)/10+' م.ب':Math.round(f.size/1024)+' ك.ب');\n const when=(p.at?new Date(p.at).toLocaleString('ar-EG'):'—');\n const ok=await ask('النسخة: '+String(p.ver||'؟')+'\\nتاريخ النسخة: '+when+'\\nحجم الملف: '+sz+'\\nالمحتوى: '+cnt+'\\n\\nكل البيانات اللي على السيرفر دلوقتي هتتبدل بالنسخة دي. تأكد إنك متأكد.','استرجاع نسخة؟','أيوه، استرجع');\n clear();\n if(!ok)return;\n const _pre=bkPreSnapshot();\n if(!_pre.ok)return warn('مش قادر أعمل نسخة أمان قبل الاسترجاع — بياناتك الحالية زي ما هي. جرّب تفضّي مساحة على الجهاز.','النسخة الأمان');\n const rr=await NH.restore(p);\n if(!rr.ok)return warn(rr.msg||'مش عارف أرجّع النسخة','النسخة');\n warn('تم الاسترجاع بنجاح ✅<br><br><b>سجّل الدخول تاني بكلمة السر</b> — الجلسة بتتقفل بعد الاسترجاع لحماية البيانات.','تم الاسترجاع');\n try{setTimeout(()=>{try{location.reload()}catch(e){}},1500)}catch(e){}};",
  'backupRestore');

/* التشغيل: بانتظار السيرفر قبل أي حاجة */
app = once(app, "applyUI();bootAuth();", "NH.boot();", 'boot');

if (!/const APP_VER='[0-9.]+';/.test(app)) die('مش لاقي APP_VER في app.js');
app = app.replace(/const APP_VER='[0-9.]+';/, "const APP_VER='" + VER + "';");

fs.writeFileSync(path.join(OUT, 'app.js'), app, 'utf8');

/* ---------- index.html ---------- */
let html = read(path.join(SRC, 'index.html'));
const before = html;
html = html.replace(/<script src="app(?:\.[0-9.]+)?\.js(?:\?v=[^"]*)?"><\/script><script type="module" src="cloud\.js(?:\?v=[^"]*)?"><\/script>/,
  '<script src="net.js?v=' + VER + '"></script><script src="app.js?v=' + VER + '"></script>');
html = html.replace(/style(?:\.[0-9.]+)?\.css(?:\?v=[0-9.]+)?/g, 'style.css?v=' + VER);
if (html === before) die('مش لاقي سكربتات index.html');
html = html.replace(/\?v=[0-9.]+/g, '?v=' + VER);
/* 0.36.172: نسخة المستشفى من غير أي بيانات تجريبية — الملفات بتتشال من الحزمة خالص (حمل أقل ١ ميجا) */
html = html.replace(/<script src="demo-data\.js[^"]*"><\/script>/g, '');
html = html.replace(/<script src="demo-seed\.js[^"]*"><\/script>/g, '');
fs.writeFileSync(path.join(OUT, 'index.html'), html, 'utf8');
for (const f of ['demo-data.js', 'demo-seed.js']) { try { fs.rmSync(path.join(OUT, f), { force: true }); } catch (e) {} }
/* ---------- فحص ---------- */
const checks = [
  ['app.js فيه NH.save', fs.readFileSync(path.join(OUT, 'app.js'), 'utf8').includes('const save0=s=>{const out=_prepSave(s);NH.save(out)};')],
  ['app.js فيه NH.boot', fs.readFileSync(path.join(OUT, 'app.js'), 'utf8').includes('\nNH.boot();')],
  ['index.html فيه net.js', fs.readFileSync(path.join(OUT, 'index.html'), 'utf8').includes('net.js?v=')],
  ['index.html لا توجد cloud.js', !fs.readFileSync(path.join(OUT, 'index.html'), 'utf8').includes('cloud.js')],
  ['index.html لا توجد بيانات ديمو', !/demo-(data|seed)\.js/.test(fs.readFileSync(path.join(OUT, 'index.html'), 'utf8'))],
  ['app.js جلسة موحدة مع الجسر', fs.readFileSync(path.join(OUT, 'app.js'), 'utf8').includes("SKEY='nahhas.session'")],
  ['لا توجد localStorage للبيانات في app.js', !fs.readFileSync(path.join(OUT, 'app.js'), 'utf8').includes("localStorage.getItem(KEY)")],
  ['product.json موجود', fs.existsSync(path.join(HERE, 'product.json'))],
  ['product.json بيقول إن المنتج مستشفى', JSON.parse(fs.readFileSync(path.join(HERE, 'product.json'), 'utf8')).tagPrefix === 'nahhas-server-'],
  ['service.js موجود (server.js بيعمله require)', fs.existsSync(path.join(HERE, 'service.js'))],
  ["كل ملفات require الذي في server.js موجودة", (function () { const src = fs.readFileSync(path.join(HERE, 'server.js'), 'utf8'); const m = src.match(/require\(['"]\.\/([^'"]+)['"]\)/g) || []; return m.every(x => { const n = x.replace(/.*\.\//, '').replace(/['"]\)$/, ''); return fs.existsSync(path.join(HERE, n)) || fs.existsSync(path.join(HERE, n + '.js')); }); })()]
];
let bad = 0;
for (const [n, ok] of checks) { console.log((ok ? '✔ ' : '✖ ') + n); if (!ok) bad++; }
if (bad) die('الفحص فشل');

/* ---------- التوزيع ---------- */
if (process.argv.includes('--zip')) {
  const full = process.argv.includes('--full');
  const dist = path.join(HERE, 'dist');
  const stage = path.join(dist, 'El-Nahas-Server');
  fs.rmSync(dist, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });
  for (const f of ['server.js', 'cloud.js', 'dpapi.js', 'mail.js', 'bk.js', 'bkkey.js', 'site-public.js', 'updater.js', 'selfupdate.js', 'apply-update.js', 'rollback.js', 'rollback-now.js', 'product.json', 'service.js', 'setup.js', 'wintask.js', 'package.json', 'start.cmd', 'stop.cmd', 'restart.cmd', 'enable-autostart.cmd', 'run-hidden.vbs', 'install-autostart.js', 'diagnose.cmd', 'network-setup.cmd', 'check.cmd', 'rollback.cmd', 'create-dev-account.cmd', 'gen-cert.js', 'README-AR.txt', 'TEST-3-DEVICES-AR.txt', 'دليل-التشغيل-الحقيقي.md']) {
    if (!fs.existsSync(path.join(HERE, f))) continue;
    let t = fs.readFileSync(path.join(HERE, f), 'utf8').replace(/\r\n/g, '\n');
    if (f.endsWith('.cmd')) t = t.replace(/\n/g, '\r\n');          // ويندوز بيحب CRLF في الدوس
    else if (f.endsWith('.txt')) t = '\ufeff' + t.replace(/\n/g, '\r\n');   // BOM لأجل Notepad يقرا العربي صح
    else t = t.replace(/\n/g, '\r\n');
    fs.writeFileSync(path.join(stage, f), t, 'utf8');
  }
  fs.cpSync(OUT, path.join(stage, 'public'), { recursive: true });
  /* 0.36.188q: دليلين المستشفى (PDF) جنب البرنامج زي المثبّت */
  if (fs.existsSync(path.join(HERE, 'docs'))) fs.cpSync(path.join(HERE, 'docs'), path.join(stage, 'docs'), { recursive: true });
  // الكود المصدري: لأجل أي تعديل جاي يتبني من جديد
  fs.mkdirSync(path.join(stage, 'source'), { recursive: true });
  fs.copyFileSync(path.join(HERE, 'build.mjs'), path.join(stage, 'source', 'build.mjs'));
  fs.copyFileSync(path.join(HERE, 'server.js'), path.join(stage, 'source', 'server.js'));
  fs.copyFileSync(path.join(HERE, 'bk.js'), path.join(stage, 'source', 'bk.js'));
  fs.cpSync(path.join(HERE, 'client'), path.join(stage, 'source', 'client'), { recursive: true });
  if (full) {
    // المحرك مضغوط (node.7z) ومعاه أداة فكّه (7zr.exe) — بهذه الطريقة الباكدج بيبقى أصغر من 25 ميجا
    const node7z = path.join(HERE, 'node.7z');
    const z7r = path.join(HERE, '7zr.exe');
    if (!fs.existsSync(node7z) || !fs.existsSync(z7r)) die('النسخة الكاملة محتاجة node.7z و 7zr.exe جنب build.mjs');
    fs.copyFileSync(node7z, path.join(stage, 'node.7z'));
    fs.copyFileSync(z7r, path.join(stage, '7zr.exe'));
  }
  const zipName = 'El-Nahas-Server-' + VER + (full ? '-full' : '') + '.zip';
  /* 0.36.98: ملف تحديث صغير للكود بس — من غير المحرك (node.7z) وأداة فكّه والمصدر.
     الـupdater بيجرّبه الأول لما يكون المحرك موجود عند المستخدم، فالتحديث بيبقى ~2 ميجا بدل 23. */
  try {
    execFileSync('zip', ['-r', '-q', path.join(dist, zipName), 'El-Nahas-Server'], { cwd: dist });
    const sz = (fs.statSync(path.join(dist, zipName)).size / 1048576).toFixed(2);
    console.log('✔ ' + path.join(dist, zipName) + '  (' + sz + ' MB)');
    try {
      const appDir = path.join(dist, 'app-only');
      fs.rmSync(appDir, { recursive: true, force: true });
      fs.mkdirSync(appDir, { recursive: true });
      fs.cpSync(stage, path.join(appDir, 'El-Nahas-Server'), {
        recursive: true,
        filter: (src) => !/[\\/]node\.7z$/.test(src) && !/[\\/]7zr\.exe$/.test(src) && !/[\\/]source([\\/]|$)/.test(src)
      });
      const appZip = 'El-Nahas-Server-' + VER + '-app.zip';
      execFileSync('zip', ['-r', '-q', path.join(dist, appZip), 'El-Nahas-Server'], { cwd: appDir });
      const asz = (fs.statSync(path.join(dist, appZip)).size / 1048576).toFixed(2);
      console.log('✔ ' + path.join(dist, appZip) + '  (' + asz + ' MB)');
      /* 0.36.109: فحص إجباري — أي ملف كود في النسخة الكاملة لازم يكون في ملف التحديث الصغير، وإلا البناء يفشل */
      {
        const chk = path.join(dist, '.chk-app');
        fs.rmSync(chk, { recursive: true, force: true });
        fs.mkdirSync(chk, { recursive: true });
        execFileSync('unzip', ['-q', path.join(dist, appZip), '-d', chk]);
        const listAll = (root, base) => {
          const out = [];
          const walk = (d, rel) => {
            for (const e of fs.readdirSync(d, { withFileTypes: true })) {
              const r = rel ? rel + '/' + e.name : e.name;
              if (e.isDirectory()) walk(path.join(d, e.name), r); else out.push(r);
            }
          };
          walk(root, base || '');
          return out;
        };
        const fullFiles = listAll(stage).filter(f => !/^node\.7z$/.test(f) && !/^7zr\.exe$/.test(f) && !/^source\//.test(f));
        const appFiles = new Set(listAll(path.join(chk, 'El-Nahas-Server')));
        const missing = fullFiles.filter(f => !appFiles.has(f));
        fs.rmSync(chk, { recursive: true, force: true });
        if (missing.length) die('ملف التحديث الصغير ناقص ملفات: ' + missing.join(', ') + ' — البناء اتوقف');
        console.log('✔ فحص ملف التحديث الصغير: ' + appFiles.size + ' ملف، مفيش ناقص');
      }
      fs.rmSync(appDir, { recursive: true, force: true });
    } catch (e) { console.log('ℹ ملف التحديث الصغير مش اتعمل: ' + e.message); }
  } catch (e) {
    console.log('ℹ لا توجد zip هنا — ارفع الفولدر ' + stage);
  }
}
/* 0.36.43: فحص آلي — أي شاشة أو دالة اتكتبت ومحدش بينادي عليها بتفشل البناء */
try{
  const src = fs.readFileSync(path.join(SRC, 'app.js'), 'utf8');
  const countOf = (n) => (src.match(new RegExp('\\b' + n + '\\b', 'g')) || []).length;
  const defs = new Set([...src.matchAll(/\nfunction ([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)].map(m => m[1]));
  const screens = [...defs].filter(n => /^V[A-Z]/.test(n));
  const deadScreens = screens.filter(n => countOf(n) <= 1);
  const deadFns = [...defs].filter(n => !/^V[A-Z]/.test(n) && countOf(n) <= 1);
  if (deadScreens.length) {
    console.log('✖ شاشات ميتة (مفيش أي نداء عليها): ' + deadScreens.join(' · '));
    process.exit(1);
  }
  if (deadFns.length) console.log('ℹ دوال غير مستخدمة (تنبيه مش خطأ): ' + deadFns.join(' · '));
  console.log('✔ فحص الموت: ' + screens.length + ' شاشة كلها مربوطة، مفيش شاشة يتيمة');
} catch (e) { console.log('ℹ تعذر فحص الكود: ' + (e && e.message || e)); }
console.log('✔ اتبنت نسخة السيرفر ' + VER + ' في ' + OUT);
/* 0.199: الديمو بيتولّد من نسخة المنتج أوتوماتيك — مش نسخ يدوي */
try {
  const demo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'build-demo.mjs');
  if (fs.existsSync(demo)) execFileSync(process.execPath, [demo], { stdio: 'inherit' });
} catch (e) { console.log('ℹ تعذر توليد الديمو: ' + (e && e.message || e)); }
