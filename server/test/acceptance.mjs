#!/usr/bin/env node
/* اختبارات قبول دفعة التشغيل الحقيقي — سيرفر محلي + بيانات وهمية فقط.
   التشغيل: node server/test/acceptance.mjs */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, '..', 'server.js');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-acc-'));
const PORT = 18080 + Math.floor(Math.random() * 500);
const BASE = 'http://127.0.0.1:' + PORT;
let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('✔ ' + name); }
  else { fail++; console.log('✖ ' + name + (extra ? ' — ' + extra : '')); }
};
const pbk = (pw, salt) => crypto.pbkdf2Sync(pw, salt, 150000, 32, 'sha256').toString('hex');
const mkUser = (u, role, pages, acts) => {
  const salt = crypto.randomBytes(16).toString('hex');
  return { u, name: u, role, perm: { pages, acts }, disabled: false, salt, hash: pbk('Pass1234', salt), created: new Date().toISOString() };
};
const fp = n => 'fp-' + String(n).padStart(4, '0') + '-' + 'a'.repeat(40);
async function req(method, p, { token, dev, body, headers } = {}) {
  const h = Object.assign({}, headers || {});
  if (token) h.Authorization = 'Bearer ' + token;
  if (dev) h['x-nh-dev'] = dev;
  let payload;
  if (body !== undefined) {
    if (Buffer.isBuffer(body)) { payload = body; h['Content-Type'] = 'application/octet-stream'; }
    else { payload = JSON.stringify(body); h['Content-Type'] = 'application/json'; }
  }
  const r = await fetch(BASE + p, { method, headers: h, body: payload });
  const buf = Buffer.from(await r.arrayBuffer());
  let j = null; try { j = JSON.parse(buf.toString('utf8')); } catch (_) {}
  return { status: r.status, j, buf };
}
let saveSeq = 0;
const save = (token, dev, ops, del, extra) =>
  req('POST', '/api/save', { token, dev, body: Object.assign({ saveId: 'acc-' + (++saveSeq) + '-' + Date.now(), ops: ops || {}, del: del || {} }, extra || {}) });

function startServer(extraEnv) {
  const env = Object.assign({}, process.env, {
    NH_DATA_DIR: DATA, NH_HOST: '127.0.0.1', PORT: String(PORT)
  }, extraEnv || {});
  const child = spawn(process.execPath, [SERVER, '--no-open', '--port=' + PORT], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  return { child, out: () => out };
}
async function waitHello(child) {
  for (let i = 0; i < 60; i++) {
    try { const r = await req('GET', '/api/hello'); if (r.j && r.j.app) return r.j; } catch (_) {}
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('server did not start');
}
const stop = child => new Promise(res => { child.once('exit', res); child.kill('SIGTERM'); setTimeout(res, 3000); });

let srv = startServer({ NH_TEST_FORCE_REMOTE: '1' });
try {
  const hello = await waitHello(srv.child);
  ok('hello + setup state', hello.setup === true && hello.ver === '0.36.205', JSON.stringify(hello));
  /* أول مدير من الشبكة مرفوض، وبرمز الإعداد أو من نفس الجهاز بس */
  let r = await req('POST', '/api/users', { body: { users: [mkUser('admin', 'admin', [], [])] } });
  ok('first-admin from LAN rejected', r.status === 403, r.status + ' ' + JSON.stringify(r.j));
  await stop(srv.child);
  srv = startServer({});
  await waitHello(srv.child);
  const admin = mkUser('admin', 'admin', [], []);
  r = await req('POST', '/api/users', { body: { users: [admin] } });
  ok('first-admin from server PC accepted', r.status === 200 && r.j.ok, JSON.stringify(r.j));
  /* دخول من غير بصمة جهاز مرفوض */
  r = await req('POST', '/api/login', { body: { u: 'admin', p: 'Pass1234' } });
  ok('login without device fingerprint rejected', r.status === 403 && r.j.noDevice, JSON.stringify(r.j));
  r = await req('POST', '/api/login', { body: { u: 'admin', p: 'Pass1234', dev: fp(1), devName: 'server-pc' } });
  ok('admin first device auto-approved', r.status === 200 && !!r.j.token, JSON.stringify(r.j));
  const AT = r.j.token, AD = fp(1);
  /* إنشاء مستخدمي استقبال وخزينة */
  const reception = mkUser('reception', 'reception',
    ['today', 'patients', 'queue', 'inpatient', 'board', 'er', 'orders', 'invoices'],
    ['patientEdit', 'invNew', 'collect', 'erIntake', 'orderAdd', 'chargeAdd', 'admit']);
  const cashier = mkUser('cashier', 'cashier',
    ['today', 'patients', 'invoices', 'accounts', 'banks', 'reports'],
    ['collect', 'expense', 'closeDay', 'invNew', 'cashEdit', 'refund']);
  const nurse = mkUser('nurse', 'nursing', ['today', 'inpatient', 'nursing', 'board', 'patients'], ['admit', 'noteAdd', 'vitalAdd']);
  r = await req('POST', '/api/users', { token: AT, dev: AD, body: { users: [admin, reception, cashier, nurse] } });
  ok('admin creates staff users', r.status === 200 && r.j.ok, JSON.stringify(r.j));
  /* جهاز جديد يستنى اعتماد */
  r = await req('POST', '/api/login', { body: { u: 'reception', p: 'Pass1234', dev: fp(2), devName: 'reception-1' } });
  ok('new device pending approval', r.status === 403 && r.j.pending, JSON.stringify(r.j));
  r = await req('GET', '/api/devices', { token: AT, dev: AD });
  ok('admin sees pending device', r.j.ok && r.j.devices.some(d => d.fp === fp(2) && d.pending), JSON.stringify(r.j.devices));
  r = await req('POST', '/api/devices/action', { token: AT, dev: AD, body: { fp: fp(2), action: 'approve' } });
  ok('hospital admin approves device (no GAMA)', r.j.ok, JSON.stringify(r.j));
  r = await req('POST', '/api/login', { body: { u: 'reception', p: 'Pass1234', dev: fp(2) } });
  ok('reception login after approval', r.status === 200 && !!r.j.token);
  const RT = r.j.token, RD = fp(2);
  /* جلسة مربوطة بالجهاز: توكن من جهاز تاني مرفوض */
  r = await req('GET', '/api/state', { token: RT, dev: fp(99) });
  ok('session bound to device', r.status === 401, String(r.status));
  r = await req('GET', '/api/state', { token: RT });
  ok('session without device header rejected', r.status === 401, String(r.status));
  /* بذرة بيانات وهمية من المدير */
  r = await save(AT, AD, {
    patients: [{ id: 1, no: '999', name: 'مريض وهمي', phone: '01000000000' }],
    invoices: [{ id: 1, no: '888', patient: 1, date: '2026-12-19', total: 500, items: [{ name: 'كشف', price: 500, qty: 1 }] }],
    pays: [{ id: 1, invoice: 1, patient: 1, amt: 200, date: '2026-12-19', method: 'cash' }],
    employees: [{ id: 1, name: 'موظف وهمي', salary: 5000 }],
    doctors: [{ id: 1, name: 'د. وهمي', spec: 'باطنة' }],
    clinics: [{ id: 1, name: 'باطنة' }],
    services: [{ id: 1, name: 'كشف', price: 500 }],
    beds: [{ id: 1, name: '101', dept: 1 }, { id: 2, name: '102', dept: 1, clean: 1 }, { id: 3, name: '103', dept: 1 }],
    admissions: [], surgeries: []
  });
  ok('admin seed save', r.j.ok, JSON.stringify(r.j));
  const nos = (r.j.nos || []).map(x => x.coll + '=' + x.no).join(',');
  ok('server numbering patient+invoice', /patients=1/.test(nos) && /invoices=1/.test(nos), nos);
  /* ثقوب الصلاحيات: الاستقبال من API مباشرة */
  r = await save(RT, RD, { pays: [{ id: 1, invoice: 1, patient: 1, amt: 1, date: '2026-12-19', method: 'cash', rev: 99 }] });
  ok('reception cannot edit payment via API', r.status === 403, r.status + ' ' + JSON.stringify(r.j));
  r = await save(RT, RD, {}, { pays: [1] });
  ok('reception cannot delete payment', r.status === 403, String(r.status));
  r = await save(RT, RD, { invoices: [{ id: 1, no: '1', patient: 1, date: '2026-12-19', total: 1, items: [{ name: 'كشف', price: 1, qty: 1 }], rev: 99 }] });
  ok('reception cannot edit paid invoice total', r.status === 403, r.status + ' ' + JSON.stringify(r.j));
  r = await save(RT, RD, { employees: [{ id: 1, name: 'موظف وهمي', salary: 99999, rev: 99 }] });
  ok('reception cannot edit employee salary', r.status === 403, String(r.status));
  r = await save(RT, RD, {}, { doctors: [1] });
  ok('reception cannot delete doctor (core data)', r.status === 403, String(r.status));
  r = await save(RT, RD, { clinics: [{ id: 1, name: 'اتغيرت', rev: 99 }] });
  ok('reception cannot edit clinic (core data)', r.status === 403, String(r.status));
  r = await save(RT, RD, { invoices: [{ id: 2, no: '2', patient: 1, date: '2026-12-19', total: 100, disc: 50, items: [] }] });
  ok('reception cannot discount new invoice', r.status === 403, String(r.status));
  /* شغل الاستقبال المشروع */
  r = await save(RT, RD, {
    patients: [{ id: 2, no: '777', name: 'مريض وهمي 2' }],
    invoices: [{ id: 3, no: '777', patient: 2, date: '2026-12-19', total: 300, items: [{ name: 'كشف', price: 300, qty: 1 }] }],
    pays: [{ id: 2, invoice: 3, patient: 2, amt: 300, date: '2026-12-19', method: 'cash', _wn: 'RCP' }]
  }, {}, { wantNos: [{ coll: 'pays', id: 2, code: 'RCP', date: '2026-12-19' }] });
  ok('reception legit patient+invoice+collect', r.j.ok, JSON.stringify(r.j));
  const nos2 = (r.j.nos || []).map(x => x.coll + '=' + x.no).join(',');
  ok('server numbers continue + receipt RCP', /patients=2/.test(nos2) && /invoices=2/.test(nos2) && /pays=RCP-2026-0001/.test(nos2), nos2);
  /* قفل السجل ملزم */
  r = await req('POST', '/api/lock', { token: AT, dev: AD, body: { coll: 'invoices', id: 1 } });
  ok('admin locks invoice', r.j.ok && !r.j.locked, JSON.stringify(r.j));
  r = await save(RT, RD, { invoices: [{ id: 1, no: '1', patient: 1, date: '2026-12-19', total: 500, items: [{ name: 'كشف', price: 500, qty: 1 }], notes: 'x', rev: 99 }] });
  ok('save over another user lock rejected 409', r.status === 409 && r.j.guard === 'lock', r.status + ' ' + JSON.stringify(r.j));
  await req('POST', '/api/unlock', { token: AT, dev: AD, body: { coll: 'invoices', id: 1 } });
  /* سرير: تنويمين على نفس السرير + سرير تنظيف */
  r = await save(RT, RD, { admissions: [{ id: 1, patient: 1, bed: 1, dept: 1, status: 'active', dateIn: '2026-12-19' }] });
  ok('admit to free bed', r.j.ok, JSON.stringify(r.j));
  r = await save(RT, RD, { admissions: [{ id: 2, patient: 2, bed: 1, dept: 1, status: 'active', dateIn: '2026-12-19' }] });
  ok('second admit same bed rejected 409', r.status === 409 && r.j.guard === 'bed', r.status + ' ' + JSON.stringify(r.j));
  r = await save(RT, RD, { admissions: [{ id: 3, patient: 2, bed: 2, dept: 1, status: 'active', dateIn: '2026-12-19' }] });
  ok('admit to cleaning bed rejected 409', r.status === 409 && r.j.guard === 'bed', String(r.status));
  /* عمليات: تعارض غرفة + تجاوز استقبال مرفوض */
  r = await save(AT, AD, { surgeries: [{ id: 1, patient: 1, date: '2026-12-20', time: '10:00', durMin: 120, room: 'OR1', surgeon: 'د. أ', status: 'scheduled' }] });
  ok('book operation', r.j.ok, JSON.stringify(r.j));
  r = await save(AT, AD, { surgeries: [{ id: 2, patient: 2, date: '2026-12-20', time: '11:00', durMin: 60, room: 'OR1', surgeon: 'د. ب', status: 'scheduled' }] });
  ok('OR overlap rejected 409', r.status === 409 && r.j.guard === 'or', r.status + ' ' + JSON.stringify(r.j));
  r = await save(AT, AD, { surgeries: [{ id: 2, patient: 2, date: '2026-12-20', time: '12:00', durMin: 60, room: 'OR1', surgeon: 'د. ب', status: 'scheduled' }] });
  ok('back-to-back operation allowed', r.j.ok, JSON.stringify(r.j));
  /* حد الأجهزة: setLimit + الجهاز الـ15 */
  r = await req('POST', '/api/devices/action', { token: AT, dev: AD, body: { action: 'setLimit', limit: 14 } });
  ok('setLimit works for hospital admin', r.j.ok && r.j.limit === 14, JSON.stringify(r.j));
  for (let i = 3; i <= 14; i++) {
    await req('POST', '/api/login', { body: { u: 'reception', p: 'Pass1234', dev: fp(i) } });
    await req('POST', '/api/devices/action', { token: AT, dev: AD, body: { fp: fp(i), action: 'approve' } });
  }
  r = await req('GET', '/api/devices', { token: AT, dev: AD });
  ok('14 approved devices', r.j.approved === 14, 'approved=' + r.j.approved);
  r = await req('POST', '/api/login', { body: { u: 'reception', p: 'Pass1234', dev: fp(15) } });
  ok('15th device rejected (limit)', r.status === 403 && r.j.limit, JSON.stringify(r.j));
  r = await req('POST', '/api/devices/action', { token: AT, dev: AD, body: { fp: fp(15), action: 'approve' } });
  ok('admin cannot approve beyond limit', r.status === 403 && r.j.limit, String(r.status));
  /* حجب + مسح التخزين (بصمة جديدة) ما يتجاوزش */
  r = await req('POST', '/api/devices/action', { token: AT, dev: AD, body: { fp: fp(2), action: 'block' } });
  ok('block device', r.j.ok);
  r = await req('GET', '/api/state', { token: RT, dev: RD });
  ok('blocked device session dead', r.status === 401, String(r.status));
  r = await req('POST', '/api/login', { body: { u: 'reception', p: 'Pass1234', dev: fp(2) } });
  ok('blocked device cannot login', r.status === 403 && r.j.blocked, JSON.stringify(r.j));
  r = await req('POST', '/api/login', { body: { u: 'reception', p: 'Pass1234', dev: fp(16) } });
  ok('cleared-storage new fingerprint still needs approval/limit', r.status === 403 && (r.j.pending || r.j.limit), JSON.stringify(r.j));
  await req('POST', '/api/devices/action', { token: AT, dev: AD, body: { fp: fp(2), action: 'unblock' } });
  /* 3 عملاء متزامنين */
  const clients = [];
  for (const n of [3, 4, 5]) {
    const lr = await req('POST', '/api/login', { body: { u: 'reception', p: 'Pass1234', dev: fp(n) } });
    clients.push({ token: lr.j.token, dev: fp(n) });
  }
  const conc = await Promise.all(clients.map((c, i) =>
    save(c.token, c.dev, { patients: [{ id: 100 + i, no: 'x', name: 'متزامن ' + i }] })));
  ok('3 concurrent clients save', conc.every(x => x.j.ok), JSON.stringify(conc.map(x => x.status)));
  const concNos = conc.map(x => ((x.j.nos || []).find(n => n.coll === 'patients') || {}).no);
  ok('concurrent patient numbers unique', new Set(concNos).size === 3, concNos.join(','));
  /* تغيير كلمة سر يقفل الجلسات */
  const usersNow = [admin, Object.assign({}, reception, { hash: pbk('NewPass99', reception.salt) }), cashier, nurse];
  r = await req('POST', '/api/users', { token: AT, dev: AD, body: { users: usersNow } });
  ok('admin resets reception password', r.j.ok, JSON.stringify(r.j));
  r = await req('GET', '/api/state', { token: clients[0].token, dev: clients[0].dev });
  ok('old sessions revoked after password change', r.status === 401, String(r.status));
  /* نسخة احتياطية مشفرة + استرجاع فعلي بمدير المستشفى */
  r = await req('GET', '/api/backup', { token: AT, dev: AD });
  ok('admin downloads encrypted backup', r.status === 200 && r.buf.length > 100, String(r.status));
  const backupBuf = r.buf;
  r = await save(AT, AD, { patients: [{ id: 500, no: 'x', name: 'بعد النسخة' }] });
  ok('post-backup change saved', r.j.ok);
  r = await req('POST', '/api/restore', { token: AT, dev: AD, body: backupBuf });
  ok('hospital admin restores backup (no GAMA)', r.j.ok, JSON.stringify(r.j));
  r = await req('POST', '/api/login', { body: { u: 'admin', p: 'Pass1234', dev: fp(1) } });
  ok('re-login after restore (sessions cleared)', r.status === 200 && !!r.j.token);
  const AT2 = r.j.token;
  r = await req('GET', '/api/state', { token: AT2, dev: AD });
  const pats = (r.j.state && r.j.state.patients) || [];
  ok('restore rolled back post-backup patient', !pats.some(p => +p.id === 500) && pats.length >= 5, 'patients=' + pats.length);
  /* تحديث من ملف من غير بصمة مرفوض */
  r = await req('POST', '/api/update/file', { token: AT2, dev: AD, body: Buffer.from('not a zip') });
  ok('update file without sha256 rejected', r.j && r.j.ok === false && /SHA-256/.test(r.j.error || ''), JSON.stringify(r.j));
  /* إعادة تشغيل: البيانات والجلسات والأجهزة تفضل */
  await stop(srv.child);
  srv = startServer({});
  await waitHello(srv.child);
  r = await req('GET', '/api/state', { token: AT2, dev: AD });
  ok('restart recovery: session+data survive', r.status === 200 && ((r.j.state.patients || []).length >= 5), String(r.status));
  r = await req('GET', '/api/devices', { token: AT2, dev: AD });
  ok('restart recovery: device registry survives', r.j.approved === 14, 'approved=' + r.j.approved);
  /* توكنات مهشمة في القاعدة */
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path.join(DATA, 'nahhas.db'), { readOnly: true });
  const toks = db.prepare('SELECT tok FROM sessions').all().map(x => x.tok);
  db.close();
  ok('session tokens hashed at rest', toks.length > 0 && !toks.includes(AT2) && toks.every(t => /^[0-9a-f]{64}$/.test(t)));
} finally {
  await stop(srv.child);
  fs.rmSync(DATA, { recursive: true, force: true });
}
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
