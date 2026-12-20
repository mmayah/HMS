/* conn-banner-234 — «مفيش اتصال بالسيرفر» الكاذب بعد الدخول على بيانات الحمل.
   السبب: store() كان بيضيف docs:[] لكل مريض (22 ألف) فيبانوا كلهم «متعدلين»،
   وأي حفظ بعدها يبعت 22 ألف سجل (15MB) فيعدي مهلة العميل ويخنق السيرفر
   فالـpoll يفشل ويظهر الشريط الأحمر. وكمان hasPending كان بيمسح كل السجلات.
   التشغيل: node server/test/conn-banner-234.test.mjs */
import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.join(HERE, '..', 'client', 'net.js'), 'utf8');
const APP = fs.readFileSync(path.join(HERE, '..', '..', 'docs', 'nahhas', 'app.js'), 'utf8');
let passed = 0, failed = 0;
const ok = (c, n, x) => { if (c) { passed++; console.log('  ✔ ' + n); } else { failed++; console.log('  ✖ ' + n + (x ? ' — ' + x : '')); } };

function loadNet() {
  const store = new Map([['nh.tk', 'tok']]);
  const el = () => ({ style: {}, className: '', id: '', innerHTML: '', textContent: '', querySelector: () => el(), appendChild() {}, insertBefore() {}, remove() {} });
  const sandbox = {
    console, setTimeout, clearTimeout, setInterval, clearInterval, AbortController, URL, JSON, Math, Date, Map, Set, Promise, Number, String, Object, Array,
    crypto: globalThis.crypto,
    location: { host: 'localhost:8080', origin: 'http://localhost:8080', port: '8080', reload() {} },
    navigator: { userAgent: 'test' },
    localStorage: { getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
    document: { hidden: false, activeElement: null, getElementById: () => null, createElement: () => el(), querySelector: () => null, addEventListener() {}, head: el(), body: el() },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, version: 5, seq: 100, epoch: 'e1' }) }),
  };
  sandbox.window = sandbox; sandbox.__NH_TEST__ = true; sandbox.ARR = ['patients', 'invoices', 'govs'];
  sandbox.addEventListener = () => {};
  vm.createContext(sandbox); vm.runInContext(SRC, sandbox, { filename: 'net.js' });
  return sandbox;
}
const sb = loadNet(); const T = sb.NH._test;
const N = 22000;
const baseRows = Array.from({ length: N }, (_, i) => ({ id: i + 1, name: 'مريض ' + (i + 1), phone: '0100' + i, rev: 1 }));
const localRows = baseRows.map(r => ({ ...r, docs: [] })); /* تطبيع store() */
const mkCtx = rows => ({
  S: { patients: rows, invoices: [], govs: [], cfg: {}, _id: {}, _del: { patients: [], invoices: [], govs: [] } },
  BASE: new Map([['patients', new Map(baseRows.map(r => [r.id, JSON.stringify(r)]))], ['invoices', new Map()], ['govs', new Map()]]),
  SBASE: new Map([['patients', new Map(baseRows.map(r => [r.id, JSON.stringify(r)]))], ['invoices', new Map()], ['govs', new Map()]]),
  MB: { cfg: '{}', govs: '[]', ids: '{}' }, SEEN: { patients: 1, invoices: 1, govs: 1, cfg: 1, _id: 1 },
  VER: 5, SEQ: 100, EPOCH: 'e1', SIG: 'sig', WRITABLE: null,
});
T.setCtx(mkCtx(localRows));
const t0 = Date.now(); const p = T.buildPayload(); const ms = Date.now() - t0;
ok(p === null, 'docs:[] على 22 ألف مريض = مفيش حفظة أصلًا', p && JSON.stringify(Object.keys(p.ops)));
console.log('    buildPayload scan: ' + ms + 'ms');
ok(sb.NH.pending() === false, 'hasPending من غير حفظ = false (من غير مسح سجلات)');
/* تعديل حقيقي واحد يتبعت لوحده */
const rows2 = localRows.map(r => ({ ...r })); rows2[10] = { ...rows2[10], phone: '0111' };
T.setCtx(mkCtx(rows2));
const p2 = T.buildPayload();
ok(p2 && p2.ops.patients && p2.ops.patients.length === 1 && p2.ops.patients[0].id === 11,
  'تعديل حقيقي واحد = سجل واحد في الحفظة', p2 && JSON.stringify(Object.keys(p2.ops || {})));
/* docs حقيقية (عقد عضوية) تعديل يتبعت */
const rows3 = localRows.map(r => ({ ...r })); rows3[0] = { ...rows3[0], docs: [{ id: 1, kind: 'contract' }] };
T.setCtx(mkCtx(rows3));
const p3 = T.buildPayload();
ok(p3 && p3.ops.patients && p3.ops.patients.length === 1, 'docs فيها عقد = تعديل حقيقي يتبعت');
/* مصدر app.js: رحلة المريض من شريحة اليوم + docs غير قابلة للعد */
ok(/journey:\[\]/.test(APP), 'رحلة المريض ما بتحمّلش التاريخ كله (journey:[])');
ok(APP.includes("enumerable:false,configurable:true,writable:true"), 'تطبيع docs غير enumerable في store()');
console.log(`\nconn-banner-234: ${passed}/${passed + failed}`);
process.exit(failed ? 1 : 0);
