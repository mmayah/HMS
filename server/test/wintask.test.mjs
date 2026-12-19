// Unit tests: autostart must fire on boot without logon (BootTrigger only).
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { buildXml, hiddenVbs, validateXml } = require('../wintask.js');
const { makeService } = require('../service.js');
let pass = 0, fail = 0;
const ok = (name, cond) => { cond ? pass++ : fail++; console.log((cond ? 'PASS' : 'FAIL') + ' ' + name); };

const xml = buildXml({ vbs: 'C:\\ElNahas\\run-hidden.vbs', workDir: 'C:\\ElNahas' });
ok('BootTrigger present', /<BootTrigger><Enabled>true<\/Enabled><Delay>PT30S<\/Delay><\/BootTrigger>/.test(xml));
ok('no LogonTrigger (detached VBS would allow duplicate on logon)', !/LogonTrigger/.test(xml));
ok('SYSTEM principal S-1-5-18 ServiceAccount', xml.includes('<UserId>S-1-5-18</UserId>') && xml.includes('<LogonType>ServiceAccount</LogonType>'));
ok('RestartOnFailure Count within schema 1-255 (999 broke schtasks)', /<RestartOnFailure><Interval>PT1M<\/Interval><Count>255<\/Count>/.test(xml));
ok('IgnoreNew + StartWhenAvailable kept', xml.includes('IgnoreNew') && xml.includes('<StartWhenAvailable>true</StartWhenAvailable>'));
ok('hidden wscript action (legacy vbs form)', xml.includes('<Command>wscript.exe</Command>') && xml.includes('run-hidden.vbs'));
const vbs = hiddenVbs('C:\\ElNahas\\node.exe', '"server.js" --no-open --service');
ok('hidden VBS waits and restarts on crash', vbs.includes(', 0, True') && /Do[\s\S]*Loop/.test(vbs) && vbs.includes('WScript.Sleep'));
ok('hidden VBS stops on clean exit (update handoff)', vbs.includes('If code = 0 Then Exit Do'));
/* Direct exe action: RestartOnFailure supervises the server itself */
const xmlExe = buildXml({ exe: 'C:\\ElNahas\\ElNahas-Server.exe', args: '--no-open --service --port=8080', workDir: 'C:\\ElNahas' });
ok('direct exe action (no wscript)', xmlExe.includes('<Command>C:\\ElNahas\\ElNahas-Server.exe</Command>') && !xmlExe.includes('wscript'));
ok('direct exe persists port in args', xmlExe.includes('--port=8080'));
ok('direct exe keeps BootTrigger+RestartOnFailure', /<BootTrigger>/.test(xmlExe) && /RestartOnFailure/.test(xmlExe));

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
const exeAssess = svc.assessTaskXml(xmlExe, exists);
ok('status: direct exe boot task installed', exeAssess.installed === true && /ElNahas-Server\.exe/.test(exeAssess.command));


/* schema validation + user fallback */
ok('validateXml accepts system xml', validateXml(xml).length === 0);
ok('validateXml rejects Count 999', validateXml(xml.replace('<Count>255</Count>','<Count>999</Count>')).length > 0);
const userXml = buildXml({ exe: 'C:\\ElNahas\\node.exe', args: '"C:\\ElNahas\\server.js" --no-open --service', workDir: 'C:\\ElNahas', mode: 'user', user: 'PC\\Moh' });
ok('user fallback: LogonTrigger + InteractiveToken', /<LogonTrigger>/.test(userXml) && /InteractiveToken/.test(userXml) && userXml.includes('PC\\Moh'));
ok('validateXml accepts user xml', validateXml(userXml).length === 0);
const ua = svc.assessTaskXml(userXml, exists);
ok('status: user logon fallback installed mode=logon', ua.installed === true && ua.mode === 'logon');
const ba = svc.assessTaskXml(xmlExe, exists);
ok('status: boot mode reported', ba.mode === 'boot');
console.log(`wintask-extra done`);
console.log(`\nwintask: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
