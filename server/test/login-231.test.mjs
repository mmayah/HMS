/* 0.36.231: regression — "coll is not defined" at gama login (okBar read an
   undefined coll while LOADING). Static guard + live login for every role. */
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import crypto from 'node:crypto'; import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const net = fs.readFileSync(path.join(HERE, '..', 'client', 'net.js'), 'utf8');
let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? (pass++, console.log('✔ ' + n)) : (fail++, console.log('✖ ' + n + (x ? ' — ' + x : ''))); };
const okBar = net.slice(net.indexOf('function okBar'), net.indexOf('/* ---------- قواعد البيانات'));
ok('okBar لا يقرأ coll غير المعرّفة', !/COLL_AR\[coll\]/.test(okBar) && okBar.includes('LOADCOLL'));
ok('LOADCOLL معرّفة ومصفّرة عند الخروج/الاكتمال', (net.match(/LOADCOLL = ''/g) || []).length >= 4);
ok('شريط التقدم يحدّث المرحلة مع كل دفعة', net.includes('LOADCOLL = coll') && net.includes('prog(LOADPCT,'));

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-login231-'));
const PORT = 18500 + Math.floor(Math.random() * 400);
const BASE = 'http://127.0.0.1:' + PORT;
const pbk = (pw, salt) => crypto.pbkdf2Sync(pw, salt, 150000, 32, 'sha256').toString('hex');
const mk = (u, role, pages) => { const salt = crypto.randomBytes(16).toString('hex');
  return { u, name: u, role, perm: { pages: pages || [], acts: [] }, disabled: false, salt, hash: pbk('Pass1234', salt) }; };
const fp = n => 'fp-' + n + '-' + 'a'.repeat(40);
async function req(m, p, o = {}) {
  const h = {}; if (o.token) h.Authorization = 'Bearer ' + o.token; if (o.dev) h['x-nh-dev'] = o.dev;
  let body; if (o.body !== undefined) { body = JSON.stringify(o.body); h['Content-Type'] = 'application/json'; }
  const r = await fetch(BASE + p, { method: m, headers: h, body });
  let j = null; try { j = JSON.parse(await r.text()); } catch (_) {}
  return { status: r.status, j };
}
const child = spawn(process.execPath, [path.join(HERE, '..', 'server.js'), '--no-open', '--port=' + PORT],
  { env: { ...process.env, NH_DATA_DIR: DATA, NH_HOST: '127.0.0.1', PORT: String(PORT), NH_AUTO_APPROVE_DEVICES: '1' },
    stdio: ['ignore', 'pipe', 'pipe'] });
let out = ''; child.stdout.on('data', d => out += d); child.stderr.on('data', d => out += d);
try {
  for (let i = 0; i < 60; i++) { try { const r = await req('GET', '/api/hello'); if (r.j && r.j.app) break; } catch (_) {}
    await new Promise(r => setTimeout(r, 250)); }
  const admin = mk('admin', 'admin');
  let r = await req('POST', '/api/users', { body: { users: [admin] } });
  ok('إنشاء المدير', r.status === 200, JSON.stringify(r.j));
  r = await req('POST', '/api/dev/init', { body: { p: 'Pass1234' } });
  ok('إنشاء gama', r.status === 200, JSON.stringify(r.j));
  r = await req('POST', '/api/login', { body: { u: 'admin', p: 'Pass1234', dev: fp(1) } });
  const AT = r.j && r.j.token;
  ok('دخول admin', r.status === 200 && !!AT, JSON.stringify(r.j));
  /* بيانات ثقيلة مؤجلة عشان مسار LOADING يشتغل فعلًا */
  const pats = Array.from({ length: 2500 }, (_, i) => ({ id: i + 1, name: 'مريض ' + (i + 1), no: String(i + 1) }));
  r = await req('POST', '/api/save', { token: AT, dev: fp(1), body: { saveId: 'login231-seed', ops: { patients: pats }, del: {} } });
  ok('زرع 2500 مريض', r.status === 200 && r.j.ok, r.status + ' ' + JSON.stringify(r.j).slice(0, 200));
  const roles = [['gama', 'dev'], ['reception', 'reception'], ['nurse', 'nursing'], ['cashier', 'cashier'],
    ['doctor', 'doctor'], ['lab', 'lab'], ['pharm', 'pharmacist'], ['hr', 'hr']];
  const users = [admin, ...roles.slice(1).map(([u, role]) => mk(u, role, ['today', 'patients']))];
  r = await req('POST', '/api/users', { token: AT, dev: fp(1), body: { users } });
  ok('إنشاء حسابات الأدوار', r.status === 200, JSON.stringify(r.j).slice(0, 200));
  let n = 2;
  for (const [u] of [['admin'], ...roles]) {
    const dev = fp(n++);
    r = await req('POST', '/api/login', { body: { u, p: 'Pass1234', dev } });
    const tok = r.j && r.j.token;
    ok('دخول ' + u, r.status === 200 && !!tok, r.status + ' ' + JSON.stringify(r.j).slice(0, 160));
    if (!tok) continue;
    const b = await req('GET', '/api/bootstrap', { token: tok, dev });
    ok('bootstrap ' + u + ' من غير خطأ', b.status === 200 && b.j && b.j.ok !== false,
      b.status + ' ' + JSON.stringify(b.j).slice(0, 160));
    if (u === 'gama' || u === 'admin') {
      const d = (b.j && b.j.deferred || []).find(x => x.coll === 'patients');
      ok(u + ' شايف المرضى المؤجلين 2500', !!d && d.count === 2500, JSON.stringify(b.j && b.j.deferred));
    }
  }
  ok('مفيش ReferenceError في سجل السيرفر', !/ReferenceError|is not defined/.test(out), out.slice(-300));
} finally { child.kill('SIGTERM'); }
console.log(pass + '/' + (pass + fail)); process.exit(fail ? 1 : 0);
