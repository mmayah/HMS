#!/usr/bin/env node
/* Fast first load: bootstrap is core-only, heavy colls arrive via boot-chunk,
   dev (gama) bootstrap is core + deferred heavy like admin (0.36.227: gama must see all data). */
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import crypto from 'node:crypto'; import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-boot-'));
const PORT = 18600 + Math.floor(Math.random() * 300), BASE = 'http://127.0.0.1:' + PORT;
let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? (pass++, console.log('PASS ' + n)) : (fail++, console.log('FAIL ' + n + (x ? ' — ' + x : ''))); };
const pbk = (pw, s) => crypto.pbkdf2Sync(pw, s, 150000, 32, 'sha256').toString('hex');
const mkUser = (u, role) => { const salt = crypto.randomBytes(16).toString('hex'); return { u, name: u, role, perm: { pages: [], acts: [] }, disabled: false, salt, hash: pbk('Pass1234', salt), created: new Date().toISOString() }; };
const fp = 'fp-' + 'c'.repeat(48);
async function req(m, p, o = {}) {
  const h = {}; if (o.token) h.Authorization = 'Bearer ' + o.token; if (o.dev) h['x-nh-dev'] = o.dev;
  let body; if (o.body !== undefined) { body = JSON.stringify(o.body); h['Content-Type'] = 'application/json'; }
  const r = await fetch(BASE + p, { method: m, headers: h, body });
  return { status: r.status, j: await r.json().catch(() => null) };
}
const child = spawn(process.execPath, [path.join(HERE, '..', 'server.js'), '--no-open', '--port=' + PORT],
  { env: { ...process.env, NH_DATA_DIR: DATA, NH_HOST: '127.0.0.1', PORT: String(PORT) }, stdio: 'ignore' });
try {
  for (let i = 0; i < 60; i++) { try { const r = await req('GET', '/api/hello'); if (r.j?.app) break; } catch (_) {} await new Promise(r => setTimeout(r, 250)); }
  await req('POST', '/api/users', { body: { users: [mkUser('admin', 'admin')] } });
  let r = await req('POST', '/api/login', { body: { u: 'admin', p: 'Pass1234', dev: fp } });
  const tok = r.j.token;
  const invs = Array.from({ length: 25 }, (_, i) => ({ id: i + 1, no: i + 1, total: 100, paid: 100, date: '2026-12-19' }));
  r = await req('POST', '/api/save', { token: tok, dev: fp, body: { saveId: 'boot1', ops: { invoices: invs, patients: [{ id: 1, name: 'x' }] }, del: {} } });
  ok('seed save', r.status === 200, JSON.stringify(r.j));
  r = await req('GET', '/api/bootstrap', { token: tok, dev: fp });
  ok('bootstrap core has no invoices', !r.j.state.invoices);
  ok('bootstrap deferred lists invoices+patients', r.j.deferred.some(d => d.coll === 'invoices' && d.count === 25) && r.j.deferred.some(d => d.coll === 'patients'));
  r = await req('GET', '/api/boot-chunk?coll=invoices&after=0&limit=10', { token: tok, dev: fp });
  ok('chunk 1 (limit clamped >=500)', r.j.rows.length === 25 && r.j.next === 25 && r.j.done, JSON.stringify(r.j).slice(0, 200));
  r = await req('GET', '/api/boot-chunk?coll=invoices&after=20&limit=10', { token: tok, dev: fp });
  ok('chunk after end done', r.j.rows.length === 5 && r.j.done === true);
  r = await req('GET', '/api/boot-chunk?coll=patients&after=0', { token: tok, dev: fp });
  ok('chunk patients', r.j.rows.length === 1);
  r = await req('GET', '/api/boot-chunk?coll=users', { token: tok, dev: fp });
  ok('chunk rejects non-heavy coll', r.status === 400);
  await req('POST', '/api/dev/init', { body: { p: 'GamaPass123' } });
  r = await req('POST', '/api/login', { body: { u: 'gama', p: 'GamaPass123', dev: fp } });
  const gtok = r.j.token;
  r = await req('GET', '/api/bootstrap', { token: gtok, dev: fp });
  ok('gama bootstrap: deferred lists invoices+patients (data not hidden)', r.j.deferred.some(d => d.coll === 'invoices' && d.count === 25) && r.j.deferred.some(d => d.coll === 'patients'), JSON.stringify(r.j.deferred));
  r = await req('GET', '/api/boot-chunk?coll=patients&after=0', { token: gtok, dev: fp });
  ok('gama chunk patients returns marker row', r.j.rows.length === 1 && r.j.rows[0].name === 'x');
  const net = fs.readFileSync(path.join(HERE, '..', 'client', 'net.js'), 'utf8');
  ok('lazy coll: deletes suppressed in buildPayload', net.includes('var _lazy = DEFERRED.has(c)') && net.includes('مفيش حذف من عرض جزئي'));
  ok('no auto heavy load at login', net.includes('تسجيل الكسول بس') && !net.includes('startDeferredLoad(deferred, myGen);\n      if'));
  ok('client yields between chunks', net.includes('await sleep(0)'));
  const start = fs.readFileSync(path.join(HERE, '..', 'start.cmd'), 'utf8');
  ok('start.cmd launches hidden supervisor and exits', start.includes('run-hidden.vbs') && start.includes('does NOT stop the server'));
  ok('start.cmd offers autostart first run', start.includes('autostart-asked.txt') && start.includes('install-autostart.js'));
} finally { child.kill('SIGTERM'); }
console.log(`boot-fast: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
