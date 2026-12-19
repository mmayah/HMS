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
  ok('hello + setup state', hello.setup === true && hello.ver === '0.36.218', JSON.stringify(hello));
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
  /* ================= audit regression batch ================= */
  const { createRequire } = await import('node:module');
  const require2 = createRequire(import.meta.url);
  const rawGet = (p) => new Promise((resolve) => {
    const rq = require2('node:http').get({ host: '127.0.0.1', port: PORT, path: p }, (rs) => {
      let b = ''; rs.on('data', d => { b += d; }); rs.on('end', () => resolve({ status: rs.statusCode, body: b, headers: rs.headers }));
    });
    rq.on('error', () => resolve({ status: 0, body: '', headers: {} }));
  });
  /* 1. unauth crash probe + static traversal + headers */
  r = await rawGet('/%E0%A4%A');
  ok('malformed URI 400, no crash', r.status === 400, String(r.status));
  r = await req('GET', '/api/hello');
  ok('server alive after crash probe', r.j && r.j.app === 'nahhas-server');
  r = await rawGet('/%2e%2e/product.json');
  ok('static traversal to sibling refused', r.status === 403 || r.status === 404, String(r.status));
  r = await rawGet('/index.html');
  ok('security headers present', /default-src/.test(r.headers['content-security-policy'] || '') &&
    r.headers['x-frame-options'] === 'SAMEORIGIN' && r.headers['x-content-type-options'] === 'nosniff',
    JSON.stringify(r.headers));
  /* staff for act tests (passwords reset to Pass1234) */
  const pharm = mkUser('pharm', 'pharmacist', ['today','patients','pharmacy','stock','materials','invoices'], ['rxDispense','stockEdit','issueDept','refund']);
  const hruser = mkUser('hruser', 'hr', ['today','hr','payroll'], ['empEdit','payrollRun']);
  const finuser = mkUser('finuser', 'fin', ['today','accounts','reports','invoices'], []);
  const einv = mkUser('einv', 'user', ['today','einvoice','invoices'], ['invNew']);
  const queueonly = mkUser('queueonly', 'user', ['today','queue'], []);
  r = await req('POST', '/api/users', { token: AT2, dev: AD, body: { users: [admin, reception, cashier, nurse, pharm, hruser, finuser, einv, queueonly] } });
  ok('audit staff users created', r.j.ok, JSON.stringify(r.j));
  const loginAs = async (u, n) => { const x = await req('POST', '/api/login', { body: { u, p: 'Pass1234', dev: fp(n) } }); return { token: x.j.token, dev: fp(n), status: x.status }; };
  const PH = await loginAs('pharm', 3), HR = await loginAs('hruser', 4), FIN = await loginAs('finuser', 5),
        EI = await loginAs('einv', 6), QU = await loginAs('queueonly', 7), RC = await loginAs('reception', 8);
  ok('audit staff logins', [PH, HR, FIN, EI, QU, RC].every(x => x.token));
  const adminState = async () => (await req('GET', '/api/state', { token: AT2, dev: AD })).j;
  const getRow = async (coll, id) => ((await adminState()).state[coll] || []).find(x => +x.id === +id);
  /* 2. cfg counters / meta.ids poisoning */
  r = await save(RC.token, RC.dev, { patients: [{ id: 700, name: 'cfg probe' }] }, {}, { _cfgCounters: { hacked: 1, invno: 1 } });
  let stA = await adminState();
  ok('_cfgCounters cannot overwrite cfg', r.j.ok && !(stA.state.cfg && stA.state.cfg.hacked), JSON.stringify(stA.state.cfg || {}));
  r = await save(RC.token, RC.dev, { patients: [{ id: 701, name: 'ids probe' }] }, {}, { meta: { ids: { patients: 999999999 } } });
  stA = await adminState();
  ok('meta.ids capped near real max', r.j.ok && +((stA.state._id || {}).patients || 0) < 100000, JSON.stringify(stA.state._id || {}));
  /* 3. proto coll poisoning */
  r = await req('POST', '/api/save', { token: AT2, dev: AD, body: { saveId: 'proto-1', ops: { ['__proto__']: [{ id: 1 }], constructor: [{ id: 1 }] }, del: {} } });
  ok('proto/constructor coll rejected', r.status === 400, String(r.status));
  r = await req('GET', '/api/state', { token: AT2, dev: AD });
  ok('state still works after proto attempt', r.status === 200 && !!r.j.state);
  /* 4. expense forge + verified auto expense */
  r = await save(FIN.token, FIN.dev, { expenses: [{ id: 700, date: '2026-12-19', t: 'forge', amt: 500, src: 'issueX', ref: 1 }] });
  ok('expense src issueX forge rejected', r.status === 403, String(r.status));
  r = await save(FIN.token, FIN.dev, { expenses: [{ id: 701, date: '2026-12-19', t: 'forge2', amt: 500, src: 'issue', ref: 99999 }] });
  ok('expense unverified source rejected', r.status === 403, String(r.status));
  await save(AT2, AD, { items: [{ id: 50, name: 'صنف اختبار', buy: 10 }], departments: [{ id: 50, name: 'قسم اختبار' }] });
  r = await save(PH.token, PH.dev, {
    moves: [{ id: 700, item: 50, type: 'in', qty: 10, date: '2026-12-19' }, { id: 701, item: 50, type: 'out', qty: 2, date: '2026-12-19', refKind: 'issue' }],
    expenses: [{ id: 702, date: '2026-12-19', t: 'صرف مخزون', amt: 20, src: 'issue', ref: 50 }]
  });
  ok('verified auto expense allowed', r.j.ok, JSON.stringify(r.j));
  r = await save(PH.token, PH.dev, {
    moves: [{ id: 702, item: 50, type: 'out', qty: 1, date: '2026-12-19', refKind: 'issue' }],
    expenses: [{ id: 703, date: '2026-12-19', t: 'صرف مضخم', amt: 9999, src: 'issue', ref: 50 }]
  });
  ok('inflated auto expense rejected', r.status === 403, String(r.status));
  /* charges / ei / audit forge */
  r = await save(PH.token, PH.dev, { charges: [{ id: 700, patient: 1, date: '2026-12-19', kind: 'خدمة', qty: 1, price: 100, net: 100 }] });
  ok('new charge without chargeAdd rejected', r.status === 403, String(r.status));
  r = await save(EI.token, EI.dev, { eiDocs: [{ id: 700, inv: 1, uuid: 'forged-uuid-1234', serial: 'X1' }] });
  ok('eiDocs uuid forge rejected', r.status === 403, String(r.status));
  r = await save(AT2, AD, { eiDocs: [{ id: 701, inv: 901, uuid: 'dup-uuid-1' }, { id: 702, inv: 902, uuid: 'dup-uuid-1' }] });
  ok('ei intra-batch dup uuid 409', r.status === 409, String(r.status));
  r = await save(RC.token, RC.dev, { patients: [{ id: 702, name: 'audit probe' }], audit: [{ id: 999001, act: 'forged', user: 'admin', detail: 'FORGED-MARKER' }] });
  stA = await adminState();
  ok('client audit not stored as state', r.j.ok && !((stA.state.audit || []).some(x => String(x.detail || '').includes('FORGED-MARKER'))));
  /* patients demographics */
  const pat1 = await getRow('patients', 1);
  r = await save(PH.token, PH.dev, { patients: [Object.assign({}, pat1, { name: 'اتغيرت', rev: (pat1.rev || 0) + 5 })] });
  ok('pharmacy cannot edit patient demographics', r.status === 403, String(r.status));
  /* 5. secret stripping (full state) */
  await save(AT2, AD, {
    employees: [{ id: 50, name: 'موظف سري', salary: 7000, attPin: '1234', nid: '29901011234567', phone: '01099999999', bank: 'ACC-1' }],
    doctors: [{ id: 50, name: 'د. سري', spec: 'باطنة', salary: 20000, pct: 30 }]
  });
  r = await req('GET', '/api/state', { token: RC.token, dev: RC.dev });
  const empR = ((r.j.state.employees || []).find(x => +x.id === 50) || {});
  const docR = ((r.j.state.doctors || []).find(x => +x.id === 50) || {});
  ok('employee secrets stripped for reception', !('attPin' in empR) && !('salary' in empR) && !('nid' in empR) && !('phone' in empR) && !('bank' in empR), JSON.stringify(empR));
  ok('doctor salary stripped for reception', !('salary' in docR) && !('pct' in docR), JSON.stringify(docR));
  r = await req('GET', '/api/state', { token: HR.token, dev: HR.dev });
  const empH = ((r.j.state.employees || []).find(x => +x.id === 50) || {});
  ok('employee secrets visible to HR', empH.attPin === '1234' && +empH.salary === 7000, JSON.stringify(empH));
  /* guards: stock validation / edit / delete+out */
  r = await save(PH.token, PH.dev, { moves: [{ id: 710, item: 50, type: 'out', qty: -3, date: '2026-12-19' }] });
  ok('negative stock qty rejected', r.status === 409, String(r.status));
  await save(AT2, AD, { items: [{ id: 51, name: 'صنف 51', buy: 5 }] });
  await save(PH.token, PH.dev, { moves: [{ id: 711, item: 51, type: 'in', qty: 10, date: '2026-12-19' }, { id: 712, item: 51, type: 'out', qty: 6, date: '2026-12-19' }] });
  const mv712 = await getRow('moves', 712);
  r = await save(PH.token, PH.dev, { moves: [Object.assign({}, mv712, { qty: 9, rev: (mv712.rev || 0) + 5 })] });
  ok('edit out-move not double-counted', r.j.ok, JSON.stringify(r.j));
  const mv712b = await getRow('moves', 712);
  r = await save(PH.token, PH.dev, { moves: [Object.assign({}, mv712b, { qty: 11, rev: (mv712b.rev || 0) + 5 })] });
  ok('edit out-move beyond stock 409', r.status === 409, String(r.status));
  await save(AT2, AD, { items: [{ id: 52, name: 'صنف 52', buy: 5 }] });
  await save(PH.token, PH.dev, { moves: [{ id: 713, item: 52, type: 'in', qty: 5, date: '2026-12-19' }] });
  r = await save(PH.token, PH.dev, { moves: [{ id: 714, item: 52, type: 'out', qty: 3, date: '2026-12-19' }] }, { moves: [713] });
  ok('delete+out same batch effective state', r.status === 409, String(r.status));
  /* appt normalize + overlap act + duration */
  await save(AT2, AD, { appts: [{ id: 700, doctor: 50, patient: 1, date: '2026-12-21', time: '09:00', status: 'scheduled' }] });
  r = await save(QU.token, QU.dev, { appts: [{ id: 701, doctor: 50, patient: 1, date: '2026-12-21', time: '9:00', status: 'scheduled' }] });
  ok('appt 9:00 == 09:00 slot conflict', r.status === 409, String(r.status));
  r = await save(QU.token, QU.dev, { appts: [{ id: 701, doctor: 50, patient: 1, date: '2026-12-21', time: '09:00', status: 'scheduled', overlap: 1 }] });
  ok('appt overlap:1 without act rejected', r.status === 409, String(r.status));
  r = await save(RC.token, RC.dev, { appts: [{ id: 701, doctor: 50, patient: 1, date: '2026-12-21', time: '09:00', status: 'scheduled', overlap: 1 }] });
  ok('appt overlap:1 with booking act allowed', r.j.ok, JSON.stringify(r.j));
  /* bed admitted variant + OR canceled spelling */
  r = await save(AT2, AD, { admissions: [{ id: 700, patient: 700, bed: 3, dept: 1, status: 'admitted', dateIn: '2026-12-19' }] });
  ok('admitted-status admission saved', r.j.ok, JSON.stringify(r.j));
  r = await save(AT2, AD, { admissions: [{ id: 701, patient: 701, bed: 3, dept: 1, status: 'active', dateIn: '2026-12-19' }] });
  ok('second admission over admitted bed 409', r.status === 409 && r.j.guard === 'bed', String(r.status));
  await save(AT2, AD, { surgeries: [{ id: 700, patient: 1, date: '2026-12-22', time: '10:00', durMin: 120, room: 'OR9', surgeon: 'د. س', status: 'canceled' }] });
  r = await save(AT2, AD, { surgeries: [{ id: 701, patient: 2, date: '2026-12-22', time: '11:00', durMin: 60, room: 'OR9', surgeon: 'د. ص', status: 'scheduled' }] });
  ok('OR canceled (one L) does not block', r.j.ok, JSON.stringify(r.j));
  /* closings self-edit, pays dup no, rev poisoning, saveId scope, empty save */
  await save(AT2, AD, { closings: [{ id: 900, date: '2026-12-18', scope: 'day', no: 'C900' }] });
  const cl900 = await getRow('closings', 900);
  r = await save(AT2, AD, { closings: [Object.assign({}, cl900, { notes: 'تعديل', rev: (cl900.rev || 0) + 5 })] });
  ok('closing self-edit allowed', r.j.ok, JSON.stringify(r.j));
  r = await save(AT2, AD, { closings: [{ id: 901, date: '2026-12-18', scope: 'day', no: 'C901' }] });
  ok('second closing same day 409', r.status === 409, String(r.status));
  await save(AT2, AD, { pays: [{ id: 900, invoice: 1, patient: 1, amt: 10, date: '2026-12-19', method: 'cash', no: 'RCP-2026-9999' }] });
  r = await save(AT2, AD, { pays: [{ id: 901, invoice: 1, patient: 1, amt: 10, date: '2026-12-19', method: 'cash', no: 'RCP-2026-9999' }] });
  const pay901 = await getRow('pays', 901);
  ok('duplicate receipt no renumbered by server', r.j.ok && pay901.no !== 'RCP-2026-9999', JSON.stringify(pay901));
  const pat700 = await getRow('patients', 700);
  r = await save(AT2, AD, { patients: [Object.assign({}, pat700, { notes: 'rev probe', rev: 999999 })] });
  const pat700b = await getRow('patients', 700);
  ok('rev poisoning capped (server-assigned)', r.j.ok && pat700b.rev < 100, 'rev=' + pat700b.rev);
  r = await req('POST', '/api/save', { token: RC.token, dev: RC.dev, body: { saveId: 'shared-id-1', ops: { patients: [{ id: 703, name: 'scope A' }] }, del: {} } });
  const scopeA = r.j.ok;
  r = await req('POST', '/api/save', { token: AT2, dev: AD, body: { saveId: 'shared-id-1', ops: { patients: [{ id: 704, name: 'scope B' }] }, del: {} } });
  ok('saveId scoped per user', scopeA && r.j.ok && !r.j.dup && !!(await getRow('patients', 704)), JSON.stringify(r.j));
  r = await req('POST', '/api/save', { token: AT2, dev: AD, body: { saveId: 'empty-1', ops: {}, del: {} } });
  ok('empty save rejected', r.status === 400, String(r.status));
  /* lock endpoint gates */
  r = await req('POST', '/api/lock', { token: AT2, dev: AD, body: { coll: 'invoices', id: 424242 } });
  ok('lock nonexistent record 404', r.status === 404, String(r.status));
  r = await req('POST', '/api/lock', { token: QU.token, dev: QU.dev, body: { coll: 'invoices', id: 1 } });
  ok('lock without canColl 403', r.status === 403, String(r.status));
  /* brand / backup-done / status gates */
  r = await req('POST', '/api/brand', { token: RC.token, dev: RC.dev, body: { appName: 'X' } });
  ok('brand admin-gated', r.status === 403, String(r.status));
  r = await req('POST', '/api/brand', { token: AT2, dev: AD, body: { appName: 'برنامج اختبار', hospital: 'مستشفى' } });
  ok('brand parse fixed (admin)', r.j.ok && r.j.appName === 'برنامج اختبار', JSON.stringify(r.j));
  r = await req('POST', '/api/backup-done', { token: RC.token, dev: RC.dev, body: {} });
  ok('backup-done admin-gated', r.status === 403, String(r.status));
  r = await req('GET', '/api/status', { token: RC.token, dev: RC.dev });
  ok('status hides DB path from non-admin', r.j.ok && !('db' in r.j), JSON.stringify(r.j));
  /* login enumeration uniform */
  const e1 = await req('POST', '/api/login', { body: { u: 'no-such-user-xyz', p: 'Whatever1', dev: fp(3) } });
  const e2 = await req('POST', '/api/login', { body: { u: 'reception', p: 'WrongPass9', dev: fp(3) } });
  ok('login error uniform (no enumeration)', e1.status === e2.status && e1.j.msg === e2.j.msg, JSON.stringify([e1.j, e2.j]));
  /* portal login/data (indexed lookup path) */
  r = await req('POST', '/api/portal/login', { body: { id: '01000000000', code: '1' } });
  ok('portal login works', r.j.ok && !!r.j.token, JSON.stringify(r.j));
  const portalTok = r.j.token;
  r = await req('GET', '/api/portal/data?t=' + encodeURIComponent(portalTok || ''));
  ok('portal data works', r.j.ok && Array.isArray(r.j.invoices), JSON.stringify(r.j).slice(0, 200));
  /* users wipe / dup / dev leak */
  r = await req('POST', '/api/users', { token: AT2, dev: AD, body: { users: [] } });
  ok('users empty list refused', r.status === 400, String(r.status));
  r = await req('POST', '/api/users', { token: AT2, dev: AD, body: { users: [reception] } });
  ok('users without admin refused', r.status === 400, String(r.status));
  r = await req('POST', '/api/users', { token: AT2, dev: AD, body: { users: [admin, admin] } });
  ok('users duplicate username refused', r.status === 400, String(r.status));
  r = await req('POST', '/api/dev/init', { body: { p: 'DevPass123' } });
  r = await req('GET', '/api/users', { token: AT2, dev: AD });
  ok('dev account hidden from hospital admin', r.j.ok && !(r.j.users || []).some(x => x.role === 'dev'), JSON.stringify(r.j.users));
  /* ---- delta sync equivalence ---- */
  const fullA = await adminState();
  ok('full state carries seq/epoch/sig', typeof fullA.seq === 'number' && !!fullA.epoch && !!fullA.sig && fullA.delta === false);
  const rcFull = (await req('GET', '/api/state', { token: RC.token, dev: RC.dev })).j;
  await save(AT2, AD, { patients: [{ id: 800, name: 'دلتا جديد' }], employees: [{ id: 51, name: 'موظف دلتا', salary: 1111, attPin: '9876' }] });
  const pat800 = await getRow('patients', 800);
  await save(AT2, AD, { patients: [Object.assign({}, pat800, { name: 'دلتا معدّل', rev: (pat800.rev || 0) + 5 })] }, { patients: [703] });
  const cfgNow = (await adminState()).state.cfg || {};
  await save(AT2, AD, { patients: [{ id: 801, name: 'دلتا ميتا' }] }, {}, { meta: { cfg: Object.assign({}, cfgNow, { deltaProbe: 42 }) } });
  r = await req('GET', '/api/state?since=' + fullA.seq + '&epoch=' + encodeURIComponent(fullA.epoch) + '&sig=' + encodeURIComponent(fullA.sig), { token: AT2, dev: AD });
  ok('delta response shape', r.j.delta === true && r.j.seq > fullA.seq && !!r.j.ops && !!r.j.del && !!r.j.meta, JSON.stringify(Object.keys(r.j)));
  const applyDelta = (state, d) => {
    const out = JSON.parse(JSON.stringify(state));
    for (const coll of Object.keys(d.ops || {})) {
      const m = new Map((out[coll] || []).map(x => [+x.id, x]));
      for (const row of d.ops[coll]) m.set(+row.id, row);
      out[coll] = Array.from(m.values()).sort((a, b) => +a.id - +b.id);
    }
    for (const coll of Object.keys(d.del || {})) {
      const ids = new Set(d.del[coll].map(Number));
      out[coll] = (out[coll] || []).filter(x => !ids.has(+x.id));
    }
    for (const k of Object.keys(d.meta || {})) { if (d.meta[k] == null) delete out[k]; else out[k] = d.meta[k]; }
    return out;
  };
  const normState = (s) => {
    const o = {};
    for (const k of Object.keys(s).sort()) {
      let v = s[k];
      if (Array.isArray(v)) { if (!v.length) continue; v = v.slice().sort((a, b) => +a.id - +b.id); }
      o[k] = v;
    }
    return JSON.stringify(o);
  };
  const viaDelta = applyDelta(fullA.state, r.j);
  const fullC = await adminState();
  ok('delta equivalence (create/update/delete/meta)', normState(viaDelta) === normState(fullC.state));
  ok('delta meta cfg delivered', !!(r.j.meta && r.j.meta.cfg && r.j.meta.cfg.deltaProbe === 42), JSON.stringify(r.j.meta || {}));
  /* delta salary strip for reception */
  r = await req('GET', '/api/state?since=' + rcFull.seq + '&epoch=' + encodeURIComponent(rcFull.epoch) + '&sig=' + encodeURIComponent(rcFull.sig), { token: RC.token, dev: RC.dev });
  const empDelta = ((r.j.ops && r.j.ops.employees) || []).find(x => +x.id === 51) || {};
  ok('delta strips employee secrets', r.j.delta === true && !('salary' in empDelta) && !('attPin' in empDelta), JSON.stringify(empDelta));
  /* delta fallbacks */
  r = await req('GET', '/api/state?since=' + fullA.seq + '&epoch=wrong&sig=' + encodeURIComponent(fullA.sig), { token: AT2, dev: AD });
  ok('delta epoch mismatch -> full', r.j.delta === false && !!r.j.state);
  r = await req('GET', '/api/state?since=' + fullA.seq + '&epoch=' + encodeURIComponent(fullA.epoch) + '&sig=wrong', { token: AT2, dev: AD });
  ok('delta sig mismatch -> full', r.j.delta === false && !!r.j.state);
  r = await req('GET', '/api/state?since=999999999&epoch=' + encodeURIComponent(fullA.epoch) + '&sig=' + encodeURIComponent(fullA.sig), { token: AT2, dev: AD });
  ok('delta future cursor -> full', r.j.delta === false && !!r.j.state);
  r = await req('GET', '/api/version', { token: AT2, dev: AD });
  ok('version carries seq/epoch', typeof r.j.seq === 'number' && !!r.j.epoch);
  /* pruned cursor -> full (simulate prune directly in DB) */
  {
    const { DatabaseSync } = await import('node:sqlite');
    const wdb = new DatabaseSync(path.join(DATA, 'nahhas.db'));
    wdb.prepare('DELETE FROM chg WHERE seq < (SELECT MAX(seq) FROM chg)').run();
    wdb.close();
  }
  r = await req('GET', '/api/state?since=1&epoch=' + encodeURIComponent(fullA.epoch) + '&sig=' + encodeURIComponent(fullA.sig), { token: AT2, dev: AD });
  ok('delta pruned cursor -> full', r.j.delta === false && !!r.j.state);
  /* restore invalidates sessions (incl. portal-era tokens) */
  r = await req('GET', '/api/backup', { token: AT2, dev: AD });
  const bk2 = r.buf;
  const preRestore = await loginAs('finuser', 5);
  r = await req('POST', '/api/restore', { token: AT2, dev: AD, body: bk2 });
  ok('restore ok (audit batch)', r.j.ok, JSON.stringify(r.j));
  r = await req('GET', '/api/state', { token: preRestore.token, dev: preRestore.dev });
  ok('restore invalidates other sessions', r.status === 401, String(r.status));
  r = await req('GET', '/api/state', { token: AT2, dev: AD });
  ok('restore invalidates own session', r.status === 401, String(r.status));
  r = await req('POST', '/api/login', { body: { u: 'admin', p: 'Pass1234', dev: fp(1) } });
  ok('re-login after audit restore', r.status === 200 && !!r.j.token);
  /* module-level units: updater / setup / bkkey / mail */
  const upd = require2('../updater.js');
  ok('updater repo is HMS', upd.REPO === 'mmayah/HMS', upd.REPO);
  ok('updater picks -app.zip when engine present',
    upd.pickAsset([{ name: 'El-Nahas-Server-1.0.0-full.zip' }, { name: 'El-Nahas-Server-1.0.0-app.zip' }], { engine: true }).name.endsWith('-app.zip'));
  ok('updater picks -full.zip without engine',
    upd.pickAsset([{ name: 'El-Nahas-Server-1.0.0-full.zip' }, { name: 'El-Nahas-Server-1.0.0-app.zip' }], { engine: false }).name.endsWith('-full.zip'));
  const setup = require2('../setup.js');
  ok('setup psQuote escapes quotes', setup.psQuote("C:\\a'b") === "'C:\\a''b'");
  if (process.platform === 'win32') {
    ok('setup validateDir rejects system dir', setup.validateDir('C:\\Windows\\ElNahas', { skipWrite: true }).ok === false);
  } else {
    ok('setup validateDir rejects UNC', setup.validateDir('\\\\\\\\server\\\\share', { skipWrite: true }).ok === false);
  }
  {
    const kd = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-bkkey-'));
    fs.writeFileSync(path.join(kd, 'backup-keys.json'), '{corrupt');
    let threw = false;
    try { require2('../bkkey.js').makeKeys(kd).status(); } catch (e) { threw = true; }
    ok('corrupt backup key fails closed', threw && fs.readFileSync(path.join(kd, 'backup-keys.json'), 'utf8') === '{corrupt');
    fs.rmSync(kd, { recursive: true, force: true });
  }
  {
    const mail = require2('../mail.js');
    const mr = await mail.sendMail({ host: 'smtp.example.com', user: 'a@b.com\r\nRCPT TO:<x@y.z>', pass: 'x' }, { to: 'c@d.com', subject: 's' });
    ok('mail CRLF injection refused', mr.ok === false);
  }
  /* device auto-approve only when registry empty (fresh server) */
  {
    const DATA2 = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-acc2-'));
    const PORT2 = PORT + 700;
    const env2 = Object.assign({}, process.env, { NH_DATA_DIR: DATA2, NH_HOST: '127.0.0.1', PORT: String(PORT2) });
    const child2 = spawn(process.execPath, [SERVER, '--no-open', '--port=' + PORT2], { env: env2, stdio: ['ignore', 'pipe', 'pipe'] });
    const req2 = async (method, p, o) => {
      o = o || {}; const h = {};
      if (o.token) h.Authorization = 'Bearer ' + o.token;
      if (o.dev) h['x-nh-dev'] = o.dev;
      let payload;
      if (o.body !== undefined) { payload = JSON.stringify(o.body); h['Content-Type'] = 'application/json'; }
      const rr = await fetch('http://127.0.0.1:' + PORT2 + p, { method, headers: h, body: payload });
      let j = null; try { j = await rr.json(); } catch (_) {}
      return { status: rr.status, j };
    };
    try {
      for (let i = 0; i < 60; i++) { try { const h = await req2('GET', '/api/hello'); if (h.j && h.j.app) break; } catch (_) {} await new Promise(x => setTimeout(x, 250)); }
      const adm2 = mkUser('admin', 'admin', [], []);
      await req2('POST', '/api/users', { body: { users: [adm2] } });
      let x = await req2('POST', '/api/login', { body: { u: 'admin', p: 'Pass1234', dev: fp(201) } });
      ok('fresh registry: first admin device auto-approved', x.status === 200 && !!x.j.token);
      const t201 = x.j.token;
      x = await req2('POST', '/api/login', { body: { u: 'admin', p: 'Pass1234', dev: fp(202) } });
      ok('second device pending', x.status === 403 && x.j.pending);
      await req2('POST', '/api/devices/action', { token: t201, dev: fp(201), body: { fp: fp(202), action: 'approve' } });
      x = await req2('POST', '/api/login', { body: { u: 'admin', p: 'Pass1234', dev: fp(202) } });
      const t202 = x.j.token;
      await req2('POST', '/api/devices/action', { token: t202, dev: fp(202), body: { fp: fp(201), action: 'block' } });
      await req2('POST', '/api/devices/action', { token: t202, dev: fp(202), body: { fp: fp(202), action: 'block' } });
      x = await req2('POST', '/api/login', { body: { u: 'admin', p: 'Pass1234', dev: fp(203) } });
      ok('all devices blocked: new fingerprint NOT auto-approved', x.status === 403 && (x.j.pending || x.j.limit), JSON.stringify(x.j));
    } finally {
      await stop(child2);
      fs.rmSync(DATA2, { recursive: true, force: true });
    }
  }
} finally {
  await stop(srv.child);
  fs.rmSync(DATA, { recursive: true, force: true });
}
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
