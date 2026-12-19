// Unit tests: autostart must fire on boot without logon (BootTrigger only).
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { buildXml, hiddenVbs } = require('../wintask.js');
const { makeService } = require('../service.js');
let pass = 0, fail = 0;
const ok = (name, cond) => { cond ? pass++ : fail++; console.log((cond ? 'PASS' : 'FAIL') + ' ' + name); };

const xml = buildXml({ vbs: 'C:\\ElNahas\\run-hidden.vbs', workDir: 'C:\\ElNahas' });
ok('BootTrigger present', /<BootTrigger><Enabled>true<\/Enabled><Delay>PT30S<\/Delay><\/BootTrigger>/.test(xml));
ok('no LogonTrigger (detached VBS would allow duplicate on logon)', !/LogonTrigger/.test(xml));
ok('SYSTEM principal S-1-5-18 ServiceAccount', xml.includes('<UserId>S-1-5-18</UserId>') && xml.includes('<LogonType>ServiceAccount</LogonType>'));
ok('RestartOnFailure kept', /<RestartOnFailure><Interval>PT1M<\/Interval><Count>999<\/Count>/.test(xml));
ok('IgnoreNew + StartWhenAvailable kept', xml.includes('IgnoreNew') && xml.includes('<StartWhenAvailable>true</StartWhenAvailable>'));
ok('hidden wscript action', xml.includes('<Command>wscript.exe</Command>') && xml.includes('run-hidden.vbs'));
ok('hidden VBS launches detached hidden', hiddenVbs('C:\\ElNahas\\node.exe', '"server.js" --no-open --service').includes(', 0, False'));

const svc = makeService({ ROOT: '/tmp', DATA: '/tmp', log: () => {} });
const exists = () => true;
const boot = svc.assessTaskXml(xml, exists);
ok('status: boot task installed', boot.installed === true && boot.bootTrigger === true && boot.reason === '');
const oldXml = xml.replace('BootTrigger', 'LogonTrigger').replace('BootTrigger', 'LogonTrigger').replace('PT30S', 'PT15S');
const old = svc.assessTaskXml(oldXml, exists);
ok('status: old logon-only task NOT installed', old.installed === false && old.logonTrigger === true);
ok('status: old task Arabic re-enable reason', /تسجيل الدخول بس/.test(old.reason) && /فعّل التشغيل التلقائي من جديد/.test(old.reason));
const missing = svc.assessTaskXml(xml, () => false);
ok('status: missing VBS file not installed', missing.installed === false && /مش موجود/.test(missing.reason));
const none = svc.assessTaskXml('<Task></Task>', exists);
ok('status: empty task not installed', none.installed === false);

console.log(`\nwintask: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
