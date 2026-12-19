/* 0.36.233: الرئيسية على بيانات حمل كاملة (431 ألف سجل) من غير مهمة طويلة.
   قبل الإصلاح: patDues ‏17ث، الدفتر 54ث، store/SNAP مع كل نداء.
   البوابة: كل جزء من رندر الرئيسية < 200ms في Node (جهاز محمد أبطأ، فالهامش مهم). */
import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.join(HERE, '..', '..', 'docs', 'nahhas', 'app.js'), 'utf8');
let pass = 0, fail = 0;
const ok = (c, n, x) => { c ? (pass++, console.log('✔ ' + n)) : (fail++, console.log('✖ ' + n + (x ? ' — ' + x : ''))); };
const el = () => ({ style: { setProperty() {} }, classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, dataset: {},
  appendChild() {}, insertBefore() {}, remove() {}, querySelector: () => null, querySelectorAll: () => [],
  addEventListener() {}, setAttribute() {}, getAttribute: () => null, innerHTML: '', textContent: '' });
const ls = new Map();
const sb = { console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval, AbortController,
  URL, JSON, Math, Date, Map, Set, Promise, Number, String, Object, Array, Intl, TextEncoder, TextDecoder,
  crypto: globalThis.crypto, location: { host: 'x', origin: 'http://x', hash: '', reload() {} },
  navigator: { userAgent: 't', language: 'ar' },
  localStorage: { getItem: k => ls.get(k) ?? null, setItem: (k, v) => ls.set(k, String(v)), removeItem: k => ls.delete(k) },
  sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  document: { hidden: false, activeElement: null, body: el(), head: el(), documentElement: el(),
    getElementById: () => el(), createElement: () => el(), querySelector: () => null,
    querySelectorAll: () => [], addEventListener() {} },
  fetch: async () => ({ ok: true, json: async () => ({}) }), alert() {}, confirm: () => true, prompt: () => null,
  requestIdleCallback: f => setTimeout(f, 0), history: { pushState() {}, replaceState() {} },
  innerWidth: 1400, innerHeight: 900, scrollTo() {} };
sb.window = sb; sb.self = sb; sb.addEventListener = () => {};
sb.matchMedia = () => ({ matches: false, addEventListener() {} });
vm.createContext(sb);
vm.runInContext(SRC, sb, { filename: 'app.js' });
const today = new Date().toISOString().slice(0, 10);
const S = sb.emptyState();
S.patients = Array.from({ length: 22000 }, (_, i) => ({ id: i + 1, name: 'مريض ' + (i + 1), no: String(i + 1), created: today }));
S.invoices = Array.from({ length: 58000 }, (_, i) => ({ id: i + 1, no: 'INV-' + (i + 1), patient: (i % 22000) + 1, date: i < 35 ? today : '2025-06-15', items: [{ name: 'كشف', price: 200, qty: 1 }], paid: i % 2 ? 200 : 0, created: today }));
S.pays = Array.from({ length: 58408 }, (_, i) => ({ id: i + 1, invoice: (i % 58000) + 1, amt: 50, date: i < 40 ? today : '2025-06-16', method: 'cash' }));
S.appts = Array.from({ length: 58964 }, (_, i) => ({ id: i + 1, patient: (i % 22000) + 1, clinic: 1, date: i < 64 ? today : '2025-06-15', status: i < 8 ? 'waiting' : 'done', no: String(i + 1) }));
S.orders = Array.from({ length: 28000 }, (_, i) => ({ id: i + 1, patient: (i % 22000) + 1, date: '2025-06-15', status: 'requested', kind: 'lab', no: 'O' + i }));
S.rxs = Array.from({ length: 19000 }, (_, i) => ({ id: i + 1, patient: (i % 22000) + 1, date: '2025-06-15', status: 'new', no: 'RX' + i }));
S.moves = Array.from({ length: 32000 }, (_, i) => ({ id: i + 1, item: (i % 520) + 1, qty: 1, type: i % 2 ? 'out' : 'in', date: '2025-06-15', cost: 10 }));
S.items = Array.from({ length: 520 }, (_, i) => ({ id: i + 1, name: 'صنف ' + (i + 1), min: 5, buy: 10, unit: 'علبة' }));
S.att = Array.from({ length: 71633 }, (_, i) => ({ id: i + 1, emp: (i % 180) + 1, date: '2025-06-15', status: 'present' }));
S.attPunch = Array.from({ length: 38023 }, (_, i) => ({ id: i + 1, emp: (i % 180) + 1, date: '2025-06-15' }));
S.audit = Array.from({ length: 20000 }, (_, i) => ({ id: i + 1, action: 'edit', at: today + 'T10:00:00', u: 'admin' }));
S.expenses = Array.from({ length: 6500 }, (_, i) => ({ id: i + 1, amt: 100, date: i < 5 ? today : '2025-06-15', method: 'cash' }));
S.admissions = Array.from({ length: 6524 }, (_, i) => ({ id: i + 1, patient: (i % 22000) + 1, status: i < 24 ? 'active' : 'out', date: '2025-06-15' }));
S.er = Array.from({ length: 8500 }, (_, i) => ({ id: i + 1, patient: (i % 22000) + 1, status: i < 5 ? 'waiting' : 'done', date: '2025-06-15' }));
S.surgeries = Array.from({ length: 3200 }, (_, i) => ({ id: i + 1, patient: (i % 22000) + 1, date: i < 6 ? today : '2025-06-15', status: 'scheduled' }));
S.employees = Array.from({ length: 180 }, (_, i) => ({ id: i + 1, name: 'موظف ' + (i + 1) }));
sb.__S = S;
sb.__NH_KPIS = { date: today, dues: 4339800, compDue: 0, unbilled: 0 };
vm.runInContext('store=function(){return __S};curUser=function(){return {u:"admin",name:"admin",role:"admin"}}', sb);
const run = (name, code, budget) => {
  const t0 = Date.now(); let r;
  try { r = vm.runInContext(code, sb); } catch (e) { ok(false, name, e.message); return; }
  const ms = Date.now() - t0;
  ok(ms < budget, name + ' ' + ms + 'ms < ' + budget + 'ms', String(r).slice(0, 40));
};
run('patDues خطي', 'patDues(__S)', 1000);
run('VToday كاملة', 'VToday().length', 200);
run('VToday تاني مرة (كاش)', 'VToday().length', 200);
run('شريط النشاط', 'tickAuto(__S).length', 200);
run('حماية البيانات', 'VTodayProtect().length', 200);
run('مخزون منخفض مفهرس', '__S.items.filter(i=>stockAvail(__S,i.id)<=(+i.min||0)).length', 200);
run('الدفتر (صفحة حسابات بس)', 'ledger(__S).length', 5000);
console.log(pass + '/' + (pass + fail));
process.exit(fail ? 1 : 0);
