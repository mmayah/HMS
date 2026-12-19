/* 0.36.225: هرمية الوحدات + حذف أرشيفي — ممرض عادي ما يحذفش، مدير التمريض
   يأرشف داخل وحدته باسمه، والمدير يسترجع. */
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import crypto from 'node:crypto'; import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-hier-'));
const PORT = 18980 + Math.floor(Math.random() * 300);
const BASE = 'http://127.0.0.1:' + PORT;
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? (pass++, console.log('✔ ' + n)) : (fail++, console.log('✖ ' + n + ' ' + x)); };
const pbk = (pw, salt) => crypto.pbkdf2Sync(pw, salt, 150000, 32, 'sha256').toString('hex');
const mkUser = (u, name, role, pages, acts) => { const salt = crypto.randomBytes(16).toString('hex');
  return { u, name, role, perm: { pages, acts }, disabled: false, salt, hash: pbk('Pass1234', salt), created: new Date().toISOString() }; };
const fp = n => 'fp-' + String(n).padStart(4, '0') + '-' + 'c'.repeat(40);
async function req(method, p, { token, dev, body } = {}) {
  const h = { 'Content-Type': 'application/json' };
  if (token) h.Authorization = 'Bearer ' + token; if (dev) h['x-nh-dev'] = dev;
  const r = await fetch(BASE + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = null; try { j = await r.json(); } catch (_) {}
  return { status: r.status, j };
}
let seq = 0;
const save = (t, d, ops, del) => req('POST', '/api/save', { token: t, dev: d,
  body: { saveId: 'hier-' + (++seq) + '-' + Date.now(), ops: ops || {}, del: del || {} } });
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
  const nurse = mkUser('nurse1', 'ممرض عادي', 'nurse', ['today', 'chat', 'patients', 'queue', 'inpatient', 'board', 'nursing', 'er', 'orders'],
    ['chatUse', 'noteAdd', 'vitalAdd', 'medGive']);
  const mgr = mkUser('nursemgr', 'مدير التمريض', 'nurseMgr', ['today', 'chat', 'patients', 'queue', 'inpatient', 'board', 'nursing', 'er', 'orders', 'reports'],
    ['chatUse', 'noteAdd', 'deleteRec', 'cancelRec', 'printRec', 'exportRec', 'approveRec']);
  r = await req('POST', '/api/users', { token: AT, dev: AD, body: { users: [admin, nurse, mgr] } });
  ok('إنشاء ممرض ومدير تمريض', r.j && r.j.ok, JSON.stringify(r.j));
  const ln = await req('POST', '/api/login', { body: { u: 'nurse1', p: 'Pass1234', dev: fp(2) } });
  const lm = await req('POST', '/api/login', { body: { u: 'nursemgr', p: 'Pass1234', dev: fp(3) } });
  r = await save(AT, AD, { patients: [{ id: 1, name: 'مريض وهمي' }],
    appts: [{ id: 1, patient: 1, date: '2026-12-19', time: '09:00', status: 'waiting' }] });
  ok('بذرة موعد', r.j.ok, JSON.stringify(r.j));
  r = await save(ln.j.token, fp(2), {}, { appts: [1] });
  ok('ممرض عادي ما يقدرش يحذف', r.status === 403, r.status + ' ' + JSON.stringify(r.j));
  r = await req('GET', '/api/state', { token: AT, dev: AD });
  const appt = r.j.state.appts.find(x => x.id === 1);
  r = await save(lm.j.token, fp(3), { appts: [Object.assign({}, appt, { rev: 2, deleted: true })] });
  ok('مدير التمريض يأرشف داخل وحدته', r.j.ok, JSON.stringify(r.j));
  r = await req('GET', '/api/state', { token: AT, dev: AD });
  const arch = (r.j.state.appts || []).find(x => x.id === 1);
  ok('الأرشفة منسوبة لمدير التمريض', !!arch && arch.deleted && arch.archivedBy === 'nursemgr' &&
     String(arch.archivedByName || '').includes('مدير التمريض'), JSON.stringify(arch));
  r = await save(AT, AD, { appts: [Object.assign({}, arch, { rev: 3, deleted: false })] });
  ok('المدير يسترجع المؤرشف', r.j.ok, JSON.stringify(r.j));
  r = await req('GET', '/api/state', { token: AT, dev: AD });
  const back = r.j.state.appts.find(x => x.id === 1);
  ok('الاسترجاع منسوب والموعد رجع', !!back && !back.deleted && back.restoredBy === 'admin', JSON.stringify(back));
} finally { child.kill('SIGTERM'); }
console.log('\nhierarchy-archive: ' + pass + '/' + (pass + fail));
process.exit(fail ? 1 : 0);
