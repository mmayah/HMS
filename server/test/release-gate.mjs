/* Release gate (frozen core — see ../FROZEN-CORE.md).
   Spawns the REAL server on a temp data dir, seeds heavy-ish history through
   /api/save, then for EVERY role: login -> bootstrap (heavy collections must
   NOT arrive whole) -> /api/list page+search -> /api/home-kpis -> core pages
   served -> logout (token must die) -> login again. Then saves a patient +
   invoice as reception and as admin, records counts, restarts the server on
   the SAME data dir (update-from-previous simulation; with GATE_UPDATE_ZIP
   set, the zip is unpacked over a copy of the server dir first) and asserts
   counts are unchanged. Prints PASS/FAIL per check and a SUMMARY_JSON line;
   exit code is nonzero on any failure. This gate MUST pass before publish.

   Run:  node server/test/release-gate.mjs
         GATE_UPDATE_ZIP=/path/to/update.zip node server/test/release-gate.mjs
         GATE_KEEP=1 ...   (keep the temp data dir for inspection) */
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import crypto from 'node:crypto'; import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = path.join(HERE, '..');
const PASS = 'Pass1234';
const T0 = Date.now();
let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (extra ? ' — ' + String(extra).slice(0, 300) : '')); }
  return !!cond;
};
const warn = (name, extra) => console.log('WARN ' + name + (extra ? ' — ' + String(extra).slice(0, 200) : ''));

/* Roles + perm pages/acts copied from ROLES in docs/nahhas/app.js.
   admin/dev get full access by role on the server, whatever perm says. */
const USERS = [
  { u: 'gama', role: 'dev', pages: ['devset'], acts: [] },
  { u: 'admin', role: 'admin', pages: [], acts: [] },
  { u: 'reception', role: 'reception',
    pages: ['today', 'chat', 'reception', 'patients', 'queue', 'inpatient', 'board', 'er', 'orders', 'invoices', 'ambulance'],
    acts: ['chatUse', 'patientEdit', 'invNew', 'collect', 'erIntake', 'orderAdd', 'chargeAdd', 'admit', 'transportEdit'] },
  { u: 'cashier', role: 'cashier',
    pages: ['today', 'chat', 'patients', 'invoices', 'einvoice', 'insurance', 'claims', 'accounts', 'banks', 'reports', 'petty', 'custody'],
    acts: ['chatUse', 'collect', 'expense', 'closeDay', 'invNew', 'jrnlNew', 'cashEdit', 'refund', 'custodyEdit', 'claimPay'] },
  { u: 'nurse', role: 'nurse',
    pages: ['today', 'chat', 'patients', 'queue', 'inpatient', 'board', 'nursing', 'er', 'or', 'orders', 'stock', 'incubators', 'meals', 'cssd'],
    acts: ['chatUse', 'patientEdit', 'orderAdd', 'issueDept', 'labDraw', 'vitalAdd', 'medGive', 'noteAdd', 'handover', 'custodyEdit', 'incEdit', 'reqNew', 'cssdEdit', 'transportEdit'] },
  { u: 'lab', role: 'lab',
    pages: ['today', 'chat', 'patients', 'orders', 'lab', 'stock', 'bloodbank'],
    acts: ['chatUse', 'labDraw', 'labResult', 'orderAdd', 'labTest', 'reqNew', 'issueDept', 'bloodEdit'] },
  { u: 'pharmacist', role: 'pharmacist',
    pages: ['today', 'chat', 'patients', 'orders', 'stock', 'stkloc', 'pharmacy', 'invoices'],
    acts: ['chatUse', 'stockEdit', 'rxNew', 'rxDispense', 'pharmReturn', 'countDo', 'custodyEdit', 'refund', 'issueDept', 'reqNew'] },
  { u: 'doctor', role: 'doctor', docId: 1,
    pages: ['today', 'chat', 'patients', 'queue', 'inpatient', 'board', 'nursing', 'er', 'or', 'orders', 'lab', 'rad', 'pharmacy', 'incubators'],
    acts: ['chatUse', 'patientEdit', 'admit', 'erIntake', 'orBook', 'orderAdd', 'labVerify', 'noteAdd', 'orManage', 'rxNew', 'medEdit', 'chargeAdd', 'incEdit', 'reqNew'] },
  { u: 'hr', role: 'hr',
    pages: ['today', 'chat', 'hr', 'honor', 'payroll', 'att', 'attimp', 'attmobile', 'attdev', 'attdirect', 'attset', 'attunmatched', 'shifts', 'shiftgrid', 'shiftswap', 'leaves', 'ot', 'pen', 'empdocs', 'ins', 'units', 'jobdesc', 'custody', 'reports'],
    acts: ['chatUse', 'empEdit', 'attMark', 'payrollRun', 'leaveApprove', 'otApprove', 'penApprove', 'unitEdit', 'empDocEdit', 'insEdit', 'shiftEdit', 'custodyEdit'] },
];
/* COLL_PAGES subset from server.js: which pages grant each heavy collection.
   Used to predict canColl so the gate asserts both 200s and 403s. */
const COLL_PAGES = {
  patients: ['patients', 'queue', 'inpatient', 'er', 'or', 'lab', 'pharmacy', 'invoices', 'nursing', 'claims', 'insurance'],
  invoices: ['invoices', 'accounts', 'reports'],
  appts: ['queue', 'patients'],
  orders: ['orders', 'lab', 'rad', 'nursing', 'pharmacy'],
  rxs: ['pharmacy'],
};
const canColl = (user, coll) =>
  user.role === 'admin' || user.role === 'dev' || COLL_PAGES[coll].some(p => user.pages.includes(p));

const SEED = { patients: 1400, invoices: 700, appts: 500, orders: 400, rxs: 300 };
const expected = { ...SEED };
const today = new Date().toISOString().slice(0, 10);
const pastDay = n => new Date(Date.UTC(2024, 0, 1) + n * 864e5).toISOString().slice(0, 10);

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-release-gate-data-'));
const PORT = 18600 + Math.floor(Math.random() * 300);
const BASE = 'http://127.0.0.1:' + PORT;
const summary = { ok: false, seed: { ...SEED, total: Object.values(SEED).reduce((a, b) => a + b, 0) },
  users: {}, countsBeforeRestart: null, countsAfterRestart: null,
  updateZip: !!process.env.GATE_UPDATE_ZIP, dataDir: DATA };

const pbk = (pw, salt) => crypto.pbkdf2Sync(pw, salt, 150000, 32, 'sha256').toString('hex');
const mkUser = spec => {
  const salt = crypto.randomBytes(16).toString('hex');
  return { u: spec.u, name: spec.u, role: spec.role,
    perm: { pages: spec.pages.slice(), acts: spec.acts.slice() },
    disabled: false, salt, hash: pbk(PASS, salt), ...(spec.docId ? { docId: spec.docId } : {}) };
};
const fp = u => 'fp-gate-' + u + '-' + 'a'.repeat(40);

async function req(method, p, o = {}) {
  const h = { 'accept-encoding': 'identity' };
  if (o.token) h.Authorization = 'Bearer ' + o.token;
  if (o.dev) h['x-nh-dev'] = o.dev;
  let body;
  if (o.body !== undefined) { body = JSON.stringify(o.body); h['Content-Type'] = 'application/json'; }
  const t = Date.now();
  const r = await fetch(BASE + p, { method, headers: h, body });
  const text = await r.text();
  let j = null; try { j = JSON.parse(text); } catch (_) {}
  return { status: r.status, j, text, bytes: Buffer.byteLength(text), ms: Date.now() - t };
}
const login = u => req('POST', '/api/login', { body: { u, p: PASS, dev: fp(u) } });

let child = null, serverLog = '';
function startServer(serverJs) {
  child = spawn(process.execPath, [serverJs, '--no-open', '--port=' + PORT],
    { env: { ...process.env, NH_DATA_DIR: DATA, NH_HOST: '127.0.0.1',
        PORT: String(PORT), NH_AUTO_APPROVE_DEVICES: '1' },
      stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', d => serverLog += d);
  child.stderr.on('data', d => serverLog += d);
  return child;
}
async function waitHello(label) {
  for (let i = 0; i < 120; i++) {
    try { const r = await req('GET', '/api/hello'); if (r.j && r.j.app) return r; } catch (_) {}
    await new Promise(r => setTimeout(r, 250));
  }
  check(label + ': server answers /api/hello', false, serverLog.slice(-400));
  return null;
}
async function stopServer() {
  if (!child || child.exitCode !== null) return;
  const done = new Promise(r => child.once('exit', r));
  child.kill('SIGTERM');
  const killer = setTimeout(() => { try { child.kill('SIGKILL'); } catch (_) {} }, 8000);
  await done; clearTimeout(killer); child = null;
}

async function listTotal(token, dev, coll) {
  const r = await req('GET', '/api/list?coll=' + coll + '&q=&page=1&size=1', { token, dev });
  return r.j && typeof r.j.total === 'number' ? r.j.total : null;
}
async function counts(token, dev) {
  const out = {};
  for (const coll of Object.keys(SEED)) out[coll] = await listTotal(token, dev, coll);
  return out;
}

async function main() {
  startServer(path.join(SERVER_DIR, 'server.js'));
  const hello = await waitHello('boot');
  if (!hello) return;
  check('boot: fresh data dir asks for setup', hello.j.setup === true, JSON.stringify(hello.j).slice(0, 200));

  /* --- accounts: first admin (loopback setup), gama via /api/dev/init --- */
  const adminRec = mkUser(USERS.find(x => x.u === 'admin'));
  let r = await req('POST', '/api/users', { body: { users: [adminRec] } });
  check('setup: create first admin', r.status === 200 && r.j.ok, r.status + ' ' + JSON.stringify(r.j).slice(0, 200));
  r = await req('POST', '/api/dev/init', { body: { p: PASS } });
  check('setup: create gama via /api/dev/init (loopback)', r.status === 200 && r.j.ok && r.j.u === 'gama',
    r.status + ' ' + JSON.stringify(r.j).slice(0, 200));

  r = await req('POST', '/api/login', { body: { u: 'admin', p: 'WrongPass9', dev: fp('admin') } });
  check('auth: wrong password rejected', r.status === 401, r.status + ' ' + JSON.stringify(r.j).slice(0, 160));
  r = await req('GET', '/api/bootstrap');
  check('auth: bootstrap without session rejected', r.status === 401, r.status);

  r = await login('admin');
  const adminTok = r.j && r.j.token;
  if (!check('setup: admin login for seeding', r.status === 200 && !!adminTok, JSON.stringify(r.j).slice(0, 200))) return;
  const A = { token: adminTok, dev: fp('admin') };

  /* --- seed heavy-ish history through the real save API (mostly past dates,
         so bootstrap must stay light; a few rows land today/open) --- */
  const patients = Array.from({ length: SEED.patients }, (_, i) => ({
    id: i + 1, no: String(10000 + i),
    name: i + 1 === 777 ? 'مريض زبرجد بوابة' : 'مريض بوابة ' + (i + 1),
    phone: '0100' + String(1000000 + i), nid: '2900101' + String(100000 + i),
    sex: i % 2 ? 'أنثى' : 'ذكر', birth: '1990-01-01', gov: 'القاهرة', addr: 'عنوان ' + (i + 1),
    date: pastDay(i % 600),
  }));
  const invoices = Array.from({ length: SEED.invoices }, (_, i) => ({
    id: i + 1, no: 'INV-' + (i + 1), patient: (i % SEED.patients) + 1,
    patientName: 'مريض بوابة ' + ((i % SEED.patients) + 1),
    date: i >= SEED.invoices - 10 ? today : pastDay(i % 600),
    items: [{ name: 'كشف', price: 200, qty: 1 }], total: 200, paid: 200,
  }));
  const appts = Array.from({ length: SEED.appts }, (_, i) => i >= SEED.appts - 10
    ? { id: i + 1, no: 'A-' + (i + 1), patient: i + 1, doctor: 900 + i, clinic: 1,
        date: today, time: '09:00', status: 'waiting' }
    : { id: i + 1, no: 'A-' + (i + 1), patient: (i % SEED.patients) + 1,
        doctor: (i % 25) + 1, clinic: 1, date: pastDay(30),
        time: String(8 + Math.floor(i / 25 / 4)).padStart(2, '0') + ':' + String((Math.floor(i / 25) % 4) * 15).padStart(2, '0'),
        status: 'done' });
  const orders = Array.from({ length: SEED.orders }, (_, i) => ({
    id: i + 1, no: 'O-' + (i + 1), patient: (i % SEED.patients) + 1, kind: 'lab',
    date: pastDay(i % 600), status: i >= SEED.orders - 20 ? 'requested' : 'done',
  }));
  const rxs = Array.from({ length: SEED.rxs }, (_, i) => ({
    id: i + 1, no: 'RX-' + (i + 1), patient: (i % SEED.patients) + 1, doctor: 1,
    date: pastDay(i % 600), status: i >= SEED.rxs - 15 ? 'new' : 'dispensed',
    items: [{ name: 'دواء', qty: 1 }],
  }));
  const seedRows = { patients, invoices, appts, orders, rxs };
  for (const [coll, rows] of Object.entries(seedRows)) {
    let okSeed = true, detail = '';
    for (let s = 0; s < rows.length; s += 500) {
      const rr = await req('POST', '/api/save', { ...A, body: {
        saveId: 'gate-seed-' + coll + '-' + s,
        ops: { [coll]: rows.slice(s, s + 500) }, del: {} } });
      if (!(rr.status === 200 && rr.j && rr.j.ok)) { okSeed = false; detail = rr.status + ' ' + JSON.stringify(rr.j).slice(0, 200); break; }
    }
    check('seed: ' + coll + ' x' + rows.length + ' via /api/save', okSeed, detail);
  }

  /* --- remaining role accounts (full list incl. admin; gama is preserved
         server-side and must not be sent by a non-dev caller) --- */
  const rest = USERS.filter(x => x.u !== 'gama' && x.u !== 'admin').map(mkUser);
  r = await req('POST', '/api/users', { ...A, body: { users: [adminRec, ...rest] } });
  check('setup: create role accounts (reception/cashier/nurse/lab/pharmacist/doctor/hr)',
    r.status === 200 && r.j.ok, r.status + ' ' + JSON.stringify(r.j).slice(0, 200));

  /* --- core pages/assets served --- */
  r = await req('GET', '/');
  check('pages: GET / serves the app shell', r.status === 200 && r.text.includes('app.js'),
    r.status + ' bytes=' + r.bytes);
  r = await req('GET', '/app.js');
  check('pages: GET /app.js served with login code',
    r.status === 200 && r.bytes > 500000 && r.text.includes('renderLogin'),
    r.status + ' bytes=' + r.bytes);
  summary.appJsBytes = r.bytes;
  r = await req('GET', '/net.js');
  check('pages: GET /net.js served with login call',
    r.status === 200 && r.text.includes('/api/login'), r.status + ' bytes=' + r.bytes);

  /* --- every role, end to end --- */
  const sessions = {};
  for (const spec of USERS) {
    const u = spec.u, dev = fp(u), m = {};
    summary.users[u] = m;

    r = await login(u); m.loginMs = r.ms;
    const tok = r.j && r.j.token;
    if (!check(u + ': login', r.status === 200 && !!tok && r.j.u === u,
      r.status + ' ' + JSON.stringify(r.j).slice(0, 200))) continue;
    const auth = { token: tok, dev };

    r = await req('GET', '/'); m.homeMs = r.ms;
    check(u + ': core page / opens', r.status === 200 && r.text.includes('app.js'), r.status);

    r = await req('GET', '/api/bootstrap', auth);
    m.bootstrapMs = r.ms; m.bootstrapBytes = r.bytes;
    const st = (r.j && r.j.state) || {};
    check(u + ': bootstrap ok', r.status === 200 && r.j && r.j.ok === true && !!r.j.state,
      r.status + ' ' + JSON.stringify(r.j).slice(0, 200));
    const inState = c => Array.isArray(st[c]) ? st[c].length : 0;
    m.bootstrapPatientsInState = inState('patients');
    check(u + ': bootstrap does NOT carry all patients (' + inState('patients') + ' < ' + expected.patients + ')',
      inState('patients') < expected.patients);
    const heavyWhole = Object.keys(SEED).filter(c => inState(c) >= expected[c]);
    check(u + ': no heavy collection arrives whole in bootstrap state',
      heavyWhole.length === 0, heavyWhole.join(','));
    const todayPats = r.j && r.j.today && Array.isArray(r.j.today.patients) ? r.j.today.patients.length : 0;
    m.bootstrapTodayPatients = todayPats;
    check(u + ': bootstrap today-slice patients < total (' + todayPats + ' < ' + expected.patients + ')',
      todayPats < expected.patients);
    if (u === 'gama' || u === 'admin') {
      const d = ((r.j && r.j.deferred) || []).find(x => x.coll === 'patients');
      if (d && d.count === expected.patients) check(u + ': deferred reports all patients (' + d.count + ')', true);
      else warn(u + ': deferred patients count', JSON.stringify(r.j && r.j.deferred));
    }

    /* list page + search, with canColl expectations per collection */
    for (const coll of Object.keys(SEED)) {
      const lr = await req('GET', '/api/list?coll=' + coll + '&q=&page=1&size=5', auth);
      if (coll === 'patients') m.listPatientsMs = lr.ms;
      if (canColl(spec, coll)) {
        const expTotal = (u === 'doctor' && coll === 'patients') ? 20 : expected[coll]; /* 0.36.235: doctor scope server-side */
        check(u + ': /api/list ' + coll + ' page=1 total=' + expTotal,
          lr.status === 200 && lr.j && lr.j.ok === true && lr.j.total === expTotal &&
            Array.isArray(lr.j.rows) && lr.j.rows.length === 5 && lr.j.page === 1 && lr.j.size === 5,
          lr.status + ' ' + JSON.stringify(lr.j).slice(0, 200));
      } else {
        check(u + ': /api/list ' + coll + ' denied (no page grants it)',
          lr.status === 403 && lr.j && lr.j.ok === false,
          lr.status + ' ' + JSON.stringify(lr.j).slice(0, 160));
      }
    }
    if (canColl(spec, 'patients')) {
      const sr = await req('GET', '/api/list?coll=patients&q=' + encodeURIComponent('زبرجد') + '&page=1&size=30', auth);
      m.listSearchMs = sr.ms;
      check(u + ': /api/list patients search finds the seeded patient',
        sr.status === 200 && sr.j && sr.j.ok === true &&
          (u === 'doctor' ? sr.j.total === 0 : (sr.j.total >= 1 && sr.j.rows.some(x => +x.id === 777))),
        sr.status + ' ' + JSON.stringify(sr.j).slice(0, 200));
      const p2 = await req('GET', '/api/list?coll=patients&q=&page=2&size=30', auth);
      check(u + ': /api/list patients page=2 is a different slice',
        p2.status === 200 && p2.j && p2.j.rows.length === (u === 'doctor' ? 0 : 30) && p2.j.page === 2,
        p2.status + ' ' + JSON.stringify(p2.j).slice(0, 160));
    }

    r = await req('GET', '/api/home-kpis?date=' + today, auth);
    m.kpisMs = r.ms;
    check(u + ': /api/home-kpis ok', r.status === 200 && r.j && r.j.ok === true &&
      r.j.kpis && typeof r.j.kpis === 'object' && Object.keys(r.j.kpis).length > 0,
      r.status + ' ' + JSON.stringify(r.j).slice(0, 200));
    if ((u === 'admin' || u === 'gama') && r.j && r.j.kpis && 'patients' in r.j.kpis)
      check(u + ': home-kpis patients count = ' + expected.patients,
        r.j.kpis.patients === expected.patients, JSON.stringify(r.j.kpis).slice(0, 200));

    /* logout must kill the token, then login again must work */
    r = await req('POST', '/api/logout', auth);
    check(u + ': logout', r.status === 200 && r.j && r.j.ok === true, r.status);
    r = await req('GET', '/api/bootstrap', auth);
    check(u + ': old token dead after logout', r.status === 401, r.status);
    r = await login(u); m.reloginMs = r.ms;
    const tok2 = r.j && r.j.token;
    check(u + ': login again after logout', r.status === 200 && !!tok2, r.status);
    if (tok2) {
      sessions[u] = { token: tok2, dev };
      const b2 = await req('GET', '/api/bootstrap', sessions[u]);
      check(u + ': bootstrap after re-login', b2.status === 200 && b2.j && b2.j.ok === true, b2.status);
    }
  }

  /* --- save a patient + invoice as reception, then as admin --- */
  for (const [who, baseId] of [['reception', 900001], ['admin', 900002]]) {
    const s = sessions[who];
    if (!check(who + ': session available for save checks', !!s)) continue;
    r = await req('POST', '/api/save', { ...s, body: { saveId: 'gate-save-' + who,
      ops: {
        patients: [{ id: baseId, no: String(baseId), name: 'مريض بوابة جديد ' + who,
          phone: '0100999000' + baseId % 10, date: today }],
        invoices: [{ id: baseId, no: 'INV-GATE-' + who, patient: baseId,
          patientName: 'مريض بوابة جديد ' + who, date: today,
          items: [{ name: 'كشف', price: 250, qty: 1 }], total: 250, paid: 0 }],
      }, del: {} } });
    check(who + ': save patient + invoice via /api/save',
      r.status === 200 && r.j && r.j.ok === true, r.status + ' ' + JSON.stringify(r.j).slice(0, 250));
    if (r.j && r.j.ok) { expected.patients++; expected.invoices++; }
  }
  if (sessions.admin) {
    const c = await counts(sessions.admin.token, sessions.admin.dev);
    check('counts after saves match expectation',
      Object.keys(SEED).every(k => c[k] === expected[k]),
      JSON.stringify({ got: c, expected }));
    summary.countsBeforeRestart = c;
  }

  /* --- update-from-previous simulation: restart on the same data dir.
         With GATE_UPDATE_ZIP, unpack it over a COPY of the server dir and
         boot that copy against the same data (program replaced, data kept). --- */
  let bootJs = path.join(SERVER_DIR, 'server.js');
  if (process.env.GATE_UPDATE_ZIP) {
    const zip = process.env.GATE_UPDATE_ZIP;
    const copyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-release-gate-update-'));
    summary.updateCopyDir = copyDir;
    try {
      fs.cpSync(SERVER_DIR, copyDir, { recursive: true,
        filter: src => !src.includes(path.sep + 'dist') && !src.includes(path.sep + 'test') });
      try { execFileSync('unzip', ['-o', '-q', zip, '-d', copyDir], { stdio: 'pipe' }); }
      catch (_) { execFileSync('python3', ['-m', 'zipfile', '-e', zip, copyDir], { stdio: 'pipe' }); }
      const candidates = [path.join(copyDir, 'server.js'),
        path.join(copyDir, 'El-Nahas-Server', 'server.js')];
      bootJs = candidates.find(p => fs.existsSync(p)) || bootJs;
      check('update: GATE_UPDATE_ZIP unpacked over server copy', bootJs.startsWith(copyDir), bootJs);
    } catch (e) {
      check('update: GATE_UPDATE_ZIP unpacked over server copy', false, e.message);
    }
  }
  await stopServer();
  startServer(bootJs);
  const hello2 = await waitHello('restart');
  if (hello2) {
    check('restart: data dir still has users (no setup screen)', hello2.j.setup === false,
      JSON.stringify(hello2.j).slice(0, 200));
    for (const u of ['gama', 'admin', 'reception']) {
      r = await login(u);
      const tok = r.j && r.j.token;
      check('restart: ' + u + ' login after restart/update', r.status === 200 && !!tok, r.status);
      if (tok) sessions[u] = { token: tok, dev: fp(u) };
    }
    if (sessions.admin) {
      const c2 = await counts(sessions.admin.token, sessions.admin.dev);
      summary.countsAfterRestart = c2;
      check('restart: record counts unchanged (data survives restart/update)',
        Object.keys(SEED).every(k => c2[k] === expected[k]) &&
          JSON.stringify(c2) === JSON.stringify(summary.countsBeforeRestart),
        JSON.stringify({ before: summary.countsBeforeRestart, after: c2, expected }));
      const b = await req('GET', '/api/bootstrap', sessions.admin);
      check('restart: admin bootstrap ok, patients still not whole in state',
        b.status === 200 && b.j && b.j.ok === true &&
          (!Array.isArray(b.j.state.patients) || b.j.state.patients.length < expected.patients),
        b.status);
    }
  }

  check('server log has no ReferenceError', !/ReferenceError|is not defined/.test(serverLog),
    serverLog.slice(-300));
}

main()
  .catch(e => { fail++; console.log('FAIL gate crashed — ' + (e && e.stack || e)); })
  .finally(async () => {
    await stopServer();
    if (!process.env.GATE_KEEP) {
      try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (_) {}
      if (summary.updateCopyDir) try { fs.rmSync(summary.updateCopyDir, { recursive: true, force: true }); } catch (_) {}
    }
    summary.ok = fail === 0;
    summary.pass = pass; summary.fail = fail;
    summary.durationMs = Date.now() - T0;
    console.log(pass + '/' + (pass + fail) + (fail ? ' — RELEASE GATE FAILED' : ' — RELEASE GATE PASSED'));
    console.log('SUMMARY_JSON ' + JSON.stringify(summary));
    process.exit(fail ? 1 : 0);
  });
