// Launcher regression: cmd.exe cannot show Arabic batch text reliably,
// and nested quotes inside FOR /F returned an empty Node version on a
// real PC (bundled engine misread as version "."). Keep .cmd ASCII-only
// and parse the engine version from a temp file, never a quoted command.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRV = path.join(HERE, '..');
let pass = 0, fail = 0;
const ok = (name, cond) => { console.log((cond ? 'PASS ' : 'FAIL ') + name); cond ? pass++ : fail++; };

for (const f of ['start.cmd','check.cmd','create-dev-account.cmd','diagnose.cmd','network-setup.cmd','rollback.cmd']) {
  const buf = fs.readFileSync(path.join(SRV, f));
  ok(f + ' is ASCII-only', [...buf].every(b => b < 128));
  ok(f + ' uses CRLF', buf.includes(Buffer.from('\r\n')) && !/(?<!\r)\n/.test(buf.toString('ascii')));
}
const start = fs.readFileSync(path.join(SRV, 'start.cmd'), 'utf8');
ok('no quoted-command FOR /F version parse', !/for \/f[^\n]*usebackq[^\n]*-p/.test(start));
ok('version read from temp file', start.includes('--version > "%VERFILE%"') && start.includes('set /p NODEVER=<"%VERFILE%"'));
ok('bundled engine preferred', start.indexOf('if exist "%APP%node.exe"') < start.indexOf('where node'));
ok('engine-fail distinct from too-old', start.includes(':enginefail') && start.includes(':oldnode'));
ok('folder path never rewritten', !start.includes('%LOG: =_%') && !start.includes('%APP: =_%'));

// Mirror the cmd parsing: v22.24.0 -> 22/24 ok; v20.15.1 -> old; empty -> fail.
function classify(raw) {
  if (!raw) return 'fail';
  const v = raw.replace(/^v/, '');
  const [maj, min = '0'] = v.split('.');
  if (!/^\d+$/.test(maj)) return 'fail';
  if (+maj < 22 || (+maj === 22 && +min < 5)) return 'old';
  return 'ok';
}
ok('v22.24.0 accepted', classify('v22.24.0') === 'ok');
ok('v22.5.0 accepted', classify('v22.5.0') === 'ok');
ok('v22.4.0 old', classify('v22.4.0') === 'old');
ok('v20.15.1 old', classify('v20.15.1') === 'old');
ok('empty is engine-fail not old', classify('') === 'fail');
ok('garbage is engine-fail', classify('.') === 'fail');
console.log(`\ncmd-launcher: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
