/* 0.36.232 stability/lazy: heavy history does not load at login.
   - buildPayload on a lazy collection: new/edited known rows save, deletes never.
   - mergeRemote (full pull) clears lazy for collections it actually delivered.
   - app go() ensures page collections; home/devset/settings need none. */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.join(HERE, '..', 'client', 'net.js'), 'utf8');
const APP = fs.readFileSync(path.join(HERE, '..', '..', 'docs', 'nahhas', 'app.js'), 'utf8');
let pass = 0, fail = 0;
const ok = (c, n, x) => { c ? (pass++, console.log('✔ ' + n)) : (fail++, console.log('✖ ' + n + (x ? ' — ' + x : ''))); };

function loadNet() {
  const store = new Map();
  const el = () => ({ style: {}, className: '', id: '', innerHTML: '', textContent: '',
    querySelector: () => el(), appendChild() {}, insertBefore() {}, remove() {} });
  const sandbox = {
    console, setTimeout, clearTimeout, setInterval, clearInterval,
    AbortController, URL, JSON, Math, Date, Map, Set, Promise, Number, String, Object, Array,
    crypto: globalThis.crypto,
    location: { host: 'localhost:8080', origin: 'http://localhost:8080', port: '8080', reload() {} },
    navigator: { userAgent: 'test' },
    localStorage: { getItem: k => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
    document: { hidden: false, activeElement: null, getElementById: () => null,
      createElement: () => el(), querySelector: () => null, addEventListener: () => {},
      head: el(), body: el() },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }),
    ARR: ['patients', 'invoices', 'govs'],
  };
  sandbox.window = sandbox; sandbox.__NH_TEST__ = true;
  sandbox.addEventListener = () => {};
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox, { filename: 'net.js' });
  return sandbox;
}
const w = loadNet();
const T = w.NH._test;
const baseOf = rows => new Map(rows.map(r => [+r.id, JSON.stringify(r)]));
function ctx(S, baseRows, deferred) {
  const BASE = new Map(), SBASE = new Map();
  for (const c of ['patients', 'invoices', 'govs']) {
    BASE.set(c, baseOf(baseRows[c] || []));
    SBASE.set(c, baseOf(baseRows[c] || []));
  }
  T.setCtx({ S, BASE, SBASE, MB: { cfg: 'null', govs: 'null', ids: 'null' },
    SEEN: { patients: 1, invoices: 1 }, VER: 1, SEQ: 1, EPOCH: 'e', SIG: 's',
    WRITABLE: null, DEFERRED: deferred, LAZY_COUNTS: { patients: 22000 } });
}
/* lazy patients: slice row edited + new row added + slice row removed locally */
{
  const slice = [{ id: 1, name: 'أ' }, { id: 2, name: 'ب' }];
  const S = { patients: [{ id: 1, name: 'أ معدّل' }, { id: 3, name: 'جديد' }],
    invoices: [], govs: [], _del: {} };
  ctx(S, { patients: slice }, ['patients']);
  const p = T.buildPayload();
  ok(!!p && p.ops.patients && p.ops.patients.length === 2, 'كسول: الجديد والمعدّل المعروف يتبعتوا', JSON.stringify(p && p.ops));
  ok(!p.del.patients, 'كسول: مفيش حذف من عرض جزئي أبدًا', JSON.stringify(p && p.del));
  ok((p.newIds.patients || []).includes(3), 'كسول: الجديد متعلم newId');
}
/* loaded patients: delete works as before */
{
  const rows = [{ id: 1, name: 'أ' }, { id: 2, name: 'ب' }];
  const S = { patients: [{ id: 1, name: 'أ' }], invoices: [], govs: [], _del: {} };
  ctx(S, { patients: rows }, []);
  const p = T.buildPayload();
  ok(!!p && JSON.stringify(p.del.patients) === '[2]', 'محمّل: الحذف شغال زي ما هو', JSON.stringify(p && p.del));
}
/* full pull clears lazy only for delivered collections */
{
  const S = { patients: [], invoices: [], govs: [], _del: {} };
  ctx(S, {}, ['patients', 'invoices']);
  T.mergeRemote({ patients: [{ id: 9, name: 'س' }], govs: [] });
  const d = T.getCtx().DEFERRED;
  ok(!d.includes('patients') && d.includes('invoices'), 'سحب كامل يفك كسل اللي وصله بس', JSON.stringify(d));
}
/* static wiring */
ok(APP.includes('const PAGE_COLLS=') && APP.includes('function lazyNeed(r)'), 'خريطة صفحات→مجموعات موجودة');
ok(/today:\[\]/.test(APP) && /devset:\[\]/.test(APP) && /settings:\[\]/.test(APP), 'الرئيسية وGAMA والإعدادات من غير تحميل ثقيل');
ok(APP.includes('NH.ensure(_need)'), 'go() بيحمّل مجموعات الصفحة قبل العرض');
ok(SRC.includes('تسجيل الكسول بس') && !SRC.includes('if (deferred.length) startDeferredLoad'), 'مفيش تحميل تلقائي لكل الثقيل عند الدخول');
ok(SRC.includes("'/api/list'") && SRC.includes("'/api/home-kpis?date='"), 'بحث ومؤشرات من السيرفر');
ok(SRC.includes('lazy:[...DEFERRED]'), 'الكاش بيفتكر الكسول (ميرجعش جزئي كأنه كامل)');
console.log(pass + '/' + (pass + fail));
process.exit(fail ? 1 : 0);
