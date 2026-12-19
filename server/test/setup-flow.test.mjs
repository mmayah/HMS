#!/usr/bin/env node
/* 0.36.220: أول مرة — إنشاء حساب المدير ما يبقاش صامت أبدًا.
   السبب الأصلي: renderSetup(msg) كانت بتستخدم متغير ok غير معرّف، فأي رسالة
   تحقق (كلمة سر 6 حروف) كانت بتوقع الشاشة بـReferenceError من غير أي رد فعل. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', '..');
let pass = 0, fail = 0;
const ok = (n, c, x) => { if (c) { pass++; console.log('✔ ' + n); } else { fail++; console.log('✖ ' + n + (x ? ' — ' + x : '')); } };

const app = fs.readFileSync(path.join(ROOT, 'docs/nahhas/app.js'), 'utf8');
const pub = fs.readFileSync(path.join(ROOT, 'server/public/app.js'), 'utf8');
const net = fs.readFileSync(path.join(ROOT, 'server/client/net.js'), 'utf8');

ok('renderSetup بتاخد msg,ok,keep (مفيش ok غير معرّف)', /function renderSetup\(msg,ok,keep\)\{/.test(app) && /function renderSetup\(msg,ok,keep\)\{/.test(pub));
ok('رسالة كلمة السر القصيرة واضحة وبعدد الحروف', app.includes("كلمة السر 8 حروف/أرقام على الأقل — اللي كتبتها"));
ok('قواعد اسم المستخدم ظاهرة', app.includes('اسم المستخدم إنجليزي بس'));
ok('الزرار بيقفل وبيقول بيتحمل أثناء الإنشاء', app.includes("btn.textContent='بيتعمل الحساب…'"));
ok('أخطاء الإنشاء بتتعرض مش بتضيع', app.includes("تعذّر إنشاء الحساب: "));
ok('شاشة أول مرة في السيرفر بس لو صفر مستخدمين', app.includes("NH.needSetup()") && app.includes('فيه حسابات موجودة على السيرفر'));
ok('رابط اعمل حساب المدير مخفي لو فيه حسابات (نسخة السيرفر)', pub.includes("NH.needSetup()?'<p class=hint>أول مرة"));
ok('حفظ المستخدمين بيرجع نتيجة ويستنى قبل الدخول', net.includes('return { ok: false, msg: msg }') && pub.includes('const sv=await saveUsers(us)') && pub.includes('await NH.login(un,p1)'));
ok('فشل الدخول بعد الإنشاء بيظهر برسالة', pub.includes('اتعمل الحساب بس الدخول فشل'));

/* ---- سيرفر حي: قاعدة فاضية ثم فيها مدير ---- */
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-setup-'));
const PORT = 18500 + Math.floor(Math.random() * 400);
const BASE = 'http://127.0.0.1:' + PORT;
const pbk = (pw, salt) => crypto.pbkdf2Sync(pw, salt, 150000, 32, 'sha256').toString('hex');
async function req(method, p, body, headers) {
  const r = await fetch(BASE + p, { method, headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}), body: body === undefined ? undefined : JSON.stringify(body) });
  let j = null; try { j = await r.json(); } catch (_) {}
  return { status: r.status, j };
}
const child = spawn(process.execPath, [path.join(HERE, '..', 'server.js'), '--no-open', '--port=' + PORT],
  { env: Object.assign({}, process.env, { NH_DATA_DIR: DATA, NH_HOST: '127.0.0.1', PORT: String(PORT) }), stdio: ['ignore', 'pipe', 'pipe'] });
try {
  let hello = null;
  for (let i = 0; i < 60 && !hello; i++) {
    try { const r = await req('GET', '/api/hello'); if (r.j && r.j.app) hello = r.j; } catch (_) {}
    if (!hello) await new Promise(r => setTimeout(r, 250));
  }
  ok('قاعدة فاضية: hello بيقول setup=true وusers=0', hello && hello.setup === true && hello.users === 0, JSON.stringify(hello));
  const salt = crypto.randomBytes(16).toString('hex');
  const mgr = { u: 'moh', name: 'moh', role: 'admin', salt, hash: pbk('Pass1234', salt), disabled: false, perm: { pages: [], acts: [] }, created: Date.now() };
  const created = await req('POST', '/api/users', { users: [mgr] });
  ok('إنشاء أول مدير من جهاز السيرفر نجح', created.status === 200 && created.j && created.j.ok !== false, JSON.stringify(created));
  const hello2 = (await req('GET', '/api/hello')).j;
  ok('بعد الإنشاء: setup=false وusers=1 (شاشة دخول مش أول مرة)', hello2.setup === false && hello2.users === 1, JSON.stringify(hello2));
  const fp = 'fp-setup-' + 'a'.repeat(40);
  const login = await req('POST', '/api/login', { u: 'moh', p: 'Pass1234', dev: fp, devName: 'test', agent: 'test' });
  ok('المدير الجديد يقدر يدخل', login.status === 200 && login.j && !!login.j.token, JSON.stringify(login.j && { ok: login.j.ok, error: login.j.error }));
  /* خروج ثم دخول تاني بنفس البيانات — سيناريو محمد بالظبط */
  const tok = login.j.token;
  await req('POST', '/api/logout', {}, { Authorization: 'Bearer ' + tok, 'x-nh-dev': fp });
  const login2 = await req('POST', '/api/login', { u: 'MOH', p: 'Pass1234', dev: fp, devName: 'test', agent: 'test' });
  ok('بعد الخروج: دخول تاني بنفس البيانات (وحالة حروف مختلفة) شغال', login2.status === 200 && login2.j && !!login2.j.token, JSON.stringify(login2.j && { ok: login2.j.ok, msg: login2.j.msg }));
  const bad = await req('POST', '/api/login', { u: 'moh', p: 'wrong-pass', dev: fp, devName: 'test', agent: 'test' });
  ok('كلمة سر غلط بتترفض برسالة', bad.status !== 200 && !!(bad.j && bad.j.error||bad.j.msg), JSON.stringify(bad));
} finally {
  child.kill('SIGTERM');
  fs.rmSync(DATA, { recursive: true, force: true });
}
console.log('\nsetup-flow: ' + pass + '/' + (pass + fail));
process.exit(fail ? 1 : 0);
