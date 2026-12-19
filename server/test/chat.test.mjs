#!/usr/bin/env node
/* اختبارات خصوصية وإنفاذ الشات على السيرفر — سيرفر محلي + بيانات وهمية فقط.
   التشغيل: node server/test/chat.test.mjs */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, '..', 'server.js');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-chat-'));
const PORT = 18580 + Math.floor(Math.random() * 500);
const BASE = 'http://127.0.0.1:' + PORT;
let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('✔ ' + name); }
  else { fail++; console.log('✖ ' + name + (extra ? ' — ' + extra : '')); }
};
const pbk = (pw, salt) => crypto.pbkdf2Sync(pw, salt, 150000, 32, 'sha256').toString('hex');
const mkUser = (u, name, role, pages, acts, extra) => {
  const salt = crypto.randomBytes(16).toString('hex');
  return Object.assign({ u, name, role, perm: { pages, acts }, disabled: false, salt,
    hash: pbk('Pass1234', salt), created: new Date().toISOString() }, extra || {});
};
const fp = n => 'fp-' + String(n).padStart(4, '0') + '-' + 'b'.repeat(40);
async function req(method, p, { token, dev, body } = {}) {
  const h = {};
  if (token) h.Authorization = 'Bearer ' + token;
  if (dev) h['x-nh-dev'] = dev;
  let payload;
  if (body !== undefined) { payload = JSON.stringify(body); h['Content-Type'] = 'application/json'; }
  const r = await fetch(BASE + p, { method, headers: h, body: payload });
  const buf = Buffer.from(await r.arrayBuffer());
  let j = null; try { j = JSON.parse(buf.toString('utf8')); } catch (_) {}
  return { status: r.status, j };
}
let saveSeq = 0;
const save = (who, ops, del, bases) => req('POST', '/api/save', { token: who.t, dev: who.d,
  body: { saveId: 'chat-' + (++saveSeq) + '-' + Date.now(), ops: ops || {}, del: del || {}, bases: bases || {} } });
const edit = (who, coll, oldRow, changes) => save(who,
  { [coll]: [Object.assign({}, oldRow, changes, { rev: (+oldRow.rev || 0) + 1 })] }, {},
  { [coll + '|' + oldRow.id]: oldRow });   /* زي العميل الحقيقي: bases عشان فحص التعارض */
const state = async (who) => (await req('GET', '/api/state', { token: who.t, dev: who.d })).j;
const delta = async (who, cur) => (await req('GET',
  '/api/state?since=' + cur.seq + '&epoch=' + encodeURIComponent(cur.epoch) + '&sig=' + encodeURIComponent(cur.sig),
  { token: who.t, dev: who.d })).j;
const msgIds = st => ((st && st.state && st.state.msgs) || []).map(m => +m.id);
const grpIds = st => ((st && st.state && st.state.chatGroups) || []).map(g => +g.id);
const instrIds = st => ((st && st.state && st.state.instrs) || []).map(i => +i.id);

const env = Object.assign({}, process.env, { NH_DATA_DIR: DATA, NH_HOST: '127.0.0.1', PORT: String(PORT) });
const child = spawn(process.execPath, [SERVER, '--no-open', '--port=' + PORT], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let out = '';
child.stdout.on('data', d => { out += d; });
child.stderr.on('data', d => { out += d; });
const stop = () => new Promise(res => { child.once('exit', res); child.kill('SIGTERM'); setTimeout(res, 3000); });

try {
  for (let i = 0; i < 60; i++) {
    try { const r = await req('GET', '/api/hello'); if (r.j && r.j.app) break; } catch (_) {}
    await new Promise(r => setTimeout(r, 250));
  }
  const CHAT = ['today', 'chat'];
  const admin = mkUser('admin', 'مدير النظام', 'admin', [], []);
  const sara  = mkUser('sara', 'أ. سارة أحمد — استقبال', 'reception', CHAT, ['chatUse'], { empId: 11 });
  const omar  = mkUser('omar', 'عمر خالد — تمريض', 'nurse', CHAT, ['chatUse']);            /* هوية بتطابق الاسم */
  const mona  = mkUser('mona', 'منى سامي', 'cashier', CHAT, ['chatUse'], { empId: 13 });
  const boss  = mkUser('boss', 'هاني مدير', 'hr', CHAT, ['chatUse', 'chatAdmin', 'instrSend'], { empId: 14 });
  const noor  = mkUser('noor', 'نور علي', 'user', ['today'], []);                          /* من غير شات */
  let r = await req('POST', '/api/users', { body: { users: [admin] } });
  ok('first admin created', r.status === 200 && r.j.ok, JSON.stringify(r.j));
  r = await req('POST', '/api/login', { body: { u: 'admin', p: 'Pass1234', dev: fp(1), devName: 'server-pc' } });
  ok('admin login', r.status === 200 && !!r.j.token, JSON.stringify(r.j));
  const A = { t: r.j.token, d: fp(1) };
  r = await req('POST', '/api/users', { token: A.t, dev: A.d, body: { users: [admin, sara, omar, mona, boss, noor] } });
  ok('staff users created', r.status === 200 && r.j.ok, JSON.stringify(r.j));
  async function login(u, n) {
    let x = await req('POST', '/api/login', { body: { u, p: 'Pass1234', dev: fp(n), devName: u } });
    if (x.status === 403 && x.j && x.j.pending) {
      await req('POST', '/api/devices/action', { token: A.t, dev: A.d, body: { fp: fp(n), action: 'approve' } });
      x = await req('POST', '/api/login', { body: { u, p: 'Pass1234', dev: fp(n) } });
    }
    if (!(x.status === 200 && x.j.token)) throw new Error('login ' + u + ' failed: ' + JSON.stringify(x.j));
    return { t: x.j.token, d: fp(n) };
  }
  const S = await login('sara', 2), O = await login('omar', 3), M = await login('mona', 4),
        B = await login('boss', 5), N = await login('noor', 6);

  /* موظفين وهميين */
  r = await save(A, { employees: [
    { id: 11, name: 'سارة أحمد', job: 'استقبال', active: true },
    { id: 12, name: 'عمر خالد', job: 'تمريض', active: true },
    { id: 13, name: 'منى سامي', job: 'محاسب', active: true },
    { id: 14, name: 'هاني مدير', job: 'مدير', active: true },
    { id: 15, name: 'ليلى حسن', job: 'صيدلي', active: true }
  ] });
  ok('employees seeded', r.j.ok, JSON.stringify(r.j));

  /* بذر المجموعات الافتراضية بمستخدم شات عادي (مش chatAdmin) */
  const seed = [{ id: 101, name: 'كل الموظفين', kind: 'all', members: [], by: 'النظام' }]
    .concat(['استقبال', 'تمريض', 'معمل', 'صيدلية', 'حسابات', 'إدارة']
      .map((nm, i) => ({ id: 102 + i, name: nm, kind: 'dept', dept: nm, members: [], by: 'النظام' })));
  r = await save(S, { chatGroups: seed });
  ok('chatUse user seeds default groups', r.j.ok, JSON.stringify(r.j));
  r = await save(M, { chatGroups: [{ id: 109, name: 'كل الموظفين', kind: 'all', members: [], by: 'النظام' }] });
  ok('duplicate default seed dropped, save not poisoned', r.j.ok, JSON.stringify(r.j));
  let stA = await state(A);
  ok('no duplicate all-group created', !grpIds(stA).includes(109) && grpIds(stA).filter(id => id === 101).length === 1,
    JSON.stringify(grpIds(stA)));

  /* مجموعة مخصصة من المدير: سارة وعمر بس */
  r = await save(A, { chatGroups: [{ id: 108, name: 'وردية الليل', kind: 'custom', members: [11, 12], by: 'مدير' }] });
  ok('admin creates custom group', r.j.ok, JSON.stringify(r.j));
  r = await save(S, { chatGroups: [{ id: 120, name: 'مجموعة سارة', kind: 'custom', members: [11] }] });
  ok('non-chatAdmin cannot create custom group', r.status === 403, r.status + ' ' + JSON.stringify(r.j));

  /* محادثة فردية جديدة + قديمة + هوية u: */
  const dm = (id, thr, from, text) => ({ id, thr, from, fromName: 'x', text, ts: Date.now(), kind: 'msg', readBy: [from] });
  r = await save(S, { msgs: [dm(1001, 'd:11~12', 11, 'سر بين سارة وعمر')] });
  ok('DM send (new thr)', r.j.ok, JSON.stringify(r.j));
  r = await save(O, { msgs: [dm(1002, 'd:11-12', 12, 'رد قديم الصيغة')] });
  ok('DM send (legacy thr, name-matched identity)', r.j.ok, JSON.stringify(r.j));
  r = await save(A, { msgs: [dm(1003, 'd:11~u%3Aadmin', 'u:admin', 'من المدير لسارة')] });
  ok('DM send (u: identity)', r.j.ok, JSON.stringify(r.j));

  const stS = await state(S), stO = await state(O), stM = await state(M), stN = await state(N);
  stA = await state(A);
  ok('DM visible to both participants', msgIds(stS).includes(1001) && msgIds(stO).includes(1001) && msgIds(stS).includes(1002));
  ok('DM hidden from third chat user', !msgIds(stM).includes(1001) && !msgIds(stM).includes(1002));
  ok('admin cannot read others DM', !msgIds(stA).includes(1001) && !msgIds(stA).includes(1002));
  ok('admin sees own u: DM, third user does not', msgIds(stA).includes(1003) && msgIds(stS).includes(1003) && !msgIds(stM).includes(1003));
  ok('no-chat user gets no chat colls', !('msgs' in stN.state) && !('chatGroups' in stN.state) && !('instrs' in stN.state),
    JSON.stringify(Object.keys(stN.state)));

  /* رسايل المجموعات */
  r = await save(S, { msgs: [dm(1004, 'g:108', 11, 'رسالة وردية الليل')] });
  ok('custom group msg by member', r.j.ok, JSON.stringify(r.j));
  r = await save(M, { msgs: [dm(1005, 'g:101', 13, 'رسالة لكل المستشفى')] });
  ok('all-group msg', r.j.ok, JSON.stringify(r.j));
  r = await save(O, { msgs: [dm(1006, 'g:103', 12, 'رسالة التمريض')] });
  ok('dept group msg by dept member', r.j.ok, JSON.stringify(r.j));
  const stS2 = await state(S), stM2 = await state(M), stB = await state(B);
  stA = await state(A);
  ok('custom group msg only members', msgIds(stS2).includes(1004) && !msgIds(stM2).includes(1004));
  ok('chatAdmin sees group shell but not its msgs', grpIds(stB).includes(108) && !msgIds(stB).includes(1004));
  ok('admin sees group shell but not its msgs', grpIds(stA).includes(108) && !msgIds(stA).includes(1004));
  ok('hospital all-group visible to chat users', grpIds(stM2).includes(101) && msgIds(stS2).includes(1005) && msgIds(stM2).includes(1005));
  ok('dept group hidden from non-dept user', !grpIds(stS2).includes(103) && !msgIds(stS2).includes(1006));
  ok('dept group visible by job match (حسابات)', grpIds(stM2).includes(106));

  /* دلتا: رسالة خاصة جديدة ما توصلش لطرف تالت ولا للمدير */
  const curM = await state(M), curO = await state(O), curA = await state(A);
  r = await save(S, { msgs: [dm(1007, 'd:11~12', 11, 'رسالة دلتا خاصة')] });
  ok('DM send for delta test', r.j.ok, JSON.stringify(r.j));
  const dM = await delta(M, curM), dO = await delta(O, curO), dA = await delta(A, curA);
  const dIds = d => ((d.ops && d.ops.msgs) || []).map(m => +m.id);
  ok('delta reaches participant', dO.delta === true && dIds(dO).includes(1007), JSON.stringify(dO).slice(0, 200));
  ok('delta hides DM from third user', dM.delta === true && !dIds(dM).includes(1007), JSON.stringify(dM).slice(0, 200));
  ok('delta hides DM from admin', dA.delta === true && !dIds(dA).includes(1007), JSON.stringify(dA).slice(0, 200));

  /* إنفاذ الحفظ */
  r = await save(M, { msgs: [dm(1010, 'd:11~13', 11, 'منتحلة')] });
  ok('forged from rejected', r.status === 403, r.status + ' ' + JSON.stringify(r.j));
  r = await save(A, { msgs: [dm(1011, 'd:11~12', 11, 'المدير منتحل')] });
  ok('admin forged from rejected', r.status === 403, r.status + ' ' + JSON.stringify(r.j));
  r = await save(M, { msgs: [dm(1012, 'g:108', 13, 'مش عضوة')] });
  ok('non-member group send rejected', r.status === 403, r.status + ' ' + JSON.stringify(r.j));
  r = await save(M, { msgs: [dm(1013, 'd:11~12', 13, 'مش طرف')] });
  ok('non-participant DM send rejected', r.status === 403, r.status + ' ' + JSON.stringify(r.j));
  r = await save(N, { msgs: [dm(1014, 'g:101', 'u:noor', 'من غير شات')] });
  ok('no-chat user cannot send', r.status === 403, r.status + ' ' + JSON.stringify(r.j));

  /* readBy */
  const m1001 = (await state(O)).state.msgs.find(m => +m.id === 1001);
  r = await edit(O, 'msgs', m1001, { readBy: [11, 12] });
  ok('readBy adding self ok', r.j.ok, JSON.stringify(r.j));
  const m1001b = (await state(O)).state.msgs.find(m => +m.id === 1001);
  r = await edit(O, 'msgs', m1001b, { text: 'نص متعدل' });
  ok('editing msg text rejected', r.status === 403, r.status + ' ' + JSON.stringify(r.j));
  r = await edit(S, 'msgs', m1001b, { readBy: [11] });
  ok('readBy removal rejected', r.status === 403, r.status + ' ' + JSON.stringify(r.j));
  r = await edit(M, 'msgs', m1001b, { readBy: [11, 12, 13] });
  ok('readBy by non-participant rejected', r.status === 403, r.status + ' ' + JSON.stringify(r.j));

  /* مجموعة جديدة وأول رسالة في نفس الحفظة */
  r = await save(B, {
    chatGroups: [{ id: 110, name: 'فريق هاني ومنى', kind: 'custom', members: [14, 13], by: 'هاني' }],
    msgs: [dm(1015, 'g:110', 14, 'أول رسالة في المجموعة')]
  });
  ok('new group + first msg same batch', r.j.ok, JSON.stringify(r.j));
  ok('same-batch group msg reaches member', msgIds(await state(M)).includes(1015));

  /* التعليمات */
  r = await save(B, {
    instrs: [{ id: 201, no: 'IN-201', text: 'تعليم لوردية الليل', toKind: 'group', groupId: 108,
      by: 14, byName: 'هاني مدير', ts: Date.now(), dueH: 4, acked: [], status: 'open' }],
    msgs: [{ id: 1016, thr: 'g:108', from: 14, fromName: 'هاني مدير', text: '📌 تعليم IN-201',
      ts: Date.now(), kind: 'instr', instr: 201, readBy: [14] }]
  });
  ok('instr + instr msg to non-member group by sender', r.j.ok, JSON.stringify(r.j));
  const stS3 = await state(S), stM3 = await state(M);
  ok('instr visible to audience only', instrIds(stS3).includes(201) && !instrIds(stM3).includes(201));
  ok('instr msg visible to audience, hidden from others', msgIds(stS3).includes(1016) && !msgIds(stM3).includes(1016));
  r = await save(S, { instrs: [{ id: 202, no: 'IN-202', text: 'من غير صلاحية', toKind: 'all', groupId: 0,
    by: 11, ts: Date.now(), acked: [], status: 'open' }] });
  ok('instr without instrSend rejected', r.status === 403, r.status + ' ' + JSON.stringify(r.j));
  r = await save(B, { instrs: [{ id: 203, no: 'IN-203', text: 'باسم حد تاني', toKind: 'all', groupId: 0,
    by: 11, ts: Date.now(), acked: [], status: 'open' }] });
  ok('instr forged by rejected', r.status === 403, r.status + ' ' + JSON.stringify(r.j));
  const ins201 = (await state(S)).state.instrs.find(i => +i.id === 201);
  r = await edit(S, 'instrs', ins201, { acked: [{ e: 11, at: new Date().toISOString() }] });
  ok('instr ack by audience self ok', r.j.ok, JSON.stringify(r.j));
  const ins201b = (await state(B)).state.instrs.find(i => +i.id === 201);
  r = await edit(M, 'instrs', ins201b, { acked: ins201b.acked.concat([{ e: 13, at: new Date().toISOString() }]) });
  ok('instr ack by non-audience rejected', r.status === 403, r.status + ' ' + JSON.stringify(r.j));
  r = await edit(S, 'instrs', ins201b, { status: 'closed' });
  ok('instr status edit without privilege rejected', r.status === 403, r.status + ' ' + JSON.stringify(r.j));
  r = await edit(B, 'instrs', ins201b, { status: 'closed', nudgedAt: Date.now() });
  ok('instr status/nudge by instrSend ok', r.j.ok, JSON.stringify(r.j));

  /* الحضور + stripUser */
  r = await req('GET', '/api/presence', { token: S.t, dev: S.d });
  const pres = (r.j && r.j.users) || [];
  const pSara = pres.find(x => x.u === 'sara'), pOmar = pres.find(x => x.u === 'omar'), pAdmin = pres.find(x => x.u === 'admin');
  ok('presence lists online users with chat identity',
    r.status === 200 && pSara && pSara.chatId === 11 && pSara.empId === 11 &&
    pOmar && pOmar.chatId === 12 && pAdmin && pAdmin.chatId === 'u:admin' && pAdmin.empId === null,
    JSON.stringify(pres));
  ok('presence deduped by user', pres.filter(x => x.u === 'sara').length === 1);
  r = await req('GET', '/api/presence', { token: N.t, dev: N.d });
  ok('presence forbidden without chatUse', r.status === 403, String(r.status));
  r = await req('GET', '/api/presence', {});
  ok('presence requires auth', r.status === 401, String(r.status));
  r = await req('GET', '/api/bootstrap', { token: B.t, dev: B.d });
  const bootSara = ((r.j && r.j.users) || []).find(x => x.u === 'sara');
  ok('stripUser carries empId/docId', !!bootSara && bootSara.empId === 11 && 'docId' in bootSara, JSON.stringify(bootSara));

  /* حذف رسالة: لإدارة الشات بس، ودلتا الحذف للطرف بس */
  r = await save(S, {}, { msgs: [1007] });
  ok('msg delete by participant rejected', r.status === 403, r.status + ' ' + JSON.stringify(r.j));
  const curM2 = await state(M), curO2 = await state(O);
  r = await save(B, {}, { msgs: [1007] });
  ok('msg delete by chatAdmin ok', r.j.ok, JSON.stringify(r.j));
  const dM2 = await delta(M, curM2), dO2 = await delta(O, curO2);
  ok('delete delta reaches participant', dO2.delta === true && ((dO2.del && dO2.del.msgs) || []).includes(1007),
    JSON.stringify(dO2).slice(0, 200));
  ok('delete delta hidden from third user', dM2.delta === true && !((dM2.del && dM2.del.msgs) || []).includes(1007),
    JSON.stringify(dM2).slice(0, 200));
} catch (e) {
  fail++;
  console.log('✖ exception: ' + (e && e.stack || e));
  console.log(out.slice(-2000));
} finally {
  await stop();
  try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (_) {}
}
console.log('\nchat: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
