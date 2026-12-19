/* 0.36.224: تزامن + نسب — جلستا استقبال تدخلان في نفس اللحظة سجلات مختلفة
   فتنجحان من غير تعارض، ونفس السجل يتعارض وحده. وختم المنشئ/المعدّل من
   السيرفر لا يقبل التزوير من العميل. */
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import crypto from 'node:crypto'; import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-conc-'));
const PORT = 18580 + Math.floor(Math.random() * 400);
const BASE = 'http://127.0.0.1:' + PORT;
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? (pass++, console.log('✔ ' + n)) : (fail++, console.log('✖ ' + n + ' ' + x)); };
const pbk = (pw, salt) => crypto.pbkdf2Sync(pw, salt, 150000, 32, 'sha256').toString('hex');
const mkUser = (u, name, role, pages, acts) => { const salt = crypto.randomBytes(16).toString('hex');
  return { u, name, role, perm: { pages, acts }, disabled: false, salt, hash: pbk('Pass1234', salt), created: new Date().toISOString() }; };
const fp = n => 'fp-' + String(n).padStart(4, '0') + '-' + 'b'.repeat(40);
async function req(method, p, { token, dev, body } = {}) {
  const h = { 'Content-Type': 'application/json' };
  if (token) h.Authorization = 'Bearer ' + token; if (dev) h['x-nh-dev'] = dev;
  const r = await fetch(BASE + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = null; try { j = await r.json(); } catch (_) {}
  return { status: r.status, j };
}
let seq = 0;
const save = (t, d, ops, extra) => req('POST', '/api/save', { token: t, dev: d,
  body: Object.assign({ saveId: 'conc-' + (++seq) + '-' + Date.now() + '-' + Math.random(), ops, del: {} }, extra || {}) });
const child = spawn(process.execPath, [path.join(HERE, '..', 'server.js'), '--no-open', '--port=' + PORT],
  { env: Object.assign({}, process.env, { NH_DATA_DIR: DATA, NH_HOST: '127.0.0.1', PORT: String(PORT), NH_AUTO_APPROVE_DEVICES: '1' }),
    stdio: ['ignore', 'pipe', 'pipe'] });
try {
  for (let i = 0; i < 60; i++) { try { const r = await req('GET', '/api/hello'); if (r.j && r.j.app) break; } catch (_) {}
    await new Promise(r => setTimeout(r, 250)); }
  const admin = mkUser('admin', 'المدير', 'admin', [], []);
  await req('POST', '/api/users', { body: { users: [admin] } });
  let r = await req('POST', '/api/login', { body: { u: 'admin', p: 'Pass1234', dev: fp(1) } });
  const AT = r.j.token, AD = fp(1);
  const pages = ['today', 'chat', 'reception', 'patients', 'queue', 'inpatient', 'board', 'er', 'orders', 'invoices'];
  const acts = ['chatUse', 'patientEdit', 'invNew', 'collect', 'erIntake', 'orderAdd', 'chargeAdd', 'admit'];
  const rec1 = mkUser('rec1', 'أ. هدى استقبال', 'reception', pages, acts);
  const rec2 = mkUser('rec2', 'أ. منى استقبال', 'reception', pages, acts);
  r = await req('POST', '/api/users', { token: AT, dev: AD, body: { users: [admin, rec1, rec2] } });
  ok('إنشاء حسابي استقبال منفصلين', r.j && r.j.ok, JSON.stringify(r.j));
  const l1 = await req('POST', '/api/login', { body: { u: 'rec1', p: 'Pass1234', dev: fp(2) } });
  const l2 = await req('POST', '/api/login', { body: { u: 'rec2', p: 'Pass1234', dev: fp(3) } });
  ok('دخول الجلستين', !!(l1.j.token && l2.j.token));
  /* إدخال متزامن: مرضى وفواتير ومواعيد مختلفة في نفس اللحظة + محاولة تزوير منشئ */
  const [s1, s2] = await Promise.all([
    save(l1.j.token, fp(2), { patients: [{ id: 1000001, name: 'مريض هدى', createdBy: 'مزور', createdByName: 'مزور' }],
      invoices: [{ id: 1000001, patient: 1000001, date: '2026-12-19', total: 300, items: [{ name: 'كشف', price: 300, qty: 1 }] }],
      appts: [{ id: 1000001, patient: 1000001, date: '2026-12-19', time: '10:00', status: 'waiting' }] }),
    save(l2.j.token, fp(3), { patients: [{ id: 2000001, name: 'مريض منى' }],
      invoices: [{ id: 2000001, patient: 2000001, date: '2026-12-19', total: 400, items: [{ name: 'كشف', price: 400, qty: 1 }] }],
      appts: [{ id: 2000001, patient: 2000001, date: '2026-12-19', time: '10:00', status: 'waiting' }] })
  ]);
  ok('حفظان متزامنان لسجلات مختلفة ينجحان من غير تعارض', s1.j.ok && s2.j.ok, JSON.stringify([s1.j, s2.j]));
  const nos = [...(s1.j.nos || []), ...(s2.j.nos || [])];
  const patNos = nos.filter(x => x.coll === 'patients').map(x => x.no);
  const invNos = nos.filter(x => x.coll === 'invoices').map(x => x.no);
  ok('أرقام ملفات وفواتير فريدة من السيرفر', new Set(patNos).size === 2 && new Set(invNos).size === 2, JSON.stringify(nos));
  r = await req('GET', '/api/state', { token: AT, dev: AD });
  const st = r.j.state;
  const p1 = st.patients.find(x => x.id === 1000001), p2 = st.patients.find(x => x.id === 2000001);
  ok('نسب المنشئ صحيح لكل استقبالية', p1.createdBy === 'rec1' && p1.createdByName.includes('هدى') &&
     p2.createdBy === 'rec2' && p2.createdByName.includes('منى'), JSON.stringify([p1, p2]));
  ok('العميل ما يقدرش يزوّر المنشئ', p1.createdBy !== 'مزور' && p1.createdByName !== 'مزور');
  ok('الموعد والفاتورة منسوبان لمنشئهما',
    st.appts.find(x => x.id === 1000001).createdBy === 'rec1' &&
    st.invoices.find(x => x.id === 2000001).createdBy === 'rec2');
  /* تعديل نفس السجل من الجلستين بقيم مختلفة = تعارض على السجل ده بس */
  const inv = Object.assign({ rev: 1 }, st.invoices.find(x => x.id === 1000001));
  const e1 = await save(l1.j.token, fp(2), { invoices: [Object.assign({}, inv, { rev: 2, notes: 'تعديل هدى' })] },
    { bases: { 'invoices|1000001': inv } });
  ok('تعديل أول على الفاتورة ينجح', e1.j.ok, JSON.stringify(e1.j));
  const e2 = await save(l2.j.token, fp(3), { invoices: [Object.assign({}, inv, { rev: 2, notes: 'تعديل منى' })] },
    { bases: { 'invoices|1000001': inv } });
  ok('تعديل نفس السجل بقيمة مختلفة = تعارض (409)', e2.status === 409, e2.status + ' ' + JSON.stringify(e2.j));
  /* سجل مختلف بعد التعارض يشتغل عادي */
  const s3 = await save(l2.j.token, fp(3), { patients: [{ id: 2000002, name: 'مريض تالت' }] });
  ok('سجل مختلف بعد التعارض ينجح من غير حظر', s3.j.ok, JSON.stringify(s3.j));
  /* تدقيق الطباعة والتحصيل من العميل بيتنسب للجلسة */
  const s4 = await save(l1.j.token, fp(2), { pays: [{ id: 1000001, invoice: 1000001, patient: 1000001, amt: 300, date: '2026-12-19', method: 'cash' }] },
    { _clientAudit: [{ act: 'print', entity: 'فاتورة', ref: 1000001, detail: 'طباعة فاتورة' }] });
  ok('تحصيل + تدقيق طباعة ينجحان', s4.j.ok, JSON.stringify(s4.j));
  r = await req('GET', '/api/state', { token: AT, dev: AD });
  const pay = r.j.state.pays.find(x => x.id === 1000001);
  ok('التحصيل منسوب لمن حصّل', pay.createdBy === 'rec1', JSON.stringify(pay));
} finally { child.kill('SIGTERM'); }
console.log('\nconcurrency-attribution: ' + pass + '/' + (pass + fail));
process.exit(fail ? 1 : 0);
