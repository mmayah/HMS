#!/usr/bin/env node
/* مولّد بيانات اختبار حمل وهمية ضخمة لسيرفر HMS — بيانات صناعية بالكامل.
   الاستخدام: node server/test/loadtest-gen.mjs <dataDir>
   بيبني nahhas.db بنفس مخطط السيرفر (rec/meta/users/docno) من قوالب بيانات الديمو. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
const LOADTEST_PASS = process.env.LOADTEST_PASSWORD || (()=>{ throw new Error('Set LOADTEST_PASSWORD env var (throwaway test-user password) before generating load-test data'); })();

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.resolve(process.argv[2] || path.join(HERE, '..', 'data-loadtest'));
fs.mkdirSync(DATA, { recursive: true });
const DBF = path.join(DATA, 'nahhas.db');
for (const f of [DBF, DBF + '-wal', DBF + '-shm']) { try { fs.rmSync(f, { force: true }); } catch (_) {} }

/* قوالب الديمو (مرجعيات + أشكال سجلات) */
globalThis.window = {};
await import(path.join(HERE, '..', '..', 'docs', 'nahhas', 'demo-src', 'demo-data.js')).catch(() => {});
if (!globalThis.window.__NH_DEMO_DATA) {
  const src = fs.readFileSync(path.join(HERE, '..', '..', 'docs', 'nahhas', 'demo-src', 'demo-data.js'), 'utf8');
  eval(src.replace('window.__NH_DEMO_DATA', 'globalThis.window.__NH_DEMO_DATA').replace('window.__NH_DEMO_VER', 'globalThis.window.__NH_DEMO_VER'));
}
const D = globalThis.window.__NH_DEMO_DATA.state;

/* RNG ثابت عشان إعادة التوليد تبقى نفس البيانات */
let seed = 20261219;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const pick = arr => arr[Math.floor(rnd() * arr.length)];
const chance = p => rnd() < p;

const TODAY = '2026-12-19';
const T0 = Date.UTC(2023, 0, 1), T1 = Date.UTC(2026, 11, 19);
const ymd = ms => new Date(ms).toISOString().slice(0, 10);
/* تاريخ عشوائي مرجّح للأحدث (نمو المستشفى) */
const rdate = () => ymd(T0 + Math.pow(rnd(), 0.75) * (T1 - T0));
const addDays = (d, n) => ymd(Date.parse(d + 'T00:00:00Z') + n * 864e5);
const rtime = () => String(ri(8, 21)).padStart(2, '0') + ':' + pick(['00', '10', '15', '20', '30', '40', '45', '50']);

const FIRST_M = ['أحمد', 'محمد', 'محمود', 'مصطفى', 'علي', 'حسن', 'إبراهيم', 'خالد', 'عمرو', 'كريم', 'طارق', 'سامي', 'هاني', 'وليد', 'يوسف', 'عمر', 'حسين', 'رضا', 'السيد', 'عبد الرحمن', 'إسلام', 'مينا', 'بيشوي', 'جورج', 'رامي', 'شريف', 'نبيل', 'فادي', 'زياد', 'باسم'];
const FIRST_F = ['فاطمة', 'مريم', 'نورا', 'هبة', 'دينا', 'سارة', 'منى', 'رانيا', 'أمل', 'إيمان', 'هالة', 'نهى', 'ريم', 'شيماء', 'دعاء', 'أسماء', 'مروة', 'هند', 'سلمى', 'ياسمين', 'نادية', 'وفاء', 'حنان', 'عبير', 'لمياء', 'رشا', 'إنجي', 'ماريان', 'كريستين', 'نرمين'];
const LAST = ['النحاس', 'الشاذلي', 'عبد الله', 'السيد', 'حسن', 'إبراهيم', 'محمود', 'علي', 'خليل', 'منصور', 'زكي', 'فرحات', 'النجار', 'حبيب', 'عزيز', 'سالم', 'راشد', 'الخطيب', 'عثمان', 'بدوي', 'الشريف', 'حمدي', 'نصر', 'الغرباوي', 'قنديل', 'سرحان', 'البهنسي', 'درويش', 'عطية', 'فؤاد', 'الشرقاوي', 'حجازي', 'المنوفي', 'سليمان', 'الحديدي', 'بركات', 'الوكيل', 'شعبان', 'رمضان', 'الطنطاوي'];
const fakeName = sex => (sex === 'أنثى' ? pick(FIRST_F) : pick(FIRST_M)) + ' ' + pick(FIRST_M) + ' ' + pick(LAST);
const fakePhone = i => '0100' + String(1000000 + (i % 8999999)).padStart(7, '0'); /* أرقام وهمية متسلسلة */

const S = {};
const put = (coll, arr) => { S[coll] = arr; };
const clone = o => JSON.parse(JSON.stringify(o));
const strip = r => { delete r.updatedAt; delete r.updatedBy; return r; };

/* ---------- مرجعيات من الديمو ---------- */
for (const k of ['accounts', 'banks', 'beds', 'clinics', 'costCenters', 'departments', 'doctors', 'expCats',
  'labTests', 'locations', 'orCats', 'orOps', 'ors', 'payers', 'roomTypes', 'services', 'shifts', 'suppliers',
  'units', 'mealTpl', 'instrs', 'jobDesc', 'shareholders', 'bmMembers', 'ctTypes', 'mktItems']) {
  put(k, clone(D[k] || []).map(strip));
}
/* أصناف مخزون موسّعة */
const items = clone(D.items).map(strip);
for (let i = items.length; i < 520; i++) {
  const t = clone(pick(D.items));
  t.id = 1000000 + i + 1; t.name = t.name + ' — صنف اختبار ' + (i + 1);
  t.code = String(2000 + i); t.bar = '6290000' + String(100000 + i);
  items.push(strip(t));
}
put('items', items);

/* موظفون موسّعون */
const employees = clone(D.employees).map(strip);
for (let i = employees.length; i < 180; i++) {
  const t = clone(pick(D.employees));
  const sex = chance(0.5) ? 'أنثى' : 'ذكر';
  t.id = 1000000 + i + 1; t.name = 'أ. ' + fakeName(sex); t.code = 'EMP-' + (100 + i + 1);
  t.phone = fakePhone(500000 + i); t.salary = ri(28, 160) * 100; t.hired = rdate();
  t.attPin = String(7000 + i);
  employees.push(strip(t));
}
put('employees', employees);
const empIds = employees.map(e => e.id);
const doctors = S.doctors, clinics = S.clinics, services = S.services, beds = S.beds, payers = S.payers;
const docByClinic = {};
for (const d of doctors) (docByClinic[d.clinic] = docByClinic[d.clinic] || []).push(d);

/* ---------- مرضى ---------- */
const N_PAT = 22000;
const patients = [];
const govs = D.govs;
for (let i = 1; i <= N_PAT; i++) {
  const sex = chance(0.52) ? 'أنثى' : 'ذكر';
  const ageY = chance(0.18) ? ri(0, 12) : ri(13, 88);
  const birth = addDays(TODAY, -(ageY * 365 + ri(0, 364)));
  const g = pick(govs);
  patients.push({
    id: 1000000 + i, no: String(i), name: fakeName(sex), phone: fakePhone(i), nid: '',
    sex, birth, birthEstimated: 1, gov: g.name, markaz: pick(g.centers || ['الشهداء']),
    addr: 'عنوان وهمي للاختبار — شارع ' + ri(1, 60), notes: '', marital: ageY < 18 ? 'أعزب' : pick(['متزوج', 'متزوج', 'أعزب', 'أرمل']),
    blood: pick(['A+', 'B+', 'O+', 'AB+', 'A-', 'O-']), nation: 'مصري',
    created: rdate(), by: 'اختبار حمل', rev: 1
  });
}
put('patients', patients);
const patId = () => 1000000 + ri(1, N_PAT);

/* ---------- مواعيد ---------- */
const appts = [];
let apptSeq = 0;
function mkAppt(date, status) {
  apptSeq++;
  const clinic = pick(clinics);
  const docs = docByClinic[clinic.id] || doctors;
  const doc = pick(docs);
  return {
    id: 1000000 + apptSeq, patient: patId(), clinic: clinic.id, doctor: doc.id,
    date, time: rtime(), no: ri(1, 40), fee: doc.fee || 300, status, overlap: 0, rev: 1
  };
}
for (let i = 0; i < 58000; i++) appts.push(mkAppt(rdate(), chance(0.92) ? 'done' : 'canceled'));
for (let i = 0; i < 64; i++) appts.push(mkAppt(TODAY, i < 30 ? 'done' : (i < 48 ? 'waiting' : 'called')));
for (let i = 0; i < 900; i++) appts.push(mkAppt(addDays(TODAY, ri(1, 21)), 'scheduled'));
put('appts', appts);

/* ---------- فواتير ودفعات (معادلة متوازنة) ---------- */
const invoices = [], pays = [];
let paySeq = 0;
const rcpByYear = {};
const N_INV = 58000;
for (let i = 1; i <= N_INV; i++) {
  const today = i > N_INV - 70;
  const date = today ? TODAY : rdate();
  const clinic = pick(clinics);
  const doc = pick(docByClinic[clinic.id] || doctors);
  const nItems = ri(1, 4);
  const invItems = [];
  let gross = 0;
  for (let j = 0; j < nItems; j++) {
    const sv = pick(services);
    const qty = chance(0.85) ? 1 : ri(2, 3);
    invItems.push({ name: sv.name, price: sv.price, qty, code: sv.code || '', sid: sv.id });
    gross += sv.price * qty;
  }
  const disc = chance(0.12) ? Math.round(gross * pick([0.05, 0.1, 0.15])) : 0;
  const total = gross - disc;
  const isPayer = chance(0.2);
  const payer = isPayer ? pick(payers) : null;
  const cover = payer ? (payer.cover || 75) : 0;
  const compShare = payer ? Math.round(total * cover / 100 * 100) / 100 : 0;
  const patientDue = Math.round((total - compShare) * 100) / 100;
  const roll = rnd();
  let paid = 0;
  if (roll < 0.72) paid = patientDue;
  else if (roll < 0.9) paid = Math.round(patientDue * pick([0.3, 0.5, 0.7]) * 100) / 100;
  const cancelled = chance(0.015);
  const inv = {
    id: 1000000 + i, no: String(i), patient: patId(), date, clinic: clinic.id, doctor: doc.id,
    doctorName: doc.name, items: invItems, disc, paid: cancelled ? 0 : paid, vat: 0, notes: '',
    payer: payer ? 'company' : 'cash', payerId: payer ? payer.id : 0,
    payerName: payer ? payer.name : '', cover, compShare: cancelled ? 0 : compShare,
    by: 'اختبار حمل', total, rev: 1
  };
  if (cancelled) inv.cancelled = 1;
  invoices.push(inv);
  if (!cancelled && paid > 0) {
    const two = chance(0.18) && paid > 200;
    const parts = two ? [Math.round(paid * 0.6 * 100) / 100, Math.round((paid - Math.round(paid * 0.6 * 100) / 100) * 100) / 100] : [paid];
    for (const amt of parts) {
      paySeq++;
      const yr = date.slice(0, 4);
      rcpByYear[yr] = (rcpByYear[yr] || 0) + 1;
      pays.push({
        id: 1000000 + paySeq, no: 'RCP-' + yr + '-' + String(rcpByYear[yr]).padStart(4, '0'),
        invoice: inv.id, patient: inv.patient, amt, date, at: rtime(),
        method: pick(['cash', 'cash', 'cash', 'bank', 'card']), by: 'اختبار حمل', rev: 1
      });
    }
  }
}
put('invoices', invoices);
put('pays', pays);

/* ---------- روشتات ---------- */
const drugItems = items.slice(0, 148);
const rxs = [];
for (let i = 1; i <= 19000; i++) {
  const today = i > 19000 - 26;
  const lines = [];
  const nl = ri(1, 5);
  for (let j = 0; j < nl; j++) {
    const it = pick(drugItems);
    lines.push({ drug: it.name, qty: ri(1, 3), dose: pick(['قرص يوميًا', 'قرص مرتين', 'كبسولة ٣ مرات', 'ملعقة مرتين']), freq: pick(['مرة', 'مرتين', '٣ مرات']), item: it.id, price: it.sell || 50 });
  }
  rxs.push({
    id: 1000000 + i, no: 'RX-' + (1000 + i), patient: patId(), date: today ? TODAY : rdate(),
    status: today ? pick(['new', 'new', 'partial']) : pick(['dispensed', 'dispensed', 'dispensed', 'partial']),
    dx: pick(['التهاب معدة', 'ضغط مرتفع', 'سكر نوع ثانٍ', 'التهاب حلق', 'آلام ظهر', 'صداع نصفي', 'نزلة معوية', 'حساسية صدر']),
    doctor: pick(doctors).name, by: 'اختبار حمل', lines, rev: 1
  });
}
put('rxs', rxs);

/* ---------- طلبات معمل/أشعة ---------- */
const orders = [];
const labNames = (D.labTests || []).map(t => t.name).filter(Boolean);
for (let i = 1; i <= 28000; i++) {
  const today = i > 28000 - 34;
  const date = today ? TODAY : rdate();
  const kind = chance(0.68) ? 'lab' : 'rad';
  const oItems = [];
  const ni = ri(1, 4);
  for (let j = 0; j < ni; j++) {
    const sv = pick(services);
    oItems.push({ name: kind === 'lab' && labNames.length ? pick(labNames) : sv.name, price: sv.price });
  }
  const status = today ? pick(['requested', 'requested', 'resulted', 'verified']) : pick(['verified', 'delivered', 'resulted']);
  const o = {
    id: 1000000 + i, no: String(1000000 + i), patient: patId(), kind, date, items: oItems,
    status, doctor: pick(doctors).name, prio: chance(0.12) ? 'urgent' : 'normal', invoiced: 1,
    by: 'اختبار حمل', requestedAt: date + 'T09:00:00', note: '', rev: 1
  };
  if (status !== 'requested') { o.collectedAt = date + 'T10:15:00'; o.resultedAt = date + 'T13:40:00'; o.result = 'نتيجة وهمية للاختبار'; }
  if (status === 'verified' || status === 'delivered') o.verifiedAt = date + 'T14:20:00';
  orders.push(o);
}
put('orders', orders);

/* ---------- تنويم وأسرّة ---------- */
const admissions = [];
const N_ADM = 6500;
for (let i = 1; i <= N_ADM; i++) {
  const bed = pick(beds);
  const dateIn = rdate();
  const nights = ri(1, 9);
  admissions.push({
    id: 1000000 + i, no: String(1000000 + i), patient: patId(), dept: bed.dept, bed: bed.id,
    doctor: pick(doctors).name, dx: pick(['التهاب رئوي', 'متابعة ما بعد عملية', 'جفاف', 'آلام بطن', 'متابعة قلب', 'التهاب مسالك']),
    notes: '', dateIn, atIn: rtime(), roomType: bed.rtype || 1, nightRate: 400,
    dateOut: addDays(dateIn, nights), atOut: '11:00', nights, days: nights,
    status: 'discharged', outNote: 'متابعة بالعيادة الخارجية', by: 'اختبار حمل', rev: 1
  });
}
/* تنويم نشط اليوم على أسرّة مميزة */
const shuffledBeds = beds.slice().sort(() => rnd() - 0.5);
for (let i = 0; i < 24; i++) {
  const bed = shuffledBeds[i];
  admissions.push({
    id: 1000000 + N_ADM + i + 1, no: String(1000000 + N_ADM + i + 1), patient: patId(), dept: bed.dept, bed: bed.id,
    doctor: pick(doctors).name, dx: 'حالة نشطة — اختبار حمل', notes: '', dateIn: addDays(TODAY, -ri(0, 5)),
    atIn: rtime(), roomType: bed.rtype || 1, nightRate: 400, status: 'active', by: 'اختبار حمل', rev: 1
  });
}
put('admissions', admissions);

/* ---------- طوارئ ---------- */
const er = [];
for (let i = 1; i <= 8500; i++) {
  const today = i > 8500 - 9;
  const sex = chance(0.5) ? 'أنثى' : 'ذكر';
  er.push({
    id: 1000000 + i, no: String(1000000 + i), name: fakeName(sex), age: ri(1, 85), sex,
    phone: fakePhone(700000 + i), complaint: pick(['ألم صدر', 'جرح قطعي باليد', 'ارتفاع حرارة', 'ألم بطن حاد', 'دوخة وإغماء', 'كسر مشتبه']),
    triage: pick(['green', 'green', 'yellow', 'yellow', 'red']), date: today ? TODAY : rdate(), arrived: rtime(),
    status: today ? pick(['waiting', 'in', 'in']) : pick(['done', 'done', 'left']),
    patient: patId(), outcome: today ? '' : 'تحسن وخروج', by: 'اختبار حمل', rev: 1
  });
}
put('er', er);

/* ---------- عمليات ---------- */
const surgeries = [];
for (let i = 1; i <= 3200; i++) {
  const today = i > 3200 - 6;
  const t = clone(pick(D.surgeries));
  t.id = 1000000 + i; t.no = String(1000000 + i); t.patient = patId();
  t.date = today ? TODAY : rdate(); t.time = pick(['08:00', '10:00', '12:00', '14:00', '16:00']);
  t.durMin = pick([60, 90, 120, 180]);
  t.status = today ? 'scheduled' : pick(['done', 'done', 'done', 'canceled']);
  if (today) { t.room = 'غرفة عمليات ' + (i % 3 + 1); t.time = ['08:00', '10:30', '13:00', '15:30', '09:00', '12:00'][i % 6]; }
  surgeries.push(strip(t));
}
put('surgeries', surgeries);

/* ---------- حضور وانصراف ---------- */
const att = [], attPunch = [];
let attSeq = 0, punchSeq = 0;
for (let d = 0; d < 1080; d++) {
  const date = addDays('2023-12-25', d);
  if (date > TODAY) break;
  const dow = new Date(date + 'T00:00:00Z').getUTCDay();
  if (dow === 5) continue; /* جمعة */
  for (const emp of empIds) {
    if (!chance(0.42)) continue; /* ورديات/إجازات */
    attSeq++;
    att.push({
      id: 1000000 + attSeq, emp, date, in: '0' + ri(7, 9) + ':' + pick(['00', '05', '12', '20', '30']),
      out: ri(15, 23) + ':' + pick(['00', '10', '30', '45']), late: 0, ot: 0, early: 0,
      punches: [], status: 'present', src: 'device', by: 'جهاز البصمة', rev: 1
    });
    if (chance(0.5)) {
      punchSeq++;
      attPunch.push({ id: 1000000 + punchSeq, emp, date, at: '08:' + pick(['02', '07', '15', '22']), kind: 'in', src: 'device', rev: 1 });
    }
  }
}
put('att', att);
put('attPunch', attPunch);

/* ---------- حركات مخزون ---------- */
const moves = [];
for (let i = 1; i <= 32000; i++) {
  const it = pick(items);
  const out = chance(0.78);
  moves.push({
    id: 1000000 + i, item: it.id, type: out ? 'out' : 'in', qty: ri(1, 20),
    date: rdate(), at: rtime(), why: out ? 'صرف روشتة — اختبار' : 'توريد — اختبار',
    refKind: out ? 'dispense' : 'purchase', refId: 0, loc: 0, locTo: 0,
    cost: it.buy || 50, batch: '', exp: '', note: '', by: 'اختبار حمل', rev: 1
  });
}
put('moves', moves);

/* ---------- مصروفات ورسوم ومطالبات وفاتورة إلكترونية وتدقيق ---------- */
const expenses = [];
for (let i = 1; i <= 6500; i++) {
  const t = clone(pick(D.expenses));
  t.id = 1000000 + i; t.date = rdate(); t.amt = ri(50, 9000); t.note = 'مصروف وهمي للاختبار';
  expenses.push(strip(t));
}
put('expenses', expenses);

const charges = [];
for (let i = 1; i <= 6500; i++) {
  charges.push({
    id: 1000000 + i, patient: patId(), date: rdate(), kind: pick(['تحليل', 'أشعة', 'إقامة', 'خدمة تمريض']),
    desc: 'بند وهمي للاختبار', qty: 1, price: ri(100, 2000), net: 0, invId: 0, notes: '', by: 'اختبار حمل', rev: 1
  });
  charges[i - 1].net = charges[i - 1].price;
}
put('charges', charges);

const claims = [];
let claimSeq = 0;
const payerInvs = invoices.filter(v => v.payerId && !v.cancelled);
for (const payer of payers) {
  for (let m = 0; m < 46; m++) {
    const from = addDays('2023-02-01', m * 30);
    const pool = payerInvs.filter(v => v.payerId === payer.id && v.date >= from && v.date < addDays(from, 30)).slice(0, 160);
    if (!pool.length) continue;
    claimSeq++;
    claims.push({
      id: 1000000 + claimSeq, no: String(1000000 + claimSeq), payer: payer.id,
      from, to: addDays(from, 29), date: addDays(from, 29),
      status: m > 43 ? 'submitted' : 'paid',
      items: pool.map(v => ({ invId: v.id, invNo: v.no, date: v.date, patient: 'مريض وهمي', total: v.total, cover: v.cover, claimAmt: v.compShare })),
      rev: 1
    });
  }
}
put('claims', claims);

const eiDocs = [];
for (let i = 1; i <= 16000; i++) {
  const inv = invoices[ri(0, invoices.length - 1)];
  eiDocs.push({
    id: 1000000 + i, inv: inv.id, uuid: crypto.randomUUID(),
    serial: 'NH-LOADTEST-' + i, issuedAt: inv.date + 'T09:00:00Z', status: 'prepared',
    note: 'اختبار حمل — غير موقّع وغير مرسل', rev: 1
  });
}
put('eiDocs', eiDocs);

const audit = [];
for (let i = 1; i <= 20000; i++) {
  audit.push({
    id: 1000000 + i, at: rdate() + 'T' + rtime() + ':00', u: 'اختبار حمل',
    kind: pick(['login', 'save', 'collect', 'admit', 'dispense']),
    detail: 'حركة وهمية للاختبار', rev: 1
  });
}
put('audit', audit);

/* مجموعات صغيرة من الديمو كما هي (مرجعيات/إعدادات) */
for (const k of Object.keys(D)) {
  if (S[k] || k === 'cfg' || k === '_id' || k === 'govs') continue;
  if (Array.isArray(D[k])) put(k, clone(D[k]).map(strip));
}

/* شات ظاهر للتجربة: جروب المستشفى + جروب قسم + محادثة خاصة بين حسابات الاختبار */
{
  const emp = id => employees.find(e => +e.id === id) || {};
  const groups = S.chatGroups || (S.chatGroups = []);
  const allG = groups.find(g => g.kind === 'all') || { id: 1000001, name: 'كل المستشفى', kind: 'all', members: [], by: 'النظام', created: TODAY };
  if (!groups.includes(allG)) groups.push(allG);
  allG.name = 'كل المستشفى';
  const deptG = groups.find(g => g.kind === 'dept' && /تمريض/.test(g.name)) ||
    { id: 1000010, name: 'التمريض', kind: 'dept', dept: 'التمريض', members: [], by: 'النظام', created: TODAY };
  if (!groups.includes(deptG)) groups.push(deptG);
  const msgs = S.msgs || (S.msgs = []);
  let mid = Math.max(1000000, ...msgs.map(m => +m.id || 0));
  const base = Date.parse(TODAY + 'T12:00:00');
  const addMsg = (thr, from, text, minsAgo, readBy) => msgs.push({
    id: ++mid, thr, from, fromName: emp(from).name || '', text,
    at: new Date(base - minsAgo * 60000).toTimeString().slice(0, 5),
    ts: base - minsAgo * 60000, kind: 'msg', readBy: readBy || [from], rev: 1
  });
  addMsg('g:' + allG.id, 1000002, 'صباح الخير يا جماعة — اجتماع الورديات الساعة ٢ في قاعة الاجتماعات.', 180, [1000002, 1000019, 1000012]);
  addMsg('g:' + allG.id, 1000019, 'تمام يا فندم، الاستقبال جاهز وقائمة العيادات اتحدثت.', 165, [1000019, 1000002]);
  addMsg('g:' + deptG.id, 1000012, 'تسليم الوردية: حالة غرفة ٣٠٢ مستقرة والعلامات اتسجلت.', 90, [1000012]);
  const dm = 'd:' + [1000012, 1000019].sort((a, b) => String(a).localeCompare(String(b))).map(encodeURIComponent).join('~');
  addMsg(dm, 1000019, 'أستاذة سارة، مريض العيادة اللي اتحول للداخلي وصل عندكم؟', 45, [1000019, 1000012]);
  addMsg(dm, 1000012, 'وصل وتم تسكينه، شكرًا يا أستاذة هدى.', 40, [1000012]);
}

/* ---------- كتابة القاعدة ---------- */
const db = new DatabaseSync(DBF);
db.exec('PRAGMA journal_mode=WAL');
db.exec('PRAGMA synchronous=FULL');
db.exec(`CREATE TABLE rec(coll TEXT NOT NULL,id INTEGER NOT NULL,json TEXT NOT NULL,PRIMARY KEY(coll,id))`);
db.exec(`CREATE TABLE meta(k TEXT PRIMARY KEY,v TEXT NOT NULL)`);
db.exec(`CREATE TABLE docno(code TEXT NOT NULL,year INTEGER NOT NULL,last INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(code,year))`);
db.exec(`CREATE TABLE users(u TEXT PRIMARY KEY COLLATE NOCASE,json TEXT NOT NULL)`);
db.exec(`CREATE TABLE saves(save_id TEXT PRIMARY KEY,at TEXT NOT NULL)`);
db.exec(`CREATE TABLE sessions(tok TEXT PRIMARY KEY,u TEXT NOT NULL,at TEXT NOT NULL,exp INTEGER NOT NULL)`);
db.exec(`CREATE TABLE dev_reg(fp TEXT PRIMARY KEY,name TEXT,ip TEXT,user TEXT,first_at TEXT,last_at TEXT,blocked INTEGER DEFAULT 0,agent TEXT,status TEXT DEFAULT 'approved')`);
db.exec(`CREATE TABLE sess_dev(tok TEXT PRIMARY KEY,fp TEXT,at TEXT)`);
db.exec(`CREATE TABLE admin_bind(u TEXT PRIMARY KEY,fp TEXT,at TEXT)`);
db.exec(`CREATE TABLE devices(slot INTEGER PRIMARY KEY,at TEXT NOT NULL,note TEXT)`);
db.exec(`CREATE TABLE audit(id INTEGER PRIMARY KEY AUTOINCREMENT,at TEXT,u TEXT,kind TEXT,detail TEXT)`);

const insRec = db.prepare('INSERT INTO rec(coll,id,json) VALUES(?,?,?)');
const counts = {};
db.exec('BEGIN');
for (const [coll, arr] of Object.entries(S)) {
  counts[coll] = arr.length;
  for (const r of arr) insRec.run(coll, r.id, JSON.stringify(r));
}
db.exec('COMMIT');

const cfg = clone(D.cfg);
cfg.name = 'مستشفى النحاس التخصصي — اختبار حمل';
cfg.appName = 'مستشفى النحاس — بيانات اختبار حمل وهمية';
cfg.footer = 'قاعدة بيانات اختبار حمل — أسماء وأرقام وهمية بالكامل، لا تستخدم للتشغيل الحقيقي';
cfg.invno = N_INV + 1; cfg.fileno = N_PAT + 1; cfg.openDate = '2023-01-01';
const ids = {};
for (const [coll, arr] of Object.entries(S)) {
  if (arr.length) ids['d1_' + coll] = Math.max(...arr.map(r => +r.id || 0));
}
const metaSet = (k, v) => db.prepare('INSERT INTO meta(k,v) VALUES(?,?)').run(k, JSON.stringify(v));
metaSet('cfg', cfg);
metaSet('govs', D.govs);
metaSet('_id', ids);
metaSet('version', 1);
metaSet('sessionsHashedV1', 1);
metaSet('devLimit', 14);
metaSet('loadtest', { at: new Date().toISOString(), today: TODAY, note: 'synthetic load-test data' });

const insDoc = db.prepare('INSERT INTO docno(code,year,last) VALUES(?,?,?)');
for (const [yr, n] of Object.entries(rcpByYear)) insDoc.run('RCP', +yr, n);
insDoc.run('INVNO', 0, N_INV);
insDoc.run('PATNO', 0, N_PAT);

/* مستخدمو اختبار فقط */
const pbk = (pw, salt) => crypto.pbkdf2Sync(pw, salt, 150000, 32, 'sha256').toString('hex');
const mkUser = (u, name, role, pages, acts, empId) => {
  const salt = crypto.randomBytes(16).toString('hex');
  return { u, name, role, empId, perm: { pages, acts }, disabled: false, salt, hash: pbk(LOADTEST_PASS, salt), created: new Date().toISOString() };
};
const users = [
  mkUser('admin', 'م. محمد النحاس', 'admin', [], [], 1000002),
  mkUser('reception', 'أ. هدى مصطفى كامل', 'reception',
    ['today', 'chat', 'patients', 'queue', 'inpatient', 'board', 'er', 'orders', 'invoices'],
    ['chatUse', 'patientEdit', 'invNew', 'collect', 'erIntake', 'orderAdd', 'chargeAdd', 'admit'], 1000019),
  mkUser('cashier', 'أ. محمود سعيد إبراهيم', 'cashier',
    ['today', 'chat', 'patients', 'invoices', 'accounts', 'banks', 'reports'],
    ['chatUse', 'collect', 'expense', 'closeDay', 'invNew', 'cashEdit', 'refund'], 1000018),
  mkUser('nurse', 'أ. سارة عبد الله', 'nurse',
    ['today', 'chat', 'inpatient', 'nursing', 'board', 'patients'],
    ['chatUse', 'admit', 'noteAdd', 'vitalAdd', 'medGive', 'handover'], 1000012)
];
const insUser = db.prepare('INSERT INTO users(u,json) VALUES(?,?)');
for (const u of users) insUser.run(u.u, JSON.stringify(u));

db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
const integrity = db.prepare('PRAGMA integrity_check').get();
db.close();
for (const f of [DBF + '-wal', DBF + '-shm']) { try { fs.rmSync(f, { force: true }); } catch (_) {} }

const totalRecs = Object.values(counts).reduce((a, b) => a + b, 0);
console.log(JSON.stringify({ dataDir: DATA, dbBytes: fs.statSync(DBF).size, totalRecs, integrity, counts }, null, 1));
