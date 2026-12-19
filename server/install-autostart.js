'use strict';
/* Enable boot autostart (one UAC approval). Run by start.cmd on first run
   or by enable-autostart.cmd. Task: BootTrigger +30s, SYSTEM, hidden,
   RestartOnFailure - see wintask.js/service.js. */
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;
const DATA = path.join(ROOT, 'data');
fs.mkdirSync(DATA, { recursive: true });
const { makeService } = require('./service.js');
try {
  const st = makeService({ ROOT, DATA, log: m => console.log(m) }).install(0);
  console.log('Autostart enabled (' + (st.mode === 'logon' ? 'at user logon' : 'at Windows boot, before logon') + '): server runs hidden in the background.');
  process.exit(st && st.installed ? 0 : 1);
} catch (e) {
  console.error('Could not enable autostart: ' + (e && e.message));
  console.error('You can enable it later from Settings, or run enable-autostart.cmd.');
  process.exit(1);
}
