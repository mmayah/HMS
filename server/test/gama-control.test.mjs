/* 0.36.228: GAMA SOLUTIONS مركز تحكم كامل — كل الإعدادات في صفحة واحدة */
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const HERE=path.dirname(fileURLToPath(import.meta.url));
const app=fs.readFileSync(path.join(HERE,'..','..','docs','nahhas','app.js'),'utf8');
let pass=0,fail=0; const ok=(n,c)=>{c?(pass++,console.log('✔ '+n)):(fail++,console.log('✖ '+n))};
const dev=app.slice(app.indexOf('function VDevSet()'),app.indexOf('function VSettings(){'));
ok('GAMA تعرض كل أقسام الإعدادات بدون فلترة حساسة', dev.includes("html.split(/(?=<h3>)/)") && !dev.includes('isSensitiveTitle'));
for(const [id,label] of [['devices','الأجهزة واعتمادها'],['users','المستخدمون والصلاحيات'],['backup','النسخ الاحتياطي'],['bksched','جدول النسخ'],['update','التحديث والرجوع'],['autostart','التشغيل مع الويندوز'],['qr','عنوان السيرفر وQR'],['diag','التشخيص'],['mail','إعدادات الإيميل'],['hospital','بيانات المستشفى']])
  ok('قسم '+label+' في فهرس GAMA', app.includes("['"+id+"','") && dev.includes('gamaGo'));
ok('اعتماد الأجهزة بضغطة واحدة من GAMA', dev.includes("gamaGo(\\'devices\\')")||app.includes("['devices','🖥 الأجهزة واعتمادها','الأجهزة المتصلة والحد الأقصى']"));
ok('قسم الأجهزة نفسه موجود في الإعدادات المعروضة', app.includes('الأجهزة المتصلة والحد الأقصى') && app.includes('id=dev-box') && app.includes('اعتمد الجهاز'));
ok('معاينة أدوار + تدقيق + واتساب من GAMA', dev.includes('previewStart') && dev.includes("go(\\'audit\\')") && dev.includes("go(\\'wacenter\\')"));
ok('عنوان السيرفر وQR في GAMA', dev.includes('location.origin') && dev.includes('joinQR()'));
ok('جدول نسخ + مفتاح + كلمة سر مطور', dev.includes('bkSchedPanel()') && dev.includes('bkKeyPanel()') && dev.includes('devPassPanel()'));
ok('مدير المستشفى إعداداته زي ما هي', app.includes('function VSettings()') && app.includes('function VSettingsSection'));
console.log(pass+'/'+(pass+fail)); process.exit(fail?1:0);
