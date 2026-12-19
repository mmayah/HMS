/* 0.36.219: phantom conflicts (identical substance, save-time only) must
   auto-merge silently; real conflicts still dialog. Update restart must
   stay in same tab, hidden, single restart.
   Run: node server/test/conflict-phantom.test.mjs */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', '..');
let pass = 0, fail = 0;
const ok = (n, c, x) => { if (c) { pass++; console.log('✔ ' + n); } else { fail++; console.log('✖ ' + n + (x ? ' — ' + x : '')); } };

/* client: phantomConflict via net.js test hook */
const SRC = fs.readFileSync(path.join(HERE, '..', 'client', 'net.js'), 'utf8');
const el = () => ({ style: {}, className: '', innerHTML: '', textContent: '', querySelector: () => el(), appendChild() {}, insertBefore() {}, remove() {} });
const sb = {
  console, setTimeout, clearTimeout, setInterval, clearInterval, AbortController, URL,
  crypto: globalThis.crypto, ARR: ['accounts', 'patients'],
  location: { host: 'localhost:8081', origin: 'http://localhost:8081', reload() {} },
  navigator: { userAgent: 'test' },
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  document: { hidden: false, activeElement: null, getElementById: () => null, createElement: () => el(), querySelector: () => null, addEventListener() {}, head: el(), body: el() },
  fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }),
  addEventListener() {},
};
sb.window = sb; sb.__NH_TEST__ = true;
vm.createContext(sb); vm.runInContext(SRC, sb, { filename: 'net.js' });
const T = sb.NH._test;
const acc = { id: 1, code: '1100', name: 'الخزينة', type: 'asset', nature: 'مدين', rev: 3, updated_at: 111, updatedAt: '2026-12-19T10:00:00Z', updatedBy: 'admin' };
T.setCtx({ S: { accounts: [acc], patients: [], _del: {} }, BASE: new Map(), SBASE: new Map(), MB: {}, SEEN: {}, WRITABLE: null });
ok('identical except rev/save-time = phantom',
  T.phantomConflict({ coll: 'accounts', id: 1, rec: { ...acc, rev: 9, updated_at: 999, updatedAt: '2026-12-19T18:00:00Z', updatedBy: 'gama' } }));
ok('real change = not phantom',
  !T.phantomConflict({ coll: 'accounts', id: 1, rec: { ...acc, name: 'خزينة تانية', rev: 9 } }));
ok('norm ignores volatile fields',
  T.norm(acc) === T.norm({ ...acc, rev: 99, updated_at: 1, _wn: 'x' }));

/* static guards: update flow hidden + same tab */
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const updater = read('server/updater.js'), apply = read('server/apply-update.js'),
  rollback = read('server/rollback.js'), self = read('server/selfupdate.js'),
  app = read('docs/nahhas/app.js'), net = read('server/client/net.js'),
  server = read('server/server.js'), vbs = read('server/run-hidden.vbs');
ok('preflight --check hidden (no Node window flash per file)', /spawnSync\(process\.execPath, \['--check'[\s\S]{0,160}windowsHide: true/.test(updater));
ok('apply-update restarts --no-open hidden', apply.includes("'--no-open'") && apply.includes('windowsHide: true'));
ok('rollback restarts --no-open hidden', rollback.includes("'--no-open'") && rollback.includes('windowsHide: true'));
ok('selfupdate spawns --no-open hidden', (self.match(/--no-open/g) || []).length >= 3 && self.includes('windowsHide: true'));
ok('supervisor hidden + exit0 no restart loop', vbs.includes('sh.Run(cmd, 0, True)') && vbs.includes('If code = 0 Then Exit Do'));
ok('same-tab update toast flag', app.includes("sessionStorage.setItem('nh.updatedTo'") && app.includes('تم تحديث البرنامج إلى v'));
ok('phantom conflicts filtered before dialog', net.includes('_phantom') && net.includes('phantomConflict'));
ok('server noop identical substance', server.includes('_sameSubstance') && server.includes('r._noop'));
ok('no spawn without windowsHide in update path',
  ![updater, apply, rollback, self].some(s => /spawn(Sync)?\([^)]*\)/.test(s.replace(/windowsHide: true/g, '')) && /spawnSync\(process\.execPath, \['--check'[^)]*\{ encoding/.test(s)));

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
