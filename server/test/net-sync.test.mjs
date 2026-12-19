/* net-sync.test.mjs — اختبارات طبقة مزامنة العميل (server/client/net.js)
   التشغيل: node server/test/net-sync.test.mjs
   بيحمّل net.js في بيئة متصفح وهمية وبيقارن applyDelta بـ mergeRemote
   على نفس التسلسلات: إنشاء/تعديل/مسح/متسخ/ميتا/شواهد، + خروج وXSS. */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.join(HERE, '..', 'client', 'net.js'), 'utf8');
const COLLS = ['patients', 'invoices', 'govs'];

let passed = 0, failed = 0;
function ok(cond, name, extra) {
  if (cond) { passed++; console.log('  ✔ ' + name); }
  else { failed++; console.log('  ✖ ' + name + (extra ? ' — ' + extra : '')); }
}
function eq(a, b, name) {
  const sa = JSON.stringify(a), sb = JSON.stringify(b);
  ok(sa === sb, name, sa === sb ? '' : '\n    delta: ' + sa + '\n    full : ' + sb);
}
const clone = x => JSON.parse(JSON.stringify(x));

function loadNet({ arr = COLLS, storage = {}, events = [], fetchImpl = null } = {}) {
  const store = new Map(Object.entries(storage));
  const el = () => ({
    style: {}, className: '', id: '', innerHTML: '', textContent: '',
    querySelector: () => el(), appendChild() {}, insertBefore() {}, remove() {},
  });
  const sandbox = {
    console, setTimeout, clearTimeout, setInterval, clearInterval,
    AbortController, URL, JSON, Math, Date, Map, Set, Promise, Number, String, Object, Array,
    crypto: globalThis.crypto,
    location: { host: 'localhost:8080', origin: 'http://localhost:8080', port: '8080', reload() {} },
    navigator: { userAgent: 'test' },
    localStorage: {
      getItem: k => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { events.push(['set', k]); store.set(k, String(v)); },
      removeItem: k => { events.push(['remove', k]); store.delete(k); },
    },
    document: {
      hidden: false, activeElement: null,
      getElementById: () => null, createElement: () => el(),
      querySelector: () => null, addEventListener: (t, f) => { (sandbox.__docHandlers[t] = sandbox.__docHandlers[t] || []).push(f); },
      head: el(), body: el(),
    },
    fetch: fetchImpl || (async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) })),
  };
  sandbox.window = sandbox;
  sandbox.__NH_TEST__ = true;
  sandbox.__handlers = {}; sandbox.__docHandlers = {};
  sandbox.addEventListener = (t, f) => { (sandbox.__handlers[t] = sandbox.__handlers[t] || []).push(f); };
  if (arr) sandbox.ARR = arr;
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox, { filename: 'net.js' });
  return sandbox;
}

/* ---------- بناء سياق بداية من حالة سيرفر R0 + تعديلات محلية ---------- */
function ctxFrom(R0, mutateLocal) {
  const S = clone(R0);
  S._del = {};
  for (const c of COLLS) {
    S._del[c] = (S[c] || []).filter(r => r.deleted);
    S[c] = (S[c] || []).filter(r => !r.deleted);
  }
  if (mutateLocal) mutateLocal(S);
  const BASE = new Map(), SBASE = new Map();
  for (const c of COLLS) {
    BASE.set(c, new Map((R0[c] || []).map(r => [+r.id, JSON.stringify(r)])));
    SBASE.set(c, new Map((R0[c] || []).map(r => [+r.id, JSON.stringify(r)])));
  }
  return {
    S, BASE, SBASE,
    MB: { cfg: JSON.stringify(R0.cfg || null), govs: JSON.stringify(R0.govs || null), ids: JSON.stringify(R0._id || null) },
    SEEN: Object.fromEntries([...COLLS, 'cfg', '_id'].map(k => [k, 1])),
    VER: 5, SEQ: 100, EPOCH: 'e1', SIG: 'sig100', WRITABLE: null,
  };
}
function canon(ctx) {
  const rows = a => [...(a || [])].sort((x, y) => (+x.id) - (+y.id));
  const map = m => Object.fromEntries([...m.entries()].sort().map(([c, mm]) =>
    [c, [...mm.entries()].sort((x, y) => x[0] - y[0]).map(([id, j]) => [id, JSON.parse(j)])]));
  const S = {};
  for (const c of COLLS) { S[c] = rows(ctx.S[c]); S['_del.' + c] = rows(ctx.S._del && ctx.S._del[c]); }
  S.cfg = ctx.S.cfg; S._id = ctx.S._id;
  return { S, BASE: map(ctx.BASE), SBASE: map(ctx.SBASE), MB: ctx.MB };
}

/* سيناريو: نفس البداية، مرة mergeRemote(R1) ومرة applyDelta(delta) — لازم يطلعوا زي بعض */
function scenario(name, R0, mutateLocal, R1, delta) {
  console.log(name);
  const a = loadNet(), b = loadNet();
  a.NH._test.setCtx(ctxFrom(R0, mutateLocal));
  const changedFull = a.NH._test.mergeRemote(clone(R1));
  b.NH._test.setCtx(ctxFrom(R0, mutateLocal));
  const res = b.NH._test.applyDelta({ delta: true, version: 6, seq: 101, epoch: 'e1', sig: 'sig101', ...clone(delta) });
  ok(res.ok, 'applyDelta قبل الـdelta', JSON.stringify(res));
  eq(canon(b.NH._test.getCtx()), canon(a.NH._test.getCtx()), 'delta ≡ mergeRemote (بيانات/أساس/SBASE/ميتا)');
  eq(res.changed, changedFull, 'changed زي بعض');
  const c = b.NH._test.getCtx();
  ok(c.SEQ === 101 && c.EPOCH === 'e1' && c.SIG === 'sig101' && c.VER === 6, 'المؤشر اتحرك مع السحب');
}

const R0 = {
  patients: [{ id: 1, name: 'أحمد', rev: 1 }, { id: 2, name: 'منى', rev: 1 }, { id: 3, name: 'خالد', rev: 1 }],
  invoices: [{ id: 10, amt: 100, rev: 1 }],
  govs: [{ id: 1, name: 'القاهرة', rev: 1 }],
  cfg: { hosp: 'النحاس', tax: 14 },
  _id: { patients: 3 },
};

scenario('1) نضيف: تعديل + إدخال + مسح + حذف ناعم + ميتا',
  R0, null,
  {
    patients: [{ id: 1, name: 'أحمد علي', rev: 2 }, { id: 3, name: 'خالد', rev: 2, deleted: 1 }, { id: 4, name: 'سارة', rev: 1 }],
    invoices: [{ id: 10, amt: 100, rev: 1 }],
    govs: [{ id: 1, name: 'القاهرة', rev: 1 }, { id: 2, name: 'الجيزة', rev: 1 }],
    cfg: { hosp: 'النحاس', tax: 15 }, _id: { patients: 4 },
  },
  {
    ops: {
      patients: [{ id: 1, name: 'أحمد علي', rev: 2 }, { id: 3, name: 'خالد', rev: 2, deleted: 1 }, { id: 4, name: 'سارة', rev: 1 }],
      govs: [{ id: 2, name: 'الجيزة', rev: 1 }],
    },
    del: { patients: [2] },
    meta: { cfg: { hosp: 'النحاس', tax: 15 }, govs: [{ id: 1, name: 'القاهرة', rev: 1 }, { id: 2, name: 'الجيزة', rev: 1 }], _id: { patients: 4 } },
  });

scenario('2) متسخ: تعارض تعديل + مسح سيرفر لسطر متسخ + سطر محلي جديد + مسح نضيف',
  R0,
  S => { S.patients[0].name = 'أحمد (محلي)'; S.patients[1].name = 'منى (محلي)'; S.patients.push({ id: 9, name: 'جديد محلي' }); },
  {
    patients: [{ id: 1, name: 'أحمد (سيرفر)', rev: 2 }, { id: 3, name: 'خالد', rev: 1 }],
    invoices: [], govs: R0.govs, cfg: R0.cfg, _id: R0._id,
  },
  {
    ops: { patients: [{ id: 1, name: 'أحمد (سيرفر)', rev: 2 }] },
    del: { patients: [2], invoices: [10] },
    meta: {},
  });

scenario('3) ميتا متسخة: cfg/_id محليين + سطر gov متسخ قصاد ميتا govs جديدة',
  R0,
  S => { S.cfg = { hosp: 'النحاس', tax: 99 }; S._id = { patients: 50 }; S.govs[0].name = 'القاهرة (محلي)'; },
  {
    patients: R0.patients, invoices: R0.invoices,
    govs: [{ id: 1, name: 'القاهرة (سيرفر)', rev: 2 }, { id: 2, name: 'الجيزة', rev: 1 }],
    cfg: { hosp: 'النحاس', tax: 15 }, _id: { patients: 4 },
  },
  {
    ops: { govs: [{ id: 1, name: 'القاهرة (سيرفر)', rev: 2 }, { id: 2, name: 'الجيزة', rev: 1 }] },
    del: {},
    meta: { cfg: { hosp: 'النحاس', tax: 15 }, govs: [{ id: 1, name: 'القاهرة (سيرفر)', rev: 2 }, { id: 2, name: 'الجيزة', rev: 1 }], _id: { patients: 4 } },
  });

scenario('4) حذف ناعم محلي متسخ قصاد تعديل سيرفر + مسح سيرفر لشاهد متسخ',
  { ...R0, patients: [...R0.patients, { id: 7, name: 'قديم', rev: 1, deleted: 1 }] },
  S => {
    const p2 = S.patients.find(r => r.id === 2);
    S.patients = S.patients.filter(r => r.id !== 2);
    S._del.patients.push({ ...p2, deleted: 1 });
    S._del.patients.find(r => r.id === 7).name = 'قديم (محلي)';
  },
  {
    patients: [{ id: 1, name: 'أحمد', rev: 1 }, { id: 2, name: 'منى (سيرفر)', rev: 2 }, { id: 3, name: 'خالد', rev: 1 }],
    invoices: R0.invoices, govs: R0.govs, cfg: R0.cfg, _id: R0._id,
  },
  {
    ops: { patients: [{ id: 2, name: 'منى (سيرفر)', rev: 2 }] },
    del: { patients: [7] },
    meta: {},
  });

scenario('5) تصادم إنشاء: نفس الرقم اتعمل محلي وعلى السيرفر',
  R0,
  S => { S.patients.push({ id: 4, name: 'محلي ٤' }); },
  {
    patients: [...R0.patients, { id: 4, name: 'سيرفر ٤', rev: 1 }],
    invoices: R0.invoices, govs: R0.govs, cfg: R0.cfg, _id: R0._id,
  },
  { ops: { patients: [{ id: 4, name: 'سيرفر ٤', rev: 1 }] }, del: {}, meta: {} });

scenario('6) مفيش تغيير: delta فاضي',
  R0, null, clone(R0), { ops: {}, del: {}, meta: {} });

/* ---------- شذوذ = رفض من غير لمس البيانات ولا المؤشر ---------- */
console.log('7) شذوذ الـdelta');
{
  const bads = [
    [{ ops: { nope: [{ id: 1 }] } }, 'مجموعة مجهولة'],
    [{ ops: { patients: [{ id: 1 }, { id: 1 }] } }, 'تكرار في ops'],
    [{ ops: { patients: [{ id: 1 }] }, del: { patients: [1] } }, 'تكرار ops+del'],
    [{ ops: { patients: [{ name: 'من غير رقم' }] } }, 'سطر من غير id'],
    [{ ops: { patients: 'x' } }, 'ops مش مصفوفة'],
    [{ meta: { cfg: [1, 2] } }, 'cfg مش كائن'],
    [{ meta: { govs: [{ name: 'x' }] } }, 'govs من غير id'],
    [{ meta: { evil: {} } }, 'ميتا مجهولة'],
    [{ seq: 99 }, 'seq راجع لورا'],
    [{ epoch: 'e2' }, 'epoch مختلفة'],
    [{ sig: '' }, 'sig فاضية'],
    [{ version: 4 }, 'version راجعة لورا'],
  ];
  for (const [patch, name] of bads) {
    const w = loadNet();
    w.NH._test.setCtx(ctxFrom(R0, null));
    const before = JSON.stringify(canon(w.NH._test.getCtx()));
    const res = w.NH._test.applyDelta({ delta: true, version: 6, seq: 101, epoch: 'e1', sig: 'sig101', ops: {}, del: {}, meta: {}, ...patch });
    const c = w.NH._test.getCtx();
    ok(!res.ok && JSON.stringify(canon(c)) === before && c.SEQ === 100 && c.VER === 5,
      'يرفض: ' + name, JSON.stringify(res));
  }
}

/* ---------- buildPayload: اختصار التطابق ما بيغيّرش النتيجة ---------- */
console.log('8) buildPayload');
{
  const w = loadNet();
  w.NH._test.setCtx(ctxFrom(R0, null));
  ok(w.NH._test.buildPayload() === null, 'من غير تعديل = مفيش حمولة');
  const ctx = ctxFrom(R0, S => { S.patients[0].rev = 99; S.patients[0].updatedAt = 'x'; });
  w.NH._test.setCtx(ctx);
  ok(w.NH._test.buildPayload() === null, 'تغيير حقول حفظ بس = مفيش حمولة');
  const ctx2 = ctxFrom(R0, S => { S.patients[1].name = 'منى المعدّلة'; });
  w.NH._test.setCtx(ctx2);
  const p = w.NH._test.buildPayload();
  ok(p && p.ops.patients && p.ops.patients.length === 1 && p.ops.patients[0].id === 2
    && !p.ops.invoices && p.patches && p.patches['patients|2'],
    'تعديل سطر واحد = عملية واحدة مع patch', JSON.stringify(p && p.ops));
}

/* ---------- الخروج: التوكن بيتبعت قبل المسح، والحالة بتتصفر ---------- */
console.log('9) الخروج وتبديل المستخدم');
{
  const events = [];
  const w = loadNet({
    storage: { 'nh.tk': 'tok123', 'nahhas.dev.fp': 'fp-abc', 'nahhas.session': '{"u":"x"}' },
    events,
    fetchImpl: async (url, opt) => {
      events.push(['fetch', url, opt.headers.Authorization, opt.headers['x-nh-dev']]);
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  });
  w.NH._test.setCtx({ ...ctxFrom(R0, null), WRITABLE: ['patients'] });
  w.NH.clearSession();
  const fi = events.findIndex(e => e[0] === 'fetch');
  const ri = events.findIndex(e => e[0] === 'remove' && e[1] === 'nh.tk');
  ok(fi >= 0 && events[fi][1] === '/api/logout' && events[fi][2] === 'Bearer tok123' && events[fi][3] === 'fp-abc',
    'طلب الخروج راح بالتوكن وبصمة الجهاز', JSON.stringify(events));
  ok(fi < ri, 'الطلب اتبعت قبل مسح التوكن');
  const c = w.NH._test.getCtx();
  ok(c.S === null && c.BASE.size === 0 && c.SBASE.size === 0 && c.WRITABLE === undefined
    && c.SEQ === null && c.EPOCH === null && c.SIG === null && c.VER === 0,
    'BASE/SBASE/WRITABLE/المؤشر اتصفروا');
}

/* ---------- XSS ---------- */
console.log('10) تهريب XSS');
{
  const w = loadNet();
  const T = w.NH._test;
  const payload = '<img src=x onerror=alert(1)>';
  ok(!T.esc2(payload).includes('<img') && T.esc2(payload).includes('&lt;img'), 'esc2 بيهرب الوسوم');
  const fld = T.conflictFieldsHtml([{
    fields: ['name', payload],
    mineVals: [{ k: 'name', v: payload }, { k: payload, v: '"><script>alert(2)</script>' }],
    theirVals: [{ k: 'name', v: 'عادي' }, { k: payload, v: 'تاني' }],
  }]);
  ok(!fld.includes('<img') && !fld.includes('<script') && fld.includes('&lt;img'),
    'جدول التعارض بيهرب أسماء الحقول والقيم', fld);
  const warn1 = T.dbWarnHtml({ msg: payload });
  const warn2 = T.dbWarnHtml({ others: [{ file: payload, rows: '5' }], expected: { rows: payload } });
  ok(!warn1.includes('<img') && !warn2.includes('<img'), 'بانر قاعدة البيانات بيهرب الرسالة والمسارات');
}

/* ---------- قايمة المجموعات الاحتياطية ---------- */
console.log('11) ARRS');
{
  const w = loadNet({ arr: null });
  const colls = w.NH._test.colls();
  ok(colls.length === 115 && colls.includes('accounts') && colls.includes('audit') && colls.includes('soap'),
    'الاحتياطية 115 مجموعة زي app.js', String(colls.length));
}


/* ---------- تكامل السحب: URL الـdelta، الرجوع للكامل، الحفظ ما بيقدّمش المؤشر ---------- */
console.log('12) تكامل pull/save');
const sleep = ms => new Promise(r => setTimeout(r, ms));
{
  const urls = [];
  const w = loadNet({
    storage: { 'nh.tk': 'tok' },
    fetchImpl: async url => {
      urls.push(url);
      if (url.startsWith('/api/state?since='))
        return { ok: true, status: 200, json: async () => ({ delta: true, version: 6, seq: 101, epoch: 'e1', sig: 'sig101', ops: { patients: [{ id: 1, name: 'أحمد علي', rev: 2 }] }, del: {}, meta: {} }) };
      throw new Error('unexpected ' + url);
    },
  });
  w.NH._test.setCtx(ctxFrom(R0, null));
  await w.NH.refresh();
  ok(urls.length === 1 && urls[0] === '/api/state?since=100&epoch=e1&sig=sig100&lazy=1', 'طلب delta بالمؤشر', urls.join(','));
  const c = w.NH._test.getCtx();
  ok(c.SEQ === 101 && c.S.patients[0].name === 'أحمد علي', 'الـdelta اتطبق والمؤشر اتحرك');
}
{
  const urls = [];
  const w = loadNet({
    storage: { 'nh.tk': 'tok' },
    fetchImpl: async url => {
      urls.push(url);
      if (url.startsWith('/api/state?since='))
        return { ok: true, status: 200, json: async () => ({ delta: true, version: 6, seq: 101, epoch: 'e1', sig: 'sig101', ops: { nope: [{ id: 1 }] }, del: {}, meta: {} }) };
      if (url === '/api/state')
        return { ok: true, status: 200, json: async () => ({ delta: false, version: 6, seq: 101, epoch: 'e1', sig: 'sig101', writable: null, state: { ...clone(R0), patients: [{ id: 1, name: 'من الكامل', rev: 2 }] } }) };
      throw new Error('unexpected ' + url);
    },
  });
  w.NH._test.setCtx(ctxFrom(R0, null));
  await w.NH.refresh();
  ok(urls.length === 2 && urls[1] === '/api/state', 'شذوذ delta = سحب كامل', urls.join(','));
  const c = w.NH._test.getCtx();
  ok(c.SEQ === 101 && c.S.patients.length === 1 && c.S.patients[0].name === 'من الكامل', 'الكامل اتطبق والمؤشر اتظبط منه');
}
{
  const urls = [];
  const w = loadNet({
    storage: { 'nh.tk': 'tok' },
    fetchImpl: async url => {
      urls.push(url);
      if (url === '/api/save')
        return { ok: true, status: 200, json: async () => ({ ok: true, version: 6, seq: 999, epoch: 'e1', sig: 'sig999' }) };
      if (url.startsWith('/api/state?since='))
        return { ok: true, status: 200, json: async () => ({ delta: true, version: 6, seq: 101, epoch: 'e1', sig: 'sig101', ops: { patients: [{ id: 2, name: 'منى المعدّلة', rev: 2 }] }, del: {}, meta: {} }) };
      throw new Error('unexpected ' + url);
    },
  });
  const ctx = ctxFrom(R0, S => { S.patients[1].name = 'منى المعدّلة'; });
  w.NH._test.setCtx(ctx);
  w.NH.save(ctx.S);
  await sleep(500);
  ok(urls[0] === '/api/save' && urls[1] === '/api/state?since=100&epoch=e1&sig=sig100&lazy=1',
    'بعد الحفظ سحب delta من المؤشر القديم (الحفظ ما قدّمهوش)', urls.join(','));
  ok(w.NH._test.getCtx().SEQ === 101, 'المؤشر من رد السحب مش من رد الحفظ');
}

/* ---------- focus: فحص نسخة الأول، سحب بس لو اتحركت ---------- */
console.log('13) focus/version');
for (const [moved, name] of [[false, 'مفيش حركة = مفيش سحب'], [true, 'فيه حركة = سحب']]) {
  const urls = [];
  const w = loadNet({
    storage: { 'nh.tk': 'tok' },
    fetchImpl: async url => {
      urls.push(url);
      if (url === '/api/version')
        return { ok: true, status: 200, json: async () => ({ ok: true, version: moved ? 6 : 5, seq: moved ? 101 : 100, epoch: 'e1' }) };
      if (url.startsWith('/api/state'))
        return { ok: true, status: 200, json: async () => ({ delta: true, version: 6, seq: 101, epoch: 'e1', sig: 'sig101', ops: {}, del: {}, meta: {} }) };
      throw new Error('unexpected ' + url);
    },
  });
  w.NH._test.setCtx(ctxFrom(R0, null));
  for (const f of w.__handlers.focus || []) f();
  await sleep(50);
  ok(urls[0] === '/api/version' && (moved ? urls.length === 2 : urls.length === 1), name, urls.join(','));
}

console.log('\n' + passed + ' ناجح، ' + failed + ' فاشل');
process.exit(failed ? 1 : 0);
