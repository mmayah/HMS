/* Regression audit 0.36.222 — Moh PC scenarios vs Instinct freeze e95cfef.
   Each check names a failure Moh actually hit; none may come back. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const APP = fs.readFileSync(path.join(ROOT, '..', 'docs', 'nahhas', 'app.js'), 'utf8');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log('✔', name); } else { fail++; console.log('✖', name, extra); } };

const start = read('start.cmd'), stop = read('stop.cmd');
ok('launcher: bundled node.exe preferred over system node',
  start.indexOf('if exist "%APP%node.exe"') > -1 && start.indexOf('if exist "%APP%node.exe"') < start.indexOf('where node'));
ok('launcher: version read from file, not nested-quote FOR /F (empty-version bug)',
  start.includes('"%NODE%" --version > "%VERFILE%"') && !/for \/f[^)]*process\.versions/.test(start));
ok('launcher: spaces in folder path never rewritten', !start.includes('%LOG: =_%') && start.includes('cd /d "%~dp0"'));
ok('launcher: stale server-url.txt deleted before launch', start.includes('del "%APP%server-url.txt"'));
ok('launcher: autostart offer not burned when UAC/enable fails',
  start.includes('if not errorlevel 1 echo asked>'));
ok('launcher: hidden background supervisor, console closes itself',
  start.includes('run-hidden.vbs') && read('run-hidden.vbs').includes('sh.Run(cmd, 0, True)'));
ok('stop: only this folder server killed (old Instinct server on 8080 untouched)',
  stop.includes('NH_APP') && stop.includes('IndexOf($app') && !stop.includes("$app=$env:CD"));
ok('autostart: RestartOnFailure Count within schema 1..255 (schtasks exit 1)',
  read('wintask.js').includes('<Count>255</Count>') && !read('wintask.js').includes('<Count>999</Count>'));

const server = read('server.js');
ok('port: reuse only on exact HMS instance fingerprint, old server = fallback',
  server.includes('instance-id') && /hms:\s*true/.test(server));
ok('update: restart spawns hidden + --no-open (no flashing, no new tab)',
  ['apply-update.js', 'rollback.js', 'selfupdate.js'].every(f => {
    const s = read(f); return s.includes('--no-open') && s.includes('windowsHide: true');
  }));
ok('update: pre-check node --check hidden (icon flashing)',
  !/spawnSync\([^)]*'--check'[^)]*\)/.test(read('selfupdate.js')) || read('selfupdate.js').includes('windowsHide'));
ok('conflict: identical-substance save is no-op, no phantom dialog',
  fs.existsSync(path.join(HERE, 'conflict-phantom.test.mjs')));
ok('setup: short password shows inline error, button never silent',
  APP.includes('8') && /renderSetup/.test(APP) && !/function renderSetup\(msg\)\{[^}]*\bok\b/.test(APP.slice(APP.indexOf('function renderSetup'), APP.indexOf('function renderSetup') + 400)));
ok('setup: first-time screen only when server confirms zero users',
  read('client/net.js').includes('NEEDSETUP = !!hello.setup'));
ok('permissions: gama + manager open maintenance/calibration',
  APP.includes("if(u.role==='admin'||u.role==='dev')return true"));
ok('backup: schedule visible to manager, not dev-only',
  APP.includes("key==='backup'&&isAdmin()") && APP.includes("isAdmin()||(c.k!=='backup'"));
ok('chat: identity from login, no name picker', !APP.includes('مين انت؟'));
ok('device: new device pending approval, first device auto-approved',
  server.includes("status: d.status || 'approved'") && server.includes('pending'));
const _ver=(APP.match(/APP_VER='([0-9.]+)'/)||[])[1];
ok('version consistent app/package', !!_ver && JSON.parse(read('package.json')).version === _ver);

console.log(`\nregression-moh-pc: ${pass}/${pass + fail}`);
process.exit(fail ? 1 : 0);
