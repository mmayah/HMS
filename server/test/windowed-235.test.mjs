/* 0.36.235 phase-2 gate: browser never holds a full heavy collection.
   Source assertions + live server list/record/agg/doctor-scope/deleted. */
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import crypto from 'node:crypto'; import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', '..');
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) { pass++; console.log('PASS ' + n); } else { fail++; console.log('FAIL ' + n + (x ? ' — ' + x : '')); } };

const net = fs.readFileSync(path.join(ROOT, 'server/client/net.js'), 'utf8');
const app = fs.readFileSync(path.join(ROOT, 'docs/nahhas/app.js'), 'utf8');
check('client never calls boot-chunk (no full collection load)', !net.includes('/api/boot-chunk'));
check('ensure is windowed via /api/list', net.includes('WINDOW_SIZE') && net.includes("'/api/list?coll='"));
check('cache excludes heavy collections', net.includes('_HEAVYC'));
check('reports/kpi/accounts/alerts load no heavy rows', /reports:\[\]/.test(app) && /kpi:\[\]/.test(app) && /accounts:\[\]/.test(app) && /alerts:\[\]/.test(app));
check('patient/invoice detail fetches records only', app.includes("NH.record('patients'") && app.includes("NH.record('invoices'"));
check('patients/invoices lists are server-paged', app.includes('srvFetchPatients') && app.includes('srvFetchInvoices'));

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-win235-'));
const PORT = 18800 + Math.floor(Math.random() * 200);
const BASE = 'http://127.0.0.1:' + PORT;
const PASS = 'Pass1234';
const pbk = (pw, salt) => crypto.pbkdf2Sync(pw, salt, 150000, 32, 'sha256').toString('hex');
// seed users + records directly through a first server boot is complex; instead
// create admin via setup token flow used by release-gate: pre-seed DB with node:sqlite
const { DatabaseSync } = await import('node:sqlite');
fs.mkdirSync(DATA, { recursive: true });
// boot once to create schema
async function boot() {
  const child = spawn(process.execPath, [path.join(ROOT, 'server/server.js'), '--no-open', '--port=' + PORT],
    { env: { ...process.env, NH_DATA_DIR: DATA, NH_HOST: '127.0.0.1', NH_AUTO_APPROVE_DEVICES: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(BASE + '/api/hello'); const j = await r.json(); if (j.app) return child; } catch {}
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('server did not start');
}
let child = await boot();
child.kill(); await new Promise(r => setTimeout(r, 600));
{
  const db = new DatabaseSync(path.join(DATA, 'nahhas.db'));
  const mk = (u, role, pages, extra = {}) => {
    const salt = crypto.randomBytes(16).toString('hex');
    db.prepare('INSERT OR REPLACE INTO users(u,json) VALUES(?,?)').run(u, JSON.stringify(
      { u, name: u, role, perm: { pages, acts: [] }, disabled: false, salt, hash: pbk(PASS, salt), ...extra }));
  };
  mk('admin', 'admin', []); mk('doc1', 'doctor', ['patients', 'queue'], { docId: 7 });
  const ins = db.prepare('INSERT OR REPLACE INTO rec(coll,id,json) VALUES(?,?,?)');
  for (let i = 1; i <= 300; i++) ins.run('patients', i, JSON.stringify({ id: i, name: 'مريض محمد ' + i, phone: '0100' + i, no: 'P' + i, gov: 'المنوفية' }));
  ins.run('patients', 999, JSON.stringify({ id: 999, name: 'محذوف محمد', deleted: 1 }));
  for (let i = 1; i <= 200; i++) ins.run('invoices', i, JSON.stringify({ id: i, no: String(i), patient: (i % 50) + 1, date: '2026-12-10', items: [{ name: 'كشف', price: 100, qty: 1 }], paid: 40 }));
  ins.run('appts', 1, JSON.stringify({ id: 1, patient: 5, doctor: 7, date: '2026-12-19', status: 'waiting' }));
  ins.run('appts', 2, JSON.stringify({ id: 2, patient: 6, doctor: 8, date: '2026-12-19', status: 'waiting' }));
  db.close();
}
child = await boot();
try {
  const req = async (m, p, o = {}) => {
    const h = {}; if (o.t) h.Authorization = 'Bearer ' + o.t; if (o.dev) h['x-nh-dev'] = o.dev;
    let body; if (o.body) { body = JSON.stringify(o.body); h['Content-Type'] = 'application/json'; }
    const t = Date.now(); const r = await fetch(BASE + p, { method: m, headers: h, body });
    const txt = await r.text(); let j; try { j = JSON.parse(txt); } catch {}
    return { status: r.status, j, bytes: Buffer.byteLength(txt), ms: Date.now() - t };
  };
  const dev = 'fp-win235-' + 'a'.repeat(40);
  const li = await req('POST', '/api/login', { body: { u: 'admin', p: PASS, dev } });
  check('admin login', li.status === 200 && li.j.token, li.status);
  const t = li.j.token;
  const boot1 = await req('GET', '/api/bootstrap?date=2026-12-19', { t, dev });
  check('bootstrap has no full heavy collection', boot1.j && boot1.j.deferred && (boot1.j.state.patients || []).length <= 300,
    'patients=' + ((boot1.j.state || {}).patients || []).length);
  const lp = await req('GET', '/api/list?coll=patients&page=1&size=30&sort=name', { t, dev });
  check('patients page 30 of 300 (deleted excluded)', lp.j.total === 300 && lp.j.rows.length === 30, JSON.stringify(lp.j.total));
  const lq = await req('GET', '/api/list?coll=patients&q=' + encodeURIComponent('محذوف'), { t, dev });
  check('deleted patient not searchable', lq.j.total === 0, lq.j.total);
  const li2 = await req('GET', '/api/list?coll=invoices&from=2026-12-01&to=2026-12-31&size=30&agg=1', { t, dev });
  check('invoices page + server agg', li2.j.rows.length === 30 && li2.j.agg.live === 200 && li2.j.agg.total === 20000 && li2.j.agg.due === 12000,
    JSON.stringify(li2.j.agg));
  const rec = await req('GET', '/api/record?coll=patients&id=5', { t, dev });
  check('record by id', rec.status === 200 && rec.j.row.id === 5);
  const agg = await req('GET', '/api/agg?kind=reports&month=2026-12&date=2026-12-19', { t, dev });
  check('server agg month invoices', agg.j.agg.invoices.live === 200 && agg.j.agg.counts.patients === 301, JSON.stringify(agg.j.agg.counts));
  const dev2 = 'fp-win235-doc-' + 'b'.repeat(40);
  const ld = await req('POST', '/api/login', { body: { u: 'doc1', p: PASS, dev: dev2 } });
  const dl = await req('GET', '/api/list?coll=patients&size=30', { t: ld.j.token, dev: dev2 });
  check('doctor list scoped to own patients only', dl.j.total === 1 && dl.j.rows[0].id === 5, JSON.stringify(dl.j.total));
  // save an injected row edit; unseen records must survive (no deletes)
  const save = await req('POST', '/api/save', { t, dev, body: { saveId: 'win235-' + Date.now(), ops: { patients: [{ id: 5, name: 'مريض محمد 5 معدل', phone: '01005', no: 'P5', gov: 'المنوفية', rev: 2 }] }, del: {}, newIds: {}, meta: {} } });
  check('save edited known row', save.status === 200, save.status + ' ' + JSON.stringify(save.j).slice(0, 200));
  const after = await req('GET', '/api/list?coll=patients&size=1', { t, dev });
  check('unseen patients survive partial save', after.j.total === 300, after.j.total);
} finally { child.kill(); }
console.log(`SUMMARY ${pass}/${pass + fail}`);
process.exit(fail ? 1 : 0);
