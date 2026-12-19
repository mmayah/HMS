/* 0.36.233: دخول/خروج 5 مرات على بيانات ثقيلة (سجل تدقيق 20ألف + مرضى/فواتير).
   أول دخول bootstrap خفيف، اللي بعده من كاش الجهاز، وسجل التدقيق ما يتحمّلش
   عند الدخول أبدًا (كسول لصفحة النشاط بس). قياس زمن كل دخول لحد الجاهزية. */
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import vm from 'node:vm'; import crypto from 'node:crypto'; import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const NET = fs.readFileSync(path.join(HERE, '..', 'client', 'net.js'), 'utf8');
let pass = 0, fail = 0;
const ok = (c, n, x) => { c ? (pass++, console.log('✔ ' + n)) : (fail++, console.log('✖ ' + n + (x ? ' — ' + x : ''))); };

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-entry-'));
const PORT = 18600 + Math.floor(Math.random() * 300), BASE = 'http://127.0.0.1:' + PORT;
const pbk = (p, s) => crypto.pbkdf2Sync(p, s, 150000, 32, 'sha256').toString('hex');
const salt = crypto.randomBytes(16).toString('hex');
const admin = { u: 'admin', name: 'admin', role: 'admin', perm: { pages: [], acts: [] }, disabled: false, salt, hash: pbk('Pass1234', salt) };
const fp = 'fp-entry-' + 'a'.repeat(40);
async function req(m, p, o = {}) {
  const h = {}; if (o.t) h.Authorization = 'Bearer ' + o.t; if (o.d) h['x-nh-dev'] = o.d;
  let body; if (o.body !== undefined) { body = JSON.stringify(o.body); h['Content-Type'] = 'application/json'; }
  const r = await fetch(BASE + p, { method: m, headers: h, body });
  let j = null; try { j = JSON.parse(await r.text()); } catch {}
  return { status: r.status, j };
}
const child = spawn(process.execPath, [path.join(HERE, '..', 'server.js'), '--no-open', '--port=' + PORT],
  { env: { ...process.env, NH_DATA_DIR: DATA, NH_HOST: '127.0.0.1', PORT: String(PORT), NH_AUTO_APPROVE_DEVICES: '1' },
    stdio: ['ignore', 'pipe', 'pipe'] });
let out = ''; child.stdout.on('data', d => out += d); child.stderr.on('data', d => out += d);

/* جهاز واحد ثابت: localStorage + IndexedDB بيستمروا بين مرات الدخول */
const lsStore = new Map(), idbStore = new Map();
function fakeIDB() {
  return { open() {
    const rq = {};
    setTimeout(() => {
      rq.result = {
        createObjectStore() {},
        transaction() {
          const tx = { oncomplete: null, onerror: null };
          tx.objectStore = () => ({
            put(v, k) { idbStore.set(k, v); setTimeout(() => tx.oncomplete && tx.oncomplete(), 0); },
            get(k) { const g = {}; setTimeout(() => { g.result = idbStore.get(k); g.onsuccess && g.onsuccess(); }, 0); return g; },
          });
          return tx;
        },
        close() {},
      };
      if (rq.onupgradeneeded) rq.onupgradeneeded();
      if (rq.onsuccess) rq.onsuccess();
    }, 0);
    return rq;
  } };
}
function freshClient(fetchLog) {
  const el = () => ({ style: {}, className: '', id: '', innerHTML: '', textContent: '',
    querySelector: () => el(), appendChild() {}, insertBefore() {}, remove() {} });
  const sb = {
    console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval,
    AbortController, URL, JSON, Math, Date, Map, Set, Promise, Number, String, Object, Array,
    crypto: globalThis.crypto, indexedDB: fakeIDB(),
    location: { host: '127.0.0.1:' + PORT, origin: BASE, port: String(PORT), reload() {} },
    navigator: { userAgent: 'entry-test' },
    localStorage: { getItem: k => (lsStore.has(k) ? lsStore.get(k) : null),
      setItem: (k, v) => lsStore.set(k, String(v)), removeItem: k => lsStore.delete(k) },
    document: { hidden: false, activeElement: null, getElementById: () => null,
      createElement: () => el(), querySelector: () => null, addEventListener: () => {},
      head: el(), body: el() },
    fetch: async (url, opt) => { fetchLog.push(String(url)); return fetch(BASE + url, opt); },
    emptyState: () => ({ cfg: {}, govs: [], _id: {} }),
  };
  sb.window = sb; sb.addEventListener = () => {};
  vm.createContext(sb);
  vm.runInContext(NET, sb, { filename: 'net.js' });
  return sb;
}
try {
  for (let i = 0; i < 60; i++) { try { const r = await req('GET', '/api/hello'); if (r.j && r.j.app) break; } catch {} await new Promise(r => setTimeout(r, 250)); }
  await req('POST', '/api/users', { body: { users: [admin] } });
  let r = await req('POST', '/api/login', { body: { u: 'admin', p: 'Pass1234', dev: fp } });
  const T = r.j.token;
  const today = new Date().toISOString().slice(0, 10);
  const seed = {
    patients: Array.from({ length: 5000 }, (_, i) => ({ id: i + 1, name: 'مريض ' + (i + 1), no: String(i + 1) })),
    invoices: Array.from({ length: 8000 }, (_, i) => ({ id: i + 1, no: 'INV-' + i, patient: (i % 5000) + 1, date: i < 20 ? today : '2025-01-15', items: [{ name: 'كشف', price: 100, qty: 1 }], paid: 0 })),
  };
  for (const [c, rows] of Object.entries(seed))
    for (let i = 0; i < rows.length; i += 2000) {
      r = await req('POST', '/api/save', { t: T, d: fp, body: { saveId: 'seed' + c + i, ops: { [c]: rows.slice(i, i + 2000) }, del: {} } });
      if (r.status !== 200) ok(false, 'seed ' + c, r.status + ' ' + JSON.stringify(r.j).slice(0, 160));
    }
  /* سجل التدقيق كتابة سيرفر بس — زرع مباشر في القاعدة زي بيانات الحمل */
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path.join(DATA, 'nahhas.db'));
  const ins = db.prepare('INSERT OR REPLACE INTO rec(coll,id,json) VALUES(?,?,?)');
  db.exec('BEGIN');
  for (let i = 1; i <= 20000; i++)
    ins.run('audit', i, JSON.stringify({ id: i, action: 'edit', at: today + 'T10:00:00', u: 'admin', detail: 'عملية ' + i }));
  db.exec('COMMIT'); db.close();
  const times = [];
  for (let n = 1; n <= 5; n++) {
    const log = [];
    const sb = freshClient(log);
    const t0 = Date.now();
    const lr = await sb.NH.login('admin', 'Pass1234');
    const ms = Date.now() - t0; times.push(ms);
    const S = sb.NH.state();
    ok(lr.ok, 'دخول ' + n + ' نجح (' + ms + 'ms)', JSON.stringify(lr));
    ok(sb.NH.lazy().includes('audit'), 'دخول ' + n + ': سجل التدقيق كسول ما اتحمّلش');
    ok(!S || !(S.audit || []).length, 'دخول ' + n + ': صفر سجلات تدقيق في الذاكرة', String(S && (S.audit || []).length));
    ok(!log.some(u => u.includes('boot-chunk')), 'دخول ' + n + ': مفيش تحميل دفعات تاريخ عند الدخول', log.join(','));
    if (n > 1) ok(!log.some(u => u.includes('/api/bootstrap')), 'دخول ' + n + ': من كاش الجهاز من غير bootstrap', log.join(','));
    ok(ms < 5000, 'دخول ' + n + ' جاهز في أقل من 5 ثواني', ms + 'ms');
    sb.NH.clearSession();
    await new Promise(r2 => setTimeout(r2, 300));   /* كاش يلحق يتكتب */
  }
  console.log('entry times ms:', times.join(', '));
  ok(!/ReferenceError|is not defined/.test(out), 'مفيش أخطاء في سجل السيرفر', out.slice(-300));
} finally { child.kill('SIGTERM'); }
console.log(pass + '/' + (pass + fail));
process.exit(fail ? 1 : 0);
